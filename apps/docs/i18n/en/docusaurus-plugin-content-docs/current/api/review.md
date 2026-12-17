---
title: Manual review APIs
description: Confirm, reject, mark as pending, ignore, manually bind or reopen a single BOM row, apply a decision to checked rows and undo a batch, confirm the top candidate in bulk, row comments (internal notes, questions to the customer, mentions and resolving), and read and work the review queue (claim, release, assign, triage)
sidebar_position: 4
---

Manual reviews are **append-only**: each call adds a new review record and never modifies or deletes history. The current status of a row is the status of its most recent record. Undoing a batch is an append as well - one "Reopen" record for each row of that batch.

Read-only auditors cannot call these APIs (`403`). Regular users can only act on rows within their own customer scope. While a BOM is being re-matched (`parseStatus` is `matching` or `parsing`) new decisions are refused (`422`): matching rewrites the row statuses when it finishes.

For the page behind these endpoints see [Review workbench](/user-guide/review-workbench) in the user guide.

## Reviewing a single row {#review}

`POST /api/bom-rows/{rowId}/review`

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `action` | string | Yes | `confirm_candidate`, `manual_bind`, `reject_all`, `mark_pending`, `ignore_row`, `reopen` |
| `candidateId` | string | Required for `confirm_candidate` | The candidate to confirm. It must belong to this row |
| `materialId` | string | One of the two for `manual_bind` | The ID of the material to bind |
| `materialCode` | string | One of the two for `manual_bind` | Or bind by material code |
| `comment` | string | No | A note, at most 2000 characters. When the customer's substitute policy is "Require review attention" and the candidate being confirmed is a substitute, `comment` is required (not only blanks) |

| `action` | Meaning | New status of the row |
| --- | --- | --- |
| `confirm_candidate` | Confirm one candidate | `confirmed` |
| `manual_bind` | Bind a material that is not among the candidates (the candidates of the latest run go back to pending) | `confirmed` |
| `reject_all` | Reject all candidates of the row | `rejected` |
| `mark_pending` | Mark the row as pending | `needs_review` |
| `ignore_row` | Ignore the row | `ignored` |
| `reopen` | Reopen: a row that has a decision goes back to open, and the confirmation marks on its candidates are cleared | `matched` (it has candidates) or `needs_review` (it has none) |

```json
{ "success": true, "reviewId": "…", "rowStatus": "confirmed", "batchId": "…", "openRows": 12 }
```

`batchId` is the batch this review record belongs to (a single-row decision gets one of its own), and `openRows` is how many open rows the BOM has left after the write.

