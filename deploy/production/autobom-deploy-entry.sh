#!/usr/bin/env bash
# AutoBOM 自动上线的服务器入口：GitHub Actions 的部署密钥经 SSH 调用（见同目录的 README.md）。
# 这把密钥在 authorized_keys 里用 command= 限定只能执行这个文件：SSH 客户端发来的命令放在 SSH_ORIGINAL_COMMAND 里，
# 这里只认一种写法——deploy --tag <版本号>，其余一律拒绝；不给 shell、不给端口转发（密钥那一行还带了 restrict）。
# 拉镜像用的临时凭据由调用方写在标准输入的第一行（JSON），只放进子进程的环境，不落盘、不回显。
# 真正的步骤在正在运行的那个版本的 deploy/production/deploy.sh 里（每个发布版本带一份）；那个目录里没有就用本目录的这一份。
# 用法：由 SSH 自动调用；手工演练时可以直接 deploy --tag <版本号>
set -euo pipefail
umask 077
export LC_ALL=C.UTF-8
A=/opt/services/autobom
HERE=$(dirname "$(readlink -f "$0")")
die() { printf 'autobom-deploy-entry: %s\n' "$*" >&2; exit 2; }

[ "$(id -u)" -eq 0 ] || die "要用 root"
cmd=${SSH_ORIGINAL_COMMAND:-${*:-}}
[ -n "$cmd" ] || die "只接受：deploy --tag <版本号>"
# shellcheck disable=SC2086
set -- $cmd
[ "${1:-}" = deploy ] || die "只接受：deploy --tag <版本号>"
shift
tag=''
while [ $# -gt 0 ]; do
  case "$1" in
    --tag) tag=${2:-}; shift 2 ;;
    *) die "不认识的参数：$1" ;;
  esac
done
[[ "$tag" =~ ^v[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$ ]] || die "版本号的写法不对（要 v主.次.修）"

IFS= read -r line || line=''
field() {
  printf '%s\n' "$line" | python3 -I -c 'import json, sys
try:
    j = json.loads(sys.stdin.readline() or "{}")
except Exception:
    j = {}
if not isinstance(j, dict):
    j = {}
v = j.get(sys.argv[1]) or ""
print(v if isinstance(v, str) else "")' "$1"
}
user=$(field registryUser)
token=$(field registryToken)
run=$(field runUrl)
note=$(field note)
# 只收 GitHub Actions 的运行地址与一行短备注（会进通知），别的内容丢掉
[[ "$run" =~ ^https://github\.com/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+/actions/runs/[0-9]+$ ]] || run=''
[ "${#note}" -le 200 ] || note=${note:0:200}
[[ "$user" =~ ^[A-Za-z0-9_.-]{0,60}$ ]] || user=''
[ "${#token}" -le 512 ] || token=''

# 正在运行的版本里带的 deploy.sh；没有就用本目录的
run_dir=$(readlink -f "$A/current" 2> /dev/null || true)
script=$HERE/deploy.sh
if [ -n "$run_dir" ] && [ -s "$run_dir/deploy/production/deploy.sh" ]; then script="$run_dir/deploy/production/deploy.sh"; fi
[ -s "$script" ] || die "找不到 deploy.sh"

mkdir -p "$A/deploy"; chmod 700 "$A/deploy"
# 同一时间只跑一次上线：上一轮没做完时最多等 15 分钟
exec flock -w 900 "$A/deploy/.lock" env \
  DEPLOY_REGISTRY_USER="$user" DEPLOY_REGISTRY_TOKEN="$token" DEPLOY_RUN_URL="$run" DEPLOY_NOTE="$note" \
  bash "$script" "$tag"
