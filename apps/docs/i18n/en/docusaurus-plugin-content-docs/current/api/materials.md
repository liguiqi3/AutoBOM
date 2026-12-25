---
title: Materials and material governance APIs
description: Material search suggestions, the data quality report with duplicate detection, category and manufacturer master data, submitting and deciding material change requests, and merging duplicate materials — parameters, responses, permissions and the state machine
sidebar_position: 5.5
---

Day-to-day maintenance of material master data happens in the collection forms of the admin panel. The endpoints below serve the workbench pages and scripts: search suggestions, data quality, categories and manufacturers, change requests with approval, merges, and the creating, renaming, deleting and sample workbook of "My material libraries". All of them use the login session (for scripts see [Authentication endpoints](/api/auth#api-clients)) and take JSON bodies.

## My material libraries {#libraries}

Material master data belongs to libraries: the system library that ships with the platform, plus the private libraries accounts create for themselves (materials, parameters and aliases all carry their library, and one match searches a single library only). A private library can be shared with members (viewer is read-only, importer can import and restore, manager can also rename and manage members), and every import and restore records a revision. The workbench sidebar's "My material libraries" page uses the endpoints below.

### List the libraries the account can use {#list-libraries}

`GET /api/material-libraries`

Lists the material libraries the current account can use: the system library plus its own private libraries, the system library first; a role with the data scope "all" sees every library. Needs "Materials: view" or "Material libraries: manage own".

```json
{ "success": true, "docs": [{ "id": "…", "name": "System material library", "kind": "system", "description": "", "revision": 1, "materialCount": 837, "canImport": false, "canManage": false, "updatedAt": "…", "lastImport": null }] }
```

Each row carries `id`, `name`, `kind` (`system` / `private`), `description`, `revision` (plus one per successful import or restore), `materialCount`, `role` (`system` / `owner` / `maintainer` / a member role), `sharedWithMe`, `ownerLabel` (the owner's email or username), `canImport` (whether materials can be imported into it or it can be restored), `canManage` (whether it can be renamed or its description changed), `canDelete` (whether it can be deleted), `canManageMembers` (whether members can be managed), `canRestore` (whether revisions can be restored), `updatedAt`, and `lastImport` — the `id`, `status` and `createdAt` of the most recent material import job, or `null` when there is none.

### Create a private library {#create-library}

`POST /api/material-libraries`, needs "Material libraries: manage own". The body is `{ "name": "…", "description": "…" }` (`description` optional): the name is required and at most 60 characters, the description at most 500. One account's libraries have distinct names; a duplicate name returns `422`. Each account can own at most 20 libraries; going over returns `422`. Kind and owner are not decided by the request: what is created is always the caller's private library. Returns `{ doc: { id, name } }`.

### Rename and change the description {#rename-library}

`PATCH /api/material-libraries/{id}`. The body is `{ "name": "…", "description": "…" }`; both fields are optional and a field left out stays as it is. The owner itself (needs "Material libraries: manage own"), or a role with "Materials: edit" and the data scope "all", may do it; otherwise `403`, and `422` when the library does not exist. The owner and the kind cannot be changed (`403`).

### Delete a private library {#delete-library}

`DELETE /api/material-libraries/{id}`, returns `{ id, name, materials }` (`materials` is the number of materials deleted): the library's materials, parameters, aliases and favorites are deleted with it. The system library cannot be deleted (`422`); when materials of the library are referenced by matching candidates, review decisions, material usage records, price items, quotation items, truth records or material change requests the deletion is refused (`422`) — remove the references first, or rename the library and create another one. The permission is the same as for renaming: the owner itself, or "Materials: edit" with the data scope "all"; `422` when the library does not exist.

### The sample material workbook {#library-template}

`GET /api/material-libraries/template`, needs "Material libraries: manage own" or "Data import". Returns a `.xlsx` attachment: the fictional sample data `samples/materials.xlsx` that ships with the repository, for an account to fill in its own material table and import it. `404` when the deployment does not carry the sample data pack.

### Preview an import {#preview-library}

`POST /api/material-libraries/{id}/preview`, `multipart/form-data`, field `file` (`.xlsx` / `.xlsm`). Parses and compares only, writing nothing: the uploaded material sheet is compared with the current data of the library by material code (a private library recognizes the workbook's own codes and the legacy code too), returning `total` (rows recognized), `valid`, `invalid`, `skipped` (rows skipped for lacking both code and name), `added`, `changed`, `unchanged`, and sample `changes` (added codes, changed codes with the fields that differ, and the first few invalid rows with reasons; `truncated: true` when cut). The permission is the same as for importing: the system library needs "Data import"; a private library is the owner (needs "Material libraries: manage own"), importer / manager members, or a role with "Materials: edit" and scope "all"; others need "Data import". An empty file or wrong extension is `422`, exceeding the size limit is `413`.

### Export a library {#export-library}

`GET /api/material-libraries/{id}/export`, available to anyone who can read the library. Returns an `.xlsx` attachment whose columns match the material sheet import format and can be imported back into the same library after editing.

### Sharing with members {#library-members}

`GET /api/material-libraries/{id}/members` lists the members (`userId`, `email`, `username`, `role`, `addedAt`), visible to anyone who can read the library.

`POST /api/material-libraries/{id}/members` adds a member or changes a role, needing the right to manage the library (the owner, a manager member, or an account with "Materials: edit" and scope "all"). Body `{ "email": "…", "role": "viewer" }` (matched by email or username; `userId` also works to match by account ID; `role` is `viewer` / `importer` / `manager`). A person has one role; an existing member's role is updated. The system library is not shared (`422`); the owner, deactivated or missing accounts cannot be added, and a library holds at most 50 members (all `422`). Returns the saved member.

`DELETE /api/material-libraries/{id}/members`, body `{ "userId": "…" }`, removes the member from the library; the account immediately loses read and match access to it. An account that is not a member returns `422`.

### Revision history and restore {#library-revisions}

`GET /api/material-libraries/{id}/revisions` lists every import and restore from newest to oldest: `revision`, `kind` (`import` / `restore`), `restoredFrom`, `sourceHash`, `sourceFilename`, `summary` (`total`, `added`, `changed`, `unchanged`, `removed`, the `deactivated` count, sample codes in `changes`, `baseline`, `truncated`), `createdByLabel` and `createdAt`. Snapshot bodies are not included.

`POST /api/material-libraries/{id}/revisions`, body `{ "revision": 2 }`: restores the materials, parameters and aliases of that revision and records it as a new revision (number plus one, `kind` is `restore`, `restoredFrom` is the target), keeping history; returns `{ revision, restoredFrom, summary }`. Materials that exist only in the latest revision are deleted when no matching candidate, review decision, usage record, price, quotation, truth record or change request references them; referenced ones are deactivated (inactive, lifecycle `eol`, counted in `summary.deactivated`). Only the owner, an importer / manager member, or an account with scope "all" (the system library needs "Materials: edit") can restore; restoring the current revision or an unknown revision returns `422`.

### Reuse report {#library-usage}

`GET /api/material-libraries/{id}/usage`, available to anyone who can read the library; usage data is narrowed to the account's customer scope (accounts with the "all" scope see everything). Returns `report`: `library` (`id`, `name`, `kind`, `description`), `customerScoped` (whether usage is narrowed to the customer scope), `totals` (`materials`, `usedMaterials`, `usageRatePct`, `usageRows`, `bomCount`, `projectCount`, `firstUsedAt`, `lastUsedAt`), `topMaterials` (up to 15, with `materialId`, `materialCode`, `legacyCode`, `normalizedName`, `manufacturerPN`, `bomCount`, `projectCount`, `usageRows`, `lastUsedAt`) and `unusedMaterials` (`total` and up to 20 entries in `sample`, each with `materialId`, `materialCode`, `normalizedName`). The definition matches the reuse statistics on the material detail page: a material's reuse count is the number of BOMs that confirmed it. An unknown library returns `422`; a library this account cannot read returns `403`.

### Backup and restore {#library-backup}

`GET /api/material-libraries/backup`: Exports all private material libraries you created as one JSON backup (`format: "autobom-material-libraries-backup"`, `version: 1`, each item of `libraries` with name, description, revision, material count, content digest `digest` and the library's materials, parameters and aliases). Only private libraries you created are included, not the system library or libraries shared with you; requires "Material libraries: manage own".

`POST /api/material-libraries/backup`: Upload a backup JSON (the request body is the backup itself, or a `multipart/form-data` field `file`) to restore them as new private libraries: existing libraries are never overwritten, a name clash with different content gets a number suffix (`Name (2)`), and restoring the same backup again (by content digest) is skipped. Each restored library gets revision 2 and an `import` revision record; at most 50 libraries, 20,000 materials per library and 20 MB per request. Returns `{ restored, skipped, failed, libraries: [{ name, originalName, action, ... }] }`.

The endpoints above are for the workbench (signed-in session). To let external systems maintain material libraries with an API key, import material sheets into a library, manage members, view revisions, export, or read and write customers and projects, use `/api/v1/material-libraries`, `/api/v1/customers` and `/api/v1/projects` of the [open API](/api/open-api#libraries-endpoints) (with the `libraries:read`, `libraries:write`, `customers:read`, `customers:write`, `projects:read` and `projects:write` scopes); uploading a BOM can also pass `materialLibraryId` to choose the library to match against.

## Search suggestions {#search}

`GET /api/materials/search?q=GRM188`

For dropdowns such as binding the "expected material" of a truth entry, and for picking a material in the "New material change request" dialog. Returns a few fields, at most 10 items; an empty `q` returns an empty array. You have to be signed in; the permission point is "Materials: view" (enforced through the collection's access control).

```json
{ "success": true, "docs": [{ "id": "…", "materialCode": "…", "normalizedName": "…", "manufacturerPN": "…", "category": "…", "categoryNode": "…", "manufacturer": "…", "manufacturerRef": "…", "defaultPackage": "…", "lifecycleStatus": "active", "isActive": true }] }
```

It matches material code, normalized name and manufacturer PN by "contains" (case-insensitive), sorted by material code. Besides the code, the name and the PN, every item carries the category, category node, manufacturer, manufacturer record, default package, lifecycle and active flag from the master record (the two relations are record IDs, empty strings when unset), so that the update request form can be prefilled with the current values without a second request. The `materialCode` in the response is the AB code of the material library (`AB` followed by digits, since 2026-12-19); the code from before the conversion is the internal field `legacyCode` of the material record and is not part of the response. For paging or filtering by category use the open API's `GET /api/v1/materials` (see the [Open API usage specification](/api/open-api#list-materials)) or the `materials` collection through Payload REST (see [Payload REST](/api/payload-rest)).

## Data quality report {#quality}

`GET /api/materials/quality?category=Capacitors&limit=50&maxScore=80`, needs "Materials: view".

| Parameter | Meaning |
| --- | --- |
| `category` | Evaluate this category only (optional) |
| `limit` | How many items to list at most, default 50, maximum 200 |
| `maxScore` | List only materials scoring no higher than this (optional) |

```json
{
  "success": true,
  "quality": { "evaluatedCount": 200, "averageScore": 82.5, "gradeCounts": { "A": 40, "B": 90, "C": 50, "D": 20 }, "missingFieldCounts": [{ "field": "defaultPackage", "label": "Package", "count": 61 }], "items": [] },
  "duplicates": [{ "normalizedKey": "GRM188R71C104KAALD", "basis": "manufacturerPN", "count": 2, "members": [] }]
}
```

- The score checks each field of the parameter template of the material's category node (when no node is set, the template of the category with the same name): grades A / B / C / D, and `missingFieldCounts` lists the fields that are missing most often. `items` holds the lowest-scoring materials (`id`, `materialCode`, `normalizedName`, `category`, `manufacturer`, `manufacturerPN`, `defaultPackage`, `lifecycleStatus`, `score`, `grade`, `missingFields`, `matchedParams`, `requiredParams`), lowest score first. `evaluatedCount` is the number of materials sampled, not the number of `items`.
- `duplicates` groups active materials by their normalised manufacturer PN (spaces and `-` `_` `/` removed, upper case) and lists the clusters where one PN maps to several materials, at most 30 clusters.

## Categories {#categories}

Categories form a multi-level tree; every level may define a parameter template, and a child category inherits the templates of its parents.

| Endpoint | Permission point | Description |
| --- | --- | --- |
| `GET /api/materials/categories` | Materials: view | The whole tree: each item has `id`, `code`, `name`, `parentId`, `description`, `sortOrder`, `isActive`, `ownTemplate` (defined on this level) and `effectiveTemplate` (merged along the parent chain) |
| `POST /api/materials/categories` | Materials: edit | Creates a category, returns `201` |

```json
{ "code": "CAP-CERAMIC", "name": "Ceramic capacitors", "parent": "…", "description": "SMD ceramic capacitors", "parameterTemplate": [], "sortOrder": 10 }
```

`code` (at most 80) and `name` (at most 120) are required; `parent` may be empty; `sortOrder` defaults to 0; a new category is active.

## Manufacturers {#manufacturers}

| Endpoint | Permission point | Description |
| --- | --- | --- |
| `GET /api/materials/manufacturers?q=Murata&tier=preferred` | Materials: view | Sorted by name, at most 200 items; `q` matches name or code, `tier` is `preferred` / `standard` / `restricted`. Returns `{ manufacturers, total }` |
| `POST /api/materials/manufacturers` | Materials: edit | Creates a manufacturer, returns `201` |

```json
{ "code": "MURATA", "name": "Murata", "aliases": ["村田"], "country": "JP", "website": "https://www.murata.com", "tier": "preferred", "notes": "" }
```

`code` (at most 80) and `name` (at most 160) are required; `tier` defaults to `standard`. The tier feeds the brand bonus and the material filters used during matching.

## Material change requests {#change-requests}

Changes to material master data can go through an approval: any account with "Materials: view" may submit a request, and somebody else with "Materials: edit" decides it; the approval and the data change are written in the same transaction. The [Material data governance](/user-guide/material-governance#requests) page of the workbench has the screens for submitting and deciding, and the page calls the same two endpoints.

### Submitting a request {#create-change-request}

`POST /api/materials/change-requests`, needs "Materials: view", returns `201`.

```json
{ "requestType": "update", "targetMaterialId": "…", "proposedChanges": { "defaultPackage": "0603", "lifecycleStatus": "active" }, "reason": "Package was wrong" }
```

| Field | Meaning |
| --- | --- |
| `requestType` | `create` (new material), `update` (change), `deprecate` (retire), `merge` (merge a duplicate) |
| `targetMaterialId` | Required except for `create`: the material to change (or the one kept after a merge) |
| `duplicateMaterialId` | Required for `merge`: the duplicate material folded into the target |
| `proposedChanges` | The fields to change. Only `materialCode`, `normalizedName`, `category`, `categoryNode`, `manufacturer`, `manufacturerRef`, `manufacturerPN`, `defaultPackage`, `lifecycleStatus` and `isActive` are accepted; other keys are dropped. `null` for a text or relation field becomes an empty string (it means "clear" on an update); numbers are stored as text; `lifecycleStatus` is `active` / `trial` / `eol` / `unknown`; `isActive` is a boolean |
| `reason` | Required, at most 2000 characters |

The request is checked when it is submitted; anything wrong returns `422` (a material that does not exist is `404`) and no request is left behind:

- `create` needs the material code and the normalized name, and the code must not be taken by another material; `update` needs at least one field that differs from the current value, and the code it changes to must not be taken;
- values have to be valid: the lifecycle is one of the four values, the active flag is a boolean, text and relation fields cannot hold an object;
- the records given as `categoryNode` and `manufacturerRef` have to exist;
- the target of `deprecate` must not be inactive already; the duplicate of `merge` must differ from the target and must not be inactive already.

An update request keeps only the fields that differ from the current values, with surrounding whitespace removed from text; optional fields left empty on a create request are not written into the proposed changes. After submitting, the other active accounts with "Materials: edit" (at most 500) get an in-app notification and an email.

### Deciding a request {#decide-change-request}

`POST /api/materials/change-requests/{id}/decide`, needs "Materials: edit".

```json
{ "action": "approve", "note": "Checked against the datasheet" }
```

- `note` is at most 1000 characters and is required for a rejection. A request that does not exist returns `404`; a request that was already decided cannot be decided again (`422`) — when two people decide the same request almost at the same time, the second request waits for the first to commit and is then refused with this response.
- **You cannot decide your own request** (`403`): an account without the "Roles: manage" permission point is refused when it decides a request it submitted itself; the system administrator is not subject to this.
- Before approving, the request is checked again for changes since it was submitted. When there are any, the response is `422` and the request stays pending (it can still be rejected): the code of the new material was taken in the meantime, the category node or manufacturer record named in the proposed changes was deleted, or the target material was deleted (the foreign key then clears the relation on the request).
- On approval the change is applied by type: `create` creates the material (`appliedMaterialId` points at it), `update` changes the target, `deprecate` sets it inactive with lifecycle `eol`, `merge` runs the merge described below. The request is set to `approved` / `rejected` with the decider and the time, and an audit entry is written. The requester gets an in-app notification; a rejection is emailed as well.
- At the moment of approval, before the material is touched, the values of the proposed fields from before the change are stored on the request as `previousChanges` (for update and deprecate requests, in the same form as `proposedChanges`) and in the audit record of that decision: before and after as a pair, each with `materialId` (the material that was changed: the target for update and create, the duplicate that was merged away for merge) and `changes` (the value of each field); a merge also carries `merge` (the duplicate, the number of aliases and of parameters copied over); on the before side of a create request there are no field values. What is stored is the value actually replaced at the moment of approval — when the material was changed directly after the request was submitted, the value at approval counts. Rejected requests store nothing.
- Returns `{ request, appliedMaterialId }`.

The state machine has three states: `pending` → `approved` or `rejected`, no way back. Request records are read-only through REST and the admin form (create, update and delete are all closed): submitting and deciding both go through the endpoints above, and the "Material change requests" form in the admin panel is for viewing only.

### Listing {#list-change-requests}

`GET /api/materials/change-requests?status=pending&page=1&limit=20`, needs "Materials: view": newest first as `{ requests, total, page, limit }`, each request with its target material populated. `status` is `pending` / `approved` / `rejected` (any other value means no filter); `page` starts at 1; `limit` defaults to 100 and is at most 100. The request documents carry `proposedChanges` and `previousChanges` (the latter only on approved update and deprecate requests; empty otherwise).

## Merging duplicate materials {#merge}

`POST /api/materials/merge`, needs "Materials: edit". Merges directly without approval (use the change request above when an approval trail is needed).

```json
{ "primaryId": "…", "duplicateId": "…", "reason": "The same part number was entered twice" }
```

| Step | What happens |
| --- | --- |
| Primary material `primaryId` | The one kept after the merge |
| Duplicate material `duplicateId` | **Not deleted**: set inactive with lifecycle `eol`, so the candidates and manual reviews of historical BOMs can still trace back to it |
| Aliases | The code and the part number of the duplicate become aliases of the primary (types "legacy name" and "manufacturer PN"); the aliases the duplicate already had are all copied over, deduplicated by type and value |
| Parameters | The structured parameters of the duplicate fill the gaps of the primary: **values the primary already has are kept**, only empty fields are filled |

Returns `{ primaryId, duplicateId, copiedAliases, copiedParameters }` and writes the audit `merge_materials`. The same ID twice (`422`), a duplicate that is already inactive (`422`) or a missing material (`404`) are refused.

## Favorite {#favorite}

`POST /api/materials/{id}/favorite`, sign-in required. The optional body is `{ "favorite": true }` or `{ "favorite": false }`; when omitted the state is toggled. Returns `{ favorited }`. Idempotent: favoriting again keeps the first favorited time, and unfavoriting an unfavorited material also succeeds; `422` when the material is missing or inactive. The favorites list is under [Auth APIs › Profile, avatar and favorites](/api/auth#account).

## Material usage records and reuse statistics {#usage}

Where the material reuse rate is shown and how it is computed is described under [Material Search](/user-guide/materials#reuse) and [Material data governance](/user-guide/material-governance#reuse); the two endpoints below are for scripts and need "Materials: view". Usage data is narrowed by the caller's data scope: accounts with the global scope see everything, accounts restricted to a customer scope only see the usage under their own customers — the same rule that decides what the material usage collections show in the admin panel. The data is derived by the worker every minute from the current review decisions, so a freshly confirmed row can take up to a minute to show up (an administrator can also trigger a round manually, see [Triggering a material usage sync](/api/admin#usage-sync)).

### Usage records of one material {#material-usage}

`GET /api/materials/{id}/usage?page=1&limit=20`, needs "Materials: view".

```json
{ "success": true, "summary": { "bomCount": 3, "projectCount": 2, "firstUsedAt": "…", "lastUsedAt": "…" }, "items": [{ "id": "…", "kind": "add", "source": "sync", "projectName": "…", "customerName": "…", "bomFileId": "…", "bomLabel": "…", "quantity": 4, "refdesCount": 6, "occurredAt": "…" }], "pagination": { "page": 1, "limit": 20, "totalDocs": 5 } }
```

`summary` aggregates the current state: the reuse count (how many BOMs used the material), the project count (distinct customer plus project name), and the first and last use. `items` is the append-only usage log, one entry per "counts as used" (add) or "no longer counts" (remove), newest first; `kind` is `add` / `remove`, `source` is `sync` (periodic derivation) / `backfill` (full first run) / `mock` (demo data). A missing material answers `404`; unauthenticated `401`, without the permission point `403`. `limit` defaults to 20, at most 100.

### Reuse statistics {#usage-stats}

`GET /api/materials/usage-stats?customerId=…&sort=reuse&limit=20`, needs "Materials: view".

```json
{ "success": true, "stats": { "top": [{ "materialId": "…", "materialCode": "…", "normalizedName": "…", "reuseCount": 3, "projectCount": 2, "firstUsedAt": "…", "lastUsedAt": "…" }], "singleUseCount": 41, "customers": [{ "customerId": "…", "customerName": "…", "confirmedRows": 120, "reusedRows": 34, "reuseRate": 28.3 }] } }
```

`top` lists the most reused materials (by reuse count, with `sort=code` by material code); `singleUseCount` is the number of materials used by exactly one BOM; `customers` gives a reuse rate per customer: the rows with a confirmed material, of those the rows using a material that "was already used in another project before the first import", and the percentage (one decimal place). `customerId` counts only within that customer — a customer-restricted account cannot pull in numbers from customers outside its scope; a malformed value (not a UUID) returns zero statistics. `limit` defaults to 20, at most 100.

## Permission summary {#permissions}

| Endpoint | Permission point |
| --- | --- |
| `search`, `quality`, reading categories and manufacturers, listing change requests, submitting a change request, usage records, reuse statistics, listing material libraries | Materials: view |
| Maintaining categories and manufacturers, deciding change requests, merging materials | Materials: edit |
| Creating a library, the sample workbook | Material libraries: manage own (the sample workbook also accepts "Data import") |
| Renaming, deleting a library | The owner needs "Material libraries: manage own"; or "Materials: edit" with the data scope "all" |
| Deciding your own request | additionally Roles: manage (the system administrator) |
