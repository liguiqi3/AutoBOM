# AutoBOM Headless 客户端 SDK

零依赖的 AutoBOM 公共 API v1 客户端，供第三方 ERP / PLM（含 Odoo PLM）/ MES / CI 脚本在后台自动完成 BOM 标准化转化（复用 AutoBOM 的 73,000+ 标准化元器件库），无需打开浏览器。

| 语言 | 位置 | 运行时要求 | 依赖 |
| --- | --- | --- | --- |
| Python | `python/autobom/` | Python 3.8+ | 无（仅标准库） |
| Node.js / TypeScript | `node/index.ts` | Node 18+（直接运行 `.ts` 需 22.6+） | 无（仅内置 `fetch`） |

与 AutoBOM **v0.31.0+** 的公共 API v1 契约一致（异步转化 `convertAsync` / `convert_async` 需要 **v0.34.0+**；Odoo 清单的异步转化 `convertOdooBomAsync` / `convert_odoo_bom_async` 需要 **v0.35.0+**；用量导出 `exportUsage` / `export_usage` 需要 **v0.42.0+**；换版对比与取舍的那几个方法需要 **v2.21.0+**；文件管理与对比的文件、导出、按批撤销，以及 BOM 焊接的八个方法都需要 **v2.28.0+**）。接口细节以服务端的 `GET /api/v1/openapi.json`（OpenAPI 3.1.0）为准。

## 认证

在 AutoBOM 的 `/admin/integrations`（需 `roles.manage` 权限）签发 API 密钥，得到形如 `abk_live_xxx` 的密钥——**只在签发时展示一次**。密钥的作用域决定了能调用哪些接口：

| 接口 | 所需作用域 |
| --- | --- |
| `convert`（实时）、`getJob`、`exportBom`、`ecoDiff`、`convertOdooBom`（不落库、不回写） | `boms:read` |
| `convert`（`persist=True`）、`convertAsync`、`importExcel`、`convertOdooBom`（`persist`）、`convertOdooBomAsync`（另需 `boms:read`：查看任务、取结果） | `boms:write` |
| `matchMaterials` | `materials:read` |
| `getMaterialUsage`（一只物料的使用记录与复用统计，只读） | `materials:read` |
| `compareBomVersions`、`listCompareSessions`、`getCompareSession`（换版对比与对比记录，只读）、`listFiles` / `list_files`、`getStoredFile`、`downloadStoredFile`、`get_file`、`download_file`（文件库，只读） | `boms:read` |
| `carryOverReviews`、`createCompareSession`、`decideCompareRow`、`revertCompareDecision`、`finalizeCompareSession`（沿用旧版的结论、在对比记录上取舍与定稿）、`revokeCompareDecisionBatch` / `revoke_compare_decision_batch`（按批撤销） | `reviews:write` |
| `syncAll`、`pushToOdoo`、`createJiraIssue`、`publishToConfluence`、`convertOdooBom`（`pushBack`，另需 `boms:write`）、`exportCompareSession` / `export_compare_session`（对比记录的 Excel 导出，另需 `boms:read`）、`compareBomFiles` / `compare_files` 的 Excel（另需 `boms:write`） | `deliveries:write` |
| `compareBomFiles` / `compare_files`（两个上传文件的直接对比，JSON） | `boms:write` |
| `deleteStoredFile` / `delete_file`（删除文件库里的记录，被 BOM 或对比记录引用的拒绝） | `files:write` |
| `listSolderBoards`、`getSolderBoard`、`getSolderBoardPcbdata`、`getSolderProgress`、`putSolderProgress`、`createSolderEmbedToken` 及对应的 `list_solder_boards` 等下划线写法（焊接板的读与进度、签嵌入令牌） | `solder:read` |
| `createSolderBoard` / `create_solder_board`（建焊接板）、`deleteSolderBoard` / `delete_solder_board`（删自己建的板子） | `solder:write` |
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

