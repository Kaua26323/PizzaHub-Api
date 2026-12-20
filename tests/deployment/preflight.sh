#!/usr/bin/env bash

set -Eeuo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
WORK="$(mktemp -d /tmp/pizzahub-preflight.XXXXXXXX)"
PASS=0
FAIL=0
BLOCKED=0

cleanup() { rm -rf -- "$WORK"; }
trap cleanup EXIT

mkdir -p "$WORK/bin"
mkdir -m 700 "$WORK/locks"

record() {
  local id="$1" status="$2" detail="$3"
  printf '%s %s %s\n' "$id" "$status" "$detail"
  case "$status" in
    PASS) ((PASS += 1)) ;;
    FAIL) ((FAIL += 1)) ;;
    BLOCKED) ((BLOCKED += 1)) ;;
  esac
}

fixture() {
  local name="$1"
  local destination="$WORK/$name"
  local secret
  secret="$(od -An -N24 -tx1 /dev/urandom | tr -d ' \n')"
  mkdir -p "$destination" "$WORK/bin"
  cp -R "$ROOT/scripts" "$ROOT/database" "$ROOT/Dockerfile" "$ROOT/compose.prod.yaml" "$destination/" || return 1

  # Isolate locking in the disposable fixture, never in the real checkout.
  local deploy_file="$destination/scripts/deploy.sh"
  if [[ "$(grep -c '^LOCK_DIRECTORY=' "$deploy_file")" != 1 ]] ||
     ! grep -Fxq 'LOCK_DIRECTORY="/run/lock/pizzahub"' "$deploy_file"; then
    printf '%s\n' 'Unexpected deployment lock configuration in fixture.' >&2
    return 1
  fi

  sed -i "s|^LOCK_DIRECTORY=\"/run/lock/pizzahub\"$|LOCK_DIRECTORY=\"$WORK/locks\"|" "$deploy_file" || return 1
  grep -Fxq "LOCK_DIRECTORY=\"$WORK/locks\"" "$deploy_file" || return 1

  cat > "$destination/.env.production" <<ENV
DB_NAME=pizzahub-api
DB_USER=pizzahub_admin
DB_PASSWORD=$secret
DB_MIGRATOR_PASSWORD=$secret
DB_RUNTIME_PASSWORD=$secret
MIGRATOR_DATABASE_URL=postgres://pizzahub_migrator:$secret@database:5432/pizzahub-api
RUNTIME_DATABASE_URL=postgres://pizzahub_runtime:$secret@database:5432/pizzahub-api
WEB_ORIGIN=http://localhost:3000
JWT_ISSUER=preflight-test
JWT_AUDIENCE=preflight-test
JWT_ACCESS_SECRET=$secret
ENV
  printf '%s\n' "$destination"
}

cat > "$WORK/bin/docker" <<'MOCK'
#!/usr/bin/env bash
case "$1 $2" in
  'info '*|'compose version') exit 0 ;;
esac
case " $* " in
  *' config --quiet '*)
    if grep -q 'INVALID_COMPOSE_FIXTURE' compose.prod.yaml; then
      echo 'invalid Compose fixture' >&2
      exit 1
    fi
    exit 0 ;;
  *' build api '*) echo BUILD >> "$PREFLIGHT_EVENT_LOG"; exit 77 ;;
  *' stop api '*) echo STOP >> "$PREFLIGHT_EVENT_LOG"; exit 0 ;;
  *' up '*) echo UP >> "$PREFLIGHT_EVENT_LOG"; exit 0 ;;
  *' down '*) echo DOWN >> "$PREFLIGHT_EVENT_LOG"; exit 0 ;;
esac
if [[ "$1" == run ]]; then
  echo PROBE >> "$PREFLIGHT_EVENT_LOG"
fi
exit 0
MOCK
chmod +x "$WORK/bin/docker"

mkdir -p "$WORK/probe-bin"
cat > "$WORK/probe-bin/docker" <<'PROBE'
#!/usr/bin/env bash
case "$1" in
  run)
    echo PROBE >> "$PREFLIGHT_EVENT_LOG"
    printf '%s\n' "$@" > "${PREFLIGHT_EVENT_LOG%/events}/probe-args"
    exec "$PREFLIGHT_REAL_DOCKER" "$@" ;;
  info)
    exec "$PREFLIGHT_REAL_DOCKER" "$@" ;;
  compose)
    case " $* " in
      *' build api '*) echo BUILD >> "$PREFLIGHT_EVENT_LOG"; exit 77 ;;
    esac
    exec "$PREFLIGHT_REAL_DOCKER" "$@" ;;
esac
exit 2
PROBE
chmod +x "$WORK/probe-bin/docker"

