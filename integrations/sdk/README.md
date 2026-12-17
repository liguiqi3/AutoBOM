# AutoBOM Headless 客户端 SDK

零依赖的 AutoBOM 公共 API v1 客户端，供第三方 ERP / PLM（含 Odoo PLM）/ MES / CI 脚本在后台自动完成 BOM 标准化转化（复用 AutoBOM 的 73,000+ 标准化元器件库），无需打开浏览器。

| 语言 | 位置 | 运行时要求 | 依赖 |
| --- | --- | --- | --- |
| Python | `python/autobom/` | Python 3.8+ | 无（仅标准库） |
| Node.js / TypeScript | `node/index.ts` | Node 18+（直接运行 `.ts` 需 22.6+） | 无（仅内置 `fetch`） |

与 AutoBOM **v0.31.0+** 的公共 API v1 契约一致（异步转化 `convertAsync` / `convert_async` 需要 **v0.34.0+**；Odoo 清单的异步转化 `convertOdooBomAsync` / `convert_odoo_bom_async` 需要 **v0.35.0+**；用量导出 `exportUsage` / `export_usage` 需要 **v0.42.0+**）。接口细节以服务端的 `GET /api/v1/openapi.json`（OpenAPI 3.1.0）为准。

## 认证

在 AutoBOM 的 `/admin/integrations`（需 `roles.manage` 权限）签发 API 密钥，得到形如 `abk_live_xxx` 的密钥——**只在签发时展示一次**。密钥的作用域决定了能调用哪些接口：

| 接口 | 所需作用域 |
| --- | --- |
| `convert`（实时）、`getJob`、`exportBom`、`ecoDiff`、`convertOdooBom`（不落库、不回写） | `boms:read` |
| `convert`（`persist=True`）、`convertAsync`、`importExcel`、`convertOdooBom`（`persist`）、`convertOdooBomAsync`（另需 `boms:read`：查看任务、取结果） | `boms:write` |
| `matchMaterials` | `materials:read` |
| `syncAll`、`pushToOdoo`、`createJiraIssue`、`publishToConfluence`、`convertOdooBom`（`pushBack`，另需 `boms:write`） | `deliveries:write` |
| `getUsage`、`exportUsage`（查自己这把密钥的用量与额度、导出成 CSV） | 任何作用域 |

凡是要把 BOM 内容写出 AutoBOM 的调用（推 Odoo、建 Jira 工单、发 Confluence 页面、回写 Odoo）都要 `deliveries:write`：只持 `boms:read` / `boms:write` 的密钥读得到、转化得了 BOM，但送不出去。`pushToOdoo` 与 `createJiraIssue` 对同一连接的同一份 BOM 是幂等的：返回的 `action` 为 `created`（首次）或 `updated`（原地更新，不会在对方系统里堆出重复记录；Jira 工单在远端已关闭时会新建一张跟进单）。

这份表与路由里的实际要求逐条对照过，并由端到端用例 `apps/web/tests/e2e/enterpriseIntegrations.e2e.spec.ts` 用 Node SDK 对着运行中的应用把每个方法真实调用一遍来守护（SDK 自带的离线单测用的是替身，测不出请求体键名、响应形态这类契约问题）。

密钥只放在环境变量里，不要写进代码或提交到仓库：

```bash
export AUTOBOM_API_KEY=abk_live_xxx
```

## Python

把 `integrations/sdk/python/autobom/` 目录拷进项目（或加入 `PYTHONPATH`），无需 `pip install`：

