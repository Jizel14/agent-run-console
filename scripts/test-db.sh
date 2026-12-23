#!/bin/sh
# Throwaway PostgreSQL for the tests. Usage: scripts/test-db.sh start | stop
set -eu
name=arconsole-testdb
case "${1:-}" in
  start)
    docker run -d --rm --name "$name" -e POSTGRES_HOST_AUTH_METHOD=trust -p 127.0.0.1:18792:5432 postgres:16-alpine >/dev/null
    until docker exec "$name" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1; do sleep 1; done
    echo "export TEST_DATABASE_URL=postgres://postgres@127.0.0.1:18792/postgres"
    ;;
  stop) docker stop "$name" >/dev/null ;;
  *) echo "usage: $0 start|stop" >&2; exit 2 ;;
esac
