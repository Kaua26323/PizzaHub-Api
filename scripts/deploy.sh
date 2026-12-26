#!/usr/bin/env bash

set -Eeuo pipefail

# --------------------------------------------------
# Configuration
# --------------------------------------------------

PROJECT_ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"

cd "$PROJECT_ROOT"

PROJECT_NAME="${DEPLOY_PROJECT_NAME:-pizzahub-production}"
LOCK_DIRECTORY="/run/lock/pizzahub"

ENV_FILE=".env.production"

COMPOSE_FILE="compose.prod.yaml"

VERIFY_PROVISIONING_FILE="database/security/verify-provisioning.sql"
POST_MIGRATIONS_FILE="database/security/post-migrations.sql"

DATABASE_INIT_DIRECTORY="database/init"
DATABASE_MIGRATIONS_DIRECTORY="database/migrations"

POSTGRES_IMAGE="postgres:17-alpine"

REQUIRED_INIT_FILES=(
  "001_create_roles.sh"
  "002_configure_privileges.sql"
  "003_mark_initialization_complete.sh"
)

REQUIRED_MIGRATION_FILES=(
  "001_create_users.sql"
  "002_create_auth_sessions.sql"
  "003_create_categories.sql"
  "004_create_products.sql"
  "005_create_orders.sql"
  "006_create_order_items.sql"
  "007_add_product_version.sql"
)

DATABASE_WAIT_TIMEOUT=120
API_READINESS_RETRIES=30
API_READINESS_INTERVAL=2
API_READINESS_URL="http://127.0.0.1:3000/ready"

EXPECTED_DATABASE_IP=""

COMPOSE=(
  docker compose
  --project-name "$PROJECT_NAME"
  --env-file "$ENV_FILE"
  -f "$COMPOSE_FILE"
)

MAINTENANCE_STARTED=false

# --------------------------------------------------
# Logging
# --------------------------------------------------

log() {
  printf '[%s] [INFO] %s\n' \
    "$(date '+%Y-%m-%d %H:%M:%S')" "$*"
}

log_error() {
  printf '[%s] [ERROR] %s\n' \
    "$(date '+%Y-%m-%d %H:%M:%S')" "$*" >&2
}

fail() {
  log_error "$*"
  exit 1
}

# --------------------------------------------------
# Failure handling
# --------------------------------------------------

cleanup() {
  local exit_code=$?

  trap - EXIT

  if (( exit_code != 0 )); then
    log_error "Deployment failed with exit code $exit_code."

    if [[ "$MAINTENANCE_STARTED" == true ]]; then
      log "Ensuring API is stopped..."

      if ! "${COMPOSE[@]}" stop api; then
        log_error "Could not stop API. Manual intervention required."
      fi
    fi

    log_error "Database volumes have not been removed."
  fi

  exit "$exit_code"
}

trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# --------------------------------------------------
# Prerequisite validation
# --------------------------------------------------

require_command() {
  local command_name="$1"

  if ! command -v "$command_name" >/dev/null 2>&1; then
    fail "Required command not found: $command_name"
  fi
}

require_file() {
  local file="$1"

  if [[ ! -f "$file" || ! -r "$file" || ! -s "$file" ]]; then
    fail "Required file is missing, unreadable or empty: $file"
  fi

  if ! grep -q '[^[:space:]]' "$file"; then
    fail "Required file is empty or contains only whitespace: $file"
  fi
}

require_directory() {
  local directory="$1"

  if [[ ! -d "$directory" || ! -r "$directory" || ! -x "$directory" ]]; then
    fail "Required directory is missing or inaccessible: $directory"
  fi
}

require_executable_file() {
  local file="$1"

  require_file "$file"

  if [[ ! -x "$file" ]]; then
    fail "Required file is not executable: $file"
  fi
}