run_case() {
  local id="$1" expected="$2" diagnostic="$3" mutation="${4:-:}"
  local directory output events code=0
  directory="$(fixture "$id")"
  (cd "$directory" && eval "$mutation")
  events="$directory/events"
  output="$directory/output"
  (cd "$directory" && PATH="$WORK/bin:$PATH" PREFLIGHT_EVENT_LOG="$events" DEPLOY_PROJECT_NAME="preflight-${id,,}-$$" bash scripts/deploy.sh > "$output" 2>&1) || code=$?

  if ! grep -Fq "$diagnostic" "$output"; then
    record "$id" FAIL "expected diagnostic absent (exit $code)"
    return
  fi
  if [[ "$expected" == success ]]; then
    if [[ "$code" == 77 ]] && grep -q '^BUILD$' "$events" && ! grep -Eq '^(STOP|UP|DOWN)$' "$events"; then
      record "$id" PASS 'preflight reached build sentinel; no maintenance command'
    else
      record "$id" FAIL "unexpected success path (exit $code)"
    fi
  elif [[ "$code" != 0 ]] && { [[ ! -f "$events" ]] || ! grep -Eq '^(BUILD|STOP|UP|DOWN)$' "$events"; }; then
    record "$id" PASS "rejected before build/maintenance (exit $code)"
  else
    record "$id" FAIL "build or maintenance reached (exit $code)"
  fi
}

run_unit() {
  run_case PF-01 success 'Building production API image'
  run_case PF-02 failure 'Required directory is missing or inaccessible: database/init' 'mv database/init database/init.hidden'
  run_case PF-03 failure '001_create_roles.sh' 'rm database/init/001_create_roles.sh'
  run_case PF-04 failure '002_configure_privileges.sql' 'rm database/init/002_configure_privileges.sql'
  run_case PF-05 failure '003_mark_initialization_complete.sh' 'rm database/init/003_mark_initialization_complete.sh'
  run_case PF-06 failure 'missing, unreadable or empty: database/init/001_create_roles.sh' ': > database/init/001_create_roles.sh'
  run_case PF-07 failure 'missing, unreadable or empty: database/init/002_configure_privileges.sql' ': > database/init/002_configure_privileges.sql'
  run_case PF-08 failure 'not executable: database/init/001_create_roles.sh' 'chmod a-x database/init/001_create_roles.sh'
  run_case PF-09 failure 'Invalid shell script syntax: database/init/001_create_roles.sh' "printf '%s\\n' 'if then' > database/init/001_create_roles.sh"
  run_case PF-12 failure 'Required directory is missing or inaccessible: database/migrations' 'mv database/migrations database/migrations.hidden'
  run_case PF-13 failure '001_create_users.sql' 'rm database/migrations/001_create_users.sql'
  run_case PF-14 failure 'missing, unreadable or empty: database/migrations/001_create_users.sql' ': > database/migrations/001_create_users.sql'
  run_case PF-14W failure 'empty or contains only whitespace: database/migrations/001_create_users.sql' 'printf "   \n" > database/migrations/001_create_users.sql'
  run_case PF-15 failure 'Invalid migration filename: 008_bad!.sql' 'printf "%s\n" "SELECT 1;" > database/migrations/008_bad!.sql'
  run_case PF-16 success 'Building production API image' 'printf "%s\n" "SELECT 1;" > database/migrations/008_extra.sql'
  run_case PF-17 failure 'database/security/verify-provisioning.sql' 'rm database/security/verify-provisioning.sql'
  run_case PF-18 failure 'database/security/post-migrations.sql' 'rm database/security/post-migrations.sql'
  run_case PF-19 failure 'Dockerfile' 'rm Dockerfile'
  run_case PF-20 failure '.env.production' 'rm .env.production'
  run_case PF-21 failure '.env.production' ': > .env.production'
  run_case PF-22 failure 'invalid Compose fixture' "printf '%s\\n' 'INVALID_COMPOSE_FIXTURE' >> compose.prod.yaml"

  local recovery
  recovery="$(fixture PF-25)"
  mv "$recovery/database/init/003_mark_initialization_complete.sh" "$recovery/missing.sh"
  local first_code=0 second_code=0
  (cd "$recovery" && PATH="$WORK/bin:$PATH" PREFLIGHT_EVENT_LOG="$recovery/events" DEPLOY_PROJECT_NAME="preflight-recovery-$$" bash scripts/deploy.sh > "$recovery/first" 2>&1) || first_code=$?
  mv "$recovery/missing.sh" "$recovery/database/init/003_mark_initialization_complete.sh"
  (cd "$recovery" && PATH="$WORK/bin:$PATH" PREFLIGHT_EVENT_LOG="$recovery/events" DEPLOY_PROJECT_NAME="preflight-recovery-$$" bash scripts/deploy.sh > "$recovery/second" 2>&1) || second_code=$?
  if [[ "$first_code" != 0 && "$second_code" == 77 ]] && grep -Fq '003_mark_initialization_complete.sh' "$recovery/first" && grep -Fq 'Building production API image' "$recovery/second"; then
    record PF-25 PASS 'corrected fixture advanced to build sentinel'
  else
    record PF-25 FAIL "unexpected recovery exits ($first_code, $second_code)"
  fi
}

