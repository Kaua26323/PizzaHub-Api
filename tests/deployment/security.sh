#!/usr/bin/env bash

# Local, disposable regression suite for DEP-SEC-01 and DEP-SEC-02.
# Never run against an existing production project or reuse its credentials.
set +x
set -Eeuo pipefail
umask 077

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
PASS=0
FAIL=0
ACTIVE=false

record() {
  local id="$1" status="$2" reason="$3"
  printf '%s %s %s\n' "$id" "$status" "$reason"
  case "$status" in
    PASS) ((PASS += 1)) ;;
    FAIL) ((FAIL += 1)) ;;
  esac
}

abort() {
  printf 'ABORT: %s\n' "$1" >&2
  exit 1
}

for command in docker node python3 curl tar flock grep sed od; do
  command -v "$command" >/dev/null 2>&1 || abort "Missing command: $command"
done
[[ "$(id -u)" != 0 ]] || abort 'Run as the normal Docker-authorized user, not root.'
[[ -f "$ROOT/compose.prod.yaml" && -f "$ROOT/scripts/deploy.sh" ]] || abort 'Production deployment files missing.'

# Compose interpolates exported shell variables before --env-file values.
# Remove application overrides, while retaining the user's Docker connection.
while IFS= read -r key; do
  case "$key" in
    COMPOSE_*|DEPLOY_PROJECT_NAME|DB_*|POSTGRES_*|PG*|*DATABASE_URL|DATABASE_POOL_MAX|JWT_*|NODE_ENV|PORT|WEB_ORIGIN|ACCESS_TOKEN_TTL_SECONDS|REFRESH_TOKEN_TTL_SECONDS|UPLOAD_*|MAX_UPLOAD_SIZE)
      unset "$key" ;;
  esac
done < <(compgen -e)

docker info >/dev/null 2>&1 || abort 'Docker daemon unavailable.'
docker compose version >/dev/null 2>&1 || abort 'Docker Compose unavailable.'
# The bind-mounted init directory and the selected loopback port must be local.
if [[ -n "${DOCKER_CONTEXT:-}" ]]; then
  endpoint="$(docker context inspect "$DOCKER_CONTEXT" --format '{{.Endpoints.docker.Host}}' 2>/dev/null)"
else
  endpoint="${DOCKER_HOST:-$(docker context inspect --format '{{.Endpoints.docker.Host}}' 2>/dev/null)}"