validate_database_init_files() {
  log "Validating database initialization files..."

  require_directory "$DATABASE_INIT_DIRECTORY"

  local filename
  local file

  for filename in "${REQUIRED_INIT_FILES[@]}"; do
    file="$DATABASE_INIT_DIRECTORY/$filename"

    require_file "$file"

    case "$file" in
      *.sh)
        require_executable_file "$file"

        sh -n "$file" \
          || fail "Invalid shell script syntax: $file"
        ;;
      *.sql)
        # Existence, readability and non-empty content
        # have already been verified.
        ;;
      *)
        fail "Unsupported initialization file: $file"
        ;;
    esac
  done

  log "Database initialization files verified."
}

validate_migration_files() {
  log "Validating database migration files..."

  require_directory "$DATABASE_MIGRATIONS_DIRECTORY"

  local filename
  local file
  local migration_filename_pattern

  migration_filename_pattern='^[0-9]{3}_[a-zA-Z0-9][a-zA-Z0-9_-]*\.sql$'

  # Verify that all required migrations exist.
  for filename in "${REQUIRED_MIGRATION_FILES[@]}"; do
    require_file "$DATABASE_MIGRATIONS_DIRECTORY/$filename"
  done

  # Verify all existing SQL migration files.
  for file in "$DATABASE_MIGRATIONS_DIRECTORY"/*.sql; do
    require_file "$file"

    filename="${file##*/}"

    if [[ ! "$filename" =~ $migration_filename_pattern ]]; then
      fail "Invalid migration filename: $filename"
    fi
  done

  log "Database migration files verified."
}

verify_init_directory_access() {
  log "Verifying PostgreSQL initialization directory access..."

  # Expand variables inside the temporary container.
  # shellcheck disable=SC2016
  docker run \
    --rm \
    --network none \
    --user postgres \
    --mount "type=bind,source=$PROJECT_ROOT/$DATABASE_INIT_DIRECTORY,target=/docker-entrypoint-initdb.d,readonly" \
    --entrypoint sh \
    "$POSTGRES_IMAGE" \
    -ec '
      init_directory="/docker-entrypoint-initdb.d"

      test -d "$init_directory"
      test -r "$init_directory"
      test -x "$init_directory"

      for filename in "$@"; do
        file="$init_directory/$filename"

        if [ ! -f "$file" ] || [ ! -r "$file" ] || [ ! -s "$file" ]; then
          echo "Initialization file is inaccessible: $filename" >&2
          exit 1
        fi

        case "$filename" in
          *.sh)
            if [ ! -x "$file" ]; then
              echo "Initialization script is not executable: $filename" >&2
              exit 1
            fi

            sh -n "$file"
            ;;
        esac
      done
    ' sh "${REQUIRED_INIT_FILES[@]}" \
    || fail "PostgreSQL initialization directory access verification failed."

  log "PostgreSQL initialization directory access verified."
}

validate_prerequisites() {
  log "Validating deployment prerequisites..."

  require_command docker
  require_command curl
  require_command flock
  require_command sh
  require_command grep
  require_command stat

  validate_project_name

  docker info >/dev/null 2>&1 \
    || fail "Docker daemon is unavailable."

  docker compose version >/dev/null 2>&1 \
    || fail "Docker Compose is unavailable."

  # Core deployment files.
  require_file "$ENV_FILE"
  require_file "$COMPOSE_FILE"
  require_file "$VERIFY_PROVISIONING_FILE"
  require_file "$POST_MIGRATIONS_FILE"
  require_file "Dockerfile"

  # Database initialization files.
  validate_database_init_files

  # Database migration files.
  validate_migration_files

  log "Deployment prerequisites verified."
}

# --------------------------------------------------
# Deployment lock
# --------------------------------------------------

validate_project_name() {
  local LC_ALL=C

  if [[ ! "$PROJECT_NAME" =~ ^[a-z0-9][a-z0-9_-]*$ ]]; then
    fail "Invalid Docker Compose project name."
  fi
}

