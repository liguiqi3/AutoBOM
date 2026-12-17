---
title: Notification APIs
description: The signed-in account's in-app notifications (list, unread count, mark as read), the status of the notification channels and the test message, and the seventeen kinds of notification (four review reminders, two row comment kinds, three four-eyes approval kinds, five job and sync kinds, two API quota kinds) with their parameters
sidebar_position: 4.5
---

In-app notifications are **personal**: the list, unread count and mark-as-read endpoints act only on the notifications of the signed-in account. Nobody else can read them or change them. Notifications are written by the system on assignment, release, due dates and overdue reviews; there is no endpoint for writing them.

Each notification stores only its kind and parameters. The responses add a title and body rendered in the request language (`title`, `body`).

## List {#list}

`GET /api/notifications`

| Query parameter | Meaning |
| --- | --- |
| `unread` | `1` returns unread notifications only |
| `page`, `limit` | Pagination; 20 per page by default, 50 at most |

```json
{
  "success": true,
  "items": [{
    "id": "…", "kind": "review_assigned",
    "data": { "bomFileId": "…", "label": "customer-bom.xlsx", "customer": "Aurora", "dueAt": null, "openRows": 12, "name": "zhang.san" },
    "link": "/bom/…", "readAt": null, "createdAt": "2026-12-01T00:00:00.000Z",
    "title": "Review assigned to you",
    "body": "customer-bom.xlsx (Aurora) was assigned to you for review by zhang.san."
  }],
  "total": 1, "all": 1, "unread": 1, "page": 1, "limit": 20
}
```

`total` is the count under the current filter, `all` the count regardless of read state and `unread` the unread count. `data.bomFileId` points at the BOM the notification is about.

## Unread count {#unread-count}

`GET /api/notifications/unread-count`

```json
{ "success": true, "unread": 3 }
```

The bell in the page header polls this once a minute; it returns a single number.

## Mark as read {#read}

`POST /api/notifications/read`

| Request body | Meaning |
| --- | --- |
| `{ "ids": ["…"] }` | Mark the given notifications as read (at most 200 at a time) |
| `{ "all": true }` | Mark all of your unread notifications as read |

```json
{ "success": true, "updated": 12, "unread": 0 }
```

`updated` is the number of rows actually changed: IDs that are already read, or that belong to someone else, are not counted. All three endpoints return `401` when not signed in.

## Channel status and the test message {#channels}

Notifications travel through several channels: in-app, email, SMS and instant messaging; the channels are configured at deployment (see [Email and SMS](/deploy/messaging)). The channel status bar at the top of the notifications page shows exactly these states (the page reads them on the server). The first endpoint below is the same data as an API; the second is what the test button on that bar calls. In-app notifications always work, whatever the channel configuration is.

### Channel status {#channel-status}

`GET /api/notifications/channels` (signed in is enough)

```json
{
  "success": true,
  "channels": {
    "email": { "provider": "smtp", "ready": true, "missing": [] },
    "sms": { "provider": "mock", "ready": true, "missing": [] },
    "im": { "provider": "wecom", "ready": false, "missing": ["Environment variable IM_WECOM_WEBHOOK_URL (must be an https:// WeCom webhook URL)"] }
  },
  "canTestIm": true,
  "imEnabled": true
}
```

Each channel has three fields: `provider` is the provider (`mock` / `smtp` for email, `mock` / `aliyun` for SMS, `none` / `mock` / `wecom` / `dingtalk` / `feishu` for instant messaging); `ready` means everything needed is configured — with the `mock` provider it is always true; `missing` lists what is missing — a missing environment variable is written as "Environment variable NAME" (for an instant-messaging webhook URL the requirement on the URL follows in brackets), and a missing configuration entry is the key in the configuration file (such as `sms.aliyun.signName`), returned as it is. These texts follow the language of the request; scripts should rely on `ready` and not parse them. Only provider names and missing items are returned — **never a secret or a webhook URL**. `canTestIm` says whether the current account may send the test message (it needs the "Open the admin panel" permission point); `imEnabled` is the "push to instant messaging" switch in the system settings — when it is off, business notifications are never pushed to instant messaging however complete the channel is.

### Sending a test message {#test-im}

`POST /api/notifications/test-im` (no request body), needs the "Open the admin panel" permission point. Sends one test message to the configured instant messaging channel and writes the audit entry `test_im_channel`:

```json
{ "success": true, "result": { "provider": "wecom", "status": 200 } }
```

With a real channel the provider and the HTTP status it answered with are returned. `result.skipped` being `true` occurs with the `mock` provider only: it carries `mock: true`, a `reason` and the `outboxId` in the mock outbox, meaning nothing really left. When no instant messaging channel is enabled (provider `none`) the response is `422` and nothing is sent.

