#!/bin/sh
# 启动本地隔离便携 Redis（端口 16379，仅本机，无持久化；见 apps/web/README.local-dev.md）
DIR="$(cd "$(dirname "$0")/../../.local-infra/redis" && pwd)"
exec "$DIR/redis-server.exe" --port 16379 --save "" --appendonly no