fi
[[ "$endpoint" == unix://* ]] || abort 'Use a local Unix-socket Docker daemon.'

WORK="$(mktemp -d /tmp/pizzahub-security.XXXXXXXX)"
COPY="$WORK/repo"
PROJECT="security-regression-$(od -An -N10 -tx1 /dev/urandom | tr -d ' \n')"
COMPOSE=(docker compose --project-name "$PROJECT" --env-file .env.production -f compose.prod.yaml)

cleanup() {
  local code=$?
  trap - EXIT
  if [[ "$ACTIVE" == true ]]; then
    # Only names belonging to this randomly named disposable project.
    cd "$COPY" || exit 1
    cp "$WORK/baseline.env" .env.production || code=1
    for service in db-admin migrate db-runtime-check image-audit; do
      docker rm -f "$PROJECT-check-$service" >/dev/null 2>&1 || true
    done
    if ! "${COMPOSE[@]}" --profile tools down --volumes --remove-orphans > "$WORK/cleanup.log" 2>&1; then
      printf 'FAIL: cleanup incomplete for disposable project %s\n' "$PROJECT" >&2
      code=1
    fi
    docker image rm "$PROJECT-api:local" >/dev/null 2>&1 || true
  fi
  rm -rf -- "$WORK"
  exit "$code"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'printf "ABORT: unexpected error at line %s (details suppressed)\n" "$LINENO" >&2' ERR

mkdir -p "$COPY" "$WORK/logs"
mkdir -m 700 "$WORK/locks"
# Do not copy real dotenv files, VCS metadata, runtime data or dependency trees.
(cd "$ROOT" && tar --exclude=.git --exclude=node_modules --exclude=dist \
  --exclude=coverage --exclude=uploads --exclude='.env*' --exclude='*.log' \
  --exclude='*.pem' --exclude='*.key' --exclude='.performance-uploads' -cf - .) |
  (cd "$COPY" && tar -xpf -)

PORT="$(node -e 'const s=require("node:net").createServer();s.listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})')"
[[ "$PORT" =~ ^[0-9]+$ ]] || abort 'Could not select loopback port.'

# Patch only the temporary copy. Fail closed if the known contract changes.
DEPLOY="$COPY/scripts/deploy.sh"
for path in "$COPY/scripts" "$DEPLOY" "$COPY/database" "$COPY/database/init" "$COPY/database/migrations" "$COPY/compose.prod.yaml"; do
  [[ ! -L "$path" ]] || abort 'Unexpected symbolic link in deployment fixture.'
done
if [[ "$(grep -c '^LOCK_DIRECTORY=' "$DEPLOY")" != 1 ]] ||
   ! grep -Fxq 'LOCK_DIRECTORY="/run/lock/pizzahub"' "$DEPLOY"; then
  abort 'Unexpected locking configuration.'
fi

if [[ "$(grep -c '^API_READINESS_URL=' "$DEPLOY")" != 1 ]] ||
   ! grep -Fxq 'API_READINESS_URL="http://127.0.0.1:3000/ready"' "$DEPLOY"; then
  abort 'Unexpected readiness configuration.'
fi
[[ "$(grep -Fc '127.0.0.1:3000:3000' "$COPY/compose.prod.yaml")" == 1 ]] || abort 'Unexpected host port mapping.'
sed -i "s|^LOCK_DIRECTORY=.*$|LOCK_DIRECTORY=\"$WORK/locks\"|; s|^API_READINESS_URL=.*$|API_READINESS_URL=\"http://127.0.0.1:$PORT/ready\"|" "$DEPLOY"
sed -i "s|127.0.0.1:3000:3000|127.0.0.1:$PORT:3000|" "$COPY/compose.prod.yaml"

random_secret() { od -An -N32 -tx1 /dev/urandom | tr -d ' \n'; }
admin_secret="$(random_secret)"
migrator_secret="$(random_secret)"
runtime_secret="$(random_secret)"
jwt_secret="$(random_secret)"
bad_secret="$(random_secret)"
MIGRATOR_URL="postgresql://pizzahub_migrator:$migrator_secret@database:5432/pizzahub-api"
RUNTIME_URL="postgresql://pizzahub_runtime:$runtime_secret@database:5432/pizzahub-api"
cat > "$WORK/baseline.env" <<ENV
DB_NAME=pizzahub-api
DB_USER=pizzahub_admin
DB_PASSWORD=$admin_secret
DB_MIGRATOR_PASSWORD=$migrator_secret
DB_RUNTIME_PASSWORD=$runtime_secret
MIGRATOR_DATABASE_URL=$MIGRATOR_URL
RUNTIME_DATABASE_URL=$RUNTIME_URL
PORT=3000
WEB_ORIGIN=http://127.0.0.1:$PORT
JWT_ISSUER=security-regression
JWT_AUDIENCE=security-regression
JWT_ACCESS_SECRET=$jwt_secret
ACCESS_TOKEN_TTL_SECONDS=900
REFRESH_TOKEN_TTL_SECONDS=604800
UPLOAD_DIRECTORY=uploads/products
UPLOAD_TEMP_DIRECTORY=uploads/tmp/products
MAX_UPLOAD_SIZE=5242880
DATABASE_POOL_MAX=10
ENV
printf '%s\n' "$admin_secret" "$migrator_secret" "$runtime_secret" "$jwt_secret" "$bad_secret" > "$WORK/canaries"
cp "$WORK/baseline.env" "$COPY/.env.production"

# Keep JSON containing test secrets in the private work directory. The helper
# prints only generic failure messages; never dump config or inspect output.
cat > "$WORK/check.py" <<'PY'
import json, pathlib, sys, tarfile

work = pathlib.Path(__file__).parent
values = dict(line.split('=', 1) for line in (work / 'baseline.env').read_text().splitlines())
canaries = (work / 'canaries').read_bytes().splitlines()

def check(condition):
    if not condition:
        raise ValueError('assertion failed')

def load(name):
    return json.loads((work / name).read_text())

def expected(service, configured):
    if service == 'database':
        return {'POSTGRES_DB': values['DB_NAME'], 'POSTGRES_USER': values['DB_USER'],
                'POSTGRES_PASSWORD': values['DB_PASSWORD'], 'DB_MIGRATOR_PASSWORD': values['DB_MIGRATOR_PASSWORD'],
                'DB_RUNTIME_PASSWORD': values['DB_RUNTIME_PASSWORD']}
    if service == 'db-admin':
        return {key: values[key] for key in ('DB_NAME', 'DB_USER', 'DB_PASSWORD')}
    if service in ('migrate', 'db-runtime-check'):
        return {'NODE_ENV': 'production', 'DATABASE_URL': values['MIGRATOR_DATABASE_URL' if service == 'migrate' else 'RUNTIME_DATABASE_URL']}
    check(service == 'api')
    keys = ['PORT', 'WEB_ORIGIN', 'JWT_ISSUER', 'JWT_AUDIENCE', 'JWT_ACCESS_SECRET',
            'ACCESS_TOKEN_TTL_SECONDS', 'REFRESH_TOKEN_TTL_SECONDS', 'UPLOAD_DIRECTORY',
            'UPLOAD_TEMP_DIRECTORY', 'MAX_UPLOAD_SIZE']
    # Support the proposed optional configurable pool without requiring it yet.
    if 'DATABASE_POOL_MAX' in configured:
        keys.append('DATABASE_POOL_MAX')
    return {
        'NODE_ENV': 'production',
        'DATABASE_URL': values['RUNTIME_DATABASE_URL'],
        'IMAGE_STORAGE_PROVIDER': values.get('IMAGE_STORAGE_PROVIDER', 'local'),
        'AWS_REGION': values.get('AWS_REGION', ''),
        'S3_BUCKET_NAME': values.get('S3_BUCKET_NAME', ''),
        'S3_OBJECT_PREFIX': values.get('S3_OBJECT_PREFIX', ''),
        **{key: values[key] for key in keys},
    }

def env_map(items):
    result = {}
    for item in items or []:
        key, value = item.split('=', 1)
        check(key not in result)
        result[key] = value
    return result

def clean_bytes(stream):
    overlap = max(map(len, canaries)) - 1
    tail = b''
    while True:
        chunk = stream.read(1024 * 1024)
        if not chunk:
            return
        data = tail + chunk
        check(not any(secret in data for secret in canaries))
        tail = data[-overlap:]

def main():
    mode = sys.argv[1]
    if mode == 'guard':
        project, port, copy = sys.argv[2:]
        cfg = load('config.json')
        check(cfg['name'] == project)
        services = cfg['services']
        check(set(services) == {'api', 'database', 'db-admin', 'migrate', 'db-runtime-check'})
        check(set(cfg['volumes']) == {'postgres_prod_data', 'product_images_prod'})
        for name, volume in cfg['volumes'].items():
            check(volume['name'] == f'{project}_{name}' and not volume.get('external') and not volume.get('driver_opts'))
        check(set(cfg['networks']) == {'db_internal', 'api_egress'})
        db_internal = cfg['networks']['db_internal']
        api_egress = cfg['networks']['api_egress']
        check(
            db_internal['name'] == f'{project}_db_internal'
            and not db_internal.get('external')
            and db_internal.get('internal') is True
        )
        check(
            api_egress['name'] == f'{project}_api_egress'
            and not api_egress.get('external')
            and not api_egress.get('internal')
        )
        for name, service in services.items():
            check(not any(service.get(k) for k in ('privileged', 'network_mode', 'pid', 'ipc', 'devices', 'env_file', 'container_name', 'volumes_from', 'secrets', 'configs', 'cap_add')))
            expected_networks = {'db_internal', 'api_egress'} if name == 'api' else {'db_internal'}
            check(set(service.get('networks', {})) == expected_networks)
            check(service['image'] == ('postgres:17-alpine' if name in ('database', 'db-admin') else f'{project}-api:local'))
            mounts = {v['target']: v for v in service.get('volumes', [])}
            if name == 'database':
                check(set(mounts) == {'/var/lib/postgresql/data', '/docker-entrypoint-initdb.d'})
                data = mounts['/var/lib/postgresql/data']
                init = mounts['/docker-entrypoint-initdb.d']
                check(data['type'] == 'volume' and data['source'] == 'postgres_prod_data')
                check(init['type'] == 'bind' and init['source'] == f'{copy}/database/init' and init.get('read_only') is True)
            elif name == 'api':
                check(set(mounts) == {'/app/uploads'})
                check(mounts['/app/uploads']['type'] == 'volume' and mounts['/app/uploads']['source'] == 'product_images_prod')
                ports = service['ports']
                check(len(ports) == 1 and ports[0]['host_ip'] == '127.0.0.1' and str(ports[0]['published']) == port and ports[0]['target'] == 3000)
                check(pathlib.Path(service['build']['context']).resolve() == pathlib.Path(copy).resolve())
                check(service['build']['target'] == 'production')
            else:
                check(not mounts)
            if name != 'api':
                check(not service.get('ports') and not service.get('build'))
            check(service.get('environment', {}) == expected(name, service.get('environment', {})))
    elif mode == 'container':
        service = sys.argv[2]
        explicit = load('config.json')['services'][service]['environment']
        check(explicit == expected(service, explicit))
        container = load('container.json')[0]
        image = load('image.json')[0]
        actual = env_map(container['Config']['Env'])
        inherited = env_map(image['Config'].get('Env'))
        # Image defaults must not carry application credentials, including
        # values embedded inside unrelated variables. NODE_ENV is harmless.
        for key, value in inherited.items():
            check(not any(secret in value.encode() for secret in canaries))
            check(
                key not in {
                    'DATABASE_URL',
                    'MIGRATOR_DATABASE_URL',
                    'RUNTIME_DATABASE_URL',
                    'POSTGRES_PASSWORD',
                    'AWS_ACCESS_KEY_ID',
                    'AWS_SECRET_ACCESS_KEY',
                    'AWS_SESSION_TOKEN',
                }
                and not key.startswith(('DB_', 'JWT_'))
            )
        check(actual == (inherited | explicit))
        for key, value in actual.items():
            if any(secret in value.encode() for secret in canaries):
                check(key in explicit and explicit[key] == value)
    elif mode == 'filesystem':
        with tarfile.open(fileobj=sys.stdin.buffer, mode='r|*') as archive:
            for member in archive:
                name = member.name.lstrip('./')
                if name.startswith('app/') and '/node_modules/' not in name:
                    base = pathlib.PurePosixPath(name).name
                    check(base not in ('.env', '.env.production') and not base.startswith('.env.production.'))
                if member.isfile():
                    with archive.extractfile(member) as stream:
                        clean_bytes(stream)
    elif mode == 'logs':
        for file in (work / 'logs').iterdir():
            if file.is_file():
                with file.open('rb') as stream:
                    clean_bytes(stream)
    else:
        check(False)

try:
    main()
except Exception:
    print('Security assertion failed (details suppressed).', file=sys.stderr)
    sys.exit(1)
PY

cd "$COPY"
"${COMPOSE[@]}" --profile tools config --format json > "$WORK/config.json" 2> "$WORK/logs/config.log" || abort 'Compose config failed.'
python3 "$WORK/check.py" guard "$PROJECT" "$PORT" "$COPY" || abort 'Disposable Compose boundary or environment allowlist differs from the supported contract.'
# Guard against even an accidental collision with an existing project.
[[ -z "$(docker ps -aq --filter "label=com.docker.compose.project=$PROJECT")" ]] || abort 'Project container collision.'
[[ -z "$(docker volume ls -q --filter "label=com.docker.compose.project=$PROJECT")" ]] || abort 'Project volume collision.'
[[ -z "$(docker network ls -q --filter "label=com.docker.compose.project=$PROJECT")" ]] || abort 'Project network collision.'
if docker image inspect "$PROJECT-api:local" >/dev/null 2>&1; then abort 'Project image collision.'; fi
ACTIVE=true

run_deploy() {
  local label="$1" code=0
  DEPLOY_PROJECT_NAME="$PROJECT" bash scripts/deploy.sh > "$WORK/logs/$label.log" 2>&1 || code=$?
  printf '%s\n' "$code"
}

api_ready() {
  local endpoint status
  for endpoint in health ready; do
    status="$(curl --fail --silent --noproxy '*' --max-time 10 --output /dev/null --write-out '%{http_code}' "http://127.0.0.1:$PORT/$endpoint")" || return 1
    [[ "$status" == 200 ]] || return 1
  done
}

sql() {
  # The admin query is scoped to the disposable service only.
  "${COMPOSE[@]}" exec -T database psql --no-psqlrc --set=ON_ERROR_STOP=1 \
    -U pizzahub_admin -d pizzahub-api -Atqc "$1" 2>> "$WORK/logs/sql.log"
}

single_container() {
  local id
  id="$("${COMPOSE[@]}" ps -q "$1")" || return 1
  [[ -n "$id" && "$id" != *$'\n'* ]] || return 1
  printf '%s\n' "$id"
}

api_stopped() {
  local running
  running="$("${COMPOSE[@]}" ps --status running -q api)" || return 1
  [[ -z "$running" ]]
}

initial="$(run_deploy ID-01)"
if [[ "$initial" == 0 ]] && api_ready; then
  record ID-01 PASS 'valid deployment; health and readiness return 200'
else
  record ID-01 FAIL "valid deployment failed (exit $initial); remaining checks blocked"
  abort 'Baseline failed; inspect local deployment prerequisites. Raw logs withheld.'
fi

# Verify configured and real container environment, without emitting values.
check_container() {
  local service="$1" id="$2" image_id
  docker inspect "$id" > "$WORK/container.json" 2>> "$WORK/logs/inspect.log" || return 1
  image_id="$(docker inspect --format '{{.Image}}' "$id")" || return 1
  docker image inspect "$image_id" > "$WORK/image.json" 2>> "$WORK/logs/inspect.log" || return 1
  python3 "$WORK/check.py" container "$service" >> "$WORK/logs/assertions.log" 2>&1
}

credential_case() {
  local id="$1" service="$2" container
  if [[ "$service" == database || "$service" == api ]]; then
    container="$(single_container "$service")" || { record "$id" FAIL 'container unavailable'; return; }
  else
    container="$PROJECT-check-$service"
    if ! "${COMPOSE[@]}" run --no-deps -T --pull never --name "$container" --entrypoint sh "$service" -c 'exit 0' > "$WORK/logs/$id.log" 2>&1; then
      record "$id" FAIL 'could not create disposable maintenance container'
      return
    fi
  fi
  if check_container "$service" "$container"; then
    record "$id" PASS "$service effective environment and values match allowlist"
  else
    record "$id" FAIL "$service environment mismatch (values suppressed)"
  fi
}
credential_case CRED-01 database
credential_case CRED-02 db-admin
credential_case CRED-03 migrate
credential_case CRED-04 db-runtime-check
credential_case CRED-05 api
if docker create --network none --name "$PROJECT-check-image-audit" "$PROJECT-api:local" > /dev/null 2>> "$WORK/logs/image.log" &&
   docker export "$PROJECT-check-image-audit" 2>> "$WORK/logs/image.log" | python3 "$WORK/check.py" filesystem >> "$WORK/logs/image.log" 2>&1; then
  record CRED-06 PASS 'final image filesystem contains no test credential canaries or production dotenv file'
else
  record CRED-06 FAIL 'image filesystem assertion failed (details suppressed)'
fi
if python3 "$WORK/check.py" guard "$PROJECT" "$PORT" "$COPY" >> "$WORK/logs/assertions.log" 2>&1; then
  record CRED-08 PASS 'rendered service environment values match expected distinct credentials'
else
  record CRED-08 FAIL 'rendered environment values differ'
fi

# Reuse the production verifier itself, rather than duplicating its checks.
# Extract its literal heredoc from the disposable copy; no shell eval.
ROLE_CHECK_JS="$(python3 - "$DEPLOY" <<'PY'
import pathlib, sys
s = pathlib.Path(sys.argv[1]).read_text()
start = "ROLE_CHECK_JS=\"$(cat <<'JS'\n"
end = '\nJS\n)"'
if s.count(start) != 1:
    sys.exit(1)
body = s.split(start, 1)[1]
if end not in body:
    sys.exit(1)
print(body.split(end, 1)[0])
PY
)" || abort 'Cannot extract current role verifier.'
DB_ID="$(single_container database)" || abort 'Database container unavailable.'
DB_IP="$(docker inspect --format "{{with index .NetworkSettings.Networks \"${PROJECT}_db_internal\"}}{{.IPAddress}}{{end}}" "$DB_ID")"
[[ "$DB_IP" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ && "$DB_IP" != 127.* ]] || abort 'Unexpected database address.'

runtime_verifier() {
  "${COMPOSE[@]}" run --rm --no-deps --pull never -T db-runtime-check \
    node --input-type=commonjs -e "$ROLE_CHECK_JS" pizzahub_runtime "$1" < /dev/null
}

# Direct verifier tests use the intended disposable database. No network
# aliases, DNS changes, interception, or access to any other database.
if runtime_verifier "$DB_IP" > "$WORK/logs/identity-control.log" 2>&1 &&
   ! runtime_verifier 127.0.0.1 > "$WORK/logs/ID-11.log" 2>&1 &&
   grep -Fq 'Database identity or privilege verification failed.' "$WORK/logs/ID-11.log" &&
   ! grep -Fq 'Database identity verified.' "$WORK/logs/ID-11.log"; then
  record ID-11 PASS 'real verifier rejects mismatched expected address'
else
  record ID-11 FAIL 'identity mismatch assertion failed'
fi

# Temporarily grant access ONLY in the disposable test database, then revoke.
# Test table-level and column-level privileges independently.
privilege_ok=true
for scope in table column; do
  if [[ "$scope" == table ]]; then
    grant='GRANT SELECT ON public.schema_migrations TO pizzahub_runtime'
    revoke='REVOKE SELECT ON public.schema_migrations FROM pizzahub_runtime'
  else
    # Every current schema_migrations definition has a column; discover its
    # quoted identifier via PostgreSQL instead of assuming its exact name.
    column="$(sql "SELECT quote_ident(attname) FROM pg_attribute WHERE attrelid='public.schema_migrations'::regclass AND attnum > 0 AND NOT attisdropped ORDER BY attnum LIMIT 1")"
    [[ -n "$column" ]] || abort 'Migration history column unavailable.'
    grant="GRANT SELECT ($column) ON public.schema_migrations TO pizzahub_runtime"
    revoke="REVOKE SELECT ($column) ON public.schema_migrations FROM pizzahub_runtime"
  fi
  sql "$grant" >/dev/null || abort 'Could not prepare disposable privilege fixture.'
  if runtime_verifier "$DB_IP" > "$WORK/logs/ID-10-$scope.log" 2>&1 ||
     ! grep -Fq 'Database identity verified.' "$WORK/logs/ID-10-$scope.log" ||
     ! grep -Fq 'Database identity or privilege verification failed.' "$WORK/logs/ID-10-$scope.log"; then
    privilege_ok=false
  fi
  sql "$revoke" >/dev/null || abort 'Could not restore disposable privilege fixture.'
  runtime_verifier "$DB_IP" > "$WORK/logs/ID-10-restored-$scope.log" 2>&1 || privilege_ok=false
done
# Independently verify that an actual SELECT fails with insufficient_privilege.
if ! "${COMPOSE[@]}" run --rm --no-deps --pull never -T db-runtime-check node --input-type=commonjs -e '
const { Client } = require("pg");
(async () => {
  const c = new Client({connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5000, query_timeout: 5000});
  try { await c.connect(); try { await c.query("SELECT COUNT(*) FROM public.schema_migrations"); process.exitCode = 1; } catch (e) { if (e.code !== "42501") process.exitCode = 1; } }
  finally { await c.end(); }
})().catch(() => { process.exitCode = 1; });
' < /dev/null > "$WORK/logs/history-denial.log" 2>&1; then privilege_ok=false; fi
if [[ "$privilege_ok" == true ]]; then
  record ID-10 PASS 'table/column grants rejected; revoked access returns SQLSTATE 42501'
else
  record ID-10 FAIL 'migration history privilege assertion failed'
fi

# Verify the permanent API's effective connection, plus a real business write.
api_id="$(single_container api)" || abort 'API container unavailable.'
email="$PROJECT@example.test"
registration_seed="$(random_secret)"
registration_password="Test!${registration_seed:0:24}"
unset registration_seed
# Pass the JSON on stdin; do not print the response or password.
if docker exec "$api_id" node --input-type=commonjs -e "$ROLE_CHECK_JS" pizzahub_runtime "$DB_IP" > "$WORK/logs/ID-12.log" 2>&1 &&
   status="$(printf '{"name":"Security Regression","email":"%s","password":"%s"}' "$email" "$registration_password" | curl --fail --silent --noproxy '*' --max-time 15 -H 'Content-Type: application/json' --data-binary @- --output "$WORK/registration.json" --write-out '%{http_code}' "http://127.0.0.1:$PORT/auth/register")" &&
   [[ "$status" == 201 ]] && [[ "$(sql "SELECT count(*) FROM public.users WHERE email='$email' AND role='STAFF'")" == 1 ]]; then
  record ID-12 PASS 'permanent API environment verifies expected database; registration persisted there'
else
  record ID-12 FAIL 'permanent API identity or business write assertion failed'
fi
unset registration_password

# Add one harmless, pending migration in the disposable copy. This makes
# it possible to assert that migrator failures do not apply pending SQL.
PROBE="database/migrations/999_security_regression_probe.sql"
[[ ! -e "$PROBE" ]] || abort 'Disposable probe migration name already in use.'
[[ "$(sql "SELECT to_regclass('public.security_regression_probe') IS NULL")" == t ]] || abort 'Disposable probe table already exists.'
printf '%s\n' 'CREATE TABLE public.security_regression_probe (id integer PRIMARY KEY);' > "$PROBE"
chmod 644 "$PROBE"

set_urls() {
  # Only the test env file is changed; never print connection strings.
  local migrator="$1" runtime="$2" line
  while IFS= read -r line; do
    case "$line" in
      MIGRATOR_DATABASE_URL=*) printf 'MIGRATOR_DATABASE_URL=%s\n' "$migrator" ;;
      RUNTIME_DATABASE_URL=*) printf 'RUNTIME_DATABASE_URL=%s\n' "$runtime" ;;
      *) printf '%s\n' "$line" ;;
    esac
  done < "$WORK/baseline.env" > .env.production
}

