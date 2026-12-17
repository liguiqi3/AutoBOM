---
title: Rule APIs
description: Copying, merging and publishing rule versions (with the simulation gate and its override), the pre-publish simulation and its records, and the write APIs for regex operators and truth tables
sidebar_position: 6
---

Rule-related writes come in two kinds. **Copying / merging a rule version and changing its status** are dedicated business APIs. **Regex operators, truth tables, classification rules and package rules** go straight through Payload REST, with the business rules in the hooks of each collection. The admin form and the API take the same path, and the API answers in Payload's standard shape (`{ "message": "…", "doc": { … } }`). For the syntax of the read APIs see [Payload REST](/api/payload-rest).

A rule version can only be added, published and archived. Published content **cannot be modified in place**. This keeps every historical match replayable.

## Rule versions {#versions}

### Copying or merging into a new draft {#create-draft}

`POST /api/rule-versions` (requires the "Rule versions: copy, merge, publish, archive" permission point)

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `sourceVersionIds` | string[] | Yes | 1 to 6 source versions. One means "copy into a new draft", several mean "merge" |
| `versionCode` | string | No | Code of the new draft, 2 to 80 characters. When omitted a `bundle-<date>-<sequence>` code is generated |
| `description` | string | No | Description, at most 500 characters |

```json
{
  "success": true,
  "id": "…",
  "versionCode": "bundle-20261125-1",
  "counts": { "classification-rules": 83, "package-rules": 665, "regex-patterns": 64 },
  "skippedDuplicates": 12
}
```

The rules are copied into the new draft and de-duplicated by content; the source versions stay unchanged. A `create_draft` audit entry is written.

A rejection carries the status of its reason: `401` when not signed in; `403` without the permission point; `422` for invalid input (`details` has the per-field errors); `404` when a source version does not exist; `422` when `versionCode` starts with `legacy-` (the prefix is reserved for legacy rule file imports); `409` when `versionCode` already exists.

A rule version cannot be created out of thin air: `POST /api/rule-versions` accepts only this kind of "copy or merge existing versions" request, and a request without `sourceVersionIds` is rejected. Versions only come from imports, copies and merges.

### Status transition {#transition}

`POST /api/rule-versions/{id}/transition` (requires the "Rule versions: copy, merge, publish, archive" permission point)

| Field | Description |
| --- | --- |
| `status` | The target status: `published` or `archived` |
| `overrideReason` | string, optional. The reason written when the simulation gate failed and you are sure enough to override, 5 to 500 characters (counted after trimming). It has no effect when the gate is not blocking: no audit entry and no reason are recorded |

Allowed transitions:

| Current status | May transition to |
| --- | --- |
| Draft | Published, archived |
| Published | Archived |
| Archived | — (final) |

```json
{ "success": true, "id": "…", "status": "published" }
```

| Status code | Reason |
| --- | --- |
| `403` | Missing the "Rule versions: copy, merge, publish, archive" permission point |
| `404` | The version does not exist |
| `422` | Unsupported transition (such as republishing an archived version); the **publication gate is not met**; the **simulation gate failed** (reasons below); an override of the simulation gate whose reason is shorter than 5 or longer than 500 characters |

**Publication gate**: a draft must contain all three families of rules, classification, package and regex operators. When one is missing, `message` names the family.

