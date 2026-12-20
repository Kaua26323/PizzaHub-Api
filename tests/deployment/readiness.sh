#!/usr/bin/env bash
set -Eeuo pipefail

# Run from tests/deployment/readiness.sh. No real Docker or curl calls.
ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
WORK="$(mktemp -d /tmp/pizzahub-readiness.XXXXXXXX)"
COPY="$WORK/repo"
PASS=0
FAIL=0

cleanup() { rm -rf -- "$WORK"; }
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

die() { printf 'Harness error: %s\n' "$*" >&2; exit 2; }
record() {
  local id="$1" status="$2" detail="$3"
  printf '%s %s %s\n' "$id" "$status" "$detail"
  if [[ "$status" == PASS ]]; then
    ((PASS += 1))
  else
    ((FAIL += 1))
  fi
}

for cmd in bash flock stat grep sed cp mktemp timeout; do
  command -v "$cmd" >/dev/null || die "Missing command: $cmd"
done

mkdir -p "$COPY/scripts" "$WORK/bin"
mkdir -m 700 "$WORK/locks"
cp -R -- "$ROOT/database" "$ROOT/Dockerfile" "$ROOT/compose.prod.yaml" "$COPY/"
cp -- "$ROOT/scripts/deploy.sh" "$COPY/scripts/deploy.sh"
printf 'TEST_ONLY=1\n' > "$COPY/.env.production"

# Change only the disposable copy: use a private lock directory and fast retries.
# Fail rather than silently testing a different configuration.
for assignment in 'LOCK_DIRECTORY="/run/lock/pizzahub"' \
  'API_READINESS_RETRIES=30' 'API_READINESS_INTERVAL=2' \
  'API_READINESS_URL="http://127.0.0.1:3000/ready"'; do
  [[ "$(grep -Fxc "$assignment" "$COPY/scripts/deploy.sh")" == 1 ]] \
    || die "Expected exactly one assignment: $assignment"
done
sed -i \
  -e "s|^LOCK_DIRECTORY=\"/run/lock/pizzahub\"$|LOCK_DIRECTORY=\"$WORK/locks\"|" \
  -e 's/^API_READINESS_RETRIES=30$/API_READINESS_RETRIES=3/' \
  -e 's/^API_READINESS_INTERVAL=2$/API_READINESS_INTERVAL=0/' \
  "$COPY/scripts/deploy.sh"

# Docker mock: only known operations are accepted. Never invoke real Docker.
cat > "$WORK/bin/docker" <<'MOCK'
#!/usr/bin/env bash
set -Eeuo pipefail

event() { printf '%s\n' "$1" >> "$RDY_EVENTS"; }
invalid() { event INVALID_DOCKER; exit 98; }

case "${1:-}" in
  info) exit 0 ;;
  inspect)
    [[ "${!#}" == mock-database-id ]] || invalid
    event INSPECT_DB
    printf '172.20.0.2\n'
    exit 0 ;;
  run) event PROBE; exit 0 ;;
  exec)
    [[ $# == 5 && "$2" == mock-api-id && "$3" == node && "$4" == -e ]] || invalid
    [[ "$5" == *'http://127.0.0.1:3000/ready'* ]] || invalid
    event EXEC_API
    attempt="$(grep -Fxc EXEC_API "$RDY_EVENTS")"
    case "$RDY_SCENARIO" in
      RDY-04) exit 1 ;; # Internal HTTP check fails.
      RDY-06) exit 125 ;; # Container cannot execute the probe.
      RDY-07) if [[ "$attempt" == 1 ]]; then exit 1; fi ;;
      RDY-08) if [[ "$attempt" == 2 ]]; then exit 1; fi ;;
    esac
    exit 0 ;;
  compose) shift ;;
  *) invalid ;;
esac

while (($#)); do
  case "$1" in
    --project-name|--env-file|-f|--profile) shift 2 ;;
    *) break ;;
  esac
done

case "${1:-}" in
  version) exit 0 ;;
  config) event CONFIG ;;
  build) [[ "${2:-}" == api ]] || invalid; event BUILD ;;
  stop) [[ "${2:-}" == api ]] || invalid; event STOP_API ;;
  up)
    case "${!#}" in
      database) event UP_DB ;;
      api) event UP_API ;;
      *) invalid ;;
    esac ;;
  ps)
    [[ $# == 3 && "$2" == -q ]] || invalid
    case "$3" in
      database) event PS_DB; printf 'mock-database-id\n' ;;
      api)
        event PS_API
        case "$RDY_SCENARIO" in
          RDY-02) : ;; # No container ID.
          RDY-03) printf 'mock-api-id\nmock-api-id-2\n' ;;
          *) printf 'mock-api-id\n' ;;
        esac ;;
      *) invalid ;;
    esac ;;
  run) event RUN ;;
  *) invalid ;;
esac
MOCK

# Curl mock: simulate both HTTP status and command exit status.
cat > "$WORK/bin/curl" <<'MOCK'
#!/usr/bin/env bash
set -Eeuo pipefail