acquire_deployment_lock() {
  log "Acquiring deployment lock..."

  local lock_file="$LOCK_DIRECTORY/$PROJECT_NAME.lock"
  local lock_status

  # Verify lock directory ownership and accessibility.
  if [[ ! -d "$LOCK_DIRECTORY" ||
        -L "$LOCK_DIRECTORY" ||
        ! -O "$LOCK_DIRECTORY" ||
        ! -w "$LOCK_DIRECTORY" ||
        ! -x "$LOCK_DIRECTORY" ]]; then

    fail "Deployment lock directory is missing or inaccessible: $LOCK_DIRECTORY"
  fi

  # Require restricted directory permissions.
  if [[ "$(stat -c '%a' -- "$LOCK_DIRECTORY")" != 700 ]]; then
    fail "Deployment lock directory must have permissions 700: $LOCK_DIRECTORY"
  fi

  # Reject symbolic links and non-regular lock files.
  if [[ -L "$lock_file" ||
        ( -e "$lock_file" && ! -f "$lock_file" ) ]]; then

    fail "Invalid deployment lock file: $lock_file"
  fi

  # Open or create the project-specific lock file.
  exec 9>>"$lock_file" \
    || fail "Could not open deployment lock: $lock_file"

  # Acquire an exclusive, non-blocking lock.
  if flock -x -n -E 75 9; then
    log "Deployment lock acquired: $PROJECT_NAME"
  else
    lock_status=$?

    if (( lock_status == 75 )); then
      fail "Another deployment is already running for project: $PROJECT_NAME"
    fi

    fail "Could not acquire deployment lock (exit $lock_status)."
  fi
}

# --------------------------------------------------
# Compose validation
# --------------------------------------------------

validate_compose_configuration() {
  log "Validating Docker Compose configuration..."

  "${COMPOSE[@]}" --profile tools config --quiet

  log "Docker Compose configuration verified."
}

# --------------------------------------------------
# Production image
# --------------------------------------------------

build_production_image() {
  log "Building production API image..."

  "${COMPOSE[@]}" build api

  log "Production API image built successfully."
}

# --------------------------------------------------
# API shutdown
# --------------------------------------------------

stop_api() {
  log "Stopping API before database maintenance..."

  MAINTENANCE_STARTED=true

  "${COMPOSE[@]}" stop api

  log "API stopped."
}

# --------------------------------------------------
# Database startup
# --------------------------------------------------

start_database() {
  log "Starting PostgreSQL..."

  "${COMPOSE[@]}" up \
    -d \
    --wait \
    --wait-timeout "$DATABASE_WAIT_TIMEOUT" \
    database

  log "PostgreSQL is healthy."
}

# --------------------------------------------------
# Database container identity resolution
# --------------------------------------------------