**Simulation gate** (only in effect when "Check the simulation gate before publishing a rule version" is switched on in the system settings; off by default): the draft needs a simulation record that still counts, and the match rate must not have dropped by more than the system settings allow (see [Pre-publish simulation](#simulate)). Three cases do not count, and `message` says which one: there is no simulation (none was run, or the draft's rules changed after the last one); the baseline of the simulation is no longer the version in use right now; a fixed sample list is set in the system settings and this simulation was not made with it. When the match rate dropped more than allowed, `message` carries the match rates on both sides, the drop and the allowed percentage points, and the number of rows that lost a hit or changed their top pick; the row diffs are on the simulation record. Someone who is sure passes `overrideReason` to override: the version records the simulation it was based on, the override flag and the reason, and a `publish_gate_overridden` audit entry is written (with the reason and the figures of that moment).

Publishing and archiving are audited as `publish` and `archive`.

A plain `PATCH /api/rule-versions/{id}` is Payload REST: a draft can use it to change its version code and description. Published and archived versions are read-only as a whole and answer `403`. The status can only be changed through the transition API above.

### Pre-publish simulation {#simulate}

`POST /api/rule-versions/{id}/simulate` (requires the "Rule versions: copy, merge, publish, archive" permission point) starts a simulation: the rows of real BOMs are matched once with the baseline version and once with this draft and compared row by row. The endpoint only creates a simulation record in status "queued" and enqueues the job, then returns (`202`); the computation runs in the Worker and is read-only throughout — no candidates are written, no matching run is created, and neither BOM rows nor existing decisions are changed. The "Run simulation" button on a rule version's edit page in the admin panel calls this endpoint.

| Field | Type | Meaning |
| --- | --- | --- |
| `baselineVersionId` | string | The baseline; when omitted, the version in use right now is taken (the latest published one, the draft itself excluded). The simulation gate accepts only simulations with this kind of baseline |
| `bomFileIds` | string[] | The sample BOMs you choose, at most 20; when omitted, the fixed sample list from the system settings is used when one is set, otherwise the latest 3 parsed BOMs with rows that the current account can reach |

```json
{
  "success": true,
  "id": "…",
  "status": "queued",
  "sampleSource": "custom",
  "samples": [{ "bomFileId": "…", "versionLabel": "…", "customerName": "…", "rowCount": 128 }],
  "baselineVersionId": "…"
}
```

`sampleSource` is `preset` (fixed sample list), `latest` (latest three) or `custom` (chosen). Poll afterwards with `GET /api/rule-simulations/{id}`: when `status` reaches `completed`, read `rowCount`, `baselineRate`, `candidateRate`, `rateDelta` (all percentages with four decimals), `lostCount`, `changedCount` and `summary` (the row counts per kind of difference); when it reaches `failed`, the known reasons are in `failureCode` (`draft_gone`, the draft is no longer a draft; `samples_gone`, the sample BOMs no longer exist) and other reasons are in `errorMessage`.

Limits: one simulation compares at most 5,000 rows, and rows beyond that are not compared (`truncated` is true on the record); at most 2,000 row diffs are kept (ordered by severity; the exact counts per kind are in `summary`); at most 2,000 rows that do not agree with the truth table are kept as well (summarised in `summary.truthCheck`).

| Status code | Reason |
| --- | --- |
| `401` / `403` | Not signed in / missing the "Rule versions: copy, merge, publish, archive" permission point |
| `404` | The draft version does not exist; the named baseline or BOM does not exist, or is outside the current account's customer scope |
| `422` | Invalid input (more than 20 chosen BOMs); this version is not a draft; there is no comparable BOM (none on the fixed sample list is usable, or the database has no parsed BOM yet) |

The simulation covers the matching step only and works from the hints already stored on the BOM rows. Regex operators take effect at import time (the importer uses the version in use at that moment), so after changing operators in a draft, re-import the samples first.

### Simulation records {#simulations}

Simulation records and row diffs are the Payload REST collections `rule-simulations` and `rule-simulation-rows` (reading and deleting both require the "Rule versions: copy, merge, publish, archive" permission point). Records cannot be created or changed through the API, only started through the endpoint above; deleting a draft version also deletes its simulation records, and deleting a simulation record also deletes its row diffs.

Each row diff is one BOM row whose result differs between the two versions: `kind` is `lost` (lost hit), `changed` (top pick changed), `gained` (gained hit) or `score_changed` (score changed); `baseline` and `candidate` are the top pick of that row on each side (material, score, source, confidence, or the unmatched reason when there is no hit); `scoreDelta` is the change in score. Filter by simulation record:

```bash
GET /api/rule-simulation-rows?where[simulation][equals]=<simulationId>&limit=100
```

The same table holds a fifth kind, `truth_mismatch`: rows that do not agree with the truth table when the results are checked against it (the rules are described in [Matching engine](/dev/matching-engine#truth-check)). The simulation checks the baseline and the draft each, and a row is kept when either side disagrees. `truth` is what the truth record that was hit says (`category`, and the ID, code and name of the `expectedMaterial`, or `null` when there is none). Besides the top pick, `baseline` and `candidate` each carry `truthKind` (where this side disagrees: `expected_mismatch` the top pick is not the expected material, `category_conflict`, `no_candidate`; `null` when this side agrees) and `truthUncertain` (this side cannot be checked). One row can be both a row diff and a truth row (two records with different `kind`). On row diffs `truth` is the JSON value `null`. Filter by kind:

```bash
GET /api/rule-simulation-rows?where[simulation][equals]=<simulationId>&where[kind][equals]=truth_mismatch&sort=rowNo&limit=50
```

`summary.truthCheck` on the record is the summary: `expected` (rows that can be checked), `withCategory`, `withExpectedMaterial`, `uncheckable` (rows that hit a truth record which has neither a category nor an expected material), `consistent` and `uncertain` (one number per side), `counts` (the three kinds of mismatch, per side), `total` (mismatching rows in all) and `storedRows` (rows kept).

After publishing, `publishSimulation` on the rule version points to the simulation the publish was based on; for a publish that overrode the gate, `publishGateOverridden` is true and `publishGateReason` is the reason.

### Rule effectiveness {#effectiveness}

`GET /api/rules/effectiveness?ruleVersionId=<id>&limit=100` (needs the "Rules: read" permission). Counts how often each classification rule was hit, and how many of the top candidates that hit it were confirmed or overridden by a reviewer.

- **Hit**: the candidate's score breakdown records the rule (`scoreBreakdown.ruleHit`).
- **Confirmed**: the row's latest review picked this candidate.
- **Overridden**: the row's latest review did not pick it — rejected all, bound another material manually, or confirmed a different candidate. Only the **latest** review of a row counts.
- **Override rate** = overridden ÷ (confirmed + overridden); `null` when both are 0.

Without `ruleVersionId` all versions are counted. The response also carries the same breakdown for package-normalisation matches (`packageMatches`) and by match source (`strategyBreakdown`). The "Benchmarks & rule quality" view in the admin panel (`/admin/benchmark`) shows this same data.

## Regex operators {#regex}

`POST`, `PATCH`, `DELETE` and `GET` are all Payload REST: `/api/regex-patterns`, `/api/regex-patterns/{id}`. Writing requires the "Rules: edit" permission point.

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `ruleVersion` | string | — | The rule version the operator belongs to. Required |
| `name` | string | — | Operator name. Required, at most 120 characters. **The type word in the name decides which kind of parameter is extracted** |
| `pattern` | string | — | Regular expression. Required, at most 4000 characters |
| `flags` | string | `i` | At most 8 flags |
| `extractType` | string | `regex` | Extract type |
| `priority` | number | `100` | 0 to 9999 |
| `enabled` | boolean | `true` | |

`targetField` does not need to be sent: it always follows the operator name.

### Rules applied on save {#regex-validate}

The following return `422`, with the reason in `errors[].message`:

1. **It compiles**: syntax errors are rejected outright.
2. **Backtracking measurement**: the expression runs on a set of deliberately constructed samples. More than 150 ms counts as severe backtracking, more than 800 ms aborts the thread; both are rejected. This check only runs when an operator is created or its expression or flags change.
3. **One operator per name and pattern within a version.**
4. **The rule version of an operator cannot be changed after creation**: to use it in another version, create it in that version's draft.

**Operators in published and archived versions are read-only**: updating and deleting answer `403`, adding an operator to such a version answers `422`. Changing rules starts with "Copy to a new draft".

## Truth tables {#truth}

`POST`, `PATCH`, `DELETE` and `GET` are all Payload REST: `/api/truth-records`, `/api/truth-records/{id}`. Writing requires the "Rules: edit" permission point.

| Field | Type | Description |
| --- | --- | --- |
| `customer` | string | Customer ID. Required |
| `refdesPattern` | string | Regular expression for the reference designator. Required, at most 200 characters |
| `category` | string | Category, such as `电容` (capacitor) |
| `package` | string | Package |
| `expectedMaterial` | string \| null | ID of the expected material; `null` clears the binding |
| `notes` | string | Notes |

**The input signature is not sent**: the server builds it as `customer name|refdes RE|category|package` and stores it in `inputSignature`. The signature is separated by `|` and matching splits on `|`, so `refdesPattern` **must not contain a pipe** — to match several designator prefixes use a character class or quantifier (`^R[14]$`, `^Cd+$`), never `^R1|R4$`. Matching looks truth entries up by it, which is why only the server may generate it. Only one record per signature is allowed within a customer: creating a record whose signature already exists answers `422`. On edits the duplicate check only runs when the signature really changes (legacy data contains historical duplicates).

Imports take a different route: the importer supplies the signature itself, never goes through this field, and is not stopped by duplicates.

## Classification rules and package rules {#other-rules}

These are maintained through Payload REST as well. "The version must be a draft" is enforced by the access control of the collections (rules in published and archived versions are read-only and answer `403`):

```bash
POST   /api/classification-rules      # { ruleVersion, ... }
POST   /api/package-rules
GET    /api/classification-rules?where[ruleVersion][equals]=<versionId>&limit=100
```

For the pages see [Rule center](/user-guide/rules).
