#!/usr/bin/env bash
# 在服务器上安装自动上线的入口（步骤见 README.md）：装入口脚本与备用的一份上线脚本，把部署公钥写进 root 的 authorized_keys，
# 那一行带 command= 与 restrict——这把密钥只能触发上线，拿不到 shell，也不能转发端口。可以重复运行（同一把公钥只留一行）。
# 用法（服务器上，root，在仓库的 deploy/production 目录里）：bash install.sh <部署公钥文件>
# 例：bash install.sh autobom-deploy.pub
set -euo pipefail
umask 077
export LC_ALL=C.UTF-8
PUB=${1:?用法：install.sh <部署公钥文件>}
A=${AUTOBOM_HOME:-/opt/services/autobom}
HERE=$(dirname "$(readlink -f "$0")")
[ "$(id -u)" -eq 0 ] || { echo "要用 root 运行" >&2; exit 1; }
[ -d "$A/releases" ] && [ -L "$A/current" ] || { echo "这台机器上不是 releases/<版本> + current 的布局（$A）：先按首次部署的做法装好 AutoBOM" >&2; exit 1; }
[ -s "$PUB" ] || { echo "读不到公钥文件 $PUB" >&2; exit 1; }
key=$(grep -E '^ssh-ed25519 [A-Za-z0-9+/=]+( .*)?$' "$PUB" | head -1 || true)
[ -n "$key" ] || { echo "$PUB 里没有 ssh-ed25519 的公钥行" >&2; exit 1; }
read -r type data _ < <(printf '%s\n' "$key")

install -d -m 700 "$A/deploy" "$A/deploy/log"
install -m 700 "$HERE/autobom-deploy-entry.sh" "$A/deploy/autobom-deploy-entry.sh"
install -m 700 "$HERE/deploy.sh" "$A/deploy/deploy.sh"
command -v flock > /dev/null 2>&1 || { echo "缺 flock（包 util-linux）" >&2; exit 1; }

line="command=\"$A/deploy/autobom-deploy-entry.sh\",restrict $type $data autobom-deploy"
install -d -m 700 /root/.ssh
touch /root/.ssh/authorized_keys; chmod 600 /root/.ssh/authorized_keys
cp -p /root/.ssh/authorized_keys "/root/.ssh/authorized_keys.before-autobom-deploy-$(date -u +%Y%m%dT%H%M%SZ)"
# 只动自己那几行：别的行原样保留（按内容比较，去掉末尾的换行）
python3 -I - "$line" <<'PY'
import sys
path = '/root/.ssh/authorized_keys'
line = sys.argv[1]
rows = [r.rstrip('\n') for r in open(path, encoding='utf-8')]
kept = [r for r in rows if not (r.endswith(' autobom-deploy') and r.startswith('command='))]
if line not in kept:
    kept.append(line)
    note = '加上了部署公钥那一行'
else:
    note = '部署公钥那一行已经在了，没有重复加'
with open(path, 'w', encoding='utf-8') as f:
    for r in kept:
        f.write(r + '\n')
removed = len([r for r in rows if r not in kept])
print('   %s%s；原有 %d 行，现在 %d 行' % (note, ('，换掉了旧的 %d 行' % removed) if removed else '', len(rows), len(kept)))
PY

echo "装好了："
echo "   入口：$A/deploy/autobom-deploy-entry.sh（公钥那一行只认 deploy --tag <版本号>）"
echo "   日志：$A/deploy/log/，每次一行：$A/deploy/history.log"
[ -s "$A/deploy/notify.env" ] || echo "   通知：还没有 $A/deploy/notify.env（TELEGRAM_BOT_TOKEN=… 与 TELEGRAM_CHAT_ID=…，600），没有就不发"
echo "   仓库里要配的 Actions 密钥：DEPLOY_HOST、DEPLOY_PORT、DEPLOY_USER、DEPLOY_SSH_KEY（私钥全文）、DEPLOY_SSH_KNOWN_HOSTS（$(hostname -I 2> /dev/null | awk '{print "[" $1 "]"}') 这台机器的 ssh-ed25519 指纹一行）"
