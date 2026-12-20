#!/usr/bin/env bash

set -Eeuo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
WORK="$(mktemp -d /tmp/pizzahub-full-deployment.XXXXXXXX)"
COPY="$WORK/repo"
PROJECT="preflight-regression-$(od -An -N5 -tx1 /dev/urandom | tr -d ' \n')"
PORT="$(node -e "const s=require('node:net').createServer();s.listen(0,'127.0.0.1',()=>{console.log(s.address().port);s.close()})")"
PASS=0
FAIL=0

cleanup() {
  if [[ -f "$COPY/compose.prod.yaml" && -f "$COPY/.env.production" ]]; then
    (cd "$COPY" && docker compose --project-name "$PROJECT" --env-file .env.production -f compose.prod.yaml down --volumes --remove-orphans >/dev/null 2>&1) || true
  fi
  docker image rm "$PROJECT-api:local" >/dev/null 2>&1 || true
  rm -rf -- "$WORK"
}
trap cleanup EXIT

record() {
  local id="$1" status="$2" reason="$3"
  printf '%s %s %s\n' "$id" "$status" "$reason"
  case "$status" in
    PASS) ((PASS += 1)) ;;
    FAIL) ((FAIL += 1)) ;;
  esac
}

mkdir -p "$COPY"
mkdir -m 700 "$WORK/locks"
(cd "$ROOT" && tar --exclude=.git --exclude=node_modules --exclude=dist --exclude='.env*' -cf - .) | (cd "$COPY" && tar -xf -)

# Fail before deployment if the expected port or readiness URL changed.
if ! grep -Fq '127.0.0.1:3000:3000' "$COPY/compose.prod.yaml" ||
   ! grep -Fxq 'API_READINESS_URL="http://127.0.0.1:3000/ready"' "$COPY/scripts/deploy.sh"; then
  record COMPOSE-CONFIG FAIL 'expected host port or readiness URL not found in fixture'
  exit 1
fi

# Isolate locking in the disposable copy, never in the real checkout.
if [[ "$(grep -c '^LOCK_DIRECTORY=' "$COPY/scripts/deploy.sh")" != 1 ]] ||
   ! grep -Fxq 'LOCK_DIRECTORY="/run/lock/pizzahub"' "$COPY/scripts/deploy.sh"; then
  record COMPOSE-CONFIG FAIL 'unexpected deployment lock configuration in fixture'
  exit 1
fi

sed -i "s|^LOCK_DIRECTORY=\"/run/lock/pizzahub\"$|LOCK_DIRECTORY=\"$WORK/locks\"|" "$COPY/scripts/deploy.sh"
if ! grep -Fxq "LOCK_DIRECTORY=\"$WORK/locks\"" "$COPY/scripts/deploy.sh"; then
  record COMPOSE-CONFIG FAIL 'could not isolate deployment lock in fixture'
  exit 1
fi

sed -i "s|127.0.0.1:3000:3000|127.0.0.1:$PORT:3000|" "$COPY/compose.prod.yaml"
sed -i "s|API_READINESS_URL=\"http://127.0.0.1:3000/ready\"|API_READINESS_URL=\"http://127.0.0.1:$PORT/ready\"|" "$COPY/scripts/deploy.sh"

admin_secret="$(od -An -N24 -tx1 /dev/urandom | tr -d ' \n')"
migrator_secret="$(od -An -N24 -tx1 /dev/urandom | tr -d ' \n')"
runtime_secret="$(od -An -N24 -tx1 /dev/urandom | tr -d ' \n')"
jwt_secret="$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')"
cat > "$COPY/.env.production" <<ENV
DB_NAME=pizzahub-api
DB_USER=pizzahub_admin
DB_PASSWORD=$admin_secret
DB_MIGRATOR_PASSWORD=$migrator_secret
DB_RUNTIME_PASSWORD=$runtime_secret
MIGRATOR_DATABASE_URL=postgres://pizzahub_migrator:$migrator_secret@database:5432/pizzahub-api
RUNTIME_DATABASE_URL=postgres://pizzahub_runtime:$runtime_secret@database:5432/pizzahub-api
WEB_ORIGIN=http://127.0.0.1:$PORT
JWT_ISSUER=preflight-regression
JWT_AUDIENCE=preflight-regression
JWT_ACCESS_SECRET=$jwt_secret
ENV
unset admin_secret migrator_secret runtime_secret jwt_secret

