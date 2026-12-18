---
title: 公共 API v1 与企业系统集成（Odoo / Jira / Confluence）
description: "通过 API Key、Headless BOM 转化接口、Odoo PLM 插件以及 Jira / Confluence 连接器将 AutoBOM 接入企业工程链路。"
sidebar_position: 12
---

AutoBOM 提供完整的 **API-First / Headless** 开放接口（`/api/v1/*`）与 **OpenAPI 3.1.0** 机器可读规范（`GET /api/v1/openapi.json`），支持第三方 ERP、PLM（含 Odoo PLM）、MES、CI/CD 流水线以及 Jira / Confluence 无需打开浏览器即可完成后台 BOM 自动标准化转化。

本页讲怎么把 AutoBOM 接进企业链路。接口的逐个说明、作用域、限流与额度、幂等与去重、错误格式这些使用规范见[开放 API 使用规范](/api/open-api)。

## 1. API Key 认证与限流

在 Payload 管理后台打开 `/admin/integrations`（需 `roles.manage` 权限）签发 API Key：

- 完整密钥（`abk_live_...`）仅在签发响应展示一次，数据库仅保存前缀与 SHA-256 哈希。
- 调用时通过 `Authorization: Bearer abk_live_...` 或 `X-API-Key: abk_live_...` 传参。
- 每个密钥可限定作用域（`boms:read`、`boms:write`、`materials:read`、`materials:write`、`deliveries:read`、`deliveries:write`、`reports:read`、`webhooks:manage`、`reviews:write`，各自对应哪个权限点见[开放 API 使用规范](/api/open-api#scopes)）、客户范围（与绑定账号范围取交集）与每分钟限流配额（响应返回 `X-RateLimit-Limit` / `X-RateLimit-Remaining` / `Retry-After`）。
- 每个密钥还可以设每日转化额度（留空表示不限），按天的用量见第 2.7 节。

## 2. Headless 后台 BOM 自动转化

### 2.1 结构化 JSON 实时 / 落库转化（`POST /api/v1/convert`）

直接调用物料库（标准的物料库工作簿有七万多条物料，部署时导入，之后还可以继续导入）、客户真值表与已发布规则版本。匹配用的永远是**当前库里**的物料，不是导入用的那份文件：

- `persist: false`：结果不落库的实时匹配（单次最多 500 行）。
- `persist: true` + `Idempotency-Key` 请求头：原子落库并生成完整匹配运行与候选记录，网络重试安全幂等。

超过 500 行、或者不想在请求里等匹配跑完时，改用下面的异步接口：JSON 行走 2.3，Excel 文件走 2.2。

### 2.2 原始 Excel 大文件异步转化（`POST /api/v1/boms/import`）

以 `multipart/form-data` 上传 `.xlsx` / `.xlsm` 文件与 `customerCode`（或 `customerId`），可带 `versionLabel`（版本标识，不给时用文件名）等可选字段，经 PostgreSQL 事务外箱入队并返回 `202 Accepted` 与 `jobId`：

1. 轮询 `GET /api/v1/jobs/{jobId}` 直至 `status = completed`（任务完成后响应里的 `bomFileId` 就是结果 BOM，`bomStatus` 是它的转化状态，`result` 是结果摘要；也可以订阅出站 Webhook `bom.import.completed`，见第 5 节）。同一文件对同一客户重复上传不会创建新任务，而是返回 `duplicate: true` 与既有的 `bomFileId`。
2. 调用 `GET /api/v1/boms/{bomFileId}/export?format=json|odoo_json|odoo_csv` 获取标准化结果（`odoo_csv` 返回 CSV 文本）。

### 2.3 结构化 JSON 异步转化（`POST /api/v1/convert/async`）

同步接口单次最多 500 行、要在请求里等匹配跑完；行数多、或者想把转化交给后台（夜间批处理、PLM 发布新版本时触发）时用这个接口。请求体里 `rows` 的行结构与同步接口相同，另可带 `conversionProfileId` / `matchingProfileId` / `exportTemplateId`、归属项目 `projectId`、换版沿用的基准 BOM `carryOverFromBomId`；单次最多 10,000 行，要求 `boms:write` 作用域。行上可带 `rowNo`：同一请求里不能重复（没给的按顺序从 1 开始编号，补出来的与显式给的相同也算重复，返回 422）。

1. 服务端受理后返回 `202 Accepted` 与 `jobId`、`statusUrl`、`rowCount`、`invalidRows`（缺少可匹配字段 `manufacturerPN` / `customerPartNumber` / `description` 的行号：这些行只进暂存、不参与匹配），然后由后台跑**与 Excel 上传完全相同的流水线**：暂存 → 正式行 → 匹配 → 按导出模板自动导出 → 进入复核队列 → 通知。生成的 BOM 在工作台里与上传的 BOM 一样可以复核、换版对比、重试、回滚、同步到外部系统。
2. 轮询 `GET /api/v1/jobs/{jobId}`：`inputFormat` 为 `json`，完成后 `result` 是结果摘要（`bomFileId`、`rowCount`、`matchedRows`、`pendingRows`、`conversionFileId`）；或者订阅出站 Webhook `bom.import.completed` / `bom.import.failed`（见第 5 节）。
3. 取结果：`GET /api/v1/boms/{bomFileId}/export?format=json|odoo_json|odoo_csv`。行上带的 `externalLineId` 会原样回到导出结果里，外部系统据此对回自己的行（Odoo 插件就是这么用的）。

**幂等与去重**：同一个客户下带相同 `Idempotency-Key` 的请求（不论内容是否变化）只受理一次；不带键时按请求内容去重；同一个键并发到达两次也只受理一次。重复请求返回 `200` 与 `duplicate: true`，`jobId` / `jobStatus` 指向既有任务，任务已完成时另带 `bomFileId`——网络重试时照常继续轮询即可。内容与既有任务完全相同（同一客户、同一 `versionLabel`、同样的行）的请求，即使换了键，也返回既有任务；想用相同的内容重新转化（比如物料库或规则更新之后），换一个 `versionLabel`，或者在工作台里对结果 BOM「重跑匹配」。

### 2.4 批量元器件标准化推荐（`POST /api/v1/materials/match`）

供外部 EDA / PLM 物料申请表单按料号、描述、封装实时检索 Top-K 标准化元器件候选（单次最多 100 条）。

### 2.5 一键全链路外部联动（`POST /api/v1/integrations/sync-all`）

把一份已转化的 BOM 依次同步到该客户**全部已启用**的 Odoo / Jira / Confluence 连接，一次调用返回逐连接结果（`total` / `succeeded` / `failed` / `results`）。单个连接失败**不会中断**其余连接，失败原因逐项写在 `results[].error` 里；全程写入追溯台账与审计日志。BOM 详情页外部系统集成条上的「一键同步全部」按钮走的就是这个接口。

### 2.6 官方客户端 SDK（零依赖）

仓库自带两套零依赖 SDK，封装了上述全部接口（含 API Key 认证、限流自动重试、幂等键、任务轮询与重复上传识别），位于 `integrations/sdk/`：

- **Python**（`integrations/sdk/python/autobom/`，仅标准库，Python 3.8+）
- **Node.js / TypeScript**（`integrations/sdk/node/index.ts`，仅内置 `fetch`，Node 18+）

```python
from autobom import AutoBOMClient

client = AutoBOMClient("https://autobom.example.com")  # 读取环境变量 AUTOBOM_API_KEY
result = client.convert(customer_code="ACME", rows=[{"refdes": "C1", "manufacturerPN": "GRM188R71C104KAALD"}])
print([row["materialCode"] for row in result["rows"] if row["matched"]])

# 需要把结果同步到 Odoo / Jira / Confluence 时，先落库拿到 bomFileId（persist=True 必须带幂等键）
persisted = client.convert(customer_code="ACME", persist=True, idempotency_key="order-2026-0001",
                           rows=[{"refdes": "C1", "manufacturerPN": "GRM188R71C104KAALD"}])
summary = client.sync_all(persisted["bomFileId"])

# 行数多或想交给后台：异步转化（单次最多 10000 行），等任务完成再导出
accepted = client.convert_async(customer_code="ACME", version_label="MAINBOARD-V4", idempotency_key="order-2026-0002",
                                rows=[{"refdes": "C1", "manufacturerPN": "GRM188R71C104KAALD", "externalLineId": "501"}])
job = client.wait_for_job(accepted["jobId"])   # job["result"] 是结果摘要；job["bomFileId"] 可直接导出

# Odoo 清单（mrp.bom）：同步接口单次最多 500 行，超过时走异步接口，完成后取 odoo_json 导出
odoo = client.convert_odoo_bom_async(
    {"bom_code": "MAINBOARD-V5", "lines": [{"line_id": 501, "product_code": "RAW-CAP", "manufacturer_pn": "GRM188R71C104KAALD"}]},
    customer_code="ACME")
odoo_bom = client.export_bom(client.wait_for_job(odoo["jobId"])["bomFileId"], fmt="odoo_json")
```

重复上传同一份 Excel 时（同文件、同客户的 BOM 已经建出来了）服务端不会创建新任务，SDK 抛出 `AutoBOMDuplicateError`（携带既有 `bomFileId`），避免误以为发起了新任务；上一个任务还在排队时重传会再受理一个任务（见[开放 API 使用规范](/api/open-api#bom-import)）。异步转化重复提交时 SDK 不抛错，返回的对象里 `duplicate` 为 `True`、`jobId` 指向既有任务。完整示例与异常类型见 `integrations/sdk/README.md`。

### 2.7 用量统计与每日转化额度 {#usage}

每个密钥的调用量按天记着（一个密钥一天一行）。「一天」按环境变量 `API_USAGE_TIMEZONE` 的自然日计算，默认 `Asia/Shanghai`。

| 计数 | 什么时候加一 |
| --- | --- |
| 请求数、各接口请求数 | 密钥鉴权通过一次记一次（`GET /api/v1/usage` 与 `GET /api/v1/usage/export` 自己也算）；接口名是「方法 路径」，例如 `POST /api/v1/convert` |
| 被限流 | 超过每分钟限流（429） |
| 被拒绝 | 密钥已吊销或已过期、缺作用域、绑定账号停用或没有相应权限 |
| 转化次数、转化行数 | `POST /convert`、`/convert/async`、`/boms/import`、`/integrations/odoo/convert-bom`、`/integrations/odoo/convert-bom/async` 受理一次记一次 |

关于转化次数：

- 幂等重放（相同内容、相同 `Idempotency-Key`、相同文件）与失败的请求不占额度。
- 名额在接口确认「这次不是重放」之后才占：额度用完之后，重放照样返回既有的结果，新的转化才会被拒。
- 异步接口受理即计数，任务在后台后来失败不退。
- Excel 文件导入受理时还不知道行数：转化次数先加一、行数按 0 计，后台任务跑完时把实际转化的行数补到受理那一天的用量上（任务失败就不补）。

**每日转化额度**：签发密钥时填「每日转化额度」（1 到 1000000 之间的整数，留空表示不限），之后可以在 `/admin/integrations` 密钥表的操作列里调整，谁改的、从多少改到多少都留审计。额度用完后，上面五个转化接口返回 `429`：

```json
{
  "success": false,
  "message": "这把 API 密钥今天的转化额度已用完，等到下个自然日恢复，或请管理员调整额度。",
  "code": "quota_exceeded",
  "details": {
    "limit": 100,
    "used": 100,
    "day": "2026-12-05",
    "timeZone": "Asia/Shanghai",
    "resetsAt": "2026-12-05T16:00:00.000Z",
    "retryAfterSec": 36000
  }
}
```

响应头 `Retry-After` 是距离额度重置的秒数。两套 SDK 按 `code` 分辨这种错误，抛 `AutoBOMQuotaExceededError`，并且**不会自动重试**——额度要到下个自然日才恢复，等下去没有意义；普通的限流 429 仍按 `Retry-After` 自动重试。

**额度提醒**：后台每 30 秒看一遍今天有用量、启用的、设了额度的密钥。今天的转化次数到了提醒阈值（默认 80% 与 100%，见环境变量 `API_USAGE_QUOTA_ALERT_THRESHOLDS`）时，给密钥绑定的账号发一条站内通知加一封邮件：到 80% 是「快用完了」，到 100% 是「已用完」。同一档在同一天、同一个额度下只提醒一次；一次跨过几档时只发最高的那一档（额度很小的时候 80% 与 100% 可能同时到，这时只收一句「已用完」）；额度调整之后同一档会再提醒一次。密钥绑定的账号不存在或已停用时不提醒。

**查用量**：`GET /api/v1/usage?days=7`（1 到 90 天，默认 7）。任何作用域的密钥都可以查，只能查到自己的；登录后调用时看自己名下全部密钥的。

```json
{
  "success": true,
  "data": {
    "timeZone": "Asia/Shanghai",
    "today": "2026-12-05",
    "quotaResetsAt": "2026-12-05T16:00:00.000Z",
    "days": 7,
    "limits": { "rateLimitPerMinute": 120, "dailyConversionQuota": 1000 },
    "todayUsage": {
      "day": "2026-12-05",
      "requests": 42,
      "conversions": 12,
      "convertedRows": 1800,
      "rateLimited": 0,
      "denied": 1,
      "endpoints": { "POST /api/v1/convert": 11, "GET /api/v1/usage": 2 }
    },
    "totals": { "requests": 210, "conversions": 70, "convertedRows": 9600, "rateLimited": 3, "denied": 2 },
    "history": [{ "day": "2026-11-29", "requests": 30, "conversions": 10, "convertedRows": 1400, "rateLimited": 0, "denied": 0, "endpoints": {} }],
    "endpoints": { "POST /api/v1/convert": 60, "GET /api/v1/jobs/:id": 80 },
    "quotaAlerts": ["80"]
  }
}
```

`history` 从旧到新每天一项（字段同 `todayUsage`），没有记录的日子补 0；`totals` 是统计窗口内的合计；`quotaAlerts` 是今天已经提醒过的阈值（没有提醒过是空数组）。登录后调用时 `data` 里没有 `limits`、`todayUsage`、`endpoints`，换成 `keys`：自己名下的每把密钥各带 `keyId`、`name`、`keyPrefix`、`isActive`、`dailyConversionQuota`、`todayUsage`、`totals`、`recordedDays`（窗口内有记录的日子）与 `quotaAlerts`。

```python
usage = client.get_usage(days=7)
print(usage["todayUsage"]["conversions"], "/", usage["limits"]["dailyConversionQuota"])
try:
    client.convert(customer_code="ACME", rows=rows)
except autobom.AutoBOMQuotaExceededError as err:
    print("今日额度已用完：", err.used, "/", err.limit, "于", err.resets_at, "恢复")
```

**导出 CSV**：`GET /api/v1/usage/export?days=30` 按同样的口径导出成 CSV：UTF-8 带 BOM、CRLF 换行，Excel 可以直接打开；以 `=`、`+`、`-`、`@` 开头的文本前面补了单引号，不会被表格软件当成公式。密钥鉴权导出这把密钥逐日的用量（各接口的请求数每个接口一列，没有记录的日子补 0）；登录后调用导出自己名下全部密钥的（每个有记录的日子一行）。响应头 `Content-Disposition` 带文件名 `autobom-api-usage-<范围>-<天数>d.csv`。SDK 返回去掉 BOM 的文本：

```python
csv_text = client.export_usage(days=30)
with open("usage.csv", "w", encoding="utf-8-sig", newline="") as handle:   # 用 Excel 直接打开时带上 BOM
    handle.write(csv_text)
```

```ts
const csv = await client.exportUsage({ days: 30 })
writeFileSync('usage.csv', '\uFEFF' + csv)
```

**在工作台里看**：密钥的主人在「账号安全 → 我的 API 用量」（`/account/api-usage`）看自己名下全部密钥的额度、今日用量与近 7 天逐日的数，并能导出近 7 / 30 / 90 天；额度提醒的通知也指向这一页。管理人员在 `/admin/integrations` 的用量面板里导出全体密钥近 30 天（接口是 `GET /api/admin/api-keys/usage/export`，需要「进入后台」权限点），密钥表里多一列「今日已提醒」。

用量明细默认保留 400 天（环境变量 `API_USAGE_RETENTION_DAYS`，`0` 表示一直保留），过了保留期的由后台任务分批清理，每次清理留一条审计（动作 `prune_api_usage`）。

## 3. Odoo PLM / MRP 集成

AutoBOM 提供两种接入模式，均复用现有标准化元器件库：

1. **安装官方参考插件**：仓库内置标准 Odoo 17/18 插件 `integrations/odoo/autobom_plm_connector/`，放入 Odoo `addons_path` 并配置服务器地址与 API Key 后，在 `mrp.bom` 表单点击 **Convert with AutoBOM** 即可一键标准化并回写 `product.product` 与 `mrp.bom.line`。清单超过 500 行时插件自动改走异步接口（见下）：在请求里等得到结果就当场写回，等不到时记下任务号，由 **Apply AutoBOM Result** 按钮或每 2 分钟一次的定时任务写回；任务失败时原因留在 Chatter 里。插件的 API Key 需要 `boms:write` 与 `boms:read` 两个作用域。升级插件：用新版本的目录覆盖 `addons_path` 里的那一份，更新应用列表后在 Odoo 里点「升级」，或执行 `odoo-bin -d <数据库名> -u autobom_plm_connector --stop-after-init`。
2. **直连 API 与 JSON-RPC 2.0**：
   - `POST /api/v1/integrations/odoo/convert-bom`：直接接收 Odoo `mrp.bom` JSON 并输出 `odoo.mrp.bom.v1` 载荷（含 `products_to_upsert` 与 `bom_line_ids`），传 `pushBack: true` 可通过 JSON-RPC 2.0 自动写回 Odoo。要在一次请求里等匹配跑完，**单次最多 500 行**；超过时返回 413，并提示改用下面的异步接口。
   - `POST /api/v1/integrations/odoo/convert-bom/async`：入参与同步接口相同，交给后台流水线（单次最多 10,000 行）。受理后返回 `202` 与 `jobId`；轮询 `GET /api/v1/jobs/{jobId}`，完成后取 `GET /api/v1/boms/{bomFileId}/export?format=odoo_json`——形状与同步接口返回的 `odooBom` 相同，清单行的 `line_id` 出现在每行的 `external_line_id` 里。传 `pushBack: true` 与 `connectionId` 时（另需 `deliveries:write` 作用域与 `bom.export` 权限），转化完成后自动经事务外箱推送到指定 Odoo 连接，结果见任务详情里的 `autoSync` 字段。幂等与去重的口径同 2.3，重复请求返回 `200`、`duplicate: true` 与指向 odoo_json 导出的 `exportUrl`。要求 `boms:write`，查看任务与取结果另需 `boms:read`。
   - `POST /api/v1/integrations/odoo/push`：将已转化 BOM 推送至 Odoo `mrp.bom`，字段对齐 Odoo 17 / 18 的真实模型：成品按 `default_code` 对应 `product.template`（不存在则创建，`type = consu`），子件先确保 `product.product` 存在再写 `bom_line_ids`，未匹配的行不会写入 Odoo。同一连接对同一份 BOM **幂等**：首次推送 `create`，之后重推按追溯台账记下的 `mrp.bom` id 原地 `write` 并整批替换行（远端已删除则重新创建），响应里的 `action` 为 `created` 或 `updated`。
   - `POST /api/v1/integrations/odoo/eco-diff`：计算两版 BOM 的 Odoo `mrp.eco` 工程变更差异（`add` / `remove` / `update` / `refdes_move`）。

## 4. Jira 与 Confluence 知识库打通

在 `/admin/collections/integration-connections` 新建连接（`secretEnvKey` 仅填环境变量名，密钥绝不入库；默认 `mock` 模式可离线演练）：

- **Jira（REST v3 + 入站 Webhook）**：调用 `POST /api/v1/integrations/jira/issues`（或在 BOM 详情页点击按钮）将未匹配与待补库清单自动建单至 Jira（含 ADF 富文本、优先级映射与复核台直达链接）；在 Jira 配置出站 Webhook 指向 `POST /api/v1/integrations/jira/webhook`（通过 `JIRA_WEBHOOK_SECRET` 校验 HMAC-SHA256）即可将工单状态变更回流至 `external-links` 追溯台账。建单是**幂等**的：同一连接对同一份 BOM 已有未关闭工单时原地更新标题与正文（HTTP 200、`action = updated`），只有首次或远端工单已关闭（经 Webhook 回流得知）时才新建（HTTP 201、`action = created`），重跑一键同步不会反复建单。
- **Confluence（REST v2 知识库）**：调用 `POST /api/v1/integrations/confluence/publish` 将 BOM 转化质量报告、未匹配补库表与可选 ECO 差异发布至指定 Space（正文是 Confluence 的 Storage 格式）；首次发布新建页面（HTTP 201、`action = created`），重复发布同一 BOM 时按追溯台账自动递增版本号原地更新页面（HTTP 200、`action = updated`）。

BOM 详情页的外部系统集成条上，这些同步按钮只对有 `bom.export` 权限的账号显示；没有该权限的账号只看得到已有的追溯徽标。

所有把 BOM 内容写出 AutoBOM 的调用（本节的 Jira 建单、Confluence 发布，以及第 3 节的 Odoo 推送、`pushBack` 回写和一键同步）都要求 API Key 带 `deliveries:write` 作用域（同时账号要有 `bom.export` 权限）；`pushBack` 回写因为必然落库，另需 `boms:write`。

### 4.1 转化完成后的自动联动

在 `/admin/collections/integration-connections` 的任意 Odoo / Jira / Confluence 连接上开启 **转化完成后自动同步**（`autoSyncOnComplete`，默认关闭）后：

- 开关由关变开时自动记录 **开启人**（`autoSyncEnabledBy`）与开启时间；之后修改连接的其它设置不覆盖开启人，关闭开关即清空。
- 该客户范围内（未限定客户时为全部客户）的任意 BOM 转化完成时，Worker 在同一个事务里将任务置为完成并向事务外箱写入 `export-queue` 的 `auto-sync-bom` 任务；执行时以开启人的身份校验 `bom.export` 权限、账号启用状态与客户范围，单个连接失败不中断其余连接。
- 自动同步写入的追溯记录在 `external-links.metadata.trigger` 中标为 `auto`（BOM 详情同步条展示「自动」标），同步结果摘要回写到任务的 `autoSync` 字段（`GET /api/v1/jobs/{jobId}` 与任务详情页可见），记审计 `sync_external_auto`，并向开启人发送站内通知（`external_sync_completed` / `external_sync_failed`）。
- **失败连接一键重试与可观测性**：当部分或全部连接失败时，有 `bom.export` 权限的操作人可在任务详情页点击「重试失败连接」或调用 `POST /api/v1/jobs/{jobId}/retry-auto-sync`（需要 `deliveries:write` 作用域，可传 `connectionIds` 仅重试子集），系统保留已成功目标、以当前操作人身份重跑失败目标并更新摘要与审计 `retry_external_auto_sync`。后台 `/admin/integrations` 展示近 24 小时 BOM 转化、自动联动、Webhook 成功率与 API Key 活跃度看板（数据接口 `GET /api/admin/integrations/metrics`），并提供一键「批量重放失败投递」（`POST /api/admin/webhook-deliveries/replay-failed`）；Worker 每分钟自动捞起进程重启遗留的超时 `pending` Webhook 投递进行补偿。

## 5. 出站 Webhook 事件

AutoBOM 在关键节点发出站 Webhook（在 `/admin/collections/webhooks` 订阅，可限定客户；负载带 HMAC-SHA256 签名，投递失败自动重试并留有投递记录），供 MES / ERP / PLM 等下游订阅。后台自动转化的调用方可以不轮询任务，等事件到了再取结果：

- `bom.import.completed`：一次 BOM 转化任务完成（Excel 上传与异步 JSON 转化都会发）。`data` 里带 `jobId`、`bomFileId`、`versionLabel`、`inputFormat`（`excel` / `json`）、`rowCount`、`matchedRows`、`pendingRows`、`openRows`、`conversionFileId`。
- `bom.import.failed`：任务重试用尽后仍然失败（队列自动重试的中间几次不发，避免调用方先收到「失败」又收到「完成」）。`data` 里带 `jobId`、`reason`、`attempt`。
- `bom.export.completed`：按导出模板生成结果文件完成。`data` 里带 `bomFileId`、`storedFileId`、`filename`、`rows`、`openRows`、`draft`（还有待处理行时为 `true`，这是一份草稿结果）。
- `integration.sync.completed`：某个连接同步成功（Odoo BOM / Jira 工单 / Confluence 页面），`data` 里带 `provider`、`bomFileId`、`trigger`（`manual` / `auto`）与外部记录标识。
- `integration.sync.failed`：`sync-all` 汇总或自动联动有连接失败时触发，`data` 里带 `trigger` 与失败连接原因。
- `bom.review.approved` / `bom.review.rejected`：四眼审批通过 / 驳回；`bom.delivered`：交付包交付；`delivery.created`：交付包生成。

### 5.1 投递可靠性

出站 Webhook 事件都与它所描述的业务写入在**同一个数据库事务**里登记：`bom.import.completed`、`bom.import.failed`（只在后台重试用尽的最后一次登记，中间几次失败不登记，调用方不会先收到「失败」再收到「完成」）、`delivery.created`、`bom.delivered`、`bom.review.approved` / `bom.review.rejected`，以及连接同步结果 `integration.sync.completed`（与追溯台账、审计同事务）和 `integration.sync.failed`（自动联动的与任务摘要回写同事务，一键同步的与汇总审计同事务）。业务回滚时事件一并撤销；业务提交之后，即使 Worker 在发出请求之前被杀，事件也不会丢——Worker 重启后由队列继续投递，认领后崩溃的记录由每分钟的兜底任务接手。队列重试、重复入队、兜底任务与后台重放到达同一条待投递记录时，订阅方只会收到一次；订阅方仍应按负载里的 `id` 做幂等。

- 后台的重放不会破坏这一点：排队中或刚被认领的记录不能人工单条重发（返回 409，按钮旁显示原因），「批量重放失败投递」遇到这类记录计为「跳过」；兜底任务、批量重放与单条重放接手超时待发记录时，与队列走同一个认领约定。
- `bom.export.completed`：导出文件先写入对象存储、不在数据库事务里，所以这个事件在导出完成后的独立事务里登记。登记之后不会丢；但导出文件写成到事件登记之间进程被杀，会漏发这一个事件（文件本身已经生成，重新调用导出接口即可取回）。
- 自动联动的 `integration.sync.failed` 在这次联动结束、任务摘要落库时登记（每个失败的目标一条），不在单个目标失败的那一刻发出；失败连接重试成功后不再发失败事件。
- 审批事件带 `customerId`：只订阅某个客户的 Webhook 能收到该客户的审批结果。
- 例外：后台的「测试推送」是即时发送的测试工具，不经过事件外箱，只发给被测的那一个订阅（见第 6 节）。
- 以上事件都由 Worker（`pnpm worker`）投递。只启动应用、不启动 Worker 时，事件停留在待投递状态，导入、导出等后台任务同样不会执行。

## 6. 后台的集成运维接口 {#admin-ops}

后台的「开放集成控制台」（`/admin/integrations`）走下面这些接口。连接与订阅本身的增删改在 `/admin/collections/integration-connections` 与 `/admin/collections/webhooks`（Payload REST：读取要「进入后台」权限点，写入要「角色：管理」）。

| 接口 | 权限点 | 做什么 |
| --- | --- | --- |
| `GET /api/admin/integrations/metrics?hours=24` | 进入后台 | 近 N 小时（1 到 720，默认 24）的健康看板数据 |
| `POST /api/admin/integrations/connections/{id}/test` | 角色：管理 | 连通性检测 |
| `POST /api/admin/webhooks/{id}/test` | 角色：管理 | 测试推送 |
| `POST /api/admin/webhook-deliveries/replay-failed` | 角色：管理 | 批量重放失败投递 |
| `POST /api/admin/webhook-deliveries/{id}/retry` | 角色：管理 | 单条重放 |

### 6.1 健康看板数据 {#admin-metrics}

`GET /api/admin/integrations/metrics?hours=24`，只读、不写审计：

```json
{
  "success": true,
  "windowHours": 24,
  "generatedAt": "…",
  "conversions": { "total": 12, "completed": 11, "failed": 1, "apiJson": 5, "excel": 7 },
  "autoSync": { "totalJobs": 4, "completedJobs": 3, "partialJobs": 0, "failedJobs": 1, "queuedJobs": 0 },
  "externalLinks": { "totalInWindow": 6, "autoCount": 3, "manualCount": 3, "byProvider": { "odoo": 4, "jira": 2, "confluence": 0 } },
  "webhooks": { "total": 20, "delivered": 18, "failed": 1, "pending": 0, "stalePending": 1, "successRate": 94.7 },
  "apiKeys": { "total": 5, "active": 4, "usedInWindow": 2 },
  "connections": { "total": 3, "active": 3, "autoSyncEnabled": 1 }
}
```

`conversions` 是窗口内的 BOM 转化任务（`apiJson` 是异步 JSON 转化，`excel` 是 Excel 上传）；`autoSync` 是其中带自动联动摘要的任务按结果分布；`externalLinks` 是窗口内写入的追溯记录（按触发方式与外部系统分）；`webhooks.stalePending` 是排队超过 2 分钟仍未发出的投递数，`successRate` 是已送达占已结算（已送达加失败）的百分比，一条小数，没有已结算的投递时为 `null`；`connections` 是全量口径，不限定窗口。

### 6.2 连通性检测 {#admin-connection-test}

`POST /api/admin/integrations/connections/{id}/test`（无请求体）。按连接的类型各自探一下：

| 连接 | 探测方式 | 成功时 `status` |
| --- | --- | --- |
| `mock` 模式（或地址以 `mock://` 开头） | 不发任何请求 | `MOCK OK (odoo)` |
| Odoo | JSON-RPC `common.authenticate`（要配了 `config.db` 与 `config.username`） | `LIVE OK (uid=2)` |
| Jira | `GET /rest/api/3/myself` | `LIVE OK (Jira v3)` |
| Confluence | `GET /wiki/api/v2/spaces?limit=1` | `LIVE OK (Confluence v2)` |

```json
{ "success": true, "ok": true, "connectionId": "…", "type": "odoo", "mode": "live", "status": "LIVE OK (uid=2)", "testedAt": "…" }
```

结果回写到连接的「最近检测时间」与「最近状态」。凭据只从环境变量读（连接上只记变量名 `secretEnvKey`）。

| 状态码 | 原因 |
| --- | --- |
| `401` | 没登录；或 Odoo 认证失败 |
| `403` | 没有「角色：管理」权限点 |
| `404` | 连接不存在 |
| `422` | 连接已停用；生产直连模式没配凭据的变量名，或那个环境变量没有设置；Odoo 连接缺少 `config.db` 或 `config.username` |
| `502` | 上游返回错误（HTTP 失败，或 Odoo 返回 error），或没有应答（域名解析不了、连不上、超时）。正文带 `code: upstream_error`，原因在 `message` 里 |

### 6.3 测试推送 {#admin-webhook-test}

`POST /api/admin/webhooks/{id}/test`（无请求体）。**只发给这一个订阅**，按它订阅的第一个事件（一个都没订阅时按 `delivery.created`）发一条测试负载，签名与请求头和真实事件完全一样，接收方用它核对验签与解析：

```json
{ "id": "whd_…", "event": "delivery.created", "timestamp": "…", "customerId": null, "data": { "test": true, "webhookId": "…", "triggeredBy": "…" } }
```

`data.test` 为 `true` 是测试负载的标记，接收方应据此把它与真实事件区分开；订阅限定了客户时信封里带那个 `customerId`。接口里同步发完（按订阅的最大重试次数与超时），每一条结果写进投递日志：

```json
{ "success": true, "deliveries": [{ "deliveryId": "…", "deliveryKey": "whd_…", "status": "delivered", "httpStatus": 200, "attempts": 1, "durationMs": 183 }] }
```

`status` 是 `delivered` 或 `failed`，失败时另有 `error`。订阅不存在回 `404`；**订阅已停用回 `422`、不发任何东西**（与业务事件的口径一致）。

### 6.4 批量重放失败投递 {#admin-replay-failed}

`POST /api/admin/webhook-deliveries/replay-failed`

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `webhookId` | string | 只重放这一个订阅的；不给是全部启用中的订阅 |
| `sinceHours` | integer | 往前多少小时，1 到 720，默认 24 |
| `limit` | integer | 最多处理多少条，1 到 50，默认 20 |
| `includeStalePending` | boolean | 是否连「排队超过 2 分钟仍未发出」的一起重发，默认 `true` |

```json
{ "success": true, "total": 3, "succeeded": 2, "failed": 0, "skipped": 1, "results": [{ "deliveryId": "…", "status": "delivered", "httpStatus": 200 }, { "deliveryId": "…", "status": "skipped", "httpStatus": 0 }] }
```

`skipped` 是正由队列或兜底任务投递、不让人工插手的记录。请求体不合法回 `422`。写审计 `replay_failed_webhook_deliveries`。

### 6.5 单条重放 {#admin-retry-delivery}

`POST /api/admin/webhook-deliveries/{id}/retry`（无请求体）。按投递日志里存下的原始负载原样再发一次（签名里的时间戳是新的）：

```json
{ "success": true, "deliveryId": "…", "deliveryKey": "whd_…", "status": "delivered", "httpStatus": 200, "attempts": 1, "durationMs": 141 }
```

| 状态码 | 原因 |
| --- | --- |
| `401` | 没登录 |
| `403` | 没有「角色：管理」权限点 |
| `404` | 投递记录不存在；或对应的订阅已被删除 |
| `409` | 这条投递排队中或刚被认领，正由队列处理（超过 2 分钟仍未发出的可以接手） |

写审计 `retry_webhook_delivery`。