resolve_database_identity() {
  log "Resolving PostgreSQL container identity..."

  local container_id

  container_id="$("${COMPOSE[@]}" ps -q database)"

  [[ -n "$container_id" ]] \
    || fail "Database container was not found."

  # Reject ambiguous database service instances.
  [[ "$container_id" != *$'\n'* ]] \
    || fail "Multiple database containers were found."

  EXPECTED_DATABASE_IP="$(docker inspect \
    --format "{{with index .NetworkSettings.Networks \"${PROJECT_NAME}_db_internal\"}}{{.IPAddress}}{{end}}" \
    "$container_id")"

  [[ -n "$EXPECTED_DATABASE_IP" ]] \
    || fail "Database container IP address was not found."

  log "PostgreSQL container identity resolved."
}

# --------------------------------------------------
# Administrative SQL execution
# --------------------------------------------------

execute_admin_sql() {
  local sql_file="$1"

  [[ -n "$EXPECTED_DATABASE_IP" ]] \
    || fail "Expected database address is not initialized."

  # Expand database credentials inside the container.
  # shellcheck disable=SC2016
  "${COMPOSE[@]}" run \
    --rm \
    --no-deps \
    -T \
    --entrypoint sh \
    db-admin \
    -ec '
      if [ "$DB_NAME" != "pizzahub-api" ]; then
        echo "Unexpected administrative database name." >&2
        exit 1
      fi

      if [ "$DB_USER" != "pizzahub_admin" ]; then
        echo "Unexpected administrative database role." >&2
        exit 1
      fi

      # Prevent alternative libpq connection destinations.
      unset PGHOSTADDR PGSERVICE PGSERVICEFILE PGOPTIONS

      export PGPASSWORD="$DB_PASSWORD"
      export PGCONNECT_TIMEOUT=5

      exec psql \
        --host="$1" \
        --port=5432 \
        --username="$DB_USER" \
        --dbname="$DB_NAME" \
        --no-password \
        --no-psqlrc \
        --set=ON_ERROR_STOP=1
    ' sh "$EXPECTED_DATABASE_IP" < "$sql_file"
}

# --------------------------------------------------
# Database provisioning verification
# --------------------------------------------------

verify_database_provisioning() {
  log "Verifying database provisioning..."

  execute_admin_sql "$VERIFY_PROVISIONING_FILE"

  log "Database provisioning verified."
}

# --------------------------------------------------
# Database identity and privilege verification
# --------------------------------------------------

ROLE_CHECK_JS="$(cat <<'JS'
const { Client } = require('pg');
const { isIP } = require('node:net');

function validateDatabaseUrl(connectionString, expectedRole) {
  if (typeof connectionString !== 'string' || !connectionString) {
    throw new Error('DATABASE_URL is required');
  }

  const url = new URL(connectionString);

  if (!['postgres:', 'postgresql:'].includes(url.protocol)) {
    throw new Error('Unexpected database protocol');
  }

  if (url.hostname !== 'database') {
    throw new Error('Unexpected database hostname');
  }

  if (url.port !== '5432') {
    throw new Error('Unexpected database port');
  }

  if (url.pathname !== '/pizzahub-api') {
    throw new Error('Unexpected database name');
  }

  if (decodeURIComponent(url.username) !== expectedRole) {
    throw new Error('Unexpected database role');
  }

  if (!url.password) {
    throw new Error('Database password is required');
  }

  if (url.search || url.hash) {
    throw new Error('Unexpected database URL parameters');
  }
}

async function verifyDatabaseIdentity(
  client,
  expectedRole,
  expectedServerAddress
) {
  const { rows } = await client.query(`
    SELECT
      current_user AS role,
      session_user AS session_role,
      current_database() AS database,
      host(inet_server_addr()) AS server_address,
      inet_server_port() AS server_port
  `);

  const identity = rows[0];

  if (
    !identity ||
    identity.role !== expectedRole ||
    identity.session_role !== expectedRole ||
    identity.database !== 'pizzahub-api' ||
    identity.server_address !== expectedServerAddress ||
    identity.server_port !== 5432
  ) {
    throw new Error('Unexpected database identity');
  }

  console.log('Database identity verified.');
}

async function verifyRuntimePrivileges(client) {
  const { rows } = await client.query(`
    SELECT
      has_table_privilege(
        current_user,
        'public.schema_migrations',
        'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN'
      ) AS table_access,

      has_any_column_privilege(
        current_user,
        'public.schema_migrations',
        'SELECT, INSERT, UPDATE, REFERENCES'
      ) AS column_access
  `);

  const privileges = rows[0];

  if (
    !privileges ||
    privileges.table_access !== false ||
    privileges.column_access !== false
  ) {
    throw new Error('Unexpected migration history privileges');
  }

  console.log('Runtime migration history privileges verified.');
}

async function main() {
  const expectedRole = process.argv[1];
  const expectedServerAddress = process.argv[2];

  if (
    !['pizzahub_migrator', 'pizzahub_runtime'].includes(expectedRole)
  ) {
    throw new Error('Unexpected expected database role');
  }

  if (isIP(expectedServerAddress) !== 4) {
    throw new Error('Expected database IPv4 address is required');
  }

  const connectionString = process.env.DATABASE_URL;

  validateDatabaseUrl(connectionString, expectedRole);

  const client = new Client({
    connectionString,
    connectionTimeoutMillis: 5000,
    query_timeout: 5000
  });

  try {
    await client.connect();

    await verifyDatabaseIdentity(
      client,
      expectedRole,
      expectedServerAddress
    );

    if (expectedRole === 'pizzahub_runtime') {
      await verifyRuntimePrivileges(client);
    }
  } finally {
    await client.end();
  }
}

main().catch(() => {
  console.error('Database identity or privilege verification failed.');
  process.exitCode = 1;
});
JS
)"