if [[ $# != 11 || "$1" != --fail || "$2" != --silent ||
      "$3" != --max-time || "$4" != 3 || "$5" != --noproxy ||
      "$6" != '*' || "$7" != --output || "$8" != /dev/null ||
      "$9" != --write-out || "${10}" != '%{http_code}' ||
      "${11}" != http://127.0.0.1:3000/ready ]]; then
  printf 'INVALID_CURL\n' >> "$RDY_EVENTS"
  exit 98
fi
printf 'CURL_HOST\n' >> "$RDY_EVENTS"
attempt="$(grep -Fxc CURL_HOST "$RDY_EVENTS")"
case "$RDY_SCENARIO" in
  RDY-05|RDY-08) printf '503'; exit 22 ;;
  RDY-07) if [[ "$attempt" == 1 ]]; then printf '503'; exit 22; fi ;;
  RDY-09) printf '200'; exit 18 ;; # Partial transfer after HTTP 200.
esac
# RDY-06 would return 200 here, but the internal failure must prevent the call.
printf '200'
MOCK
chmod +x "$WORK/bin/docker" "$WORK/bin/curl"
bash -n "$WORK/bin/docker"
bash -n "$WORK/bin/curl"
bash -n "$COPY/scripts/deploy.sh"

# Check the entire command trace: readiness ordering, retry counts and cleanup.
PREFIX=$'CONFIG\nPROBE\nBUILD\nSTOP_API\nUP_DB\nPS_DB\nINSPECT_DB\nRUN\nRUN\nRUN\nRUN\nUP_API\nPS_API'
run_case() {
  local id="$1" expected_exit="$2" diagnostic="$3" trace="$4" detail="$5"
  local events="$WORK/$id.events" output="$WORK/$id.log" code=0
  local actual expected="$PREFIX"
  : > "$events"
  timeout 20s env PATH="$WORK/bin:$PATH" \
    DEPLOY_PROJECT_NAME=readiness-test RDY_SCENARIO="$id" RDY_EVENTS="$events" \
    bash "$COPY/scripts/deploy.sh" > "$output" 2>&1 || code=$?
  if [[ -n "$trace" ]]; then expected+=$'\n'"$trace"; fi
  actual="$(cat "$events")"

  if [[ "$code" == "$expected_exit" && "$actual" == "$expected" ]] &&
     grep -Fq "$diagnostic" "$output"; then
    if [[ "$expected_exit" == 0 ]]; then
      if grep -Fq 'API readiness check passed.' "$output" &&
         ! grep -Fq 'Ensuring API is stopped...' "$output"; then
        record "$id" PASS "$detail"
        return
      fi
    elif grep -Fq 'Ensuring API is stopped...' "$output" &&
         ! grep -Eq 'API readiness check passed\.|Deployment completed successfully\.' "$output"; then
      record "$id" PASS "$detail"
      return
    fi
  fi

  record "$id" FAIL "unexpected exit ($code), diagnostic or event trace"
  printf 'Expected events:\n%s\nActual events:\n%s\n' "$expected" "$actual" >&2
  printf 'Deployment log (test fixture only):\n' >&2
  cat "$output" >&2
}

run_case RDY-01 0 'Deployment completed successfully.' \
  $'EXEC_API\nCURL_HOST' 'internal and host readiness passed'
run_case RDY-02 1 'API container was not found.' \
  'STOP_API' 'missing API container rejected; cleanup ran'
run_case RDY-03 1 'Multiple API containers were found.' \
  'STOP_API' 'ambiguous API container rejected; cleanup ran'
run_case RDY-04 1 'API did not become ready.' \
  $'EXEC_API\nEXEC_API\nEXEC_API\nSTOP_API' 'internal failure rejected after three attempts; no host probe'
run_case RDY-05 1 'API did not become ready.' \
  $'EXEC_API\nCURL_HOST\nEXEC_API\nCURL_HOST\nEXEC_API\nCURL_HOST\nSTOP_API' 'host HTTP 503 rejected despite internal success'
run_case RDY-06 1 'API did not become ready.' \
  $'EXEC_API\nEXEC_API\nEXEC_API\nSTOP_API' 'unavailable container rejected; simulated host 200 never consulted'
run_case RDY-07 0 'Deployment completed successfully.' \
  $'EXEC_API\nEXEC_API\nCURL_HOST\nEXEC_API\nCURL_HOST' 'recovered on third attempt without cleanup'
run_case RDY-08 1 'API did not become ready.' \
  $'EXEC_API\nCURL_HOST\nEXEC_API\nEXEC_API\nCURL_HOST\nSTOP_API' 'mixed failures exhausted retries; cleanup stopped API'
run_case RDY-09 1 'API did not become ready.' \
  $'EXEC_API\nCURL_HOST\nEXEC_API\nCURL_HOST\nEXEC_API\nCURL_HOST\nSTOP_API' 'HTTP 200 with curl exit 18 rejected'

printf 'TOTAL pass=%d fail=%d\n' "$PASS" "$FAIL"
(( FAIL == 0 ))