When a real channel is chosen but not fully configured (an environment variable or a configuration entry is missing, or `im.provider` is not a recognized provider name) the response is `503` with `code: "im_not_configured"` and the channel name (`details.provider`) in the body; what is missing is in `message`, in the language of the request. Before this version that case answered `200` with `result.skipped`, so the button on the notifications page reported the message as sent; the button now shows the failure and what is missing below it. The audit entry `test_im_channel` is still written (`afterData.skipped` is `true`).

When the channel refuses or does not answer, the response is `502` with `code: "im_provider_error"` and the channel name (`details.provider`) in the body; the reason is in `message`: the error code and text the channel returned, the HTTP status it answered with, or "no answer" together with the underlying line (name not resolvable, connection refused, timeout). Other failures follow the common rule: `500` with a tracking ID.

## Kinds and parameters {#kinds}

| `kind` | Created when | Parameters in `data` |
| --- | --- | --- |
| `review_assigned` | Someone else assigns a BOM to you | `label`, `customer`, `name` (who assigned), `dueAt`, `openRows` |
| `review_released` | Someone with the assign permission releases a BOM you had claimed back to the queue | `label`, `customer`, `name` (who released) |
| `review_due_soon` | Within 24 hours before the due time | `label`, `customer`, `dueAt`, `openRows`, `unclaimed` |
| `review_overdue` | The first reminder after the due time, then the daily repeats | Same as above, plus `repeat` (whether this is a daily repeat) |
| `review_comment` | Someone else writes a comment under a row of a BOM (sent to the assignee) | `label`, `customer`, `ref` (how the row is named: refdes / customer PN / row number), `rowId`, `name` (who commented), `kind` (`internal` / `question`) |
| `review_mention` | Someone mentions you in a comment | Same as above, plus `rowId` |
| `review_approval_requested` | Review is completed and approval is requested (sent to eligible approvers, with email) | `label`, `customer`, `name` (who requested) |
| `review_approval_approved` | Four-eyes approval granted (sent to requester and assignee) | `label`, `customer`, `name` (who approved) |
| `review_approval_rejected` | Four-eyes approval rejected (sent to requester and assignee, with email) | `label`, `customer`, `name` (who rejected), `note` (rejection reason) |
| `bom_import_completed` | BOM upload parsing and automatic matching finished (sent to the uploader, also pushed to IM) | `label`, `customer`, `bomFileId`, `openRows`, `totalRows` |
| `bom_import_failed` | BOM import or matching failed (also pushed to IM) | `importJobId`, `label` (the job ID), `customer`, `note` (error summary, at most 300 characters) |
| `bom_export_completed` | Asynchronous export finished generating the result file (sent to the user who triggered the export) | `label`, `customer`, `bomFileId`, `file` (result file name), `openRows` |
| `bom_ready_for_review` | A newly imported BOM finished matching with open rows (sent to reviewers who can claim or triage in that customer's scope, except the uploader) | `label`, `customer`, `bomFileId`, `openRows` |
| `external_sync_completed` | The automatic sync after a conversion succeeded for every target (also pushed to IM) | `label`, `customer`, `bomFileId`, `importJobId`, `totalRows`, `succeeded`, `failed`, `note` (connection names) |
| `external_sync_failed` | The automatic sync after a conversion failed for at least one target (also pushed to IM) | Same as above; `note` is the failure reason (at most 300 characters) |
| `api_quota_warning` | An API key with a daily conversion quota reached the alert threshold for today (sent to the account the key is bound to, with email) | `name` (key name), `prefix`, `used`, `limit`, `level` (threshold in percent), `dueAt` (when the quota resets) |
| `api_quota_exhausted` | The same key has used up today's quota (with email) | Same as above |

`unclaimed` being true means the BOM had no assignee at the time and the notification went to the people who run the queue. `link` usually points at the BOM detail page; the two comment kinds carry a `rowId` and point at that row in the review workbench (`/review/<BOM ID>?row=<row ID>`); the three approval kinds point at that BOM in the review workbench (`/review/<BOM ID>`); a failed import points at the import job; an API quota alert points at the key owner's "My API usage" page (`/account/api-usage`). For how the texts are phrased see [Notifications and reminders](/user-guide/notifications) in the user guide.

```bash
# A request that carries a cookie must also carry Origin (required when calling from a script; see "Authentication APIs").
curl -b cookies.txt -H "Origin: $BASE" $BASE/api/notifications/unread-count
curl -b cookies.txt -H "Origin: $BASE" -X POST $BASE/api/notifications/read \
  -H 'Content-Type: application/json' -d '{"all":true}'
```

The `notifications` collection itself cannot be read or written through Payload REST: create, update and delete are all closed in the collection's access control, and reads only return the signed-in account's own records.