run_probe_case() {
  local id="$1" expected="$2" mutation="${3:-:}"
  local directory output events code=0
  directory="$(fixture "$id")"
  (cd "$directory" && eval "$mutation")
  output="$directory/output"
  events="$directory/events"
  (cd "$directory" && PATH="$WORK/probe-bin:$PATH" PREFLIGHT_REAL_DOCKER="$(command -v docker)" PREFLIGHT_EVENT_LOG="$events" DEPLOY_PROJECT_NAME="preflight-probe-${id,,}-$$" bash scripts/deploy.sh > "$output" 2>&1) || code=$?
  if [[ "$expected" == success ]]; then
    if [[ "$code" == 77 ]] && grep -Fq 'PostgreSQL initialization directory access verified.' "$output" && grep -q '^BUILD$' "$events" && grep -Fxq -- '--rm' "$directory/probe-args" && grep -Fxq -- '--network' "$directory/probe-args" && grep -Fxq -- 'none' "$directory/probe-args" && grep -Fxq -- '--user' "$directory/probe-args" && grep -Fxq -- 'postgres' "$directory/probe-args" && grep -Fxq -- '--entrypoint' "$directory/probe-args" && grep -Fxq -- 'sh' "$directory/probe-args" && grep -Fxq -- 'postgres:17-alpine' "$directory/probe-args" && grep -Fq 'target=/docker-entrypoint-initdb.d,readonly' "$directory/probe-args" && ! grep -Eq '^(--env|-e|--volume|-v)$|DB_PASSWORD|DATABASE_URL|JWT_' "$directory/probe-args"; then
      record "$id" PASS 'real PostgreSQL user probe succeeded before build sentinel'
    else
      record "$id" FAIL "real probe did not succeed (exit $code)"
      grep -Ei 'error|failed|PostgreSQL|permission|denied|invalid' "$output" | sed -E 's/[0-9a-f]{48}/[REDACTED]/g' || true
    fi
  elif [[ "$code" != 0 ]] && grep -Fq 'PostgreSQL initialization directory access verification failed.' "$output" && ! grep -Eq '^(BUILD|STOP|UP|DOWN)$' "$events"; then
    record "$id" PASS 'real PostgreSQL user probe denied access before build'
  else
    record "$id" FAIL "real probe did not reject access (exit $code)"
    grep -Ei 'error|failed|PostgreSQL|permission|denied|invalid' "$output" | sed -E 's/[0-9a-f]{48}/[REDACTED]/g' || true
  fi
}

run_docker() {
  if ! docker info >/dev/null 2>&1; then
    record DOCKER-ACCESS BLOCKED 'Docker daemon unavailable'
  else
    run_probe_case DOCKER-ACCESS success
    run_probe_case PF-10 failure 'chmod 700 database/init'
    run_probe_case PF-11 failure 'chmod 600 database/init/002_configure_privileges.sql'
    local directory output events code=0
    directory="$(fixture PF-22-REAL)"
    printf '\n  invalid: [\n' >> "$directory/compose.prod.yaml"
    output="$directory/output"
    events="$directory/events"
    (cd "$directory" && PATH="$WORK/probe-bin:$PATH" PREFLIGHT_REAL_DOCKER="$(command -v docker)" PREFLIGHT_EVENT_LOG="$events" DEPLOY_PROJECT_NAME="preflight-probe-pf22-$$" bash scripts/deploy.sh > "$output" 2>&1) || code=$?
    if [[ "$code" != 0 ]] && grep -Fq 'Validating Docker Compose configuration...' "$output" && { [[ ! -f "$events" ]] || ! grep -Eq '^(PROBE|BUILD|STOP|UP|DOWN)$' "$events"; }; then
      record PF-22-REAL PASS 'real Compose parser rejected malformed fixture before probe/build'
    else
      record PF-22-REAL FAIL "real Compose parser did not reject fixture (exit $code)"
    fi
  fi
}

case "${1:---unit}" in
  --unit) run_unit ;;
  --docker) run_docker ;;
  *) echo 'Usage: preflight.sh --unit|--docker' >&2; exit 2 ;;
esac

printf 'TOTAL pass=%d fail=%d blocked=%d\n' "$PASS" "$FAIL" "$BLOCKED"
(( FAIL == 0 ))
