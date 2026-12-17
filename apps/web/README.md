# AutoBOM Web

Payload + Next.js App Router 生产化重构版本。

## 本地启动

```bash
pnpm install
docker compose up -d
pnpm seed:dev
pnpm import:materials:fast -- --file <物料库.xlsx>   # 物料库是业务数据、不随公开仓库提供，文件用自己的
pnpm --dir apps/web dev
pnpm --dir apps/web worker
```

默认服务：

- Web / Payload CMS：`http://localhost:3000`
- Payload 管理后台：`http://localhost:3000/admin`
- 对象存储控制台（RustFS）：`http://localhost:9001`，账号 `autobom-dev` / `autobom-dev-secret`

`pnpm seed:dev` 会初始化本地开发账号、系统角色和客户基础数据。默认管理员账号为
`admin@autobom.local`，默认密码为 `AutoBOM@123456`；可通过
`AUTOBOM_ADMIN_EMAIL` 和 `AUTOBOM_ADMIN_PASSWORD` 覆盖。

如果本机 `5432` 已被其他项目占用，请先在 `apps/web/.env` 中把
`DATABASE_URL` 指向当前 AutoBOM Postgres 端口，例如
`postgres://postgres:postgres@127.0.0.1:15432/autobom`，再执行 seed 和物料导入。

## 常用命令

```bash
pnpm dev
pnpm build
pnpm worker
pnpm migrate:create
pnpm migrate
pnpm seed:dev
pnpm migrate:legacy -- --plan    # 旧数据源文件检查（默认，只读）
pnpm migrate:legacy -- --apply   # 在隔离数据库执行迁移
pnpm migrate:legacy -- --verify  # 核验正式数据与来源任务
# 规则库在仓库的 json/ 下；物料库、真值表与示例 BOM 是业务数据、不随公开仓库提供，文件用自己的
pnpm import:rules -- --file ../../json/base_class.json
pnpm import:materials:fast -- --file <物料库.xlsx>
pnpm import:truth -- --file <真值表.xlsx>
pnpm import:bom -- --file <BOM.xlsx> --customer <客户 ID>
pnpm verify:fixtures
pnpm e2e:install
pnpm verify:release
```

## 版本与基线

旧数据迁移的执行顺序和保护条件见 `docs/legacy-migration-runbook.md`。

- 当前 Web 版本：`0.4.0`
- 固定包管理器：`pnpm@10.34.4`
- 首次执行 E2E / `verify:release` 前请先运行：`pnpm e2e:install`
- 发版基线与验证记录：`docs/releases/`

## 生产注意

- BOM / 物料库 / 真值表导入当前统一仅支持 `xlsx` 和 `xlsm`，不接受旧版 `xls`。
- 生产环境设置 `PAYLOAD_DB_PUSH=false`，部署前执行 Payload migration。
- 阿里云短信需要补充 `ALIYUN_SMS_SIGN_NAME` 和 `ALIYUN_SMS_TEMPLATE_CODE` 后才会真实发送。
- 邮箱、阿里云 RAM、S3 凭据只放运行环境变量，不写入 Git。
