#!/usr/bin/env bash
set -Eeuo pipefail

# Run from tests/deployment/locking.sh. No real Docker commands are executed.
ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
WORK="$(mktemp -d /tmp/pizzahub-locking.XXXXXXXX)"
LOCKS="$WORK/locks"
PASS=0
FAIL=0
HOLDER_PID=""
HOLDER_GATE=""
RESULT=0
HOLDER_RESULT=0

cleanup() {
  if [[ -n "$HOLDER_PID" ]]; then
    touch "$HOLDER_GATE.release"
    kill -TERM "$HOLDER_PID" 2>/dev/null || true
    wait "$HOLDER_PID" 2>/dev/null || true
  fi
  rm -rf -- "$WORK"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

record() {
  local id="$1" status="$2" detail="$3"
  printf '%s %s %s\n' "$id" "$status" "$detail"
  if [[ "$status" == PASS ]]; then
    ((PASS += 1))
  else
    ((FAIL += 1))
  fi
}

die() { printf 'Harness error: %s\n' "$*" >&2; exit 2; }

for cmd in bash flock stat grep sed cp mktemp timeout; do
  command -v "$cmd" >/dev/null || die "Missing command: $cmd"
done

mkdir -m 700 "$LOCKS"
mkdir -p "$WORK/bin"

# Fail closed: only known Docker commands are simulated; never delegate to Docker.
cat > "$WORK/bin/docker" <<'MOCK'
#!/usr/bin/env bash
set -Eeuo pipefail
case "$1" in
  info) exit 0 ;;
  inspect) printf '172.20.0.2\n'; exit 0 ;;
  run) echo PROBE >> "$LOCK_TEST_EVENTS"; exit 0 ;;

  exec)
    [[ "$2" == mock-api-id &&
       "$3" == node &&
       "$4" == -e ]] || exit 98
    echo EXEC >> "$LOCK_TEST_EVENTS"
    exit 0
    ;;

  compose) shift ;;
  *) exit 98;;
esac
while (($#)); do
  case "$1" in
    --project-name|--env-file|-f|--profile) shift 2 ;;
    *) break ;;
  esac
done
case "${1:-}" in
  version) exit 0 ;;
  config) echo CONFIG >> "$LOCK_TEST_EVENTS" ;;
  build)
    echo BUILD >> "$LOCK_TEST_EVENTS"
    if [[ -n "${LOCK_TEST_GATE:-}" ]]; then
      touch "$LOCK_TEST_GATE.ready"
      deadline=$((SECONDS + 15))
      until [[ -e "$LOCK_TEST_GATE.release" ]]; do
        (( SECONDS < deadline )) || exit 99
        sleep 0.02
      done
    fi
    exit "${LOCK_TEST_BUILD_EXIT:-77}"
    ;;
  stop) echo STOP >> "$LOCK_TEST_EVENTS" ;;
  up) echo UP >> "$LOCK_TEST_EVENTS" ;;
  ps)
    echo PS >> "$LOCK_TEST_EVENTS"
    case "${3:-}" in
      database)
        printf 'mock-database-id\n'
        ;;
      api)
        printf 'mock-api-id\n'
        ;;
      *)
        exit 98
        ;;
    esac
    ;;
  run) echo RUN >> "$LOCK_TEST_EVENTS" ;;
  *) exit 98 ;;
esac
MOCK
cat > "$WORK/bin/curl" <<'MOCK'
#!/usr/bin/env bash
printf '200'
MOCK
chmod +x "$WORK/bin/docker" "$WORK/bin/curl"

# Copy real source inputs but never copy the real .env.production.
# Only the lock directory is redirected, in disposable copies, to avoid /run/lock.
fixture() {
  local name="$1"
  local lock_dir="$2"
  local dest="$WORK/$name"

  mkdir -p "$dest/scripts"
  cp -R -- "$ROOT/database" "$ROOT/Dockerfile" "$ROOT/compose.prod.yaml" "$dest/"
  cp -- "$ROOT/scripts/deploy.sh" "$dest/scripts/deploy.sh"
  [[ "$(grep -Fxc 'LOCK_DIRECTORY="/run/lock/pizzahub"' "$dest/scripts/deploy.sh")" == 1 ]] \
    || die 'Expected exactly one production LOCK_DIRECTORY assignment'
  sed -i "s|^LOCK_DIRECTORY=\"/run/lock/pizzahub\"$|LOCK_DIRECTORY=\"$lock_dir\"|" "$dest/scripts/deploy.sh"
  printf 'TEST_ONLY=1\n' > "$dest/.env.production"
  printf '%s\n' "$dest"
}