# --------------------------------------------------
# Database migrations
# --------------------------------------------------

run_migrations() {
  log "Running database migrations..."

  # Expand positional arguments inside the container shell.
  # shellcheck disable=SC2016
  "${COMPOSE[@]}" run \
    --rm \
    --no-deps \
    -T \
    --pull never \
    migrate \
    sh -ec '
      node --input-type=commonjs \
        -e "$1" \
        pizzahub_migrator \
        "$2"

      exec npm run migrate:prod
    ' sh "$ROLE_CHECK_JS" "$EXPECTED_DATABASE_IP" < /dev/null

  log "Database migrations completed."
}

# --------------------------------------------------
# Migration history protection
# --------------------------------------------------

harden_migration_history() {
  log "Hardening migration history privileges..."

  execute_admin_sql "$POST_MIGRATIONS_FILE"

  log "Migration history privileges verified."
}

# --------------------------------------------------
# Runtime connection verification
# --------------------------------------------------

verify_runtime_connection() {
  log "Verifying runtime database connection..."

  "${COMPOSE[@]}" run \
    --rm \
    --no-deps \
    --pull never \
    -T \
    db-runtime-check \
    node --input-type=commonjs \
    -e "$ROLE_CHECK_JS" \
    pizzahub_runtime \
    "$EXPECTED_DATABASE_IP" < /dev/null

  log "Runtime database connection verified."
}

# --------------------------------------------------
# API startup
# --------------------------------------------------

start_api() {
  log "Starting production API..."

  "${COMPOSE[@]}" up \
    -d \
    --no-deps \
    --no-build \
    --force-recreate \
    api

  log "API container started."
}

# --------------------------------------------------
# API readiness verification
# --------------------------------------------------

verify_api_readiness() {
  log "Waiting for API readiness..."

  local container_id
  local attempt
  local http_status

  container_id="$("${COMPOSE[@]}" ps -q api)"

  [[ -n "$container_id" ]] \
    || fail "API container was not found."

  [[ "$container_id" != *$'\n'* ]] \
    || fail "Multiple API containers were found."

  for ((attempt = 1; attempt <= API_READINESS_RETRIES; attempt++)); do

    # Verify readiness inside the expected container.
    if docker exec "$container_id" node -e '
      fetch("http://127.0.0.1:3000/ready", {
        signal: AbortSignal.timeout(2500),
        redirect: "error"
      })
        .then((response) => {
          process.exitCode = response.status === 200 ? 0 : 1;
        })
        .catch(() => {
          process.exitCode = 1;
        });
    ' >/dev/null 2>&1; then

      # Verify readiness through the published host port.
      if http_status="$(curl \
        --fail \
        --silent \
        --max-time 3 \
        --noproxy '*' \
        --output /dev/null \
        --write-out '%{http_code}' \
        "$API_READINESS_URL")" && [[ "$http_status" == "200" ]]; then

        log "API readiness check passed."
        return 0
      fi
    fi

    log "Waiting for API ($attempt/$API_READINESS_RETRIES)..."

    sleep "$API_READINESS_INTERVAL"
  done

  fail "API did not become ready."
}

# --------------------------------------------------
# Deployment workflow
# --------------------------------------------------

main() {
  log "Starting PizzaHub production deployment..."

  validate_prerequisites
  acquire_deployment_lock
  validate_compose_configuration

  verify_init_directory_access

  build_production_image

  stop_api
  start_database

  resolve_database_identity

  verify_database_provisioning
  run_migrations
  harden_migration_history
  verify_runtime_connection

  start_api
  verify_api_readiness

  log "Deployment completed successfully."
}

main "$@"
