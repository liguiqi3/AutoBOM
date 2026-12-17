---
title: Personal regex rule APIs
description: "Create, read, update and delete personal regex rules: ownership, applicable customers, and the safety checks run before saving"
sidebar_position: 7
---

Personal regex rules belong to **one individual user** and do not take part in rule versions or the publishing flow. Reading them is also left to the Payload REST API; the write methods are handled by our own routes.

## Permission model {#permissions}

| Role | Can read | Can write |
| --- | --- | --- |
| User | Their own rules | Their own rules |
| Administrator, material engineer | All | All (they can maintain rules for others and set the owner through `owner`) |
| Read-only auditor | All | None |

An `owner` passed in by a regular user is ignored, and the rule always belongs to that user. Trying to set an applicable customer outside the user's own scope is rejected (`403`).

## Creating a rule {#create}

`POST /api/user-regex-rules`

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `name` | string | — | Name. Required, at most 120 characters. The type keyword in the name decides the type of parameter it extracts |
| `pattern` | string | — | Regular expression. Required, at most 4000 characters |
| `flags` | string | `i` | At most 8 flags |
| `priority` | number | `100` | From 0 to 9999 |
| `enabled` | boolean | `true` | |
| `applicableCustomerIds` | string[] | `[]` | Applicable customers. An empty array means all customers of that user |
| `owner` | string | Current user | ID of the owning user. Anyone holding "Rules: edit" can set it for someone else |

```json
{ "success": true, "id": "…" }
```

## Editing and deleting {#update-delete}

- `PATCH /api/user-regex-rules/{id}`: every field in the table above (except `owner`) is optional.
- `DELETE /api/user-regex-rules/{id}`: deletion cannot be undone.

When editing, the compile and backtracking checks run again only if `pattern` or `flags` changed. Just toggling the enabled state or adjusting the priority does not trigger them.

## Checks run when saving {#validation}

| Status code | Reason |
| --- | --- |
| `401` / `403` | Not logged in; read-only auditor; not your own rule; or an applicable customer outside your scope |
| `422` | The regular expression has a syntax error, or the measured time exceeds 150 ms (severe backtracking); or the user has reached the limit of **50** rules |

## Querying {#query}

```bash
# My rules
GET /api/user-regex-rules?where[owner][equals]=<userId>&sort=priority&depth=1

# Rules that apply to one customer (rules not limited to a customer count as well)
GET /api/user-regex-rules?where[or][0][applicableCustomers][contains]=<customerId>&where[or][1][applicableCustomers][exists]=false
```

## How it takes effect during import {#pipeline}

When a user uploads a BOM, the import worker loads the personal rules that **that user** has enabled for **that customer**, and they take part in parameter extraction **before** the shared regex operators. Which personal rules were used is recorded in `finalStats.parameterPatterns.personal` of the import job (rule IDs and names), so it can be reproduced later.

Changing a rule does not automatically affect BOMs that were already imported. When needed, use "Re-parse" on the BOM.

For the page-level description see [My regex rules](/user-guide/my-rules). For how the safety checks are implemented see [Regex preview and backtracking protection](/dev/regex-safety).