```python
from autobom import AutoBOMClient, AutoBOMDuplicateError

client = AutoBOMClient("https://autobom.example.com")  # 读取 AUTOBOM_API_KEY

# 1. 结构化 JSON 实时转化（无状态，单次最多 500 行）
result = client.convert(
    customer_code="ACME",
    rows=[
        {"refdes": "C1,C2", "manufacturerPN": "GRM188R71C104KAALD", "qty": 2},
        {"refdes": "R1", "customerPartNumber": "10K-0603", "description": "贴片电阻 10K 1%", "packageRaw": "0603"},
    ],
)
for row in result["rows"]:
    print(row["rowNo"], row["matched"], row["materialCode"], row.get("score"))

# 2. 落库转化（生成匹配运行与候选记录；网络重试不会产生重复数据）
persisted = client.convert(
    customer_code="ACME", version_label="MAINBOARD-V3", persist=True, idempotency_key="order-2026-0001",
    rows=[{"refdes": "C1", "manufacturerPN": "GRM188R71C104KAALD"}],
)
print(persisted["bomFileId"])

# 3. 行数多或不想在请求里等结果：交给后台异步转化（单次最多 10000 行），再等任务完成
accepted = client.convert_async(
    customer_code="ACME", version_label="MAINBOARD-V4", idempotency_key="order-2026-0002",
    rows=[{"refdes": "C1", "manufacturerPN": "GRM188R71C104KAALD", "externalLineId": "501"}],
)
# 重复提交不会报错也不会重复受理：accepted["duplicate"] 为 True 时 jobId 指向既有任务
done = client.wait_for_job(accepted["jobId"])            # 失败终态与超时会抛 AutoBOMError
print(done["result"]["matchedRows"], "/", done["result"]["rowCount"])
odoo_payload = client.export_bom(done["bomFileId"], fmt="odoo_json")   # 每行带回 external_line_id

# 4. 原始 Excel 异步导入 + 轮询 + 导出（任务完成后响应里的 bomFileId 就是结果 BOM）
try:
    job = client.import_excel("bom.xlsx", customer_code="ACME")
except AutoBOMDuplicateError as dup:
    print("文件已导入过，既有 BOM：", dup.bom_file_id)   # 服务端不会创建新任务
else:
    done = client.wait_for_job(job["jobId"])
    csv_text = client.export_bom(done["bomFileId"], fmt="odoo_csv")   # CSV 文本（已去掉开头的 BOM）

# 5. Odoo 清单（mrp.bom）交给异步转化：单次最多 10000 行，同步接口 convert_odoo_bom 只能 500 行。
#    入参与 convert_odoo_bom 的 bom 相同；清单行的 line_id 会回到结果的 external_line_id 里
accepted = client.convert_odoo_bom_async(
    {"bom_code": "MAINBOARD-V5", "lines": [{"line_id": 501, "product_code": "RAW-CAP", "manufacturer_pn": "GRM188R71C104KAALD", "product_qty": 2}]},
    customer_code="ACME", idempotency_key="odoo-mainboard-v5",
)
done = client.wait_for_job(accepted["jobId"])
odoo_payload = client.export_bom(done["bomFileId"], fmt="odoo_json")   # products_to_upsert / bom_line_ids / summary

# 6. 一键同步到该客户全部启用的 Odoo / Jira / Confluence 连接
summary = client.sync_all(persisted["bomFileId"])
print(summary["succeeded"], "/", summary["total"], "failed:", summary["failed"])
for item in summary["results"]:
    if not item["ok"]:
        print("  ✗", item["provider"], item["error"])   # 单个连接失败不会中断其余连接

# 7. 用量与每日转化额度（AutoBOM v0.41.0+）：密钥可以设每日转化额度，超限时抛 AutoBOMQuotaExceededError
usage = client.get_usage(days=7)
print(usage["todayUsage"]["conversions"], "/", usage["limits"]["dailyConversionQuota"])

# 8. 用量导出成 CSV 留档（AutoBOM v0.42.0+）：各接口的请求数每个接口一列；额度用到提醒阈值时密钥的主人会收到站内通知与邮件
csv_text = client.export_usage(days=30)
with open("usage.csv", "w", encoding="utf-8-sig", newline="") as handle:   # 用 Excel 直接打开时带上 BOM
    handle.write(csv_text)
```

### 异常类型

