#!/usr/bin/env bash
# AutoBOM 的一次上线：备份 → 拉镜像 → 切换到新版本 → 健康核对 → 没过就回退 → 发通知。
# 平时由 autobom-deploy-entry.sh（GitHub Actions 的部署密钥经 SSH 调用，带锁）执行；也可以在服务器上手工运行：
#   bash deploy.sh v2.15.0                                    从镜像仓库拉。DEPLOY_REGISTRY_USER 与 DEPLOY_REGISTRY_TOKEN 是拉镜像用的临时凭据，
#                                                             没有时用服务器上已有的登录
#   DEPLOY_IMAGE_REF=autobom:v2.15.0 bash deploy.sh v2.15.0   用服务器上已有的镜像，不拉（演练，或者镜像仓库连不上时）
# 目录约定同首次部署：/opt/services/autobom 下 releases/<版本>/、current、env/、backups/；compose 在 current 指向的目录里跑，项目名固定 autobom。
# 用法：bash deploy.sh <版本号，例如 v2.15.0>
set -euo pipefail
umask 077
export LC_ALL=C.UTF-8
TAG=${1:?用法：deploy.sh <版本号，例如 v2.15.0>}
[[ "$TAG" =~ ^v[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$ ]] || { echo "版本号的写法不对：$TAG（要 v主.次.修）" >&2; exit 64; }
A=${AUTOBOM_HOME:-/opt/services/autobom}
REGISTRY_IMAGE=${REGISTRY_IMAGE:-ghcr.io/liguiqi3/autobom}
REGISTRY=${REGISTRY_IMAGE%%/*}
PUBLIC_REPO=${PUBLIC_REPO:-liguiqi3/AutoBOM}
PUBLIC_URL=${PUBLIC_URL:-https://autobom.cn}
HOST=${PUBLIC_URL#https://}
RUN_URL=${DEPLOY_RUN_URL:-}
NOTE=${DEPLOY_NOTE:-}
[ "$(id -u)" -eq 0 ] || { echo "要用 root 运行" >&2; exit 1; }
[ -d "$A/releases" ] && [ -s "$A/env/.env.production" ] && [ -L "$A/current" ] || { echo "这台机器上不是 releases/<版本> + current + env/ 的布局（$A）" >&2; exit 1; }
mkdir -p "$A/deploy/log"; chmod 700 "$A/deploy" "$A/deploy/log"
ts=$(date -u +%Y%m%dT%H%M%SZ)
LOG=$A/deploy/log/$ts.log
exec > >(tee -a "$LOG" 2>&1)
t0=$(date +%s)
log() { printf '%s %s\n' "$(date -u '+%H:%M:%S')" "$*"; }
duration() { printf '%d 分 %02d 秒' $(( ($(date +%s) - t0) / 60 )) $(( ($(date +%s) - t0) % 60 )); }
# 从服务器本机按对外地址访问（域名解析到本机，证书是正式的）
local_curl() { curl -s "$@" --resolve "$HOST:443:127.0.0.1"; }

# ---------- 状态（退出时的收尾靠它们决定要不要回退、通知里写什么） ----------
prev=$(basename "$(readlink -f "$A/current")")
R=''
switched=0
backup=''
reason=''
RECOVERED=''
mig_before=unknown
mig_after=unknown
DC=''

# 在 EXIT 的收尾里调用
# shellcheck disable=SC2329
notify() {
  # 通知配置在 /opt/services/autobom/deploy/notify.env（600）：TELEGRAM_BOT_TOKEN=… 与 TELEGRAM_CHAT_ID=…；没有这个文件就不发。
  # DEPLOY_NOTIFY=0 不发（演练时用，免得发出去的消息把人吓一跳）
  if [ "${DEPLOY_NOTIFY:-1}" = 0 ]; then log "（DEPLOY_NOTIFY=0，不发通知）"; return 0; fi
  if [ ! -s "$A/deploy/notify.env" ]; then log "（没有 $A/deploy/notify.env，不发通知）"; return 0; fi
  TELEGRAM_BOT_TOKEN=''; TELEGRAM_CHAT_ID=''
  # 通知配置是服务器上的一份文件
  # shellcheck disable=SC1091
  . "$A/deploy/notify.env"
  if [ -z "${TELEGRAM_BOT_TOKEN:-}" ] || [ -z "${TELEGRAM_CHAT_ID:-}" ]; then log "（notify.env 里没有机器人令牌或会话号，不发通知）"; return 0; fi
  if curl -s --max-time 20 -o /dev/null -X POST "https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage" \
       --data-urlencode "chat_id=$TELEGRAM_CHAT_ID" --data-urlencode "disable_web_page_preview=true" --data-urlencode "text=$1"; then
    log "通知已发"
  else
    log "通知没有发出去"
  fi
}

health_calls=0
health() {
  # 就绪的标志：/api/health 回 200 且 status 是 ok；最多等参数给的秒数。
  # 演练开关 DEPLOY_TEST_FAIL_HEALTH=once：第一次健康核对按失败处理（走到回退那一步），之后恢复正常
  local body
  health_calls=$((health_calls + 1))
  if [ "${DEPLOY_TEST_FAIL_HEALTH:-0}" = once ] && [ "$health_calls" = 1 ]; then log "（演练：第一次健康核对按失败处理）"; return 1; fi
  local i
  for (( i = 0; i < ${1:-300} / 5; i++ )); do
    body=$(local_curl --max-time 10 "$PUBLIC_URL/api/health" 2> /dev/null || true)
    if grep -q '"status":"ok"' <<< "$body"; then return 0; fi
    sleep 5
  done
  return 1
}

mig_count() {
  # 已执行的数据库迁移条数：切换前后各取一次，不一样说明新版跑过迁移（回退时要按备份整份恢复）
  local n
  n=$(docker exec autobom-postgres-1 psql -U autobom -d autobom -tA -c 'select count(*) from payload_migrations' 2> /dev/null | tr -d '[:space:]') || n=''
  printf '%s' "${n:-unknown}"
}

fail() { log "失败：$*"; reason=${*//\"/\'}; exit 1; }

dc() { ( cd "$R" && docker compose -p autobom -f docker-compose.prod.yml --env-file .env.production "$@" ); }

# 在 EXIT 的收尾里调用
# shellcheck disable=SC2329
rollback() {
  log "回退到 $prev"
  if [ ! -d "$A/releases/$prev" ]; then RECOVERED="回退失败：没有 $prev 的版本目录，要人工处理"; log "$RECOVERED"; return 1; fi
  sed -i "s#^AUTOBOM_TAG=.*#AUTOBOM_TAG=$prev#" "$A/env/.env.production"
  ln -sfn "$A/releases/$prev" "$A/current"
  [ -L "$A/releases/$prev/.env.production" ] || ln -s "$A/env/.env.production" "$A/releases/$prev/.env.production"
  if [ "$mig_after" != "$mig_before" ]; then
    # 新版跑过数据库迁移：旧版本的代码不一定认新的表结构，按升级之前的备份整份恢复（库与对象存储）才是一致的
    log "新版跑过迁移（$mig_before → $mig_after），按升级之前的备份整份恢复"
    # --yes：恢复脚本不带它会先问一句，没有终端时直接停（2026-12-15 演练时查出来的）
    if [ -n "$backup" ] && bash "$A/autobom-restore.sh" "$backup" --yes > "$A/deploy/log/$ts-rollback.log" 2>&1; then
      RECOVERED="已回退到 $prev，数据按升级之前的备份恢复（$backup；备份之后到现在的写入没有了）"
    else
      tail -5 "$A/deploy/log/$ts-rollback.log" 2> /dev/null | cut -c1-200 | sed 's/^/   /'
      RECOVERED="回退失败：按备份恢复没有做成，要人工处理（备份在 ${backup:-没有做}）"; log "$RECOVERED"; return 1
    fi
  else
    if ( cd "$A/releases/$prev" && docker compose -p autobom -f docker-compose.prod.yml --env-file .env.production up -d --no-build ) > "$A/deploy/log/$ts-rollback.log" 2>&1 && health 300; then
      RECOVERED="已回退到 $prev，应用正常"
    else
      tail -8 "$A/deploy/log/$ts-rollback.log" 2> /dev/null | cut -c1-200 | sed 's/^/   /'
      RECOVERED="回退后应用没有就绪，要人工处理（也可以按备份恢复：autobom restore ${backup:-<备份目录>} --yes）"; log "$RECOVERED"; return 1
    fi
  fi
  if ! health 60; then RECOVERED="$RECOVERED；但健康检查没过，要人工看一眼"; log "$RECOVERED"; return 1; fi
  log "$RECOVERED"
}

# EXIT 时调用
# shellcheck disable=SC2329
on_exit() {
  # 成功：记一笔、发通知。失败：切过版本就回退，再记一笔、发通知。最后等日志写完再退出
  local rc=$?
  [ -z "$DC" ] || rm -rf "$DC"
  if [ "$rc" -eq 0 ]; then
    log "做完。$prev -> $TAG，用时 $(duration)；记录 $LOG"
    echo "$ts ok $prev -> $TAG $(duration)" >> "$A/deploy/history.log"
    notify "✅ AutoBOM 上线成功：$TAG（原 $prev），用时 $(duration)。
$PUBLIC_URL$([ -n "$NOTE" ] && printf '\n备注：%s' "$NOTE")$([ -n "$RUN_URL" ] && printf '\n运行记录：%s' "$RUN_URL")"
    exec 1>&- 2>&-; wait; exit 0
  fi
  log "没有成功（退出码 $rc）：${reason:-见上面的日志}"
  if [ "$switched" = 1 ]; then rollback || true; else log "还没有切换版本（线上的仍是 $prev），不用回退"; fi
  notify "❌ AutoBOM 上线失败：$TAG
${RECOVERED:-线上的仍是 $prev，没有切换}
原因：${reason:-见服务器上的日志}
备份：${backup:-没有做}$([ -n "$RUN_URL" ] && printf '\n运行记录：%s' "$RUN_URL")"
  echo "$ts FAIL $prev -> $TAG ${reason:-见日志} ${RECOVERED:-没有切换}" >> "$A/deploy/history.log"
  exec 1>&- 2>&-; wait; exit "$rc"
}
trap on_exit EXIT

log "上线 $TAG（现在跑的是 $prev）$([ -n "$RUN_URL" ] && printf '；由 %s 触发' "$RUN_URL")"
[ -n "$NOTE" ] && log "备注：$NOTE"

# 1. 是不是公开仓库里的正式发布（防呆：不让一个随手打的标签上线）。GitHub 接口不答时停下，除非 DEPLOY_ALLOW_UNVERIFIED=1
rel=$(mktemp)
if curl -fsS --max-time 20 "https://api.github.com/repos/$PUBLIC_REPO/releases/tags/$TAG" -o "$rel" 2> /dev/null; then
  log "公开仓库的 Release：$(python3 -I -c 'import json, sys
j = json.load(open(sys.argv[1], encoding="utf-8"))
print((j.get("name") or j.get("tag_name") or "") + ("（预发布）" if j.get("prerelease") else "") + "，" + (j.get("published_at") or "")[:10])' "$rel" 2> /dev/null || echo 读不出来)"
elif [ "${DEPLOY_ALLOW_UNVERIFIED:-0}" = 1 ]; then
  log "公开仓库里查不到 $TAG 的 Release，按 DEPLOY_ALLOW_UNVERIFIED=1 继续"
else
  rm -f "$rel"; fail "公开仓库里没有 $TAG 的 Release（或者 GitHub 的接口没有答）"
fi
rm -f "$rel"

# 2. 版本目录（compose 文件在这一版里）
R=$A/releases/$TAG
if [ ! -d "$R/.git" ]; then
  rm -rf "$R.new"
  git clone -q --depth 1 --branch "$TAG" "https://github.com/$PUBLIC_REPO.git" "$R.new" 2> "$A/deploy/log/$ts-clone.err" || { rm -rf "$R.new"; tail -3 "$A/deploy/log/$ts-clone.err" | cut -c1-200 | sed 's/^/   /'; fail "取不到 $TAG 的代码"; }
  mv "$R.new" "$R"
fi
( cd "$R" && git checkout -q --detach "$TAG" )
[ -s "$R/docker-compose.prod.yml" ] || fail "$R 里没有 docker-compose.prod.yml"
log "版本目录 $R：$(cd "$R" && git log -1 --format='%h %cd' --date=short)"

# 3. 镜像
if [ -n "${DEPLOY_IMAGE_REF:-}" ]; then
  docker image inspect "$DEPLOY_IMAGE_REF" > /dev/null 2>&1 || fail "服务器上没有镜像 $DEPLOY_IMAGE_REF"
  docker tag "$DEPLOY_IMAGE_REF" "autobom:$TAG"
  log "用服务器上已有的镜像 $DEPLOY_IMAGE_REF"
else
  ref=$REGISTRY_IMAGE:$TAG
  DC=$(mktemp -d)   # 登录状态放在临时目录里，拉完就删：服务器的 docker 配置里不留凭据
  if [ -n "${DEPLOY_REGISTRY_TOKEN:-}" ]; then
    printf '%s' "$DEPLOY_REGISTRY_TOKEN" | DOCKER_CONFIG="$DC" docker login "$REGISTRY" -u "${DEPLOY_REGISTRY_USER:-}" --password-stdin > /dev/null 2>&1 || fail "登录镜像仓库 $REGISTRY 失败"
    log "已用临时凭据登录 $REGISTRY"
  fi
  digest=$(DOCKER_CONFIG="$DC" docker pull -q "$ref" 2> "$A/deploy/log/$ts-pull.err") || { tail -3 "$A/deploy/log/$ts-pull.err" | cut -c1-200 | sed 's/^/   /'; fail "拉取 $ref 失败"; }
  rm -rf "$DC"; DC=''
  docker tag "$ref" "autobom:$TAG"
  docker rmi "$ref" > /dev/null 2>&1 || true   # 只留 autobom:<版本> 这一个标签
  log "镜像 $ref：$(docker image inspect --format '{{.Size}}' "autobom:$TAG" | numfmt --to=iec 2> /dev/null || echo '?')，摘要 ${digest:0:23}"
fi

# 4. 升级之前先备份（库 + 对象存储；应用不用停）
log "备份"
bash "$A/autobom-backup.sh" 2>&1 | sed 's/^/   /' || fail "备份没有成功"
backup=''
for d in "$A"/backups/20*/; do [ -d "$d" ] && backup=${d%/}; done   # 目录名是时间戳，最后一个就是刚做的那一份
[ -n "$backup" ] && [ -s "$backup/db.dump" ] && [ -s "$backup/SHA256SUMS" ] || fail "备份不完整（${backup:-没有生成})"
log "备份在 $backup（$(du -sh "$backup" | cut -f1)）"
mig_before=$(mig_count)

# 5. 切换：环境变量里的版本号、current 指向新目录、用它起（不构建；迁移任务跑完才起应用）
sed -i "s#^AUTOBOM_TAG=.*#AUTOBOM_TAG=$TAG#" "$A/env/.env.production"
ln -sfn "$R" "$A/current"
[ -L "$R/.env.production" ] || ln -s "$A/env/.env.production" "$R/.env.production"
switched=1
dc up -d --no-build > "$A/deploy/log/$ts-compose.log" 2>&1 || { tail -15 "$A/deploy/log/$ts-compose.log" | cut -c1-200 | sed 's/^/   /'; fail "启动没有成功"; }
mig_after=$(mig_count)
# 演练开关 DEPLOY_TEST_FAKE_MIGRATION=1：把迁移条数当成变过，回退就会走「按备份整份恢复」那一条
if [ "${DEPLOY_TEST_FAKE_MIGRATION:-0}" = 1 ]; then mig_after="$mig_before+1（演练）"; fi

# 6. 健康核对与冒烟
health 300 || { dc logs --since 5m --tail 30 web 2>&1 | cut -c1-200 | tail -12 | sed 's/^/   /' || true; fail "应用没在 5 分钟内就绪"; }
log "/api/health 就绪（用时 $(duration)）"
code=$(local_curl -o /dev/null -w '%{http_code}' --max-time 20 "$PUBLIC_URL/")
[ "$code" = 200 ] || fail "首页回 $code"
demo=$(sed -n 's/^AUTOBOM_DEMO_EMAIL=//p' "$A/env/.env.production" | tr -d '\r')
demopw=$(sed -n 's/^AUTOBOM_DEMO_PASSWORD=//p' "$A/env/.env.production" | tr -d '\r')
if [ -n "$demo" ] && [ -n "$demopw" ]; then
  # 登录接口认的字段是 identifier；按对外地址访问（带 Origin），从本机走
  code=$(LOGIN_EMAIL="$demo" LOGIN_PW="$demopw" python3 -I -c 'import json, os, sys, urllib.request, urllib.error, http.client, ssl
url = sys.argv[1]
req = urllib.request.Request(url + "/api/auth/login", data=json.dumps({"identifier": os.environ["LOGIN_EMAIL"], "password": os.environ["LOGIN_PW"]}).encode(), headers={"Content-Type": "application/json", "Origin": url})
ctx = ssl.create_default_context()
class R(urllib.request.HTTPSHandler):
    def https_open(self, h):
        return self.do_open(http.client.HTTPSConnection, h, context=ctx)
import socket
saved = socket.getaddrinfo
socket.getaddrinfo = lambda host, *a, **k: saved("127.0.0.1", *a, **k)
try:
    urllib.request.build_opener(R()).open(req, timeout=20); print(200)
except urllib.error.HTTPError as e:
    print(e.code)
except Exception:
    print(000)' "$PUBLIC_URL" 2> /dev/null || echo 000)
  unset demopw
  [ "$code" = 200 ] || fail "试用账号登录回 $code"
else
  log "环境文件里没有试用账号，跳过登录检查"
fi
for c in autobom-web-1 autobom-worker-1 autobom-postgres-1 autobom-redis-1 autobom-rustfs-1; do
  st=$(docker inspect --format '{{.State.Status}}{{if .State.Health}}/{{.State.Health.Status}}{{end}}' "$c" 2> /dev/null || echo 没有)
  case "$st" in running|running/healthy) ;; *) fail "容器 $c 的状态是 $st";; esac
done
[ "$(basename "$(readlink -f "$A/current")")" = "$TAG" ] || fail "current 没有指向 $TAG"
log "核对通过：首页 200、试用账号能登录、五个常驻容器正常、current -> $TAG；迁移 $mig_before → $mig_after"

# 7. 收尾：版本目录只留最近 3 份（正在跑的除外），旧镜像也一样（回退要用最近的几版，不能全删）
mapfile -t rels < <(printf '%s
' "$A"/releases/v[0-9]* | sed 's#^.*/##' | sort -V)
for (( i = 0; i < ${#rels[@]} - 3; i++ )); do old=${rels[i]}; [ "$A/releases/$old" = "$R" ] || rm -rf "$A/releases/$old"; done
mapfile -t imgs < <(docker image ls --format '{{.Repository}}:{{.Tag}}' | grep -E '^autobom:v[0-9]' | sort -V || true)
for (( i = 0; i < ${#imgs[@]} - 3; i++ )); do docker rmi "${imgs[i]}" > /dev/null 2>&1 || true; done
exit 0