**Substitutes and the written reason**: a substitute is a candidate found by fuzzy PN match, parameter match, gear fallback or descriptor keywords (the truth table, exact PN hits and exact alias hits do not count). When the customer's substitute policy is "Require review attention", `confirm_candidate` on a substitute must carry a `comment` with content, otherwise the call gets `422` asking for what was checked. The check follows the customer's **current** setting, not the snapshot the matching run took. The other decisions (manual binding, reject, hold, ignore, reopen) never require it. The definition is described in the user guide under [Substitute policy](/user-guide/projects#substitute-policy).

```bash
# A request that carries a cookie must also carry Origin (required when calling from a script; see "Authentication APIs").
# The comment "客户指定" (specified by the customer) is sample data.
curl -b cookies.txt -H "Origin: $BASE" -X POST $BASE/api/bom-rows/<rowId>/review \
  -H 'Content-Type: application/json' \
  -d '{"action":"manual_bind","materialCode":"RES-0603-10K-1%","comment":"客户指定"}'

# Reopen a row that already has a decision
curl -b cookies.txt -H "Origin: $BASE" -X POST $BASE/api/bom-rows/<rowId>/review \
  -H 'Content-Type: application/json' -d '{"action":"reopen"}'
```

| Status code | Reason |
| --- | --- |
| `401` / `403` | Not logged in; auditor; or the row is not within your customer scope |
| `404` | The row, the candidate or the material does not exist |
| `422` | `candidateId` or a material is missing; the candidate does not belong to this row; the BOM has no matching run yet; `reopen` on a row that is still open; the BOM is being re-matched; the customer requires review attention and a substitute is confirmed without a written reason |

## Batch decisions and undo {#batch}

`POST /api/bom/{bomId}/review-batch` (needs `bom.review`)

Applies one decision to the checked rows:

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `rowIds` | string[] | Yes | 1 to 2000 row IDs, all of them belonging to this BOM |
| `action` | string | Yes | `confirm_top`, `reject_all`, `mark_pending`, `ignore_row`, `reopen` |
| `comment` | string | No | Written into every review record of the batch, at most 2000 characters; for `confirm_top` it is also the reason that lets substitute rows be confirmed |

`confirm_top` is recorded as `confirm_candidate` (the chosen candidate is the first one of the latest run; the note defaults to the bulk-confirm wording). **Only rows whose status will actually change are touched**: confirming top candidates only applies to `matched` rows that have a first candidate; reopening only applies to rows that have a decision; rows already in the target status are skipped.

When the customer requires review attention, confirming top candidates only handles the rows whose first candidate is not a substitute, plus the substitute rows when the batch carries a `comment`. A row whose first candidate is a substitute is left untouched when the batch has no `comment` (or only blanks), and goes into `needsReason` - it is left for a single-row decision with a written reason.

Rows whose top candidate is **tied** are left untouched as well and go into `needsChoice`: the first candidate has the same score as another candidate with a different spec (the matching run recorded them in `tiedWith` in its score breakdown and lowered the confidence by one level). Which one leads is decided only by the order among same-score candidates, so the system does not choose; a person picks one. Confirming any single candidate of the row (`confirm_candidate`) works as usual. Matching runs completed before the upgrade do not have that record: for those rows the candidate that ranks first is confirmed as before; match again to get the behaviour described here. The rule is described under [Matching engine](/dev/matching-engine#tied).

```json
{
  "success": true,
  "batchId": "…", "action": "confirm_top", "matchingRunId": "…",
  "changed": ["<rowId>"], "skipped": ["<rowId>"], "needsReason": ["<rowId>", "<rowId>"], "needsChoice": ["<rowId>"], "openRows": 2
}
```

`needsReason` and `needsChoice` can only be non-empty for `confirm_top`, and list exactly the two kinds of rows described above.

Undoing an earlier batch: same address, request body `{ "undo": "<batchId>" }`. Undo does not delete anything; it appends one "Reopen" record to each row the batch changed (the note reads "Undo:" followed by the original decision), and the rows go back to open. Only rows that nobody has touched since are undone - the row still has the status the batch wrote and no newer review record exists; the rest go into `skipped`. A "Reopen" batch cannot be undone (`422`).

```bash
# Reject three rows
curl -b cookies.txt -H "Origin: $BASE" -X POST $BASE/api/bom/<bomId>/review-batch \
  -H 'Content-Type: application/json' -d '{"rowIds":["<rowId>","<rowId>","<rowId>"],"action":"reject_all"}'

# Undo that batch
curl -b cookies.txt -H "Origin: $BASE" -X POST $BASE/api/bom/<bomId>/review-batch \
  -H 'Content-Type: application/json' -d '{"undo":"<batchId>"}'
```

The review records, the candidate marks and the row statuses of one batch are written in a single database transaction, and the open-row count and completion time of the BOM are synced with it. A batch that actually changed rows also gets one audit entry, `review_batch_<action>`; an undo gets `review_batch_undo`.

| Status code | Reason |
| --- | --- |
| `401` / `403` | Not logged in; no `bom.review`; the BOM is not within your customer scope |
| `404` | The BOM does not exist; the batch to undo does not exist (or belongs to another BOM) |
| `422` | No rows given or more than 2000; a row does not belong to this BOM; the BOM has no matching run yet when confirming top candidates; undoing a "Reopen" batch; the BOM is being re-matched |

## Confirming the top candidate in bulk {#bulk}

`POST /api/bom/{bomId}/review-bulk` (no request body)

Confirms, in one go, every row of the BOM that is **matched but has no manual conclusion yet**, as its first candidate.

```json
{ "success": true, "confirmed": 244, "matchingRunId": "…", "needsReason": 0, "needsChoice": 0 }
```

- Only rows with the status `matched` (they have candidates and none is confirmed) are processed. Rows that are confirmed, rejected, pending or ignored are not affected.
- At most 2000 rows per call. For more, call it in batches.
- It is the special case of the batch API above (`confirm_top` on every `matched` row); its path and input are unchanged, and the response has two more counts, `needsReason` and `needsChoice`. The response carries no `batchId`, so to undo use the review workbench or `review-batch`. Each row gets its own `review_confirm_candidate` audit entry, and the whole batch gets one `review_batch_confirm_top` entry.
- When the customer requires review attention, rows whose first candidate is a substitute are not confirmed (this endpoint has no input for a reason). They stay open, and `needsReason` is how many such rows there are; to confirm them, use the batch API above with a `comment`, or confirm them one by one.
- Rows whose top candidate is tied are not confirmed either; `needsChoice` is how many such rows there are. To confirm them, pick a candidate for the row one by one (the definition is under `needsChoice` in the section above).

## Querying review records {#query}

Review records are the Payload collection `bom-row-reviews`, queried through REST:

```bash
# All review records of one row (newest first)
GET /api/bom-row-reviews?where[bomRow][equals]=<rowId>&sort=-reviewedAt&depth=1

# Number of review records in one matching run
GET /api/bom-row-reviews?where[matchingRun][equals]=<runId>&limit=0
```

Records are only ever added. `update` and `delete` are forbidden entirely by the collection access control. The `batchId` field is shared by the records written in one batch operation (a single-row decision gets one of its own); query a batch by it:

```bash
GET /api/bom-row-reviews?where[batchId][equals]=<batchId>&sort=rowNo&depth=0
```

## Review queue {#queue}

The unit of the review queue is one BOM. The queue fields (priority, due date, assignee, completion time, project) are **changed only through the endpoints below**: editing these fields of `bom-files` directly through Payload REST is refused (`400`). For what the terms mean and for the page see [Review queue](/user-guide/review-queue) in the user guide.

### Queue data {#queue-data}

`GET /api/review/queue` (needs `bom.read`; the data scope applies)

The query parameters are the same as the page address: `status` (`open` by default / `completed` / `all`), `customer`, `priority` (`normal` / `high` / `urgent`), `assignee` (`all` by default / `mine` / `unclaimed` / an account ID), `due` (`all` by default / `overdue` / `soon` / `none`), `project`, `q`, `sort` (`due` by default / `priority` / `open` / `created`), `page`, `limit`. ID parameters that are not UUIDs are treated as if the filter were not given.

```json
{
  "success": true,
  "queue": {
    "items": [{
      "id": "…", "versionLabel": "customer-bom.xlsx", "customerId": "…", "customerName": "Aurora",
      "projectName": "Model A", "priority": "urgent", "dueAt": "2026-12-01T01:00:00.000Z", "overdue": false,
      "assigneeId": "…", "assigneeName": "zhang.san", "assignedAt": "2026-11-29T02:00:00.000Z", "completedAt": null,
      "totalRows": 300, "openRows": 12, "needsReviewRows": 3, "substituteRows": 2, "substitutePolicy": "require_approval", "createdAt": "2026-11-28T08:00:00.000Z"
    }],
    "total": 1, "page": 1, "limit": 20,
    "kpi": { "open": 1, "overdue": 0, "unclaimed": 0, "mine": 1, "dueSoon": 1, "openRows": 12, "completedThisWeek": 0 },
    "workload": [{ "assigneeId": "…", "assigneeName": "zhang.san", "open": 1, "overdue": 0, "important": 1, "openRows": 12, "completedThisWeek": 0 }],
    "filters": { "status": "open", "customer": "", "priority": "", "assignee": "all", "due": "all", "project": "", "q": "", "sort": "due" }
  }
}
```

`overdue` is only ever true for open BOMs; `openRows` is the number of rows with status `matched` or `needs_review`. `substituteRows` is how many of those open rows have a substitute as top candidate (it comes from the mark the matching run writes into the row diagnostics, so matching done before the upgrade has none), and `substitutePolicy` is the customer's current substitute policy (`allow` / `require_approval` / `strict_pn`).

### Claim, release, assign {#claim}

`POST /api/bom/{bomId}/review-claim`

| Request body | Action | Permission point |
| --- | --- | --- |
| `{}` | Claim: take the BOM for yourself. Does nothing when it is already yours | `review.claim` |
| `{ "release": true }` | Release back to the queue. You can only release your own claim; holders of `review.assign` can release anybody's | `review.claim` |
| `{ "assigneeId": "…" }` | Assign to a given account (yourself included). Does nothing when the assignee does not change | `review.assign` |

```json
{ "success": true, "changed": true, "priority": "urgent", "dueAt": null, "projectName": "", "assigneeId": "…", "assigneeName": "zhang.san", "assignedAt": "2026-11-29T02:00:00.000Z", "completedAt": null }
```

`changed` being `false` means the state was already like that: nothing was written and nothing audited. Every real change writes one audit entry: `review_claim`, `review_release` (with the previous assignee), `review_assign` (with the new and the previous assignee).

An assignee has to satisfy all of the following: the account exists and its status is "Active", it holds the `bom.review` permission point, and it can access the customer of this BOM.

| Status code | Reason |
| --- | --- |
| `401` / `403` | Not logged in; the permission point is missing; the BOM is not within your customer scope |
| `404` | The BOM does not exist; when assigning, the account does not exist |
| `409` | When claiming: already claimed by someone else |
| `422` | The review is already completed (no open rows); the assignee is not eligible; `release` and `assigneeId` were both given |

### Triage {#triage}

`PATCH /api/bom/{bomId}/review-triage` (needs `review.triage`)

| Field | Type | Description |
| --- | --- | --- |
| `priority` | string | `normal` / `high` / `urgent` |
| `dueAt` | string or `null` | An **ISO 8601 time with a time zone** (for example `2026-12-01T09:00:00Z`); `null` removes the due date |
| `projectName` | string or `null` | At most 100 characters; `null` clears it |

All three may be omitted; omitted ones stay unchanged. The response is the same review plan as the claim endpoint. A value equal to the current one is not a change (`changed: false`).

| Status code | Reason |
| --- | --- |
| `422` | None of the three was given; the priority is out of range; the due date has no time zone or cannot be parsed; the project name is longer than 100 characters |

### Assignee candidates {#assignees}

`GET /api/review/assignees?customerId={customerId}` (needs `review.assign`)

Returns the accounts that can be assigned for this customer: active, holding `bom.review`, able to access the customer. Only IDs and display names, no other account information.

```json
{ "success": true, "assignees": [{ "id": "…", "name": "zhang.san", "roleName": "物料工程师", "roleNameEn": "Material Engineer" }] }
```

When the customer is outside your own data scope the response is `403` (not an empty list).

## Row comments {#comments}

What reviewers leave under a row while working: internal notes or questions to the customer, append-only, questions can be resolved. Writes only go through the three endpoints below (the review module's services); the `bom-row-comments` collection is read-only through the Payload REST API and the admin forms.

### Add a comment {#comment-add}

`POST /api/bom-rows/{rowId}/comments` (needs `bom.review`; an internal note also needs `review.note`)

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `body` | string | yes | The comment, at most 2000 characters, line breaks preserved |
| `kind` | string | no | `internal` (internal note, the default) or `question` (question to the customer) |
| `replyToId` | string | no | The comment being replied to; it must belong to the same row |
| `mentionedUserIds` | string[] | no | Mentioned accounts, at most 20: each must be active and able to reach this customer; an internal note also requires the `review.note` permission |

```json
{
  "success": true,
  "comment": {
    "id": "…", "rowId": "…", "kind": "question", "body": "Please double-check the quantity of this row.",
    "authorId": "…", "authorName": "zhang.san", "createdAt": "2026-12-01T10:00:00.000Z",
    "replyToId": "", "replyToName": "", "mentions": [{ "id": "…", "name": "li.si" }],
    "resolvedAt": null, "resolvedByName": ""
  }
}
```

Once the comment is stored: the assignee of the BOM (unless they are the author) gets an in-app notification (`review_comment`); each mentioned account (unless they are the author) gets another one (`review_mention`) with an email when SMTP is configured, linking straight to that row in the review workbench. A notification that fails to go out does not affect the comment.

| Status | Reason |
| --- | --- |
| `401` / `403` | Not signed in; no `bom.review`; writing an internal note without `review.note`; the row is outside your customer scope |
| `404` | The row does not exist; the comment being replied to does not exist or is an internal note you cannot see |
| `422` | Body empty or longer than 2000 characters; kind out of range; the comment replied to belongs to another row; a mentioned account does not exist, is disabled, cannot reach this customer or cannot see internal notes; more than 20 mentions |

### All comments of a BOM {#comment-list}

`GET /api/bom/{id}/comments` (needs to be able to see the BOM)

Returns every comment of the BOM in chronological order, same shape as above (with `replyToName` filled in); internal notes are only returned to accounts with `review.note`. The workbench fetches everything with the page; this endpoint is for other entry points and checks.

| Status | Reason |
| --- | --- |
| `401` / `403` | Not signed in; the BOM is outside your customer scope |
| `404` | The BOM does not exist |

### Mark resolved {#comment-resolve}

`POST /api/bom-row-comments/{id}/resolve` (needs `bom.review`, within the customer scope)

Only a "question to the customer" can be resolved (an internal note returns `422`); whoever asked it and anyone with `bom.review` within the scope can do it; resolving twice returns the comment as it is, without an error. Returns `{ "success": true, "comment": { … } }` with `resolvedAt` and `resolvedByName` filled in.

Adding and resolving each write one audit entry (`review_comment`, `review_resolve_comment`).

## Four-eyes approval {#approval}

When a customer has "Second-person approval before delivery" (`customers.reviewApprovalRequired`) enabled, its BOMs must be approved by a second person after review completes before export generation or conversion-result download is allowed. State and history are stored on `bom-files` (`reviewApprovalStatus`, `reviewApprovalRequestedBy`, `reviewApprovalRequestedAt`, `reviewApprovalDecidedBy`, `reviewApprovalDecidedAt`, `reviewApprovalNote`) and are written only through the endpoint below; direct edits through admin forms or Payload REST are blocked by the change hook.

### Request, approve, or reject {#approval-action}

`POST /api/bom/{bomId}/review-approval`

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `action` | string | yes | `request` (needs `bom.review`), `approve` (needs `review.approve`), or `reject` (needs `review.approve`) |
| `note` | string | required for `reject` | Approval note or rejection reason, at most 2000 characters |

```json
{
  "success": true,
  "approval": {
    "required": true, "status": "pending",
    "requestedById": "…", "requestedByName": "zhang.san", "requestedAt": "2026-12-02T00:00:00.000Z",
    "decidedById": "", "decidedByName": "", "decidedAt": null, "note": "",
    "canRequest": false, "canDecide": false,
    "decideBlocked": "The requester cannot approve their own request; ask another account with the four-eyes approval permission.",
    "exportBlocked": true,
    "exportBlockedReason": "This customer requires second-person approval before delivery; export and download are allowed after approval."
  }
}
```

- **Approver eligibility**: active account holding `review.approve`, within the customer scope, **neither the requester nor anyone who has written a review record in `bom-row-reviews` for any row of this BOM**.
- **Notifications and auditing**: requesting writes `review_approval_request` (with `afterData.approvers`) and sends in-app + email notifications (`review_approval_requested`) to every eligible approver; approving writes `review_approval_approve` and notifies the requester and assignee (`review_approval_approved`); rejecting writes `review_approval_reject` and sends in-app + email notifications with the reason (`review_approval_rejected`).
- **Automatic invalidation on decision change**: while `pending` or `approved`, any single-row, batch, undo, or reopen change - or a re-match - resets the status to `not_required` and writes a `review_approval_invalidate` audit entry (`meta.reason = "decisions_changed"`). A no-op batch that modifies zero rows does not invalidate an approval.
- **Export and download gating**: until `approved`, both `POST /api/bom/{bomId}/export` and `GET /api/stored-files/{fileId}/download` for conversion result files return `403` (even for accounts holding `files.read`).

| Status | Reason |
| --- | --- |
| `401` / `403` | Not signed in; missing `bom.review` (request) or `review.approve` (decide); BOM outside your customer scope |
| `404` | The BOM does not exist |
| `409` | Requesting when already `pending` or `approved`; deciding when not `pending` |
| `422` | Customer does not require approval; BOM still has open rows; no eligible approver exists; requester or a BOM reviewer attempting to approve; rejecting without a note or note too long |

## Manual conclusions when matching is re-run {#rerun}

After matching is re-run, rows whose candidates have not changed **keep** their earlier manual conclusion automatically: in the new run, the system appends a review record identical to the original conclusion for each of these rows (with the original reviewer). Callers do not need to submit anything again. A row that was reopened (its latest record is `reopen`) does not carry its earlier conclusion; it goes back to open according to this run's candidate results.

For the page-level description see [BOM details and manual review](/user-guide/bom-detail).
