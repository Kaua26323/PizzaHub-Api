#!/bin/sh

set -eu

: "${PGDATA:?PGDATA is required}"

touch "$PGDATA/.initialization-complete"

echo "Database initialization completed successfully."