cd "$COPY"
if docker compose --project-name "$PROJECT" --env-file .env.production -f compose.prod.yaml --profile tools config --quiet > "$WORK/config.log" 2>&1; then
  record COMPOSE-CONFIG PASS 'disposable Compose configuration accepted'
else
  record COMPOSE-CONFIG FAIL 'disposable Compose configuration rejected'
fi

run_deploy() {
  local label="$1" code=0
  DEPLOY_PROJECT_NAME="$PROJECT" bash scripts/deploy.sh > "$WORK/$label.log" 2>&1 || code=$?
  printf '%s\n' "$code"
}

health() {
  curl \
    --fail \
    --silent \
    --noproxy '*' \
    --max-time 5 \
    --output /dev/null \
    --write-out '%{http_code}' \
    "http://127.0.0.1:$PORT/health"
}

readiness() {
  curl \
    --fail \
    --silent \
    --noproxy '*' \
    --max-time 5 \
    --output /dev/null \
    --write-out '%{http_code}' \
    "http://127.0.0.1:$PORT/ready"
}

api_available() {
  local health_status
  local readiness_status

  health_status="$(health)" || return 1
  readiness_status="$(readiness)" || return 1

  [[ "$health_status" == 200 && "$readiness_status" == 200 ]]
}

http_status() {
  local endpoint="$1"

  curl \
    --silent \
    --noproxy '*' \
    --max-time 15 \
    --output /dev/null \
    --write-out '%{http_code}' \
    "http://127.0.0.1:$PORT/$endpoint"
}

api_container_state() {
  local id

  id="$(container_id)" || return 1

  [[ -n "$id" && "$id" != *$'\n'* ]] || return 1

  docker inspect \
    --format '{{.Id}} {{.State.Running}} {{.State.StartedAt}} {{.RestartCount}}' \
    "$id"
}

sql() { docker compose --project-name "$PROJECT" --env-file .env.production -f compose.prod.yaml exec -T database psql -U pizzahub_admin -d pizzahub-api -Atqc "$1"; }
container_id() { docker compose --project-name "$PROJECT" --env-file .env.production -f compose.prod.yaml ps -q api; }
database_id() { docker compose --project-name "$PROJECT" --env-file .env.production -f compose.prod.yaml ps -q database; }

test_database_outage() {
  local initial_state
  local current_state
  local status
  local attempt
  local recovered=false

  local -a compose=(
    docker compose
    --project-name "$PROJECT"
    --env-file .env.production
    -f compose.prod.yaml
  )

  # Confirm that we are operating on a disposable test project.
  if [[ "$PROJECT" != preflight-regression-* || "$PWD" != "$COPY" ]]; then
    record RDY-INT-01 FAIL 'invalid disposable test environment'
    return
  fi

  # Verify initial availability and establish a database connection.
  if ! api_available; then
    record RDY-INT-01 FAIL 'API unavailable before database outage'
    return
  fi

  if ! initial_state="$(api_container_state)"; then
    record RDY-INT-01 FAIL 'could not resolve API container state'
    return
  fi

  # Stop only the disposable PostgreSQL service.
  if ! "${compose[@]}" stop database; then
    record RDY-INT-01 FAIL 'could not stop disposable database'
    return
  fi

  # RDY-INT-01: API must remain running.
  if current_state="$(api_container_state)" &&
     [[ "$current_state" == "$initial_state" ]]; then

    record RDY-INT-01 PASS \
      'API remained running after database shutdown'
  else
    record RDY-INT-01 FAIL \
      'API stopped or restarted after database shutdown'
  fi

  # RDY-INT-02: Liveness must remain available.
  if status="$(http_status health)" && [[ "$status" == 200 ]]; then
    record RDY-INT-02 PASS \
      'health returned HTTP 200 while database was unavailable'
  else
    record RDY-INT-02 FAIL \
      'health did not return HTTP 200'
  fi

  # RDY-INT-03: Readiness must report unavailability.
  if status="$(http_status ready)" && [[ "$status" == 503 ]]; then
    record RDY-INT-03 PASS \
      'readiness returned HTTP 503 within timeout'
  else
    record RDY-INT-03 FAIL \
      'readiness did not return HTTP 503 within timeout'
  fi

  # Restore PostgreSQL without restarting the API.
  if ! "${compose[@]}" start \
    --wait \
    --wait-timeout 120 \
    database; then

    record RDY-INT-04 FAIL 'database failed to recover'
    return
  fi

  # Allow the pool to establish a new connection.
  for ((attempt = 1; attempt <= 10; attempt++)); do
    if api_available; then
      recovered=true
      break
    fi

    sleep 2
  done

  # RDY-INT-04: Recover without restarting the API.
  if [[ "$recovered" == true ]] &&
     current_state="$(api_container_state)" &&
     [[ "$current_state" == "$initial_state" ]]; then

    record RDY-INT-04 PASS \
      'readiness recovered without restarting the API'
  else
    record RDY-INT-04 FAIL \
      'API failed to recover or was restarted'
  fi
}