negative_case() {
  local id="$1" stage="$2" migrator="$3" runtime="$4" code log probe_state
  set_urls "$migrator" "$runtime"
  code="$(run_deploy "$id")"
  log="$WORK/logs/$id.log"
  probe_state="$(sql "SELECT to_regclass('public.security_regression_probe') IS NOT NULL")" || probe_state=unknown
  local expected_stage forbidden_stage expected_probe
  if [[ "$stage" == migrate ]]; then
    expected_stage='Running database migrations...'
    forbidden_stage='Database migrations completed\.|Hardening migration history privileges|Starting production API'
    expected_probe=f
  else
    expected_stage='Verifying runtime database connection...'
    forbidden_stage='Runtime database connection verified\.|Starting production API'
    expected_probe=t
  fi
  if [[ "$code" != 0 && "$probe_state" == "$expected_probe" ]] &&
     grep -Fq 'Database provisioning verified.' "$log" &&
     grep -Fq "$expected_stage" "$log" &&
     grep -Fq 'Database identity or privilege verification failed.' "$log" &&
     ! grep -Eq "$forbidden_stage" "$log" && api_stopped; then
    record "$id" PASS "$stage rejected; expected SQL state and stopped API verified"
  else
    record "$id" FAIL "unexpected $stage outcome (exit $code; details suppressed)"
  fi
  cp "$WORK/baseline.env" .env.production
}