| 异常 | 含义 |
| --- | --- |
| `AutoBOMAuthError` | 密钥无效 / 已吊销 / 已过期，或缺少作用域（HTTP 401 / 403） |
| `AutoBOMRateLimitError` | 触发限流；自动重试 `max_retries` 次后仍被限流时抛出，`retry_after` 为建议等待秒数 |
| `AutoBOMQuotaExceededError` | 这把密钥今天的转化额度已用完（`AutoBOMRateLimitError` 的子类，AutoBOM v0.41.0+）。**不自动重试**——额度到下个自然日（`resets_at`）才恢复；`limit` / `used` 是当天的额度与已受理次数 |
| `AutoBOMDuplicateError` | 上传的 Excel 与该客户已导入文件完全相同，服务端未创建新任务；`bom_file_id` 指向既有 BOM |
| `AutoBOMError` | 其它非 2xx 响应（带 `.status` 与 `.body`）、任务失败终态、等待超时 |

```python
from autobom import AutoBOMClient, AutoBOMQuotaExceededError

try:
    client.convert(customer_code="ACME", rows=rows)
except AutoBOMQuotaExceededError as err:
    print(f"今日额度已用完：{err.used} / {err.limit}，于 {err.resets_at} 恢复")
```

## Node.js / TypeScript

把 `integrations/sdk/node/index.ts` 拷进项目即可（它不带任何 import）。Node 22.6+ 可直接运行 `.ts`；更低版本或打包场景下用 tsc / esbuild / tsx 转译一次。

```ts
import { AutoBOMClient, AutoBOMDuplicateError } from './autobom/index.ts'

const client = new AutoBOMClient('https://autobom.example.com') // 读取 AUTOBOM_API_KEY

// 1. 实时转化
const result = await client.convert({
  customerCode: 'ACME',
  rows: [{ refdes: 'C1,C2', manufacturerPN: 'GRM188R71C104KAALD', qty: 2 }],
})
for (const row of result.rows) console.log(row.rowNo, row.matched, row.materialCode)

// 2. 落库转化
const persisted = await client.convert({
  customerId: 'c1', versionLabel: 'MAINBOARD-V3', persist: true, idempotencyKey: 'order-2026-0001',
  rows: [{ refdes: 'C1', manufacturerPN: 'GRM188R71C104KAALD' }],
})

// 3. 异步转化：受理后由后台跑与 Excel 上传相同的流水线，等任务完成再导出
const accepted = await client.convertAsync({
  customerCode: 'ACME', versionLabel: 'MAINBOARD-V4', idempotencyKey: 'order-2026-0002',
  rows: [{ refdes: 'C1', manufacturerPN: 'GRM188R71C104KAALD', externalLineId: '501' }],
})
// 重复提交不抛错也不重复受理：accepted.duplicate 为 true 时 jobId 指向既有任务
const converted = await client.waitForJob(accepted.jobId)
console.log(converted.result.matchedRows, '/', converted.result.rowCount)
const odooPayload = await client.exportBom(converted.bomFileId, { format: 'odoo_json' }) // 每行带回 external_line_id

// 4. Excel 异步导入 + 轮询 + 导出（Node 里用 fs 读文件）
import { readFile } from 'node:fs/promises'
const data = await readFile('bom.xlsx')
try {
  const job = await client.importExcel({ name: 'bom.xlsx', data }, { customerCode: 'ACME' })
  const done = await client.waitForJob(job.jobId)
  const csv = await client.exportBom(done.bomFileId, { format: 'odoo_csv' })
} catch (err) {
  if (err instanceof AutoBOMDuplicateError) console.log('已导入过：', err.bomFileId)
  else throw err
}

// 5. Odoo 清单（mrp.bom）交给异步转化：单次最多 10000 行，同步接口 convertOdooBom 只能 500 行
const odooAccepted = await client.convertOdooBomAsync(
  {
    bom_code: 'MAINBOARD-V5',
    lines: [{ line_id: 501, product_code: 'RAW-CAP', manufacturer_pn: 'GRM188R71C104KAALD', product_qty: 2 }],
  },
  { customerCode: 'ACME', idempotencyKey: 'odoo-mainboard-v5' },
)
const odooDone = await client.waitForJob(odooAccepted.jobId)
// products_to_upsert / bom_line_ids / summary，与 convertOdooBom 返回的 odooBom 同形状
const odooBom = await client.exportBom(odooDone.bomFileId, { format: 'odoo_json' })

// 6. 一键同步全部外部连接
const summary = await client.syncAll(persisted.bomFileId)
console.log(`${summary.succeeded}/${summary.total} 成功，失败 ${summary.failed}`)

// 7. 用量与每日转化额度（AutoBOM v0.41.0+）：超限时抛 AutoBOMQuotaExceededError，SDK 不自动重试
const usage = await client.getUsage({ days: 7 })
console.log(usage.todayUsage.conversions, '/', usage.limits.dailyConversionQuota)

// 8. 用量导出成 CSV 留档（AutoBOM v0.42.0+）：返回去掉 BOM 的文本，用 Excel 直接打开时把 BOM 加回去
const csv = await client.exportUsage({ days: 30 })
writeFileSync('usage.csv', '\uFEFF' + csv)
```

