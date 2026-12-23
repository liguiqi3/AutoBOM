---
title: Matching APIs
description: Re-run matching (optionally with a matching profile), manage matching profiles and trial-run them, and query matching runs and candidates through the Payload REST API
sidebar_position: 5
---

import { AppLink } from '@site/src/components/AppLink';

## Re-running matching {#rerun}

`POST /api/matching-runs/{runId}/rerun` (optional body `{ "matchingProfileId": "<profile ID> | default", "materialLibraryId": "<library ID>" }`)

Adds a new matching run for the same BOM, using the manual conclusions of the last successfully completed matching run as the baseline. It uses the **currently published** rule version and the "performance first" strategy. The matching profile (v0.19.0) is resolved as "the customer's preferred matching profile (a customer preference) → customer default → global default → system default policy" when omitted; pass `"default"` to force the system default policy. The profile is validated before the job is queued (exists, active, belongs to this customer or is global). The customer's substitute policy applies here as well (under "Strict manufacturer PN" all four substitute routes are switched off).

`materialLibraryId` decides which material library this run matches against (see [My material libraries](/api/materials#libraries)): when omitted, the library recorded on the BOM is reused (the one chosen at upload time; the system library when none was chosen); when given, it is used instead and the current account must be able to use it (`422` when it does not exist, `403` without permission). The `materialLibraryId` in the response and on the run record is the library actually used.

```json
{ "success": true, "status": "queued", "bomFileId": "…", "matchingProfileId": "…", "matchingProfileName": "Strict PN" }
```

| Status code | Reason |
| --- | --- |
| `401` | Not logged in |
| `403` | The account has no customer scope, or the run is not within your customer scope |
| `404` | The matching run does not exist; the given matching profile does not exist |
| `422` | The BOM is being parsed or matched. Try again later; the given profile is archived or belongs to another customer |

When it has finished, fetch the latest run with `GET /api/matching-runs?where[bomFile][equals]=<bomFileId>&sort=-createdAt`. Its `stats.carriedReviews` is the number of manual conclusions carried over this time; `stats.matchingProfileId` / `stats.matchingProfileName` / `stats.matchingPolicy` are the profile used by this run and its **policy snapshot** (still readable after the profile is changed or deleted).

:::info What is carried over
Rows whose sequence of candidate materials has not changed keep their earlier conclusion, including rows with no candidates in either run, so a manual bind is not lost. Rows whose candidates changed go back to "matched" and wait to be confirmed again. The baseline is the most recent run that **completed successfully**, so a re-run that fails midway never wipes out an earlier conclusion.
:::

A re-run writes a `rerun_matching` audit entry, and the result file is exported again automatically once the re-run has finished.

## Matching profiles {#matching-profiles}

A matching profile decides which candidates each BOM row gets: strategy switches and order, weights and thresholds, candidate count, material filters and preferred manufacturers. For the page-level description see [Matching runs](/user-guide/matching-runs#matching-profiles).

| Method and path | Description | Permission |
| --- | --- | --- |
| `GET /api/matching-profiles` | List visible profiles (global + customer scope); supports `?customerId=` and `?status=active\|archived\|all` | `bom.read` |
| `POST /api/matching-profiles` | Create a profile (Zod-validated `policy`; single default per scope) | `rules.write` (global profiles need the `all` data scope) |
| `GET /api/matching-profiles/{id}` | Read one profile | `bom.read` (within customer scope) |
| `PATCH /api/matching-profiles/{id}` | Update a profile | `rules.write` |
| `POST /api/matching-profiles/{id}` | Duplicate a profile (new code, non-default copy) | `rules.write` |
| `DELETE /api/matching-profiles/{id}` | Delete a profile (completed matching runs are not affected) | `rules.write` |
| `POST /api/matching-profiles/trial` | Trial run: `{ "bomFileId": "…", "policy": { … }, "baselinePolicy"?: { … } }`, runs the matcher on the first 50 rows with the baseline policy and with the profile, returning per-row candidates and change counts; read-only | `bom.read` (the BOM is in scope and has finished matching) |

Every field of `policy` is optional; omitted means the system default. Main fields:

| Field | Default | Meaning |
| --- | --- | --- |
| `order` | `["truth", "pn", "parameter"]` | Execution order of the main strategies (with "MPN first", PN always precedes parameter matching) |
| `disabled` | `[]` | Strategies to switch off: `truth` / `pn` / `parameter` / `gear` / `descriptor` |
| `candidateLimit` | `5` | Max candidates per row (1–20) |
| `minScore` | `0` | Minimum score; candidates below it are dropped |
| `pnExactScore` / `pnFuzzyEnabled` / `pnFuzzyThreshold` / `pnFuzzyScanLimit` | `100` / `true` / `0.9` / `120` | Manufacturer PN: exact hit score, fuzzy matching on/off, similarity threshold, scan limit |
| `parameterBaseScore` / `parameterPerMatch` / `parameterCategoryBonus` / `parameterMaxScore` / `parameterMinMatched` | `58` / `9` / `8` / `95` / `2` | Parameter match: `min(max, base + matches × perMatch + category bonus)`; fewer matches than the minimum are dropped |
| `packageBonus` / `ruleBonus` / `truthBoost` / `truthDemotion` / `truthExpectedScore` | `4` / `4` / `6` / `8` / `0` | Post-scoring: package key match, classification rule hit, truth category confirmed / conflicting, and the score of a truth expected material (`0` means not used: the expected material is only there to check results; above 0 it becomes a candidate with that score. Before 2026-12-14 the default was `96`; post-scoring is capped at 99) |
| `gearEnabled` / `gearBaseScore` / `gearPackageBonus` | `false` / `70` / `3` | Gear fallback (only when nothing else produced a candidate) |
| `descriptorEnabled` / `descriptorBaseScore` / `descriptorLimit` | `true` / `62` / `3` | Descriptor keyword fallback (only when nothing else produced a candidate) |
| `excludeLifecycle` / `onlyActiveMaterials` | `[]` / `false` | Material filters: lifecycle statuses to exclude (`active` / `trial` / `eol` / `unknown`), active materials only |
| `preferredManufacturers` / `preferredManufacturerBonus` | `[]` / `3` | Preferred manufacturers: a material whose manufacturer contains any entry gets the bonus and moves ahead (at most 20 entries) |

:::note Backwards compatible
Without a profile (or with a profile that sets only some fields) the matcher keeps the behaviour it had before profiles existed: fields that are not set still fall back to the environment variables `MATCHING_CANDIDATE_LIMIT` / `PN_FUZZY_THRESHOLD` / `PN_FUZZY_SCAN_LIMIT` / `PACKAGE_MATCH_BONUS` / `CLASSIFICATION_RULE_BONUS` / `TRUTH_CATEGORY_BOOST` / `TRUTH_CONFLICT_DEMOTION`.
:::

## Querying matching runs {#query-runs}

Matching runs are the Payload collection `matching-runs`:

```bash
# All runs of one BOM, newest first
GET /api/matching-runs?where[bomFile][equals]=<bomFileId>&sort=-createdAt&depth=1

# Number of runs under one rule version
GET /api/matching-runs?where[ruleVersion][equals]=<versionId>&limit=0
```

Key fields:

| Field | Description |
| --- | --- |
| `status` | `queued`, `running`, `completed`, `failed`, `cancelled` |
| `ruleVersion` | The rule version referenced |
| `stats` | `rowCount`, `matchedRows`, `pendingRows`, `carriedReviews`, `successRate`, `conversionFile`, `conversionFilename` |
| `errorMessage` | Why it failed |
| `triggeredBy` | The user who uploaded the BOM or started the re-run |

`stats.conversionFile` is the ID of the exported file. Download it with `GET /api/stored-files/{id}/download`.

## Querying candidates {#query-candidates}

Candidates are the Payload collection `matching-candidates`:

```bash
# Candidates of one row, ordered by rank
GET /api/matching-candidates?where[bomRow][equals]=<rowId>&sort=rank&depth=1

# The top candidate of every row in one run
GET /api/matching-candidates?where[and][0][matchingRun][equals]=<runId>&where[and][1][rank][equals]=1&limit=200
```

| Field | Description |
| --- | --- |
| `material` | The candidate material (expanded when `depth=1`) |
| `rank` | Rank. `1` is the top candidate |
| `score` | Score |
| `matchSource` | How it was matched: `pn` (exact part number), `precise` (exact parameters), `gear` (gear tier), `rule` (rule), `truth` (truth-table boost) |
| `reasonSummary` | A readable summary of why it matched |
| `scoreBreakdown` | The breakdown of the score |
| `reviewStatus` / `isSelected` | The status after manual review, and whether it was selected |

## Permissions at a glance {#permissions}

| API | Auditor | User |
| --- | --- | --- |
| Re-run matching | ✗ | Limited to the customer scope |
| Query runs and candidates | ✓ (read-only) | Limited to the customer scope |

For the query syntax (`where`, `sort`, `depth`, pagination) see [Payload REST](/api/payload-rest). For the scoring logic see [Matching engine](/dev/matching-engine).
