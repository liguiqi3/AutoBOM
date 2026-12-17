# 自动上线（deploy/production）

正式发布之后的上线由 GitHub Actions 自动完成：公开仓库的 Release 一发布，`.github/workflows/deploy-production.yml` 就把这个版本的镜像构建出来、推到镜像仓库，再经一把**只能上线**的部署密钥 SSH 到服务器，执行备份、升级、健康核对，没通过就自动回退，最后发 Telegram 通知。也可以在 Actions 页面手动指定一个版本号上线（例如回退到某个旧版本）。

这一份是给维护人自己那台服务器用的做法；自己部署 AutoBOM 的团队可以照着接入自己的服务器。

## 整个流程

```text
Release 发布（或手动指定版本号）
  → 构建镜像并推送（ghcr.io/<账号>/autobom:<版本号>，只构建 linux/amd64）
  → 部署作业：写入部署密钥与主机指纹，SSH 到服务器执行 deploy --tag <版本号>
      → 服务器：autobom-deploy-entry.sh 校验命令 → 带锁 → deploy.sh
          1. 核对公开仓库里确有这个版本的 Release
          2. 取这一版的代码目录（compose 文件在里面）
          3. 拉镜像，打上 autobom:<版本号>（拉镜像的凭据是这一次运行的临时凭据，拉完即丢）
          4. 备份（库 + 对象存储）
          5. 切换 current、起容器（不构建；迁移任务跑完才起应用）
          6. 健康核对与冒烟（/api/health、首页、试用账号登录、五个常驻容器）
          7. 没通过：切过版本就回退（新版跑过迁移时按第 4 步的备份整份恢复）
          8. 记一笔（deploy/history.log 与 deploy/log/）、发 Telegram 通知
```

同一时间只跑一轮：新一轮会等上一轮做完。预发布（prerelease）只构建镜像、不上线。

## 服务器一侧的布局

目录约定与[生产部署](../../apps/docs/docs/deploy/production.md)一致：`/opt/services/autobom/` 下 `releases/<版本>/`、`current`、`env/`、`backups/`。流水线新增：

| 路径 | 作用 |
| --- | --- |
| `deploy/autobom-deploy-entry.sh` | 受限入口：部署密钥在 `authorized_keys` 里用 `command=` 指向它 |
| `deploy/deploy.sh` | 备用的一份上线脚本；平时用的是正在运行的版本目录里 `deploy/production/deploy.sh` |
| `deploy/.lock` | 上线互斥锁 |
| `deploy/history.log` | 每次上线一行（成功或失败、有没有回退） |
| `deploy/log/<时间>.log` | 每次上线的完整日志（同目录还有 compose、回退、拉镜像的输出） |
| `deploy/notify.env` | 通知配置（600）：`TELEGRAM_BOT_TOKEN=…`、`TELEGRAM_CHAT_ID=…`；没有这个文件就不发通知 |

## 接入步骤

### 1. 服务器：装入口脚本

```bash
A=/opt/services/autobom
install -d -m 700 "$A/deploy"
# 两个文件取自仓库的 deploy/production/
install -m 700 autobom-deploy-entry.sh "$A/deploy/autobom-deploy-entry.sh"
install -m 700 deploy.sh "$A/deploy/deploy.sh"
```

通知（可选）：

```bash
printf 'TELEGRAM_BOT_TOKEN=…\nTELEGRAM_CHAT_ID=…\n' > "$A/deploy/notify.env"
chmod 600 "$A/deploy/notify.env"
```

### 2. 服务器：部署密钥

在一台可信的机器上生成一对专门的密钥（口令留空——Actions 里不能交互输入）：

```bash
ssh-keygen -t ed25519 -N '' -C 'autobom-deploy' -f autobom-deploy
```

把公钥那一行写进服务器 root 的 `/root/.ssh/authorized_keys`，**前面加上限定**（这一行只能触发上线，拿不到 shell，也不能转发端口）：

```text
command="/opt/services/autobom/deploy/autobom-deploy-entry.sh",restrict ssh-ed25519 AAAA… autobom-deploy
```

`restrict` 由 OpenSSH 7.2 起提供；更老的版本把它换成 `no-port-forwarding,no-agent-forwarding,no-X11-forwarding,no-pty,no-user-rc`。

