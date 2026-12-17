---
title: 通知接口
description: 当前登录人的站内通知（列表、未读数、标已读）、通知渠道的状态与测试消息，以及十七类通知（四类复核提醒、两类行评论、三类四眼审批、五类任务与联动、两类 API 额度提醒）的类型与参数
sidebar_position: 4.5
---

站内通知是**本人**的：列表、未读数、标已读三个接口都只作用于当前登录人名下的通知，别人既读不到、也改不了。通知由系统在分派、释放、到期与超时时写入，没有对外的写入接口。

每条通知只存类型与参数，接口返回时另外带上按请求语言渲染好的标题与正文（`title`、`body`）。

## 通知列表 {#list}

`GET /api/notifications`

| 查询参数 | 说明 |
| --- | --- |
| `unread` | `1` 时只返回未读 |
| `page`、`limit` | 分页，每页默认 20 条、最多 50 条 |

```json
{
  "success": true,
  "items": [{
    "id": "…", "kind": "review_assigned",
    "data": { "bomFileId": "…", "label": "客户BOM.xlsx", "customer": "Aurora", "dueAt": null, "openRows": 12, "name": "zhang.san" },
    "link": "/bom/…", "readAt": null, "createdAt": "2026-12-01T00:00:00.000Z",
    "title": "复核任务分派给你",
    "body": "客户BOM.xlsx（Aurora）已由 zhang.san 分派给你复核。"
  }],
  "total": 1, "all": 1, "unread": 1, "page": 1, "limit": 20
}
```

`total` 是当前筛选下的条数，`all` 是不分已读未读的总数，`unread` 是未读数。`data.bomFileId` 指向通知对应的 BOM。

## 未读数 {#unread-count}

`GET /api/notifications/unread-count`

```json
{ "success": true, "unread": 3 }
```

页头的铃铛每分钟查一次，只返回一个数字。

## 标已读 {#read}

`POST /api/notifications/read`

| 请求体 | 含义 |
| --- | --- |
| `{ "ids": ["…"] }` | 把指定的几条标为已读（一次最多 200 条） |
| `{ "all": true }` | 把自己的全部未读标为已读 |

```json
{ "success": true, "updated": 12, "unread": 0 }
```

`updated` 是实际改动的条数：已经读过的、不属于当前登录人的 ID 都不计入。没有登录时三个接口都返回 `401`。

## 渠道状态与测试消息 {#channels}

通知走站内、邮件、短信与即时通讯几个渠道；渠道在部署时配置（见[邮件与短信](/deploy/messaging)）。通知页顶部的渠道状态栏显示的就是这些状态（页面在服务端直接读）。下面第一个接口是同一份数据的接口形式，第二个是状态栏上测试按钮走的接口。站内通知始终可用，不受渠道配置影响。

### 渠道状态 {#channel-status}

`GET /api/notifications/channels`（已登录即可）

```json
{
  "success": true,
  "channels": {
    "email": { "provider": "smtp", "ready": true, "missing": [] },
    "sms": { "provider": "mock", "ready": true, "missing": [] },
    "im": { "provider": "wecom", "ready": false, "missing": ["环境变量 IM_WECOM_WEBHOOK_URL（需为 https:// 开头的企业微信 Webhook 地址）"] }
  },
  "canTestIm": true,
  "imEnabled": true
}
```

每个渠道三项：`provider` 是提供方名（邮件 `mock` / `smtp`，短信 `mock` / `aliyun`，即时通讯 `none` / `mock` / `wecom` / `dingtalk` / `feishu`）；`ready` 表示配齐了，提供方是 `mock` 时恒为就绪；`missing` 是缺的配置项——缺的环境变量写成「环境变量 名字」（即时通讯的 Webhook 地址后面带着对地址的要求），缺的配置项是配置文件里的键名（如 `sms.aliyun.signName`，没有中文，原样返回），这些说明文字按请求的语言取词，脚本判断配没配齐只认 `ready`。只返回提供方名与缺失项，**不返回任何密钥或 Webhook 地址**。`canTestIm` 是当前账号能不能发测试消息（要有「进入后台」权限点）；`imEnabled` 是系统设置里「启用即时通讯渠道推送」的开关——关掉时渠道配得再全，业务通知也不推即时通讯。

### 发一条测试消息 {#test-im}

`POST /api/notifications/test-im`（无请求体），要「进入后台」权限点。向当前配置的即时通讯渠道发一条测试消息，并写审计 `test_im_channel`：

```json
{ "success": true, "result": { "provider": "wecom", "status": 200 } }
```

真实渠道回提供方名与它返回的 HTTP 状态。`result.skipped` 为 `true` 只出现在提供方是 `mock` 时：带 `mock: true`、`reason` 与发件箱里的编号 `outboxId`，表示没有真的发出。没有启用即时通讯渠道（提供方为 `none`）时回 `422`，不发任何东西。

