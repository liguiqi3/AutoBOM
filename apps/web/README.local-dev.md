# 本地隔离开发与验证（无 Docker）

适用于没有 Docker / 本地 PostgreSQL 的 Windows 开发机。所有依赖隔离在仓库内部，不安装系统服务、不需要管理员权限。

## 1. 依赖（仓库内隔离）

```bash
# pnpm shim 安装到仓库内 .corepack-bin/（已 gitignore），配合 package.json 锁定的 pnpm@10.34.4
corepack enable --install-directory <仓库根>/.corepack-bin
export PATH=<仓库根>/.corepack-bin:$PATH
corepack pnpm install
```

## 2. 便携 PostgreSQL（.local-infra/，已 gitignore）

```bash
mkdir -p .local-infra && cd .local-infra
# 从 EDB 下载便携二进制（与 docker-compose 的 postgres:16 对齐）
curl -sS -o pg.zip "https://get.enterprisedb.com/postgresql/postgresql-16.9-1-windows-x64-binaries.zip"
unzip -q pg.zip && rm pg.zip        # 解压出 pgsql/
./pgsql/bin/initdb.exe -D "D:/<仓库根>/.local-infra/pgdata" -U autobom -A trust -E UTF8 --locale=C
```

启停脚本（已入库 `scripts/local-infra/pg-start.sh` / `pg-stop.sh`）：

```bash
sh scripts/local-infra/pg-start.sh
.local-infra/pgsql/bin/createdb.exe -p 5433 -U autobom autobom   # 仅首次
sh scripts/local-infra/pg-stop.sh
```

实例仅监听 `127.0.0.1:5433`，trust 认证，仅供本地开发/测试，不入库。

## 3. 环境变量（apps/web/.env，已 gitignore）

```env
DATABASE_URL=postgres://autobom@127.0.0.1:5433/autobom
PAYLOAD_SECRET=<任意长随机串>
PAYLOAD_DB_PUSH=false  # 表结构只经 pnpm migrate；即使设成 true，也只对库名以 _push 结尾的一次性库生效
REDIS_URL=redis://127.0.0.1:6379
```

邮件与短信的提供方在 `config/messaging.json` 里选，仓库默认是 mock（不出网，只记进发件箱与日志）；未配置 S3 时对象存储退化为本地 `storage/objects/`。

## 4. 真实链路冒烟（2026-09-15 实测通过）

```bash
corepack pnpm --dir apps/web run seed:dev
# 物料库、真值表与示例 BOM 是业务数据、不随公开仓库提供：下面用到它们的三条用自己的文件
corepack pnpm --dir apps/web run import:rules -- --file ../../json/base_class.json
corepack pnpm --dir apps/web run import:materials:fast -- --file "../../1_Material_Lib_performance_parameter_standlization.xlsx"
corepack pnpm --dir apps/web run import:truth -- --file "../../BOM Truth Tabulate Lib.xlsx"
corepack pnpm --dir apps/web run demo:bom -- --file <一份示例 BOM.xlsx> --customer <客户编码>
corepack pnpm --dir apps/web run test:int
```

实测结果（2026-09-15，用的是自己的规则库、物料库、真值表与一份 49 行的示例 BOM）：规则 41 条、物料 73,780 行、真值 568 条入库；样本 49 行全部 valid，输出 215 行转化结果；真值增强命中 147 个候选（10 个类别确认加权）；`test:int` 16/16 通过。

## 5. 便携 Redis（队列链路，2026-09-16 实测可用）

```bash
# 下载 tporadowski Redis 5.0.14.1 便携版到 .local-infra/redis/（gitignored）
curl -sSL -o .local-infra/redis/redis.zip "https://github.com/tporadowski/redis/releases/download/v5.0.14.1/Redis-x64-5.0.14.1.zip"
unzip -o -d .local-infra/redis .local-infra/redis/redis.zip
sh scripts/local-infra/redis-start.sh     # 端口 16379，仅本机，无持久化
# apps/web/.env: REDIS_URL=redis://127.0.0.1:16379
pnpm worker
```

BullMQ 5.66 在 Redis 5.0.14 上正常工作（启动时有"建议 6.2+"告警，不影响 add/consume/wait）。
三条队列已实测：import（规则导入幂等复用版本）、matching（rerun 完成统计回写）、export（rerun 后自动入队导出并写审计）。

## 6. 已知限制

- 便携 Redis 5.0 为社区移植版，生产仍应使用 Redis 7（docker compose 提供）。
- Playwright e2e 还需下载 chromium（`pnpm --dir apps/web e2e:install`）。