异常类与 Python 一一对应：`AutoBOMAuthError`、`AutoBOMRateLimitError`、`AutoBOMQuotaExceededError`、`AutoBOMDuplicateError`、`AutoBOMError`。

## 外部系统连接器

`syncAll` / `pushToOdoo` / `createJiraIssue` / `publishToConfluence` 需要 `connectionId`——在 AutoBOM 的 `/admin/collections/integration-connections` 里创建连接后得到。连接的凭据只以**环境变量名**（`secretEnvKey`）保存在服务端，密钥本身永远不落库。

与 Odoo 相关的另外三个方法：`convertOdooBom`（Python：`convert_odoo_bom`）把 Odoo `mrp.bom` 的 JSON 交给 AutoBOM 做一步式转化，BOM 放在请求体的 `bom` 字段，要在一次请求里等匹配跑完，**单次最多 500 行**，传 `pushBack: true` 时必须带 `connectionId`（Python：`push_back=True, connection_id=...`；与异步接口同一个口径，缺了在本地就拦下）；`convertOdooBomAsync`（`convert_odoo_bom_async`）入参相同，交给后台流水线（单次最多 10,000 行），受理后用 `waitForJob` 等任务完成，再用任务里的 `bomFileId` 调 `exportBom(…, { format: 'odoo_json' })`（Python：`fmt="odoo_json"`）——得到的 `products_to_upsert` / `bom_line_ids` / `summary` 与 `convertOdooBom` 返回的 `odooBom` 同形状，清单行的 `line_id` 出现在每行的 `external_line_id` 里。传 `pushBack: true` 与 `connectionId`（Python：`push_back=True, connection_id=...`，另需 `deliveries:write`）时，转化完成后由后台经事务外箱自动推送至指定 Odoo 连接，结果可在任务对象的 `autoSync` 字段中查看；自动联动有失败连接时可调 `retryAutoSync`（Python：`retry_auto_sync`，需要 `deliveries:write`）只重跑失败目标；行一定在 AutoBOM 落库，幂等与重复提交的口径与 `convertAsync` 相同。`ecoDiff`（`eco_diff`）计算两版 BOM 的 Odoo `mrp.eco` 变更差异。

## 运行测试

两套测试都是离线的（用替身拦截 HTTP，不访问任何网络），在仓库根目录运行：

```bash
python -I integrations/sdk/python/tests/test_sdk.py          # Python：34 个用例
node --test integrations/sdk/node/tests/index.test.mjs       # Node：34 个用例（需 Node 22.6+）
```

两套 SDK 另有端到端契约验证，都在生产模式的应用运行时执行：`apps/web/tests/e2e/enterpriseIntegrations.e2e.spec.ts` 用 Node SDK 把不落库与回写类的方法真实调用一遍，并拉起 `integrations/sdk/python/tests/e2e_contract.py` 对 Python SDK 做不落库的契约验证；`apps/web/tests/e2e/asyncConvert.e2e.spec.ts` 覆盖会落库的异步转化（`convertAsync`、`convertOdooBomAsync`），并拉起 `integrations/sdk/python/tests/e2e_contract_async.py`（本机没有 Python 时该条跳过）；`apps/web/tests/e2e/autoSync.e2e.spec.ts` 覆盖转化完成后的自动联动（含 `convertOdooBomAsync` 的 `pushBack` 与连接级开关）。离线单测用的是替身，测不出请求体键名、可选参数是否被当成 `null`、非 JSON 响应这类契约问题——这几类问题都真实出现过，是靠端到端用例守住。