### 3. 仓库：Actions 密钥

在公开仓库的 Settings → Secrets and variables → Actions 里加五个仓库密钥（名字与工作流里的一致）：

| 名字 | 内容 |
| --- | --- |
| `DEPLOY_HOST` | 服务器地址 |
| `DEPLOY_PORT` | SSH 端口 |
| `DEPLOY_USER` | `root`（入口脚本要 root） |
| `DEPLOY_SSH_KEY` | 上面那把私钥的全文 |
| `DEPLOY_SSH_KNOWN_HOSTS` | 主机指纹一行：`[地址]:端口 ssh-ed25519 AAAA…`（用 `ssh-keyscan -p 端口 地址` 取，并与服务器上的 `/etc/ssh/ssh_host_ed25519_key.pub` 对一下） |

服务器的地址与凭据只在这些密钥里，工作流文件与仓库里都不写。部署作业还用了 `environment: production`：要加人工确认时，在仓库的 Settings → Environments 里给它配 Required reviewers 即可，工作流不用改。

拉镜像用的凭据不是长久的：部署作业把**这一次运行**的 `GITHUB_TOKEN`（只有读镜像的权限，任务结束就失效）经 SSH 的标准输入交给服务器，服务器把它放进一个临时的 docker 配置目录里拉镜像，拉完就删，服务器的 docker 配置里不留任何登录信息。

### 4. 镜像包与仓库的关联

第一次推送镜像时，工作流给它打上 `org.opencontainers.image.source` 标签，镜像包（ghcr.io 下的 `autobom`）因此与仓库关联，`GITHUB_TOKEN` 才有权限读它。镜像包保持私有即可，不需要改成公开。

## 日常操作

| 要做的事 | 怎么做 |
| --- | --- |
| 看某一轮的结果 | Actions 页面「上线部署」；服务器上看 `deploy/history.log` 与 `deploy/log/` |
| 手动上线或回退到某个版本 | Actions 页面「上线部署」→ Run workflow，填版本号；服务器上也可以 `bash /opt/services/autobom/deploy/deploy.sh <版本号>` |
| 镜像仓库连不上时 | `DEPLOY_IMAGE_REF=autobom:<版本号> bash deploy.sh <版本号>`：用服务器上已有的镜像走一遍（演练也是这样跑） |
| 上线失败之后 | 通知里写了有没有回退成功；没有的话按[升级与备份](../../apps/docs/docs/deploy/upgrade.md)手工处理，升级之前的备份在通知里。手工按备份恢复用 `autobom restore <备份目录> --yes` |
| 演练回退（应用会多重启一次，一两分钟） | `DEPLOY_IMAGE_REF=autobom:<版本号> DEPLOY_NOTIFY=0 DEPLOY_TEST_FAIL_HEALTH=once bash deploy.sh <当前版本>`：第一次健康核对按失败处理，走到「换回上一版」那一步；再加 `DEPLOY_TEST_FAKE_MIGRATION=1` 就走「按备份整份恢复」那一步（备份之后到那时的写入会没有，挑没人在用的时候做） |
| 停掉自动上线 | 仓库 Settings → Actions → 「上线部署」→ Disable workflow；服务器上把 `authorized_keys` 里那一行删掉就彻底断开了 |

## 要知道的几点

- 上线以公开仓库的 Release 为准：`deploy.sh` 会先核对公开仓库里确有这个版本的 Release，随手打的标签不会上线。
- 迁移是单向的：新版跑过数据库迁移而健康核对没过时，回退不是只把容器换回旧镜像，而是按升级之前的备份整份恢复（库与对象存储）。备份之后到发现问题之间的写入会丢掉，所以健康核对尽量做得早、做得全。
- 能触发这个工作流的人（仓库的写权限者）就能把镜像仓库里的一个版本号部署到服务器。部署密钥只放宽了这一种操作，但服务器上以 root 跑的 `deploy.sh` 本身是信任边界的一部分，改它要走评审。
- 上线脚本随版本走：入口脚本执行的是**正在运行的版本**目录里的 `deploy/production/deploy.sh`，新版本的上线脚本要到下一次上线才生效（正在运行的版本里没有时用入口旁边的备用那一份）。