选了真实渠道、却没有配齐时（缺环境变量或配置项，或者 `im.provider` 写的不是认识的提供方名）回 `503`，正文带 `code: "im_not_configured"` 与渠道名（`details.provider`），缺的是哪几项写在 `message` 里，按请求的语言。这一版之前这种情况回的是 `200` 与 `result.skipped`，通知页上的按钮因此显示成「已发送」；现在按钮下面显示失败与缺的是哪几项。审计照旧记一条 `test_im_channel`（`afterData.skipped` 为 `true`）。

渠道拒绝了或没有应答时回 `502`，正文带 `code: "im_provider_error"` 与渠道名（`details.provider`），原因在 `message` 里：渠道返回的错误码与说明、它回的 HTTP 状态，或者「没有应答」与底层的那一句（域名解析不了、连不上、超时）。别的失败照通用规则，回 `500` 与追踪号。

## 类型与参数 {#kinds}

| `kind` | 什么时候产生 | `data` 里的参数 |
| --- | --- | --- |
| `review_assigned` | 别人把 BOM 分派给你 | `label`、`customer`、`name`（分派人）、`dueAt`、`openRows` |
| `review_released` | 有分派权限的人把你领取的 BOM 释放回队列 | `label`、`customer`、`name`（释放人） |
| `review_due_soon` | 截止前 24 小时 | `label`、`customer`、`dueAt`、`openRows`、`unclaimed` |
| `review_overdue` | 超期后第一次与之后的每日提醒 | 同上，另有 `repeat`（是否每日重复提醒） |
| `review_comment` | 别人在一份 BOM 的某一行下写了评论（发给负责人） | `label`、`customer`、`ref`（行的叫法：位号 / 客户料号 / 行号）、`rowId`、`name`（评论的人）、`kind`（`internal` / `question`） |
| `review_mention` | 别人写评论时提及了你 | 同上，另有 `rowId` |
| `review_approval_requested` | 复核完成并提交四眼审批（发给合格审批人，另发邮件） | `label`、`customer`、`name`（申请人） |
| `review_approval_approved` | 四眼审批通过（发给申请人与负责人） | `label`、`customer`、`name`（审批人） |
| `review_approval_rejected` | 四眼审批被驳回（发给申请人与负责人，另发邮件） | `label`、`customer`、`name`（审批人）、`note`（驳回原因） |
| `bom_import_completed` | BOM 上传解析与自动匹配完成（发给触发上传的账号，同时推 IM） | `label`、`customer`、`bomFileId`、`openRows`、`totalRows` |
| `bom_import_failed` | BOM 导入或匹配失败（同时推 IM） | `importJobId`、`label`（任务 ID）、`customer`、`note`（错误原因，最多 300 字） |
| `bom_export_completed` | 异步导出生成了结果文件（发给触发导出的账号） | `label`、`customer`、`bomFileId`、`file`（结果文件名）、`openRows` |
| `bom_ready_for_review` | 新导入的 BOM 匹配完成且有待处理行（发给该客户范围内有领取或分诊权限的复核人员，触发上传的账号除外） | `label`、`customer`、`bomFileId`、`openRows` |
| `external_sync_completed` | 转化完成后的自动联动全部成功（同时推 IM） | `label`、`customer`、`bomFileId`、`importJobId`、`totalRows`、`succeeded`、`failed`、`note`（连接名） |
| `external_sync_failed` | 转化完成后的自动联动有目标失败（同时推 IM） | 同上，`note` 是失败原因（最多 300 字） |
| `api_quota_warning` | 设了每日转化额度的 API 密钥今天的转化次数到了提醒阈值（发给密钥绑定的账号，另发邮件） | `name`（密钥名称）、`prefix`、`used`、`limit`、`level`（阈值百分比）、`dueAt`（额度恢复时刻） |
| `api_quota_exhausted` | 同一把密钥今天的额度已用完（另发邮件） | 同上 |

`unclaimed` 为真表示这份 BOM 当时没有负责人、通知发给了管队列的人。`link` 一般指向 BOM 详情页；行评论的两类带着 `rowId`，指向复核台里的那一行（`/review/<BOM ID>?row=<行 ID>`）；四眼审批的三类指向该 BOM 的复核台（`/review/<BOM ID>`）；导入失败指向任务详情页；API 额度提醒指向密钥主人的「我的 API 用量」页（`/account/api-usage`）。文案的规则见用户手册的[通知与提醒](/user-guide/notifications)。

```bash
# 带 Cookie 的请求要同时带 Origin（脚本调用时的要求，见「认证接口」）
curl -b cookies.txt -H "Origin: $BASE" $BASE/api/notifications/unread-count
curl -b cookies.txt -H "Origin: $BASE" -X POST $BASE/api/notifications/read \
  -H 'Content-Type: application/json' -d '{"all":true}'
```

通知集合 `notifications` 本身不能用 Payload REST 读写：新建、修改、删除在集合的访问控制里全部关闭，读取只返回本人名下的记录。