# 9. 换版对比与取舍（AutoBOM v2.21.0+，需要 reviews:write）：旧版 C1 有人工结论、新版这一行还没定 → 整批沿用；
#    报告里每一行的 rowKey 是之后取舍时指定「哪一行」用的
report = client.compare_bom_versions(old_bom_id, new_bom_id)
carried = client.carry_over_reviews(new_bom_id, old_bom_id)          # {"carryOver": {...}, "session": {...} | None}
print(carried["carryOver"]["carriedCount"], "行沿用；子 BOM 的引用：", carried["carryOver"]["subBomReferences"])
added = next(row for row in report["rows"] if row["kind"] == "added")
session_id = carried["session"]["id"]                                  # 没有记录时沿用会建一份；也可以先 create_compare_session
decided = client.decide_compare_row(session_id, added["rowKey"], "keep")   # keep 保留原始（新增的行 = 新版里不要它）；accept 确认更改
client.revert_compare_decision(session_id, decided["decisions"][added["rowKey"]]["id"])   # 改主意：追加一条「撤销」
client.finalize_compare_session(session_id)                            # 应定的都定了才成，没定完抛 AutoBOMError（status 422）
for item in client.list_compare_sessions(base_bom_id=old_bom_id, target_bom_id=new_bom_id)["data"]:
    print(item["title"], item["status"], item["decided"], "/", item["toDecide"])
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

