#!/bin/sh
# 停止本地隔离便携 PostgreSQL（见 apps/web/README.local-dev.md）
DIR="$(cd "$(dirname "$0")/../../.local-infra" && pwd)"
exec "$DIR/pgsql/bin/pg_ctl.exe" -D "$DIR/pgdata" -w stop
