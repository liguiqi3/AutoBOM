#!/bin/sh
# 启动本地隔离便携 PostgreSQL（端口 5433，仅本机监听；见 apps/web/README.local-dev.md）
DIR="$(cd "$(dirname "$0")/../../.local-infra" && pwd)"
exec "$DIR/pgsql/bin/pg_ctl.exe" -D "$DIR/pgdata" -o "-p 5433" -l "$DIR/pg.log" -w start