// 9. 换版对比与取舍（AutoBOM v2.21.0+，需要 reviews:write）：整批沿用旧版的结论（连对比记录一起回）→
//    建记录回的是进行中的那一条 → 逐行取舍（报告里的 rowKey 指定哪一行）→ 撤销 → 定稿
const report = await client.compareBomVersions(oldBomId, newBomId)
const { carryOver, session } = await client.carryOverReviews(newBomId, oldBomId, { includeRefdesMoved: true })
console.log(carryOver.carriedCount, carryOver.subBomReferences)
const { session: record } = await client.createCompareSession(oldBomId, newBomId)
const addedRow = report.rows.find((row) => row.kind === 'added')
const decided = await client.decideCompareRow(String(record.id), String(addedRow.rowKey), 'keep', { comment: '按旧版' })
await client.revertCompareDecision(String(record.id), String(decided.decisions[addedRow.rowKey].id))
await client.finalizeCompareSession(String(record.id)) // 没定完抛 AutoBOMError（status 422）
```

异常类与 Python 一一对应：`AutoBOMAuthError`、`AutoBOMRateLimitError`、`AutoBOMQuotaExceededError`、`AutoBOMDuplicateError`、`AutoBOMError`。

## 换版对比与取舍

同一客户的两版 BOM（旧版与新版）先用 `compareBomVersions`（Python：`compare_bom_versions`）对比：回五类差异（未变化、位号移动、变更、新增、删除）、每一行两侧的状态与最近一次人工结论、可以沿用结论的行数，以及按物料归组的汇总；每一行带 `rowKey`，之后取舍时用它指定是哪一行（新增、变更、位号移动的行是新版的行，被删除的行是旧版的行）。

- `carryOverReviews(newBomId, oldBomId)`（`carry_over_reviews`）把旧版的人工结论整批沿用到新版：未变化的行（旧版有结论、新版这一行还没有）逐行沿用，位号移动的行传 `includeRefdesMoved: true` 才一并沿用；被沿用那一行在旧版上引用的子 BOM 一起带到新版的同一行，带不过去的逐行列在 `carryOver.subBomReferences.notCarried` 里（带原因），不算沿用失败。沿用的行同时记进这一对版本的对比记录，所以返回里连 `session` 一起回。
- 做过取舍的对比存成对比记录：`createCompareSession`（`create_compare_session`）为一对版本建记录（进行中的那一条已经有了就回它），`getCompareSession` / `listCompareSessions`（`get_compare_session` / `list_compare_sessions`）读记录与列表，列表可以按种类、状态与哪一对版本筛。
- `decideCompareRow(sessionId, rowKey, 'keep' | 'accept')`（`decide_compare_row`）是逐行取舍：`keep` 保留原始（旧版怎么定、新版这一行就怎么定；新增的行等于新版里不要它），`accept` 确认更改（新版这一行按新的来，不给 `candidateId` 就用排第一的候选）。取舍经人工确认的入口写结论，取舍记录上带着结论的批次号；只追加，改主意是再记一条。
- `revertCompareDecision(sessionId, decisionId)`（`revert_compare_decision`）撤销这一行最新的那条取舍；`finalizeCompareSession(sessionId)`（`finalize_compare_session`）定稿，应定的行都定了才成（没定完回 422，文案里带着还差几处），定稿之后这份记录不再改动。

读对比与记录要 `boms:read`，沿用、取舍、撤销与定稿要 `reviews:write`（对应「BOM：人工确认」权限点）。

## 文件管理与对比的两个缺口（AutoBOM v2.28.0+）

- 两个上传文件的直接对比：`compareBomFiles(left, right, options)`（Python：`compare_files(left_path, right_path, …)`）——JSON 结果与应用接口回的结构一致（`left` / `right` 的元信息加 `diff`，统计在 `diff.summary`，每条差异的键是 `target.rowId` 或 `base.rowId`）；`save` 为 true 时另建一条对比记录（响应里带 `sessionId` 与 `session`）；`format: 'xlsx'`（`fmt="xlsx"`）回按 `decisions` 合并后的 Excel，还有没定的差异时抛 `AutoBOMError`（422）。
- 对比记录的 Excel 导出：`exportCompareSession(sessionId)`（`export_compare_session`）——换版对比回「差异汇总 / 物料汇总 / 逐行差异」的工作簿，两个上传文件的记录回按保存的取舍合并的结果；转换对比的记录没有 Excel 导出（422）。
- 按批次整批撤销：`revokeCompareDecisionBatch(sessionId, reviewBatchId)`（`revoke_compare_decision_batch`）——批次号是取舍上的 `reviewBatchId`（整批沿用与批量处理写出的取舍一批共用一个）；只追加撤销记录、不改历史、不动结论，返回撤销之后的记录与 `revokedCount`。
- 文件管理：`listFiles`（`list_files`）按种类、客户、时间范围、文件名与分页列出这个密钥所属账号上传的、或按其数据范围有权看的文件（`kind` 为 `bom` / `compare`，每一项带引用它的 BOM 与对比记录、以及 `status`：被引用的删除会被拒绝）；`getStoredFile`（`get_file`）看元数据；`downloadStoredFile`（`download_file`）下载原件（返回字节与照服务端登记的文件名 / 类型）；`deleteStoredFile`（`delete_file`）删除不再被引用的记录（仍被 BOM 或对比记录引用的回 422，原因里带条数）。

## BOM 焊接（AutoBOM v2.28.0+）

焊接辅助视图（上传贴装坐标得到可点选、可记进度的板子）经开放接口开放：

- 建板：`createSolderBoard({ placements: [...], bom?, outline?, ibomHtml?, title?, customerId? })`（Python：`create_solder_board(placements_paths, bom_path=…, outline_path=…, ibom_html_path=…, title=…, customer_id=…)`）——multipart 上传，解析在请求里做完，限制与页面相同（单文件 10 MB、位号 20,000）；建立人是密钥所属的账号，返回 `{ id }`。需要 `solder:write`。
- 读：`listSolderBoards`（`list_solder_boards`，分页、按标题关键词）、`getSolderBoard`（`get_solder_board`，元数据、统计、左表行、位号清单、自己的进度与提示）、`getSolderBoardPcbdata`（`get_solder_board_pcbdata`，查看器的整套视图数据）。需要 `solder:read`。
- 进度：`getSolderProgress` / `putSolderProgress`（`get_solder_progress` / `put_solder_progress`）——密钥所属账号自己的进度，`done` 整个数组覆盖。需要 `solder:read`。
- 删板：`deleteSolderBoard`（`delete_solder_board`）——只能删自己建立的板子；板子名下的进度一起删。需要 `solder:write`。
- 嵌入：`createSolderEmbedToken(boardId, { hours? })`（`create_solder_embed_token`）——回 `{ token, url, expiresAt }`，`url` 是嵌入页地址 `/embed/solder/{id}?token=…`，别的系统用 iframe 嵌它（页面只有查看器，带 noindex、不发 referrer）；令牌默认 12 小时、最长 7 天，无效或过期按 404 回，嵌入页里写进度照令牌绑定的账号记。需要 `solder:read`。

## 外部系统连接器

`syncAll` / `pushToOdoo` / `createJiraIssue` / `publishToConfluence` 需要 `connectionId`——在 AutoBOM 的 `/admin/collections/integration-connections` 里创建连接后得到。连接的凭据只以**环境变量名**（`secretEnvKey`）保存在服务端，密钥本身永远不落库。

与 Odoo 相关的另外三个方法：`convertOdooBom`（Python：`convert_odoo_bom`）把 Odoo `mrp.bom` 的 JSON 交给 AutoBOM 做一步式转化，BOM 放在请求体的 `bom` 字段，要在一次请求里等匹配跑完，**单次最多 500 行**，传 `pushBack: true` 时必须带 `connectionId`（Python：`push_back=True, connection_id=...`；与异步接口同一个口径，缺了在本地就拦下）；`convertOdooBomAsync`（`convert_odoo_bom_async`）入参相同，交给后台流水线（单次最多 10,000 行），受理后用 `waitForJob` 等任务完成，再用任务里的 `bomFileId` 调 `exportBom(…, { format: 'odoo_json' })`（Python：`fmt="odoo_json"`）——得到的 `products_to_upsert` / `bom_line_ids` / `summary` 与 `convertOdooBom` 返回的 `odooBom` 同形状，清单行的 `line_id` 出现在每行的 `external_line_id` 里。传 `pushBack: true` 与 `connectionId`（Python：`push_back=True, connection_id=...`，另需 `deliveries:write`）时，转化完成后由后台经事务外箱自动推送至指定 Odoo 连接，结果可在任务对象的 `autoSync` 字段中查看；自动联动有失败连接时可调 `retryAutoSync`（Python：`retry_auto_sync`，需要 `deliveries:write`）只重跑失败目标；行一定在 AutoBOM 落库，幂等与重复提交的口径与 `convertAsync` 相同。`ecoDiff`（`eco_diff`）计算两版 BOM 的 Odoo `mrp.eco` 变更差异。

## 运行测试

两套测试都是离线的（用替身拦截 HTTP，不访问任何网络），在仓库根目录运行：

```bash
python -I integrations/sdk/python/tests/test_sdk.py          # Python：43 个用例
node --test integrations/sdk/node/tests/index.test.mjs       # Node：47 个用例（需 Node 22.6+）
```

两套 SDK 另有端到端契约验证，都在生产模式的应用运行时执行：`apps/web/tests/e2e/enterpriseIntegrations.e2e.spec.ts` 用 Node SDK 把不落库与回写类的方法真实调用一遍，并拉起 `integrations/sdk/python/tests/e2e_contract.py` 对 Python SDK 做不落库的契约验证；`apps/web/tests/e2e/asyncConvert.e2e.spec.ts` 覆盖会落库的异步转化（`convertAsync`、`convertOdooBomAsync`），并拉起 `integrations/sdk/python/tests/e2e_contract_async.py`（本机没有 Python 时该条跳过）；`apps/web/tests/e2e/autoSync.e2e.spec.ts` 覆盖转化完成后的自动联动（含 `convertOdooBomAsync` 的 `pushBack` 与连接级开关）。离线单测用的是替身，测不出请求体键名、可选参数是否被当成 `null`、非 JSON 响应这类契约问题——这几类问题都真实出现过，是靠端到端用例守住。