# Invalid migrator cases first, while the probe migration is still pending.
negative_case ID-02 migrate "${MIGRATOR_URL/@database:/@invalid-db:}" "$RUNTIME_URL"
negative_case ID-04 migrate "${MIGRATOR_URL%/*}/wrong-database" "$RUNTIME_URL"
negative_case ID-05 migrate "$RUNTIME_URL" "$RUNTIME_URL"
negative_case ID-07 migrate "${MIGRATOR_URL/:5432\//:5433\/}" "$RUNTIME_URL"
negative_case ID-08 migrate "$MIGRATOR_URL?application_name=invalid-test" "$RUNTIME_URL"
negative_case ID-09 migrate "${MIGRATOR_URL/$migrator_secret/$bad_secret}" "$RUNTIME_URL"
# Runtime failures occur after valid migrations, so the probe must now exist.
negative_case ID-03 runtime "$MIGRATOR_URL" "${RUNTIME_URL/@database:/@invalid-db:}"
negative_case ID-06 runtime "$MIGRATOR_URL" "$MIGRATOR_URL"

final="$(run_deploy ID-13)"
if [[ "$final" == 0 ]] && api_ready && [[ "$(sql "SELECT to_regclass('public.security_regression_probe') IS NOT NULL")" == t ]] &&
   [[ "$(sql "SELECT count(*) FROM public.users WHERE email='$email' AND role='STAFF'")" == 1 ]]; then
  record ID-13 PASS 'valid configuration restored; probe migration and business data retained'
else
  record ID-13 FAIL "recovery failed (exit $final)"
fi

# Include logs from the permanent services as well as captured deployment logs.
if "${COMPOSE[@]}" logs --no-color database api > "$WORK/logs/services.log" 2>&1 &&
   python3 "$WORK/check.py" logs 2> /dev/null; then
  record CRED-07 PASS 'no generated credential canaries found in captured logs'
else
  record CRED-07 FAIL 'log capture or credential-canary assertion failed'
fi

printf 'TOTAL pass=%d fail=%d\n' "$PASS" "$FAIL"
(( FAIL == 0 && PASS == 21 ))