first="$(run_deploy first)"
if [[ "$first" == 0 ]] && api_available; then
  record DEPLOY-INITIAL PASS 'deployment exited zero; health and readiness returned HTTP 200'
else
  record DEPLOY-INITIAL FAIL "deployment exit $first or API unavailable"
fi

for stage in 'PostgreSQL is healthy.' 'Database provisioning verified.' 'Database migrations completed.' 'Migration history privileges verified.' 'Runtime database connection verified.' 'API readiness check passed.'; do
  if grep -Fq "$stage" "$WORK/first.log"; then record "STAGE-${stage%% *}" PASS "$stage"; else record "STAGE-${stage%% *}" FAIL "$stage absent"; fi
done

if [[ "$first" == 0 ]]; then
  initial_count="$(sql 'SELECT count(*) FROM public.schema_migrations')"
  sql 'CREATE TABLE public.preflight_persistence (id integer PRIMARY KEY); INSERT INTO public.preflight_persistence VALUES (1)' > /dev/null
  second="$(run_deploy second)"
  if [[ "$second" == 0 ]] && api_available; then
    record PF-23 PASS 'repeated deployment: health and readiness returned HTTP 200'
  else
    record PF-23 FAIL "repeat exit $second or API unavailable"
  fi
  if [[ "$(sql 'SELECT count(*) FROM public.preflight_persistence')" == 1 && "$(sql 'SELECT count(*) FROM public.schema_migrations')" == "$initial_count" ]] && grep -Fq 'No pending migrations.' "$WORK/second.log"; then
    record PERSISTENCE PASS 'data retained; migrations not reapplied'
  else
    record PERSISTENCE FAIL 'data or migration history changed'
  fi

  api_before="$(container_id)"
  database_before="$(database_id)"
  mv database/init/003_mark_initialization_complete.sh "$WORK/missing-init.sh"
  failed="$(run_deploy preflight-failure)"
  if [[ "$failed" != 0 ]] && grep -Fq '003_mark_initialization_complete.sh' "$WORK/preflight-failure.log" && ! grep -Eq 'Building production API image|Stopping API|Starting PostgreSQL' "$WORK/preflight-failure.log" && api_available && [[ "$(container_id)" == "$api_before" && "$(database_id)" == "$database_before" && "$(sql 'SELECT count(*) FROM public.preflight_persistence')" == 1 ]]; then
    record PF-24 PASS 'API and database IDs, health, readiness, and data unchanged after failed preflight'
  else
    record PF-24 FAIL "API/preflight state unexpected (exit $failed)"
  fi
  mv "$WORK/missing-init.sh" database/init/003_mark_initialization_complete.sh
  third="$(run_deploy recovery)"
  if [[ "$third" == 0 ]] && api_available &&
     [[ "$(sql 'SELECT count(*) FROM public.preflight_persistence')" == 1 ]]; then
    record PF-25-REAL PASS 'corrected fixture deployed; health, readiness, and data verified'
    test_database_outage
  else
    record PF-25-REAL FAIL \
      "recovery exit $third or API unavailable/data missing"
  fi
fi

printf 'TOTAL pass=%d fail=%d\n' "$PASS" "$FAIL"
(( FAIL == 0 ))