# Synchronous execution with separate logs for each invocation.
run_deploy() {
  local checkout="$1" project="$2" label="$3" build_exit="${4:-77}"
  RESULT=0
  : > "$WORK/$label.events"
  timeout 20s env PATH="$WORK/bin:$PATH" \
    DEPLOY_PROJECT_NAME="$project" \
    LOCK_TEST_EVENTS="$WORK/$label.events" LOCK_TEST_GATE= \
    LOCK_TEST_BUILD_EXIT="$build_exit" \
    bash "$checkout/scripts/deploy.sh" > "$WORK/$label.log" 2>&1 || RESULT=$?
}

# Hold the first real deploy.sh at the mocked build. The ready marker proves
# that it has acquired the lock before the competing process is launched.
start_holder() {
  local checkout="$1" project="$2" label="$3" build_exit="${4:-77}"
  HOLDER_GATE="$WORK/$label.gate"
  : > "$WORK/$label.events"
  env PATH="$WORK/bin:$PATH" DEPLOY_PROJECT_NAME="$project" \
    LOCK_TEST_EVENTS="$WORK/$label.events" LOCK_TEST_GATE="$HOLDER_GATE" \
    LOCK_TEST_BUILD_EXIT="$build_exit" \
    bash "$checkout/scripts/deploy.sh" > "$WORK/$label.log" 2>&1 &
  HOLDER_PID=$!
  local deadline=$((SECONDS + 8))
  until [[ -e "$HOLDER_GATE.ready" ]]; do
    kill -0 "$HOLDER_PID" 2>/dev/null || die "Holder exited early: $label"
    (( SECONDS < deadline )) || die "Holder did not reach build: $label"
    sleep 0.02
  done
}

finish_holder() {
  touch "$HOLDER_GATE.release"
  HOLDER_RESULT=0
  wait "$HOLDER_PID" || HOLDER_RESULT=$?
  HOLDER_PID=""
  HOLDER_GATE=""
}

reached_build() {
  [[ "$RESULT" == 77 ]] &&
    grep -Fq 'Deployment lock acquired:' "$WORK/$1.log" &&
    grep -Fxq BUILD "$WORK/$1.events" &&
    ! grep -Eq '^(STOP|UP|RUN)$' "$WORK/$1.events"
}

rejected_before_build() {
  local label="$1" diagnostic="$2"
  [[ "$RESULT" == 1 ]] &&
    grep -Fq "$diagnostic" "$WORK/$label.log" &&
    ! grep -Eq '^(CONFIG|PROBE|BUILD|STOP|UP|RUN)$' "$WORK/$label.events"
}

A="$(fixture checkout-a "$LOCKS")"
B="$(fixture checkout-b "$LOCKS")"
PROJECT=locking-test
CONFLICT="Another deployment is already running for project: $PROJECT"

start_holder "$A" "$PROJECT" holder
if grep -Fq "Deployment lock acquired: $PROJECT" "$WORK/holder.log" &&
   grep -Fxq BUILD "$WORK/holder.events"; then
  record LOCK-01 PASS 'first deployment acquired the real lock'
else
  record LOCK-01 FAIL 'holder did not acquire the expected lock'
fi

run_deploy "$A" "$PROJECT" same-checkout
if rejected_before_build same-checkout "$CONFLICT"; then
  record LOCK-02 PASS 'same checkout and project rejected'
else
  record LOCK-02 FAIL 'same-checkout contention not rejected correctly'
fi

run_deploy "$B" "$PROJECT" other-checkout
if rejected_before_build other-checkout "$CONFLICT"; then
  record LOCK-03 PASS 'different checkout, same project rejected'
  record LOCK-11 PASS 'contention reached no config, probe, build or maintenance'
else
  record LOCK-03 FAIL 'cross-checkout contention not rejected correctly'
  record LOCK-11 FAIL 'contention exit, diagnostic or command ordering incorrect'
fi

run_deploy "$B" locking-other-project independent
if reached_build independent; then
  record LOCK-04 PASS 'different project acquired an independent lock'
else
  record LOCK-04 FAIL 'independent project did not reach build'
fi

