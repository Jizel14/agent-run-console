#!/bin/sh
# Writes .env with fresh random secrets. Never overwrites an existing file.
set -eu
cd "$(dirname "$0")/.."
if [ -e .env ]; then
  echo ".env already exists; not touched" >&2
  exit 0
fi
rand() { od -An -N24 -tx1 /dev/urandom | tr -d ' \n'; }
pg=$(rand)
umask 077
cat > .env <<ENV
POSTGRES_PASSWORD=$pg
# Used when the API runs on the host; compose builds its own URL.
DATABASE_URL=postgres://arconsole:$pg@127.0.0.1:18791/arconsole
INGEST_TOKEN=$(rand)
USER_TOKEN=$(rand)
# Optional: mcp-warden admin API (see README). Leave empty to disable approvals.
WARDEN_URL=
WARDEN_TOKEN=
ENV
echo "wrote .env (sign in with the USER_TOKEN value)"
