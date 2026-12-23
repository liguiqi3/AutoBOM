---
title: 升级与备份
description: 版本升级的步骤与回滚、数据库与对象存储的备份和恢复
sidebar_position: 3
---

## 升级 {#upgrade}

### 发布是怎么来的 {#releases}

项目的版本号遵循语义化版本（SemVer）：`主版本.次版本.修订号`。每次合并到 `main`，自动发布流程根据提交信息决定下一个版本号：

| 提交类型 | 版本变化 | 例 |
| --- | --- | --- |
| `fix:` 修复缺陷 | 修订号 +1 | `0.12.0` → `0.12.1` |
| `feat:` 新功能 | 次版本 +1 | `0.12.0` → `0.13.0` |
| 带 `BREAKING CHANGE` 或 `!` 的提交 | 主版本 +1 | `0.12.0` → `1.0.0` |
| `docs:`、`test:`、`ci:`、`chore:`、`refactor:` | 不发布 | — |

每个版本对应一个 Git 标签 `v<版本号>`、一条 GitHub Release 与 `CHANGELOG.md` 里的一节。修订号与次版本升级保持向后兼容；跨主版本升级前请先读那一节的破坏性变更说明。

:::note 从 v1.0.0 起
v1.0.0 之前项目处于 `0.x` 阶段，次版本之间也可能有不兼容的改动。从 v1.0.0 起按上面的约定执行：不兼容的变更升主版本号，并单独列在更新日志的「不兼容变更」一节（v1.0.0 及之前的更新日志里，这一节的标题是 BREAKING CHANGES）。升级前扫一眼这一节。
:::

细节见 [提交与发布](/contribute/commits-releases)。

### 用 Docker Compose 部署的升级 {#upgrade-compose}

```bash
git fetch --tags
git checkout v0.13.0            # 或 main
docker compose -f docker-compose.prod.yml --env-file .env.production up -d --build
```

构建出新镜像后，`migrate` 服务会再跑一次，**只执行尚未执行过的迁移**，成功后 web 与 worker 以新镜像重启。迁移是幂等的，重复执行安全。

:::caution 升级前先备份
迁移里可能包含数据回填。虽然每条迁移都在空库与开发库上验证过，升级前做一次备份仍然是最便宜的安全网。
:::