finish_holder
if [[ "$HOLDER_RESULT" == 77 ]]; then
  run_deploy "$B" "$PROJECT" after-error
  if reached_build after-error; then
    record LOCK-06 PASS 'lock released after build failure'
  else
    record LOCK-06 FAIL 'lock unavailable after failed deployment'
  fi
else
  record LOCK-06 FAIL "unexpected holder exit: $HOLDER_RESULT"
fi

# Complete a successful deployment with simulated Docker and curl.
run_deploy "$A" "$PROJECT" success 0
if [[ "$RESULT" == 0 ]] && grep -Fq 'Deployment completed successfully.' "$WORK/success.log"; then
  run_deploy "$B" "$PROJECT" after-success
  if reached_build after-success; then
    record LOCK-05 PASS 'lock released after successful mocked deployment'
  else
    record LOCK-05 FAIL 'lock unavailable after success'
  fi
else
  record LOCK-05 FAIL 'mocked deployment did not complete successfully'
fi

MISSING="$(fixture missing-dir "$WORK/missing-locks")"
run_deploy "$MISSING" "$PROJECT" missing-dir
if rejected_before_build missing-dir 'Deployment lock directory is missing or inaccessible:'; then
  record LOCK-07 PASS 'missing lock directory rejected'
else
  record LOCK-07 FAIL 'missing directory not rejected correctly'
fi

mkdir -m 755 "$WORK/wide-locks"
WIDE="$(fixture wide-dir "$WORK/wide-locks")"
run_deploy "$WIDE" "$PROJECT" wide-dir
if rejected_before_build wide-dir 'Deployment lock directory must have permissions 700:'; then
  record LOCK-08 PASS 'directory with mode 755 rejected'
else
  record LOCK-08 FAIL 'incorrect permissions not rejected correctly'
fi

invalid_ok=true
for project in 'PizzaHub' '../outside' '-invalid' 'pizza/test' 'pizza test'; do
  run_deploy "$A" "$project" invalid-name
  rejected_before_build invalid-name 'Invalid Docker Compose project name.' || invalid_ok=false
done
if [[ "$invalid_ok" == true ]]; then
  record LOCK-09 PASS 'five invalid project names rejected'
else
  record LOCK-09 FAIL 'at least one invalid project name was accepted'
fi

printf 'unchanged\n' > "$WORK/link-target"
ln -s "$WORK/link-target" "$LOCKS/locking-link.lock"
run_deploy "$A" locking-link symlink
if rejected_before_build symlink 'Invalid deployment lock file:' &&
   [[ "$(cat "$WORK/link-target")" == unchanged ]]; then
  record LOCK-10 PASS 'symbolic lock file rejected; target unchanged'
else
  record LOCK-10 FAIL 'symbolic lock file not rejected correctly'
fi

# SIGTERM to the shell: Bash may defer the trap until its foreground child
# finishes. Release the mock gate and wait before checking lock availability.
start_holder "$A" "$PROJECT" signal-holder
kill -TERM "$HOLDER_PID"
finish_holder
if [[ "$HOLDER_RESULT" == 143 ]]; then
  run_deploy "$B" "$PROJECT" after-term
  if reached_build after-term; then
    record LOCK-12 PASS 'SIGTERM exit 143; lock reusable after child finished'
  else
    record LOCK-12 FAIL 'lock unavailable after SIGTERM'
  fi
else
  record LOCK-12 FAIL "unexpected signal exit: $HOLDER_RESULT"
fi

# A lock file is not a lock by itself. Preserve its inode and contents.
printf 'existing\n' > "$LOCKS/locking-existing.lock"
inode_before="$(stat -c '%i' "$LOCKS/locking-existing.lock")"
run_deploy "$A" locking-existing existing-file
if reached_build existing-file &&
   [[ "$(stat -c '%i' "$LOCKS/locking-existing.lock")" == "$inode_before" ]] &&
   [[ "$(cat "$LOCKS/locking-existing.lock")" == existing ]]; then
  record LOCK-13 PASS 'existing unlocked file reused without deletion or truncation'
else
  record LOCK-13 FAIL 'existing lock file not safely reused'
fi

mkdir "$LOCKS/locking-directory.lock"
run_deploy "$A" locking-directory nonregular
if rejected_before_build nonregular 'Invalid deployment lock file:'; then
  record LOCK-14 PASS 'non-regular lock file rejected'
else
  record LOCK-14 FAIL 'non-regular lock file not rejected correctly'
fi

printf 'TOTAL pass=%d fail=%d\n' "$PASS" "$FAIL"
(( FAIL == 0 ))
