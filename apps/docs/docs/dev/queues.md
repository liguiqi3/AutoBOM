---
title: 队列与 Worker
description: 六条队列、各自的消费者、重试与幂等、事务任务外箱、失败回写、复核提醒与数据维护的定时检查，以及新增一个后台任务的做法
sidebar_position: 5
---

耗时的工作不在 HTTP 请求里做。解析一份几百行的 BOM 要十几秒，匹配要更久——这些都交给 BullMQ 队列和独立的 Worker 进程。

## 六条队列 {#queues}

定义在 `src/lib/queue/queues.ts`，消费者在 `src/worker/index.ts`。

| 队列 | 任务名 | 消费函数 | 重试 | 说明 |
| --- | --- | --- | --- | --- |
| `import-queue` | `bom-import` | `worker/importWorker.ts` → `processBomImport` | 3 次，指数退避 3 秒起 | BOM 上传、重新解析、重试 |
| | `rule-import`、`material-import`、`truth-import`、`price-import` | `modules/conversion/services/imports/*` | 同上 | 后台数据导入；价格数据导入（`price-import`）只新增、不改动，重跑是安全的，写库期间握着一把咨询锁 |
| | `rollback-import` | `modules/conversion/services/jobs/rollback.ts` → `performRollback` | 不重试 | [导入回滚](#rollback) |
| `matching-queue` | `rerun-matching` | `worker/matchingWorker.ts` → `processMatchingJob` | 3 次，5 秒起 | 重跑匹配 |
| | `rule-simulation` | `worker/index.ts` → `modules/rules/services/simulations/simulation.ts` 的 `runRuleSimulation` | 不重试（失败的原因记在仿真记录上，要重来就再发起一次） | [发布前仿真](#simulation)：只读的匹配计算，结果回填仿真记录 |
| `export-queue` | `export-bom-result` | `worker/exportWorker.ts` → `processExportJob` | 2 次，5 秒起 | 生成转化结果文件 |
| | `auto-sync-bom` | `worker/exportWorker.ts` → `processAutoSyncJob` | 3 次，5 秒起 | 转化完成后的自动联动（API 文档第 4.1 节），按 BOM 加锁 |
| `notification-queue` | `review-reminders` | `worker/notificationWorker.ts` → `processReviewReminders` | 3 次，3 秒起 | [复核提醒](#review-reminders)，每小时整点 |
| | `webhook-deliver` | `worker/notificationWorker.ts` → `processWebhookDeliveryJob` | 3 次，3 秒起 | 出站 Webhook 投递，来自[事务任务外箱](#outbox)；认领后才发请求，重复派发只发一次 |
| `quotation-queue` | `quote-batch` | `modules/quotation/services/batch.ts` → `processQuotationRun` | 不重试（任务自己的结果里记每一份的成败） | [批量报价](#quotation) |
| | `quote-export` | `modules/quotation/services/batch.ts` → `processQuotationExport` | 2 次，5 秒起 | [报价单导出](#quotation) |
| `maintenance-queue` | `maintenance-daily` | `worker/maintenanceWorker.ts` → `runScheduledMaintenance` | 不重试（每一轮都是幂等的扫描与清理，失败了等下一轮） | [数据维护](#maintenance)，每天 03:30，Worker 启动时补跑一次 |
| | `maintenance-run` | `worker/maintenanceWorker.ts` → `processMaintenanceRunJob` | 不重试（一条记录只认领一次，失败了由人重新发起） | 后台发起的存储对账、孤儿对象回收、保留期清理 |

每条队列保留最近 500 条完成记录与 1000 条失败记录。

## 事务任务外箱 {#outbox}

所有「先写业务状态再入队」的入口（BOM 上传、重解析、重试、导入回滚、后台数据导入、重跑匹配、合并/拆分触发匹配、批量报价、转化完成后的自动联动、出站 Webhook 事件、人工发起的数据维护、发布前仿真）都通过事务任务外箱（`job_outbox` 集合 + `src/lib/queue/outbox.ts`）入队：

1. **同一数据库事务**：业务记录（`import-jobs` / `matching-runs` / `quotation-runs` / `bom-files` / `webhook-deliveries` 等）与 `job_outbox` 的 `pending` 行在同一个 PostgreSQL 事务（`runInTransaction` 或原生 `pg` 事务）内写入；事务回滚时外箱行一并撤销，Redis 不会出现幽灵任务。出站 Webhook 里 `bom.import.completed`、`bom.import.failed`（只在后台重试用尽的最后一次，与任务置失败同事务）、`delivery.created`、`bom.delivered`、`bom.review.approved` / `bom.review.rejected`、`integration.sync.completed`（与追溯台账、审计同事务）与 `integration.sync.failed`（自动联动的与任务摘要回写同事务）与业务写入同事务登记；`bom.export.completed` 因为导出文件写对象存储不在事务里，改为导出完成后的独立事务登记。
2. **提交后立即派发 + Worker 定时中继**：事务提交后立即调用 `flushOutboxById`（`SELECT ... FOR UPDATE SKIP LOCKED`）投递至 BullMQ 并标记 `dispatched`；若 Redis 瞬断或 Web 进程提交后崩溃，Worker 进程每秒自动运行 `flushPendingOutboxJobs` 补发（多 Worker 并发安全，且 BullMQ 按确定性 `jobId` 幂等去重）。连续失败 10 次标记 `failed`，管理员可在 `/admin/ops` 点击「重发外箱任务」或调用 `POST /api/admin/queues`（`{ action: "flush_outbox" }`）人工重放。
3. **数据库级 BOM 互斥锁**：导入 Worker、匹配 Worker、导出 Worker 与导入回滚统一通过 `src/lib/db/bomMutex.ts`（PostgreSQL 事务级咨询锁 `pg_try_advisory_xact_lock`）保证同一份 BOM 不会被两个长任务并发修改。

## 任务 ID 即幂等键 {#idempotency}

入队时显式指定 `jobId`，BullMQ 对同一个 ID 在保留期内只入队一次：

| 任务 | `jobId` |
| --- | --- |
| BOM 上传（工作台与开放 API） | `bom-import-{导入任务 ID}`（编号跟着这一次的导入任务走，见下文） |
| 开放 API 的异步转化 | `bom-import-convert-{导入任务 ID}` |
| 后台数据导入 | `{类型}-{文件 SHA-256}`（唯一按内容编号的任务：入队前先查队列，保留期内同一份文件已有任务时不新建任务，直接返回那一条） |
| 后台数据导入的重试 | `{类型}-retry-{导入任务 ID}-{时间戳}` |
| 重跑匹配 | `rerun-matching-{BOM ID}-{时间戳}` |
| 合并 / 拆分后的匹配 | `merge-matching-{BOM ID}-{时间戳}`、`split-matching-{BOM ID}-{时间戳}` |
| 重新解析 | `bom-import-reparse-{BOM ID}-{时间戳}` |
| BOM 导入重试 | `bom-import-retry-{导入任务 ID}-{时间戳}` |
| 导出（页面上发起） | `export-{BOM ID}-{运行 ID}-{时间戳}` |
| 导出（匹配完成后自动排入） | `export-{BOM ID}-{运行 ID}` |
| 导入回滚 | `rollback-import-{任务 ID}-{时间戳}` |
| 批量报价 | `quote-batch-{任务 ID}`（一个任务只入队一次） |
| 报价单导出 | `quote-export-{报价单 ID}-{时间戳}`（任务号里带着报价单 ID：只能查自己那份报价单的导出） |
| 自动联动 | `auto-sync-{BOM ID}`（一份 BOM 只排一次自动联动） |
| 出站 Webhook 投递 | `webhook-deliver-{投递 ID}`（一条投递记录只排一次；重复派发时 Worker 靠原子认领保证只发一次） |
| 人工发起的维护 | `maintenance-run-{维护记录 ID}`（一条记录只排一次；重复派发时 Worker 靠认领保证只执行一次） |
| 发布前仿真 | `rule-simulation-{仿真记录 ID}`（一条记录只排一次；记录与外箱行在同一个事务里写入） |
| 每日维护的启动补跑 | `maintenance-daily-catchup-{UTC 日期}`（同一天只补跑一次；每天 03:30 的那一轮由 BullMQ 的定时调度投递） |
| Worker 启动时的复核提醒 | `review-reminders-startup-{时间戳}`（多个 Worker 同时启动时各自补跑一次；提醒过没有记在 BOM 上，不会重复发） |

**编号跟着「这一次的工作」走。** 上面的编号里带的都是这一次的导入任务、运行、记录或时间戳：同一份工作重复派发只进队列一次，不同的工作互不干扰。唯一按内容编号的是后台数据导入——「同一份文件在保留期内只导一次」正是它要的语义，所以入队前先查队列里有没有同编号的任务。

不要把编号按内容写死。v2.5.0 之前上传的编号是「文件哈希 + 客户」：上一次的任务失败之后（或完成之后 BOM 被删除、导入被回滚之后）还在保留期内时，同一个文件再传一次，`queue.add()` 照样返回任务对象、外箱行照样标成已派发，但 Redis 里的任务没有变，数据库里的新任务一直停在「排队中」。排查「任务永远排队」时先查队列里有没有同编号的旧任务。

回滚的幂等不靠队列 ID，靠任务上的状态：受理时带条件把任务置为「回滚中」，已经在回滚中或已经回滚过的任务改不动，所以两个人同时点也只入队一次。

## 执行侧的幂等 {#execution}

只靠队列去重不够——任务可能失败后被重试。所以 Worker 在开头先**清理上一次尝试留下的半成品数据**（暂存行、已建的 BOM 及其行、候选与匹配运行），再从头执行。这样同一个任务执行多少次，结果都一样。清理调用各模块公开的删除服务，分批取 ID、分批删。

## 导入回滚 {#rollback}

撤销一次导入产生的数据（PRD §10.5.2）。接口 `POST /api/import-jobs/{id}/rollback` 只做受理，删数据在 Worker 里做：

1. **受理**（`requestRollback`）：判权限点 `jobs.rollback` 与数据范围，核对这份任务现在能不能回滚，把任务置为「回滚中」并入队，写一条 `rollback_import` 审计。
2. **执行**（`performRollback`）：把下面几步放进**同一个数据库事务**，任何一步失败就整体回滚，不会留下删了一半的 BOM。
   - 在事务里**重新核对**一遍——从受理到执行之间，可能有人在 BOM 上做了确认，或者把规则版本发布了；
   - 删掉这次导入产生的数据：各模块删自己的记录（匹配模块删候选与运行，BOM 模块删行与 BOM，规则模块删草稿版本），回滚服务只负责编排；
   - 把任务置为「已回滚」，并在**同一个事务里**写完成的 `rollback_import` 审计：任务显示「已回滚」时，审计里一定有这一条。审计写不进去时整个事务回滚，一条都不删（`recordAudit` 传入 `req` 即可把审计写进调用方的事务）。
3. **提交之后**再删对象存储里的转化结果文件：删不掉只是留下一个没人引用的对象，不该让整个回滚失败。

不能回滚的情形在受理时与执行时各核对一次（`assessRollback`）：没有回滚权限、任务不在数据范围内、任务没有完成、已经在回滚中或回滚过、BOM 上已经有人工确认记录、规则版本已经发布或归档，以及**BOM 上有报价单**——报价单是发给客户的依据，不能连同它的来源一起删掉。

回滚不自动重试：失败时一条都不会删，原因记在任务的 `rollbackError` 上，处理之后由人重新发起。重复投递是安全的——任务不在「回滚中」时执行函数什么都不做。

:::tip 在事务里删很多文档时要逐条删
事务里的全部查询走同一个数据库连接。按条件批量删除时 Payload 会同时发起每个文档的删除，同一个连接上并发查询是 `pg` 已弃用的用法。`lib/payload/bulk.ts` 的 `deleteWhere` 在事务里会自动改成逐条按 ID 删；删除前的依赖守卫（`requireNoDependents`）也会把统计放进同一个事务，否则看不到事务内刚删掉的下级记录，误判成「仍有引用」。
:::

## 进入复核队列 {#review-queue}

BOM 转化完成（`processBomImport`）与重跑匹配完成（`processMatchingJob`）之后，Worker 调 review 模块的 `enterReviewQueue`：还没有截止时间的 BOM 按客户的复核时限补一个截止时间（客户没配时限时取系统设置的「默认复核时限」，默认不设），再按待处理行数同步「复核完成」——没有待处理行的 BOM 直接算完成，不出现在队列里。这一步只是队列上的登记，失败只记错误日志、不把已经成功的任务标成失败：有待处理行的 BOM 照样在队列里，截止时间由人分诊。

行的状态只会在匹配完成、单行确认、批量确认三处变化，后两处在接口里调 `syncReviewProgress`。同步在一个锁住这份 BOM 的事务里数行并回写：两个人几乎同时处理完最后两行时，后到的能看到先到的结论，不会把刚记下的完成时间清掉。领取、分派、释放、分诊同样是「先锁住这份 BOM 再判断再写」。

## 复核提醒 {#review-reminders}

`notification-queue` 上的 `review-reminders`（平台蓝图 9.6）。Worker 启动时用 BullMQ 的定时调度登记「每小时整点」，调度状态存在 Redis 里，重启不会重复登记；启动 20 秒后另外投递一次，停机期间过了截止时间的 BOM 不用等到下一个整点。逻辑在 `modules/review/services/reminders.ts` 的 `runReviewReminders`：

- **检查谁**：匹配已完成、复核未完成、有截止时间、截止时间在 24 小时内或已过、还有待处理行的 BOM。
- **什么时候提醒**：截止前 24 小时提醒一次「即将到期」（只发站内通知）；过了截止时间第一次提醒「已超期」（站内通知加邮件），之后每天一次。纯函数 `decideReminder` 负责判断，有单元用例。
- **提醒过没有记在 BOM 上**（`review_due_soon_notified_at`、`review_overdue_notified_at`）：所以任务重跑、多个 Worker 同时补跑都不会重复打扰。分诊改了截止时间就把这两个时间清掉，提醒从头来。
- **先记后发**：在锁住这份 BOM 的事务里按最新数据重新判断并记下「已提醒」，提交之后才写通知、发邮件。发失败了宁可这一轮不提醒，也不要重复打扰。
- **通知一个接收人一次地写**：接收人清单是先列出来的，往下一个一个写的时候，其中某个人可能已经不在了（账号被删）。写不进去的那一个只记日志，不耽误其余的人（`notifyRecipients`）。
- **发给谁**：负责人；没有负责人、或负责人的账号已停用时，发给「管队列的人」——启用的、同时有人工确认与分派两个权限点的账号，系统管理员除外（`listQueueManagers`）。
- **邮件**只在超期时发，按接收人账号上的「通知语言」写（没有设置时是系统默认语言，中文；几个人同时收到时各按各的语言），链接指向 `PAYLOAD_SERVER_URL`；没配置 SMTP 时静默跳过，发失败只记日志（`modules/notify` 的 `notifyRecipients`）。

每次运行还会顺手删掉已读超过保留期的通知（`pruneReadNotifications`，天数取系统设置「已读通知保留天数」，默认 90 天）。日志里一行 `review reminders done` 带着这一轮的汇总（检查了多少份、几份即将到期、几份超期、发了几条通知与邮件）。

## 额度提醒与用量保留期 {#api-usage}

Worker 启动时立刻跑一次、之后每 30 秒跑一次（进程内的定时器，不走队列：一轮只有几条查询，没有重试的必要），逻辑在 `worker/apiUsageWorker.ts` 的 `runApiUsageMaintenance`。判断与认领在 `modules/platform/services/apiUsageAlerts.ts`，发通知在 Worker——platform 是叶子模块，不引用通知模块。

- **检查谁**：今天有用量、启用的、设了每日转化额度的密钥（连同主人账号的状态）。
- **什么时候提醒**：已受理的转化次数到了提醒阈值（环境变量 `API_USAGE_QUOTA_ALERT_THRESHOLDS`，默认 80 与 100）。阈值对应的次数是额度乘百分比向上取整、至少 1。纯函数 `decideQuotaAlert` 负责判断，有单元用例。
- **提醒过没有记在用量行上**（`api_usage_daily.quota_alerts`，形如 `{ "80": 10 }`，值是提醒当时的额度）：同一档在同一个额度下每天只提醒一次；额度调整之后这一档对应的次数变了，会再提醒一次；一次跨过几档时只发最高的那一档。
- **先认领后发送**：认领是一条「比较并设置」的 `UPDATE`（`quota_alerts IS NOT DISTINCT FROM 读出来的那份`），所以多个 Worker 同时跑、或者同一轮重跑，同一条提醒只会被认领一次；认领到了再写通知、发邮件。发失败了不补发——宁可少提醒一次，也不要重复打扰。
- **发给谁**：密钥绑定的账号，站内通知加邮件（额度用完之后接口调用会失败，只在铃铛里说一声不够；邮件按密钥主人账号上的「通知语言」写），通知指向 `/account/api-usage`。账号不存在或已停用的密钥不提醒，也不占掉这一档。
- **保留期**：同一轮的最后清理早于 `API_USAGE_RETENTION_DAYS`（默认 400 天，`0` 表示不清理）的用量行——先查出 ID、再按 ID 一批一批删（每批 1000 行），删了多少留一条 `prune_api_usage` 审计。

一轮里有提醒发出、发失败或清理掉了行时，日志里一行 `api usage maintenance tick` 带着汇总（扫了多少把密钥、发了几条提醒与邮件、清理了多少行）。

## 数据维护 {#maintenance}

`maintenance-queue` 上的每日维护（平台蓝图 4.10）：存储对账、孤儿对象回收、运行记录的保留期清理。对账与回收在 `modules/platform/services/storageMaintenance.ts`，分类是 `lib/storage/reconciliation.ts` 里的纯函数（有单元用例），保留期清理在 `modules/platform/services/dataRetention.ts`，每一轮的结果追加成一条 `maintenance-runs` 记录（只追加，对接口只读）。

- **什么时候跑**：Worker 启动时用 BullMQ 的定时调度登记「每天 03:30」（Worker 所在服务器的时区）；启动 60 秒后，如果最近 24 小时之内没有跑过每日维护，另外补跑一次（停机期间错过的不用等到第二天）。
- **对账比什么**：只看当前这一个存储位置（S3 的桶，或本地回退的目录）上、`raw/` 前缀下的对象，与文件库（`stored-files`）的记录摆在一起比，分成四类——对得上、孤儿对象（对象在、没有记录）、对象缺失（记录在、对象没有）、大小不一致。后两类只报告，不替人决定怎么处理。对象超过 20 万个时这一轮只核对前 20 万个，报告里写明没列完。
- **回收的四道保险**（少一道都可能把还在用的文件删掉）：
  1. 只看 AutoBOM 自己写对象的 `raw/` 前缀、只看当前配置的这一个存储位置；删除点再核一次前缀。
  2. 先列对象、后读记录——列完之后才登记的记录一定在读到的记录里。
  3. 宽限期：对象写入之后 N 天之内一律不回收（系统设置「孤儿对象宽限天数」，默认 7 天）。上传是先写对象、后登记记录，正在上传的文件这时在文件库里还没有记录。
  4. 删之前按存储键再核一次文件库：这一轮读记录之后才登记的键不删。
- **每日维护回不回收**跟着系统设置「每日维护时自动回收孤儿对象」（默认关：只扫描、报告，由人在[数据维护页](/user-guide/admin#maintenance)点回收）。一轮最多删 1 万个对象，剩下的下一轮接着删。真的删掉了才写一条 `sweep_storage_objects` 审计，对象是这一条维护记录。
- **刚登记的记录不判对象缺失**：登记不到 10 分钟的记录不参与「对象缺失」的判断——它的对象可能是在这次列举开始之后才写进去的。
- **保留期清理**五类运行记录，一律「先查出 ID、放进事务、再按 ID 删」，真的删掉了才写审计：

  | 类别 | 清哪些 | 保留多久 |
  | --- | --- | --- |
  | 任务外箱（`job_outbox`） | 已派发的记录；待派发与派发失败的留着（中继与人工重放还要用） | 系统设置「已派发任务外箱保留天数」，默认 30 天 |
  | Webhook 投递日志 | 已送达的；失败与待发送的留着供排查与重放 | 系统设置「已送达投递日志保留天数」，默认 90 天 |
  | 数据维护记录 | 已结束的（排队中与执行中的不动） | 固定 90 天 |
  | 接口错误记录（`request_errors`） | 全部按创建时间算，没有状态 | 固定 90 天（不在系统设置里） |
  | 已过期会话（`users_sessions`） | 过了 `expires_at` 的登录会话；仍有效的留着 | 过期即清（固定，不在系统设置里；`id` 是 varchar，按文本数组删） |

  保留天数配 `0` 表示一直保留，这一类一条都不删（后三类的天数不可配，过期会话配的是 0 天宽限、总是执行）。**不清理的**：审计日志、候选、人工确认、匹配运行、暂存记录、导入任务与文件库——它们是追溯依据，只追加。

- **人工发起**：后台的数据维护页调 `POST /api/admin/maintenance/runs`，服务端建一条「排队中」的记录并与写外箱在同一个事务里提交，Worker 认领（排队中 → 执行中，比较并设置）后按类型执行；同一条记录只会执行一次。哪一步失败就把原因记在记录上、以失败收尾，不自动重试。

这些都要 Worker 在运行：只启动应用、不启动 Worker 时，页面上发起的维护会一直显示「排队中」，每日维护也不会跑。

## 转化结果导出 {#bom-export}

`export-queue` 上的 `export-bom-result`（`worker/exportWorker.ts` → `processExportJob`），文件由导出模板生成（`modules/bom/services/conversionExport.ts`）：

- **整份导出**：按这一次匹配运行读出行、候选与人工结论——行与候选都分页读全（每页 500 条），再写进对象存储、登记为 `stored-files`。导出信息写回匹配运行的统计（文件、导出时间、待处理行数、模板与语言），详情页的「下载转化结果」读的就是这一份；完成后给发起人发站内通知，并登记 `bom.export.completed` 出站事件（还有待处理行时 `draft` 为 true）。
- **按层导出**（v2.22.0 起，见[BOM 详情 · 贴装层](/user-guide/bom-detail#placement-layers)）：任务数据里带 `layer`（层号或 `none`）时只导出这一层的行，文件名单独带层。它不顶替整份的转化结果：不回写匹配运行的导出统计，也不发通知、不登记出站事件；审计日志里记下导出的是哪一层。
- 两种导出都记一条审计（模块 `export`、动作 `export_bom_result`）。页面上点了导出之后按任务号轮询任务状态，轮询的接口只认任务号里带着自己这份 BOM 的任务；按层导出在页面上最多等两分钟。

只启动应用、不启动 Worker 时，导出任务一直排在队列里。

## 批量报价与报价单导出 {#quotation}

`quotation-queue`（平台蓝图 4.11、阶段 9），逻辑都在 `modules/quotation/services/batch.ts`：

- **`quote-batch`**（`processQuotationRun`）：对任务范围里的每份 BOM 调 `createQuotation`——与页面上单份生成是同一个函数（已有草稿时跳过）。一份失败不影响其余的：原因记在任务的 `results` 里，进度（`done` / `failed`）每处理一份写回一次，页面上的批量面板按任务号轮询。处理时逐份重新核对**触发人当时的权限与客户范围**：发起之后权限被收走的，那一份记为失败，不建报价单。不重试——每份的成败已经在结果里。
- **`quote-export`**（`processQuotationExport`）：按报价单上的明细生成文件：任务数据里的 `format` 是 `pdf` 时出客户版 PDF（`modules/quotation/services/exportPdf.ts`；取字体、断行、表格与分页的通用件在 `lib/pdf`），其余情况出 Excel（内部版带成本与毛利，客户版只有卖价；`exportExcel.ts`）。任务数据里带着 `compare`（对比的是第几次到第几次）时出的不是整份报价单，而是两次计价之间的差异：「差异汇总」与「逐行差异」两页，只有内部版（`compare.ts` 读出两份计价记录，`versionDiff.ts` 算差异，`exportDiff.ts` 拼表）。文件进对象存储、登记为 `stored-files`，写回报价单的 `exportFile`（最近的一份）与 `exportHistory`（历次导出，每条记下格式与语言，差异导出另记对比的是哪两次）。更新之前重新读一次报价单，不用任务开始时的旧快照，免得把并发的另一次导出顶掉。页面上点了导出之后按任务号轮询 BullMQ 的任务状态，页面轮询的接口只认任务号里带着自己那份报价单 ID 的任务。

批量与导出都要 Worker 在运行：只启动应用、不启动 Worker 时，批量面板会一直显示「正在处理」，导出在约 90 秒后提示超时。

## 发布前仿真 {#simulation}

`matching-queue` 上的 `rule-simulation`（逻辑在 `modules/rules/services/simulations/`）：

- **发起**（接口 `POST /api/rule-versions/{id}/simulate` 与后台的仿真对话框都调 `createRuleSimulation`）：核对权限与样本，建一条「排队中」的仿真记录，并与入队放进同一个事务，然后立即返回记录的 ID。
- **执行**（`runRuleSimulation`）：只处理还在排队的记录——置为运行中，整份 BOM 地把样本的行取出来（一次至多 5,000 行），草稿与基线两个规则包各跑一遍匹配，结果回填到记录，逐行记录（两个版本结果不一样的行，以及拿真值表核对、对不上的行）整批写入（每批五百行一条语句）。它只读：不建匹配运行、不写候选、不改 BOM 行，所以不拿 BOM 的任务互斥锁，也不需要「先清理上一次的半成品」。
- **不自动重试**：入队时就是 1 次。跑不下去的已知原因（草稿已不是草稿、样本 BOM 都没了）记成代码，别的原因看记录上的错误信息；要重来就再发起一次，新旧记录并存。
- **失败回写**：任务失败时，处理函数先把记录置为失败再抛出让队列记为失败；Worker 的 `failed` 事件里再兜一次底（`failUnfinishedRuleSimulation`）——Worker 在跑的途中崩溃、任务随后被队列判为中断时，记录会停在「运行中」，这一步把它置为失败。已经结束的记录不动。
- **发布时的判定不在 Worker 里**：发布草稿时由规则版本的集合钩子现算（读最新的一份已完成仿真、草稿现在的规则指纹、此刻运行采用的版本与系统设置），见[数据模型 · 规则版本](/dev/data-model#rule-version)。

只启动应用、不启动 Worker 时，仿真的记录一直停在「排队中」：后台的规则版本页上看不到结果，打开了发布门槛的库也发布不了草稿（提示没有算数的仿真）。

## 失败回写 {#failure}

三层兜底，保证任务不会无声无息地消失：

1. **任务内**：`processBomImport` 捕获异常，把任务置为失败、把错误追加到 `errorDetails`、把 BOM 置为失败。
2. **队列层**：Worker 的 `failed` 事件监听里再兜一次——如果第 1 层自己都失败了（例如 Payload 没初始化成功），这里把仍处于排队或运行中的任务置为失败。
3. **界面层**：任务详情页醒目地显示失败原因，并提供重试按钮。

错误按 `{ message, name, stack, stage, at }` 记录，多次失败逐条追加。

## 锁与并发 {#concurrency}

- 同一份 BOM 不能同时被两个任务处理：重跑、重新解析接口在入队前检查 `bom-files.parseStatus`，处于解析或匹配中时返回 `422`。
- **数据库级的任务互斥**（`lib/db/bomMutex.ts`）：重跑匹配、导出与导入回滚执行时用 PostgreSQL 会话级咨询锁锁住这份 BOM（`pg_try_advisory_lock(classid, hashtext(bomFileId))`），跨进程、跨容器生效——多个 Worker 实例，或接口与 Worker 同时动手时，同一份 BOM 一次只有一个任务在改写。拿不到锁时按各自的最长等待时间轮询（重跑 5 秒、导出 15 秒、回滚 3 秒），超时报 `409`「这份 BOM 正在执行另一个后台任务」；重跑接口入队前先探一下（`isBomJobLocked`），被占着直接拒绝。进程崩溃断开连接时锁由 PostgreSQL 自动释放，不会留下要人工清理的残留。
- 后台的运维台（`/admin/ops`）与 `GET /api/admin/queues` 读的就是这六条队列的实时计数，见[后台管理](/user-guide/admin#ops)。
- 复核队列上的写入（领取、分派、释放、分诊、进度同步）在一个 `SELECT … FOR UPDATE` 锁住这份 BOM 的事务里做，同时操作同一份 BOM 的请求排队，后到的按先提交的结果判断。
- 大表的暂存写入同时在途的条数有上限（8 条，按连接池大小留出余量），不会占满连接池。
- 每个队列的 Worker 默认并发为 1（BullMQ 默认），需要并行时给 `createWorker` 传第三个参数 `{ concurrency: n }`。

## 日志 {#logging}

Worker 用结构化日志输出一行 JSON：任务开始、结束、失败，带 `jobId`、`bomFileId`、`matchingRunId` 与耗时。排查问题时按这些 ID 在日志里串起整条链路。

## 可观测性 {#metrics}

Worker 是独立于 Web 的进程，指标端点活在 Web 里，所以 Worker 把两样东西写进 Redis 交给它读：

- **心跳**：启动时立刻写一个键（`autobom:metrics:worker:heartbeat:<实例>`，90 秒过期），之后每 30 秒续期，退出时删掉自己的键。指标端点数出还有心跳的进程数 `autobom_workers_alive`——连续三个周期没续上就当它下线了。
- **任务统计**：每处理完一个任务，把完成或失败的次数与耗时累加进 `autobom:metrics:jobs`（`autobom_jobs_processed_total`、`autobom_job_duration_seconds`，按队列与任务名统计）。

两样都是尽力而为：Redis 瞬断时写不进去只吞掉，不影响任务本身的结果。Web 与 Worker 要连同一个 Redis，端点上才看得到 Worker；多台 Worker 共用一个 Redis 时心跳各算各的、统计合在一起。指标端点的鉴权、指标清单与告警建议见[生产部署 · 监控指标](/deploy/production#metrics)。

## 新增一个后台任务 {#adding-a-job}

1. 在 `queues.ts` 里加一个 `getXxxQueue`（或复用现有队列），设好重试次数与退避。
2. 写处理函数：放进对应业务模块的 `services/`（Worker 只做编排，不含业务规则），**开头先处理上一次遗留**，失败时自己回写状态并抛出让队列重试。
3. 在 `worker/index.ts` 里用 `createWorker(队列名, 处理函数)` 注册消费者，按 `job.name` 分发；引用业务模块时走它的公开入口。处理完的计数与耗时由 `createWorker` 自动记录，不用在处理函数里另写；任务名只收代码里写死的短名字，其余归到 `other`。
4. 接口里只做校验并入队，立即返回 `{ status: 'queued', ... }`。核对、入队、审计这些逻辑写在模块服务里，路由保持很薄。
5. 给 `jobId` 定一个能表达幂等语义的规则，并在本页登记。

:::tip 不要把耗时工作放进 Payload 钩子
集合钩子（`afterChange` 等）适合做审计、派生字段这类轻量的事，并且在登录等事务场景里同步写库还可能造成锁等待。长耗时或需要重试的工作一律进队列。
:::