:::note 升级到 2026-12-19 发布的这一版：物料编号自动换成 AB 编号
这一版有一条数据库迁移，把物料库里全部物料的编号按规则换成 AB 编号（`AB` 加数字），升级时自动完成，不用手工跑脚本。升级前照例先备份；升级之后页面、导出与开放接口上的物料编号都是换过的 AB 编号，引用旧编号的外部脚本与对照表要按新编号更新（真值表导入的「期望物料」、复核台的手工绑定与价格数据导入的「物料编码」三处写旧编号仍然认得）；历史报价单明细里的编号是报价当时的记录，不回改。换号的规则见[导入文件的格式 · 物料编号的自动换号](/dev/import-formats#materials-ab-code)。
:::

### 企业单点登录（OIDC）：升级后可能登不上的情形 {#oidc}

2026-12-19 发布的这一版（v2.23.0）把企业单点登录的协议层收紧了：ID Token 强制验签（验签公钥从签发方的发现文档或 `OIDC_JWKS_URI` 拿），企业登录要用的地址只允许 https，按邮箱关联已有账号要求企业那边确认过邮箱。配置本来就齐全、升级后能正常登录的部署不用做任何事；下面几种情形升级之后会登不上，逐条对照处理：

| 升级后的情形 | 处理 |
| --- | --- |
| 只配了 `OIDC_ISSUER_URL` 与客户端凭据，企业那边没有发现文档（`<Issuer>/.well-known/openid-configuration` 打不开），也没配 `OIDC_JWKS_URI` | 登不上（此前不验签所以「能用」）。补配 `OIDC_JWKS_URI`（同时把授权与令牌端点也显式配上，发现文档不可用就不拦路），或让发现文档可用 |
| 授权、令牌或 JWKS 地址在非 https 的非本机地址 | 拒绝登录。把提供方迁到 https |
| 企业那边不带 `email_verified`，而还有用户没关联过账号 | 这些用户会被拒（提示邮箱没有通过验证）。运维确认这家提供方的邮箱可信之后设 `OIDC_TRUST_EMAIL=true`；要允许没验证的邮箱自动建号，另设 `OIDC_ALLOW_UNVERIFIED_EMAIL_PROVISION=true`（与 `OIDC_AUTO_PROVISION=true` 一起） |
| 用 HS256 或 `none` 签名的提供方（不合 OIDC 规范） | 登不上。把提供方换成非对称签名算法（RS256 / PS256 / ES256 之一） |
| 同一个浏览器重复提交回调（state 重放） | 拒绝并提示重新发起登录，回到登录页再点一次按钮即可 |

自动上线与在线演示的部署没有配置企业登录，不受影响。新变量与默认值见[配置项 · 单点登录](/dev/configuration#oidc)。

### 回滚 {#rollback}

1. 代码回滚到上一个标签，重新 `up -d --build`。
2. **迁移不会自动回滚**。如果新版本执行过结构变更，回滚旧代码前需要把数据库恢复到升级前的备份——这也是升级前必须备份的原因。

只包含修订号的小版本（`0.12.0` → `0.12.1`）通常不含结构变更，可以直接回滚代码。

v2.32.0（物料库）的结构变更都是加法：新表 `material_libraries`（带一行系统库）、给物料 / 参数 / 别名 / 导入任务 / 暂存记录 / BOM / 匹配运行加列、权限点的枚举多一个值；唯一的减法是物料的唯一索引从 `material_code` 换成 `(library_id, material_code)`。旧版本对着新结构能启动、能读、能做 BOM 转化，但**旧的快速物料导入不能再跑**：它按 `on conflict (material_code)` 写入，旧索引已经不在，任务会失败。所以回滚到 v2.32.0 之前的版本之后不要导入物料库；要回滚并继续导入，先切回旧镜像之前在维护窗口里执行一次 `pnpm migrate -- migrate:down`（回退最后一个批次，也就是这一轮的三个迁移：会删掉所有私有库及其物料，系统库那一行与加的列一并撤掉），再启动旧版本。

### 用流水线自动升级 {#upgrade-pipeline}

官方站点（[https://autobom.cn](https://autobom.cn)）的升级是自动的：公开仓库的 Release 一发布，`.github/workflows/deploy-production.yml` 就把这一版的镜像构建出来，再经一把只能上线的部署密钥 SSH 到服务器完成备份、升级与健康核对，没通过就回退。自己的团队想照着接入，按仓库根目录的 `deploy/production/README.md` 准备服务器上的入口脚本、部署密钥与仓库的 Actions 密钥即可；概述见[提交与发布](/contribute/commits-releases#auto-deploy)。手动升级（上面两小节）仍然可用。

## 备份 {#backup}

需要备份的三样东西：

| 对象 | 内容 | 丢了会怎样 |
| --- | --- | --- |
| PostgreSQL | 全部业务数据、规则、审计 | **不可恢复** |
| 对象存储（RustFS） | 原始 BOM 文件、导出结果 | 行数据还在，但原始文件与下载没了 |
| `.env.production` | 密钥 | `PAYLOAD_SECRET` 丢失会让所有会话失效、已签发的令牌作废 |

### 命令行一键备份与恢复（推荐）{#backup-cli}

仓库内置了跨平台的命令行备份与恢复工具（`pnpm backup` / `pnpm restore`），将 PostgreSQL 逻辑备份、对象存储文件（S3 / RustFS 或本地回退目录）和一份带 SHA-256 校验和与 16 张核心业务表行数快照的 `manifest.json` 打包到同一个目录：

```bash
# 1. 创建完整备份（默认输出到 ./backups/autobom-backup-<时间戳>）
pnpm backup -- --out ./backups/autobom-20261203

# 仅备份数据库、跳过对象存储（适合已有独立 S3 同步策略时）
pnpm backup -- --out ./backups/db-only --skip-objects

# 2. 离线校验备份包完整性（检查 manifest、database.sql.gz 与所有对象的 SHA-256）
pnpm restore -- --from ./backups/autobom-20261203 --verify-only

# 3. 恢复前预演（校验包、检查 psql 与目标库连通性，不修改任何数据）
pnpm restore -- --from ./backups/autobom-20261203 --dry-run

# 4. 正式恢复（必须显式传入 --yes；默认先清空目标库 public schema 再还原，恢复后逐表比对行数与迁移记录）
pnpm restore -- --from ./backups/autobom-20261203 --yes

# 5. 重置到备份那一刻（演示环境常用）：恢复之后清掉对象存储里不在备份包里的原始文件。先预演，看会清哪些
pnpm restore -- --from ./backups/autobom-20261203 --dry-run --prune-objects
pnpm restore -- --from ./backups/autobom-20261203 --yes --prune-objects
```

常用参数与行为约定：

- **依赖要求**：运行命令的机器需要与服务端大版本一致的 PostgreSQL 16 客户端（`pg_dump` 与 `psql`）；可通过 `--pg-bin <目录>` 或环境变量 `PG_BIN_DIR` 指定路径。应用镜像里没有这两个工具，容器部署要用这套命令，得在一台装了 PostgreSQL 16 客户端、能连到数据库与对象存储的机器上执行（这一种做法还没有演练过，下面手动方式里的 `docker compose exec postgres pg_dump` 不受影响）。
- **备份包结构**：`manifest.json`（含应用版本、PG 版本、迁移条数、16 张核心表行数、每个对象的大小与 SHA-256，数据库口令绝不入文件）、`database.sql.gz`（纯文本 SQL 经流式 gzip 压缩）、`objects/`（按原 `storage_key` 存放全部对象）。
- **防误操作守卫**：未传 `--yes`（且非 `--dry-run` / `--verify-only`）时直接拒绝执行；恢复前强制先跑 SHA-256 校验，任意文件损坏或 manifest 含非法相对路径都会在动目标库之前中止；恢复完成后自动逐表对比 16 张核心表行数与迁移状态，不一致则以非零退出码告警。
- **机器可读输出**：加 `--json` 可输出结构化 JSON，便于接入定时脚本或监控告警。
- **恢复期间停掉应用与 Worker**：恢复会清空目标库再还原，与下面手动方式里先 `stop web worker` 是同一个道理。源码方式运行的部署先停掉应用与 Worker，恢复之后再启动。
- **恢复不动备份包之外的对象**：对象存储里不在备份包里的对象（访客在备份之后上传的文件）会留下来，成为没有行数据对应的孤儿文件；数据维护台的孤儿清理对 7 天内的新文件有宽限期，不会马上收走。要把环境重置到备份那一刻，加 `--prune-objects`：恢复并逐表核对通过之后，列出对象存储里 `raw/` 下不在这份备份包里的对象并删除。备份包里的对象与 `raw/` 之外的对象（导出结果等）不动，`--dry-run` 只列出不删。备份时跳过了对象、逐表核对没有通过、或者对象超过 200,000 个一次列不完时不清，并在输出里说明；清理中有删除失败时退出码非零。
- **实测演练基线（2026-12-03）**：对包含 73,890 条物料、10,744 条 BOM 行、12,209 条审计、28 条迁移与 1,012 个对象文件（53.90 MB）的完整库执行 `pnpm backup`（261.5 MB SQL 压缩至 30.28 MB）并在空库上执行 `pnpm restore -- --yes`，恢复与逐表校验总耗时 12.97 秒，16 张核心表行数与迁移记录全部一致，结构漂移为 0。
- **演示库上的重置演练（2026-12-08）**：对载入了演示数据的库（73,780 条物料、1,385 条 BOM 行、8 个对象共 1.26 MB）执行 `pnpm backup` 约 4 秒（SQL 250 MB，压缩后 31 MB）。之后在这份库的一份副本上做过 20 人浏览、20 人同时上传的压测，多出 40 个对象；对它执行 `pnpm restore -- --yes --prune-objects` 用了 10–13 秒：逐表核对与迁移记录一致，清掉那 40 个对象（约 6.0 MB），对象目录回到 8 个。演练是在源码方式的生产模式上做的，没有在容器里做过。

如果不方便在宿主机安装 PostgreSQL 16 客户端，也可以沿用下面的 Docker Compose 原生命令分步备份。

### 数据库（Docker Compose 手动方式）{#backup-db}

```bash
# 逻辑备份（推荐，跨版本可恢复）
docker compose -f docker-compose.prod.yml --env-file .env.production \
  exec -T postgres pg_dump -U autobom -d autobom -Fc -f /tmp/autobom-backup.dump

# 先拷出来再入档
docker compose -f docker-compose.prod.yml --env-file .env.production \
  cp postgres:/tmp/autobom-backup.dump ./backups/autobom-$(date +%F).dump
```

`-U`、`-d` 后面分别是 `.env.production` 里的 `POSTGRES_USER`、`POSTGRES_DB`（默认都是 `autobom`）。建议每天一次、保留 30 天，并把备份文件存到**另一台机器或对象存储**上。

### 对象存储 {#backup-storage}

RustFS 把对象以文件形式放在 `object_data` 数据卷里。最省事、也不依赖任何特定工具的做法是直接备份这个卷：

```bash
mkdir -p backups
# 卷的完整名字带项目前缀，用 docker volume ls | grep object_data 确认
docker run --rm -v autobom_object_data:/data:ro -v "$PWD/backups:/backup" alpine \
  tar czf /backup/objects-$(date +%F).tgz -C /data .
```

在线备份对「正在写入的文件」不保证一致，稳妥的做法是先停掉会写对象存储的两个服务：

```bash
docker compose -f docker-compose.prod.yml --env-file .env.production stop web worker
# ……执行上面的 tar 命令……
docker compose -f docker-compose.prod.yml --env-file .env.production start web worker
```

也可以用任意 S3 客户端按对象同步（例如 AWS CLI 的 `aws --endpoint-url http://<地址>:9000 s3 sync s3://autobom ./backups/autobom`，或 rclone），好处是能同步到另一台机器或云上的对象存储。控制台端口只绑定在宿主机的回环地址上，在服务器本机执行即可。

### 恢复对象存储 {#restore-storage}

```bash
docker compose -f docker-compose.prod.yml --env-file .env.production stop web worker rustfs
docker run --rm -v autobom_object_data:/data -v "$PWD/backups:/backup:ro" alpine \
  sh -c 'find /data -mindepth 1 -delete && tar xzf /backup/objects-2026-11-25.tgz -C /data'
docker compose -f docker-compose.prod.yml --env-file .env.production up -d
```

## 恢复 {#restore}

```bash
# 停掉会写库的服务
docker compose -f docker-compose.prod.yml --env-file .env.production stop web worker

# 恢复数据库（会覆盖现有数据）
docker compose -f docker-compose.prod.yml --env-file .env.production \
  cp ./backups/autobom-2026-11-25.dump postgres:/tmp/restore.dump
docker compose -f docker-compose.prod.yml --env-file .env.production \
  exec -T postgres pg_restore -U autobom -d autobom --clean --if-exists /tmp/restore.dump

# 重新启动
docker compose -f docker-compose.prod.yml --env-file .env.production start web worker
```

数据库与对象存储要恢复到**同一个时间点**：行数据指向的对象文件必须还在，否则 BOM 详情能打开但原始文件与导出结果下载不了。

:::tip 定期做恢复演练
没有被恢复验证过的备份不算备份。建议每季度在测试环境用最近的备份文件完整恢复一次，并记录耗时。
:::
