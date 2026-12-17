---
title: Payload REST and query syntax
description: "The create, read, update and delete APIs that Payload generates automatically: where queries, sorting, relation expansion, pagination, authentication and access control"
sidebar_position: 9
---

The data model of AutoBOM is built on Payload CMS. Every collection (table) automatically has a set of REST APIs, so we do not need to write them ourselves. That is what "Payload REST" means. Wherever the previous pages say a read API is "provided by the Payload REST API", it is called with the syntax described here.

## Basic usage {#basics}

Using the `materials` collection as an example:

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/materials` | List (paginated) |
| `GET` | `/api/materials/{id}` | One record |
| `POST` | `/api/materials` | Create |
| `PATCH` | `/api/materials/{id}` | Update |
| `DELETE` | `/api/materials/{id}` | Delete |
| `GET` | `/api/materials/count` | Count |

Every collection is reachable at `/api/<collection>`. The main collections:

| Collection | Description |
| --- | --- |
| `customers`, `bom-import-profiles` | Customers and import profiles |
| `materials`, `material-parameters`, `material-aliases` | Material library |
| `bom-files`, `bom-rows` | BOM files and rows |
| `matching-runs`, `matching-candidates`, `bom-row-reviews` | Matching runs, candidates, manual reviews |
| `rule-versions`, `classification-rules`, `package-rules`, `regex-patterns` | Rules |
| `truth-records` | Customer truth tables |
| `user-regex-rules` | Personal regex rules |
| `import-jobs`, `stored-files` | Import jobs and stored files |
| `users`, `audit-logs` | Users and audit logs |

## Query parameters {#query}

### Pagination {#pagination}

| Parameter | Default | Description |
| --- | --- | --- |
| `page` | `1` | Page number |
| `limit` | `10` | Records per page, at most `100`. `limit=0` asks for the total count only |
| `sort` | Creation time | A field name. A `-` prefix means descending, as in `-createdAt` or `priority` |

```json
{ "docs": [ … ], "totalDocs": 362, "limit": 20, "totalPages": 19, "page": 1, "hasNextPage": true, "hasPrevPage": false }
```

### Conditions with `where` {#where}

Conditions are written as nested query parameters, with the operator placed after the field name:

```bash
# Equals
GET /api/bom-rows?where[bomFile][equals]=<bomFileId>

# Several conditions (AND by default)
GET /api/bom-rows?where[bomFile][equals]=<id>&where[currentStatus][equals]=confirmed

# Explicit AND / OR
GET /api/matching-candidates?where[and][0][matchingRun][equals]=<runId>&where[and][1][rank][equals]=1
GET /api/user-regex-rules?where[or][0][applicableCustomers][contains]=<cid>&where[or][1][applicableCustomers][exists]=false

# Set membership
GET /api/audit-logs?where[action][in]=login,login_failed,logout

# Fuzzy matching and ranges
GET /api/materials?where[materialCode][like]=%RC0603%
GET /api/import-jobs?where[createdAt][greater_than]=2026-11-01T00:00:00.000Z
```

Common operators: `equals`, `not_equals`, `in`, `not_in`, `like`, `contains` (array contains), `exists`, `greater_than`, `greater_than_equal`, `less_than`, `less_than_equal` and `near`.

JSON fields can be queried by path:

```bash
GET /api/import-jobs?where[finalStats][bomFile][equals]=<bomFileId>
```

### Expanding relations with `depth` {#depth}

Relation fields are expanded two levels deep by default. Use `depth` to control how many levels are expanded:

| `depth` | Effect |
| --- | --- |
| `0` | Returns IDs only |
| `1` | Expands one level |
| `2` (default) | The default value |
| `2` and above | Keeps expanding relations on lower levels, up to `10` |

Expansion is subject to **access control**: collections the user has no permission to read are not expanded and still come back as IDs. For example, when a regular user reads their own review records, `reviewedBy` may be just an ID.

### Trimming fields with `select` {#select}

Return only the fields you need, to make the response smaller:

```bash
GET /api/bom-rows?where[bomFile][equals]=<id>&select[refdes]=true&select[currentStatus]=true
```

## Authentication and access control {#access}

Inside the browser, requests carry the `payload-token` cookie from login and run as that user. Scripts that call the REST API are subject to the origin restriction as well: a request that carries a cookie must also carry `Origin`, or you use an `Authorization: JWT <token>` header instead. See [Authentication APIs](/api/auth#api-clients). Each collection defines **access** (access control functions) in code, and the Payload REST API enforces them automatically. When the user is not logged in, the role is not sufficient, or the customer scope is exceeded, it returns `401`, `403` or `404`.

:::warning Turn off overrideAccess explicitly in pages and server code
The **Local API** of Payload (calling `payload.find` and the like directly in server code) defaults to `overrideAccess: true` and **does not** enforce access control. The REST APIs enforce it by default. So when pages or code in `lib` run queries that involve data scope, they must pass `overrideAccess: false` explicitly together with the `user`. Otherwise any user can read all data. This is a hard rule of the project. See [Permissions, access control and auditing](/dev/access-control).
:::

## Collections that share a path with business APIs {#shadowed}

For two collections (`rule-versions` and `user-regex-rules`), `POST` is taken over by our business routes, because creating there follows a dedicated workflow (copying / merging a draft, personal rules). Every other method is still Payload's native implementation.

Customers, regex operators and truth tables have gone back to Payload REST completely. Their business rules (the customer name must be unique, the code is generated, the input signature is built by the server, one operator per name and pattern within a version, compile and backtracking checks) live in the hooks of each collection. The admin form and the API take the same path, so there is no second entrance that bypasses the checks. When a check fails the response is `400` or `422`, and the reason is in `errors[].message`.

One detail that is easy to miss: the relationship dropdowns in the Payload admin panel do **not** fetch their options with `GET`. They send `POST /api/<collection>` with the method override header `X-Payload-HTTP-Method-Override: GET` and put the query parameters in a form-encoded request body (to get around URL length limits). Such a request is a query, not a create. A route that takes over `POST` has to call `relayRestQuery(request, '<collection>')` at the very start (`app/api/_shared/payloadRest.ts`): it turns the request back into a `GET` and hands it to Payload's REST handler. Without it, every dropdown that picks a customer scope or a rule version in the admin panel fails as soon as it is opened.

## Authentication endpoints {#auth-endpoints}

The authentication endpoints that come with Payload (they coexist with the [authentication APIs](/api/auth)):

| Method | Path | Description |
| --- | --- | --- |
| `POST` | `/api/users/login` | **Not available for signing in**; it returns `404`. Sign-in goes through the app's own `POST /api/auth/login` (see [Authentication endpoints](/api/auth#login)), which checks the second factor after issuing the session |
| `POST` | `/api/users/logout` | Log out |
| `GET` | `/api/users/me` | The current user |
| `POST` | `/api/users/forgot-password`, `/api/users/reset-password` | The email token flow |

The other endpoints are subject to the hooks of the users collection as well. Signing in is only accepted from the app's own login endpoint: the login hook of the users collection only honours the internal marker that endpoint passes, and a login that arrives any other way returns `404`. Up to v1.0.0 the login endpoint that comes with Payload could be used, and it did not check the second factor after issuing the session.
