---
title: Matching engine
description: How candidates are found, how scores are computed, how truth tables and rules take part, and how manual conclusions are carried over
sidebar_position: 4
---

The matching engine lives in `apps/web/src/modules/matching/services/`. It answers one question: **given a BOM row, which materials in the library might be it, in what order of likelihood, and why.**

## The overall flow {#flow}

```mermaid
flowchart TB
  A["runMatchingForBomFile"] --> B["Pin the rule version<br/>load the rule bundle and truth tables"]
  B --> C{"Row by row"}
  C --> D["findCandidatesForRow"]
  D --> E["Expected material from the truth table<br/>only with a score in the profile"]
  D --> F["Exact / alias / fuzzy PN"]
  D --> G["Parameter signature"]
  D --> I["Gear hints<br/>only when enabled"]
  D --> J["Description keywords"]
  D -.-> H["Adjustments afterwards<br/>package · classification rules · truth category · preferred manufacturers"]
  E & F & G & I & J --> K["Merge and deduplicate · rank · truncate"]
  K --> H
  H --> T["Tie check<br/>lower the confidence when same score, different spec"]
  T --> L["Write matching-candidates"]
  L --> M["Carry over manual conclusions"]
  M --> N["Write back row status"]
```

`runMatchingForBomFile` is the single entry point, shared by the first match (import) and by re-runs.

One run searches for candidates in exactly one material library (since v2.32.0): when `simpleMatcher` queries materials, parameters and aliases it does not use the `payload` argument directly but wraps it with `scopedToLibraries` from the materials module (`services/catalog.ts`), a proxy that merges the library condition into every query. The scope comes from `RunMatchingInput.materialLibraryId`: the upload and rerun entry points have already checked that the caller may use that library; when it is not given, the library recorded on the BOM is used (`bom-files.materialLibrary`), and without that it is the system library; when the library no longer exists the run falls back to the system library and logs a warning. The run records `matching-runs.materialLibrary` and `stats.materialLibrary` (`id`, `name`, `kind`, `revision`): after the library is renamed or imported into again, which library in which revision this run used is still available (the relation is set to null when the library is deleted; the snapshot stays in the stats). Part numbers, aliases, parameter gears, package keys, description keywords and the truth expected-material check all go through the same proxy; when adding a recall path, keep using the `payload` argument that is passed in — issuing separate queries would search across libraries.

## The seven sources of candidates, and the adjustments afterwards {#sources}

Each source produces a batch of scored candidates, which are then merged and deduplicated. A separate group of adjustments only adds to or subtracts from the score of candidates that already exist; it produces none of its own. The table gives the default policy's typical scores. The exact values and boundaries are in `simpleMatcher.ts`, and the values can be changed in a matching profile:

| Source | `matchSource` | Score range | Description |
| --- | --- | --- | --- |
| Expected material from the truth table | `truth` | not used by default; "Truth expected material score" in the profile (previously `96` by default) | The expected material bound in the truth table for this kind of reference designator. By default it is only used to check results and produces no candidate; when the profile gives a score above 0 it becomes a candidate with that score |
| Exact PN hit | `pn` | `100` | The manufacturer PN is identical to a manufacturer PN in the material library |
| Alias hit | `pn` | `100` | The manufacturer PN is identical to one of the names recorded for a material in the alias library (`material-aliases`) |
| Fuzzy PN match | `pn` | Similarity × 100 | Only scanned when neither the exact nor the alias hit found anything for this PN. Jaro–Winkler similarity threshold `0.9`, compared within a scan limit of `120` records, and only two cases count: the same characters written differently (separators, spaces, letter case), and one side having an extra ending (a packaging suffix, a truncated part number). Other near-identical part numbers do not become candidates and are left to parameter matching and human review: digits only (`RC0603FR-0710KL` against `RC0603FR-0715KL`), a different letter (tolerance F against J), a different length that is not just an extra ending (`10K0` against `150K`). The rule is `fuzzyPNRelation` in `@autobom/core` |
| Parameter signature | `precise` | Up to `95` | Resistance, capacitance, inductance, tolerance, voltage rating, package and so on are compared item by item. At least 2 items have to match, and at least one of them has to be a numeric parameter; each one that matches adds to the score; packages are compared by package key (see [Package key](#package-key)); the bar is described under [Parameter candidate bar](#parameter-bar) |
| Gear hints | `gear` | Up to `75` | Only when gear candidates are enabled in the matching profile, or "Enable gear candidate hints" was selected at upload time, and nothing above produced a result. Gives **advisory** candidates based on the nearest gear |
| Description keywords | `rule` | Up to `68` | When there are still no candidates, two keywords are taken from the description, device type and package, and used for a fallback lookup. Both have to be recognised before anything is looked up |

**Adjustments afterwards** (they produce no candidates, only change the score of existing ones): matching package key +4, matching classification rule +4, reference-designator category consistent with the truth table +6, conflicting category −8, manufacturer on the customer's preferred list +3.

The classification rule bonus needs two things: some classification rule whose output category matches the row's category (compared by containment), and that rule's output category also matching the material's category. It does not depend on which of the rules sharing a priority comes first, see [Rule version binding](#version).

### Parameter candidate bar {#parameter-bar}

A parameter signature candidate has to satisfy three things at once:

1. **At least one numeric parameter matches**: one of resistance, capacitance, inductance, voltage rating and power equals the hint on the row. Package, tolerance and temperature characteristic only narrow things down; however many of them match, they cannot pin down the part. A row with no numeric parameter at all is not queried against the parameter table: a row with a part number is still attributed to the part number first, and a row without one reports `参数不足` ("Insufficient parameters" in the English interface).
2. **Enough hints match**: at least the minimum of the matching profile (2 by default). Packages are compared by package key, the voltage rating by its canonical form (see "The voltage rating" below), everything else by the value stored in the library.
3. **When the row states a dielectric, a library record with a different dielectric does not count** (see below).

When the row's category contains one of the keywords the matcher knows (`电阻`, `电容`, `电感`, `分立`, `连接`), the query carries "the material's category contains this keyword" and the candidates that satisfy it get 8 more points; categories that are not recognised (English ones such as `Resistor` or `CAP`) add no category condition and no bonus. The numeric parameter itself says what kind of part the row is, so there is no separate mapping from English categories to library categories.

**Temperature characteristic** (a capacitor's dielectric) takes part like this:

- The row's dielectric is `parameterHints.temperatureCharacteristic` of the normalized data (the fragment read by a rule operator such as the one named `电容温度特性标准化`). It only counts when it has **at least two characters** after case folding and stripping everything but letters and digits: in the rule library shipped before 2026-12-14 the operator's vocabulary contained the single letters `B`, `D`, `E`, `F` and `R`, so a resistor's tolerance code or a stray letter in a description got read as a temperature characteristic; the rule library file (`json/base_patterns.json`) no longer has them, while rule versions imported earlier still do.
- The library records the **same dielectric**: it counts as one more matched item (for the "at least 2 items" minimum, the score and "all parameters match"). `NP0`, `NPO`, `C0G` and `COG` are the same dielectric; the canonical spelling is `dielectricKeyOf` in `@autobom/core`. The tie check compares candidate specs with it too, so two parts that only differ between these spellings are not treated as different specs.
- The library records **none** (empty, or `no_temp_char`): the record stays a candidate, one step lower in score (the per-item score, 9 by default), and its evidence says it is not a full match.
- The library records a **different dielectric**: it is not a candidate. The second tier, which relaxes tolerance and power, and the third tier, which drops the package, still carry the dielectric; it is never relaxed.
- When the row states no dielectric, nothing changes: the dielectric is not compared.

The query compares the spelling stored in the library, like the parameters other than the voltage rating: a record stored in lower case or with surrounding spaces is neither the same dielectric nor "none", so it does not become a candidate.

**The voltage rating** takes part in the comparison like this:

- The voltage hint on a row has three units: a voltage written as alternating current becomes `VAC` (`VAC`, `V AC`, `AC 250V`, and the run-together form such as `…M305VAC` is read too), `VRRM` is kept as written, and everything else (`100V`, `100VDC`, `3V3`) becomes `VDC`.
- The voltage on the row and the voltage in the library are compared by their **canonical form** (`voltageKeyOf` in `@autobom/core`): the same number is the same parameter, and the three spellings on the DC side — `VDC`, `VRRM` and a bare `V` — are not distinguished; AC is a separate quantity, and a `275VAC` safety capacitor is not a `275VDC` capacitor. The spelling stored in the library follows the category (capacitors `VDC`; diodes, thyristors, bridge rectifiers, MOSFETs and IGBTs `VRRM`), the hint on the row mostly became `VDC`, and comparing strings never matched.
- The voltage clause of the query lists every spelling of the parameter (the number with four decimals and without decimals, each with the three DC units; for AC only `VAC`); when the spelling on the row is not recognized the query uses it as written. Neither the tier that relaxes tolerance and power nor the tier that drops the package relaxes the voltage rating.
- The matched parameter count and the spec comparison in tie detection both use the canonical form: two candidates stored as `100.0000VDC` and `100.0000VRRM` with the same score are not a tie. An unrecognized spelling (a "not recorded" marker such as `no_voltage`) is compared with nothing, and tie detection compares it as written.

Unmatched reasons look at one more thing: when `valueParamCount` in the diagnostics (the number of numeric parameters on the row) is 0, the reason is "Insufficient parameters", even if package and tolerance already reach the minimum. `classifyUnmatchedReason` in `@autobom/core` checks it first and then whether the total number of parameters reaches the minimum.

### Which sources count as substitutes {#substitutes}

The definition behind the customer's substitute policy lives in `substitutes.ts` of `@autobom/core` as a pure function (`substituteSourceOf`); the matching run, the service that writes decisions and the pages all share it:

- `pn` with `pnFuzzy` in the score breakdown (fuzzy PN match) → `pn_fuzzy`;
- `precise` (parameter signature) → `param_match`;
- `gear` (gear hint) → `gear`;
- `rule` (description keywords) → `descriptor`;
- `truth` and exact `pn` hits do not count - the alias library records other names of the same material. When the source is not recognised, only the keys of the score breakdown decide; with none of them it is not a substitute (better an unmarked row than a wrongly marked one).

- The matching run writes `normalizedData.matchingDiagnostics.substituteSource` on rows whose top candidate is a substitute, and records `stats.substituteRows` and `stats.substituteSourceCounts` in the run statistics.
- "Strict manufacturer PN" adds `parameter`, `gear` and `descriptor` to the policy's `disabled` list and switches fuzzy PN matching off (`applyCustomerPreferencesToPolicy`).
- "Require review attention" does not affect matching. When the `review` module writes a decision it judges from the candidate's own source and score breakdown, not from the mark on the row, so matching completed before the upgrade is covered as well.

## Ranking and truncation {#ranking}

- **Merge and deduplicate**: when several sources hit the same material, the highest-scoring one is kept and the meta information is merged.
- **Ranking**: each strategy orders its own candidates by the score it computed. After the pipeline has added the adjustments for package, rules, truth category and preferred manufacturers, it ranks once more by the **final score**, so the first candidate is always the one with the highest score. Among equal scores the earlier order is kept: the source merged first leads. Within one source, parameter candidates are ordered by matching package, number of matched key parameters, library order (earlier first) and material code; gear and description-keyword candidates are ordered by material code; PN hits are not compared further and keep the order in which they were merged (the part number written first on the row comes first, and for one part number the material's own part number comes before an alias). The same input always yields the same order.
- **Match mode**: the merge order comes from the matching profile's `order` (truth, PN, parameters by default); `MPN优先` (MPN first) always puts PN matching before parameter matching. It only affects the order among equal scores.
- **Truncation**: at most `MATCHING_CANDIDATE_LIMIT` candidates are kept per row (5 by default).
- **How many records parameter matching fetches**: one query first fetches 8 times the candidate limit (30 at least, 40 by default). When more records than that match, which batch the database hands back first depends on the execution plan (a different index gives a different batch), so same-score candidates would change for no reason. In that case all matching records are fetched (up to 2,000) and ranked with the order above, so the candidate listed first is always the one that comes first among all the matches. With more than 2,000 matches only the first batch fetched is ranked.

## Package key {#package-key}

The package on the row and the package in the material library are often written differently: `SOT-23` and `SOT23`, `sod323` and `SOD-323`, `_0603_` and `0603`. Each side gets a **package key**, and packages are compared by key (the algorithm is in `packageKey.ts` of `@autobom/core`):

- Surrounding blanks are removed, case is ignored, blanks, hyphens and underscores are dropped; the dot is not a separator (in dimension-style spellings it is a decimal point, and dropping it would merge `l(1.0)` with `l(10)`).
- A four-digit size code followed by a separator and a thickness code (`0603_06`, `1206_075`) counts as the size code.
- Spellings that mean no package have an empty key: blank, symbols only (`/`, `-`), `0`, `no_package`, `数据缺失`, `n.v.`, `N/A` and the like. An empty key takes no part in the comparison and never counts as a match.
- A different pin count or a different size code is a different package: the key of `SOT-23-5` is `SOT235`, the key of `SOT-23` is `SOT23`.

On the library side the key is stored next to the package in `material-parameters` as `packageKey` (column `package_key`, indexed); the package as written, `package`, is kept. The collection hook writes the key (recomputed on create and whenever the package changes, left alone when other fields change, and a key sent in the request is never trusted); the bulk import of the material library writes the table directly and adds the key itself; records that existed before the upgrade were filled in by a migration. On the row side the key is computed at matching time, so BOMs imported earlier do not need to be imported again.

Where the package key is used:

- The query of the parameter signature: the tier that carries the package looks for `packageKey` equal to the key of the package on the row; the number of matched key parameters and the "matching package" of the tie-break go by key as well.
- Package aliases of the rules: one more layer on top of the keys. When the row says `SOT-23` and a rule maps `TO-236AB` to `SOT-23`, records spelled `TO-236AB` in the library are found too, and the spec carries the canonical key.
- Gear hints: the package is included in the query when the key of the row's package is a four-digit size code; other spellings are left out.
- The package bonus of the adjustments afterwards: added when the row and the material's default package have the same key.
- The spec comparison of the tie check: the package is the canonical key, so two candidates that differ only in spelling are not a different spec. The tie comparison table of the review workbench lists only the fields whose values differ, and its package column shows the package key as well.

The importer no longer cuts package names with a pin count short: `SOT-23-5` used to become `SOT-23` (a five-pin part taken for a three-pin one); the whole name is kept now.

:::note Changing the key algorithm
The keys stored in the library were computed, at write time, with the algorithm of that moment. When the rules of `packageKeyOf` change, a new migration has to fill the stored keys in again, otherwise the new keys on the row and the old keys in the library do not meet. The migration carries a frozen copy of the algorithm; the rehearsal script checks every stored key against the current one.
:::

What the package key cannot cover (see the [known gaps](/dev/status-roadmap#gaps)):

- The two sides use different words: the row says `SO8`, the library `SOIC-8`; the row says `SOT-353`, the library `SC70`. These need the package aliases of the rules.
- The library records a dimension-style spelling (`P(5)*d(0.6)`) or a compound spelling with brackets (`SMB(DO-214AA)`), while the row has a size code such as `0603` or a single package name.
- No package can be recognized on the row: the package cell does not hold a package, or the spelling is outside what the package hint recognizes (see the next section), so the row is queried without a package.

## The package hint {#package-hint}

The package on a row has two values with different uses:

- **The package as written** (`packageRaw`: the Customer package column of the standard conversion result; called Raw package in the admin panel and in export templates): it keeps what the package cell says, and a common spelling that is recognized — a size code, or one of `SOT-23`, `SOP8` — is replaced by the standard spelling (upper case, `603` becomes `0603`). When the package cell is empty it is taken from the description: a recognized package name is filled in, otherwise it stays empty. Earlier versions put the whole description in the package when they recognized nothing.
- **The package hint** (used for matching; the Package column of export templates takes it too and falls back to the raw package): it keeps recognized package names only. When nothing is recognized the row is queried without a package and the text stays in the description. Querying with a whole description or a sentence, the two parameter tiers that carry the package match no parameter record at all and only the third tier, which drops the package, is left; the row is also dragged from "Exact match on all key parameters" to "Close match on some key parameters".

Where the package hint comes from (`packages/importers/src/shared/paramExtract.ts`):

- When the package cell holds a short value — at most 24 characters, at most two words separated by blanks, no comma or semicolon — it is normalized the same way as the raw package and kept as a whole even when nothing is recognized. The customer's own package codes (`relay_ld1`, `HWQFN(32)`) and compound spellings with brackets (`SMB (DO-214AA)`) survive through this rule; mining a package name out of the short value would turn `SMB (DO-214AA)` into `DO-214AA`, which no longer meets the library spelling `SMB(DO-214AA)`.
- When the package cell holds a sentence, or the package cell is empty and the description has to be searched, a hint exists only when a package name is recognized.
- When the package cell gives no usable package, a package name is recognized once more in the parameter signature (the whole text made of the package, the description and the part number): the `0603` in the part number `CT41G-0603-X7R-25V-1.0UF-K(N)` is recognized this way.

The package names that are recognized (`recognizePackageName`: the kinds below are tried in order, and a later kind is tried only when the earlier ones find nothing; within one kind the first in the text wins, blanks removed, upper case):

- Size codes: `0201`, `0402`, `0603`, `0805`, `1206`, `1210`, `1812`, `2512`; the three-digit spellings without the leading zero — `203`, `402`, `403`, `603`, `803`, `805` — are completed to four digits. A four-digit size code has to stand as a word of its own; one glued to another word, as in `R0603` or `capc0805x140`, is not recognized.
- A package family followed by digits: `SOT`, `TSOT`, `TO`, `SOD`, `SO`, `SOIC`, `SOP`, `SSOP`, `TSSOP`, `MSOP`, `HSOP`, `HVSSOP`, `DIP`, `QFN`, `DFN`, `TDFN`, `QFP`, `LQFP`, `TQFP`, `PQFP`, `LGA`, `BGA`, `FBGA`, `SC`, `SMD`, `DO`. Up to three letters may follow the digits (`SOD-123FL`, `DO-214AC`, `TO-220AB`); after the digits of `SOT`, `TSOT` and `TO` a pin count may follow, attached by a hyphen or an underscore (`SOT-23-5`, `TO252-5`, `sot23_5`), and after the pin count only `L` is recognized — the `5V` in `SOT-23-5V` is a voltage, not a pin count. Blanks are allowed on both sides of a hyphen; the family name must not be glued to a letter or a digit on either side (neither `NPNSOT-23` nor `ISO-9001` counts).
- The library spelling for radial leaded parts: `RAD10`, `RADB15`.
- Package names without digits, recognized only when neither a size code nor a "family + digits" spelling is found, and only three families: the SMA family (`SMA`, `SMB`, `SMC`, optionally followed by a manufacturer suffix `F`, `J`, `G`, `FL`, `L`, `W`, `flat`, as in `SMAF`, `SMBJ`, `SMA-FL`); the DPAK family (`DPAK`, `D-PAK`, `D2PAK`, `D3PAK`); the MELF family (`MELF`, `MINI-MELF`, `MINIMELF`, `MICRO-MELF`). The three families are taken from the package name lists that the rules carry over from the old system; the other spellings of those lists are not merged in (see [the known gaps](/dev/status-roadmap#gaps), the item on package operators in the rules). They only fill a gap and never replace: when both names of one package are written (`SMA, DO214AC`, `DO-214AC(SMA)`), the "family + digits" one is the one recognized. The name must not be glued to a letter or a digit on either side either (neither `RECTSMA1A` nor `SMAJ5.0A` counts).

The matcher passes the package hint through the same gate when it takes it (`getHints` in `simpleMatcher.ts`), so BOMs imported earlier need no re-import:

- The package hint stored on the row goes through the gate first; a sentence or a whole description keeps only the recognized package name. When the stored value is the description itself (the importer of that time put the description in as the package), it is treated as a description, so a short description such as `2.2UF` is no longer taken for a package.
- A row for which the importer gave no hint takes the raw package, through the same gate.
- When there is neither, a package name is recognized once more in the parameter signature stored on the row.
- The package bonus of the adjustments afterwards and the package part of the truth table use the package that passed the gate too.

The gate runs at matching time only; the package as written and the package hint stored on the row do not change: to see the new package on the detail page and in exports, a BOM imported earlier has to be imported again.

After changing what is recognized, run a before/after comparison: on a copy of the development database, import and match the historical samples with the code from before and from after the change, compare the package hint and the matching result row by row, and see which rows gained a candidate or changed the top candidate. On rows whose package hint kept the same key, the matching result must not change.

## Confidence levels and tied candidates {#tied}

Each candidate is graded High, Medium or Low from its own source and score (`classifyConfidence` in `explain.ts` of `@autobom/core`). The score is the one after the adjustments for package, rules, truth category and preferred manufacturers; fuzzy PN hits are the exception and are graded by their own similarity (see the table):

| Source | High | Medium | Low |
| --- | --- | --- | --- |
| Expected material from the truth table (only when the profile gives a score) | always | — | — |
| PN hit | exact or alias hit; a fuzzy hit with the same characters written differently (100% similarity) | a fuzzy hit with an extra ending (85% similarity or above) | fuzzy hits below 85% similarity (none at the default threshold of `0.9`) |

A fuzzy hit with an extra ending is at most Medium: the ending may make it another part (`1N4148` and `1N4148W` come in different packages), and the bonuses for package, rules and truth only change the score, not its confidence.
| Parameter match | every effective parameter on the row matches, and 90 or above | 75 or above | everything else |
| Gear hint, description keywords | — | — | always |

The grade looks only at the candidate's own score, so same-score candidates are in the same grade to begin with. A row is **tied** when several of its candidates have the same score but different specs (a 1% and a 5% resistor, an NPN and a PNP transistor): which one leads is decided only by the order among same-score candidates (library order and material code for parameter matches, the order they were merged in for PN hits), not on the strength of the score. After ranking, the pipeline takes one more step (`ties.ts` in `@autobom/core`):

1. The candidates with **exactly the same score** as the first one form a group; one point lower is not in it.
2. The row counts as tied only when the group has more than one candidate and at least one of them has a **different spec** from the first one. The spec is every field of the material's parameter record (category, package, resistance, capacitance, inductance, tolerance, voltage rating, power, frequency, temperature characteristic), compared item by item; packages are compared by package key — spellings that differ only in case or separators are the same package, and so are ones a rule maps together with an alias (see [Package key](#package-key)). Temperature characteristics are compared by the canonical spelling of the dielectric, so `NP0` and `C0G` are the same dielectric (see [Parameter candidate bar](#parameter-bar)). When one side has a parameter record and the other only a part number, the part numbers are compared; with nothing to compare on either side the specs count as different. Same-spec candidates are not a tie: the same spec from different manufacturers, or the same part number entered twice, can be swapped.
3. Two cases are not a tie: when the expected material of the truth table ranks first (the profile uses expected materials; a decision the customer confirmed in the past), and when the same-score candidates are **full-score hits of different part numbers written on the row** (the row lists several part numbers and each of them is found in the library - as the material's own part number, as an alias, or written differently but otherwise identical. The customer listed interchangeable parts in the sheet, so which one leads follows the usual order). When one part number is claimed by two materials (own part number and alias), the row names only that one part number, and the row still counts as tied.
4. For a tied row every candidate in the group drops one confidence level (High to Medium, Medium to Low, Low stays Low), the evidence gets a "Tied" item (its detail lists the material codes of the candidates with a different spec), and the score breakdown records the other same-score candidates (`tiedWith`: material, rank, score, material code, part number, whether the spec is the same).

The tie is decided **before** the candidate list is truncated: when the same-score candidate is cut by the limit and never shown, the row still counts as tied. Three places use that record afterwards:

- The matching run writes `normalizedData.matchingDiagnostics.topTied` on rows whose top candidate is tied, and records `stats.tiedRows` in the run statistics. Runs completed before the upgrade do not have the entry, and the run detail page shows "—".
- The review workbench has a "Tied" view and a mark on the row; with a row selected it lists the parameters on which the same-score candidates differ (see the [review workbench](/user-guide/review-workbench#tied)).
- "Confirm top candidate" (batch and one-click) skips rows whose top candidate is tied: the response of `review-batch` lists them in `needsChoice`, the response of `review-bulk` gives the count (see the [Manual review API](/api/review)). Confirming one candidate of the row is a person's choice and is never blocked.

:::note Matching runs completed before the upgrade
`tiedWith` is recorded on the candidates. Runs completed before the upgrade do not have it: the confidence of those rows is not changed afterwards, and bulk confirmation still confirms the candidate that ranks first. Match again to get the new behaviour.
:::

## Binding to a rule version {#version}

Every run **fixes the rule version first** before it starts:

- At import time the version that was "most recently published" at that moment is taken, and it is used for parsing (regex operators) and for matching (classification and package rules) alike. Even if someone publishes a new version while parsing is under way, this one run stays self-consistent.
- When there is no published version at all, the system creates an initial version that contains only the built-in rules (`legacy-bootstrap-v1`).
- The `ruleVersion` of a run is written once and never changes, so historical runs can always be reproduced against the rules of that time.

The rule bundle (classification + package + operators) is loaded once per version, instead of querying the database over and over while rows are processed. The classification rules are put in a fixed order — by priority, then name, then ID — because which row the database returns first within one priority is not deterministic; with the order fixed, the same rules come out in the same order whatever version they live in and whatever order they were inserted in. The bonus does not depend on the order either: it is added as soon as one rule matches both the row's category and the material's category, and when several rules qualify, the evidence records the first of them. A verbatim clone of a version therefore simulates with zero differences against its baseline.

## Truth tables {#truth}

The signature of a truth record is `<customer name>|<refdes regex>|<category>|<package>`. At matching time the truth table is fetched by customer, and for the current row:

1. If the reference designator matches the `refdesPattern` of a record, that is a "truth hit".
2. If that record has an `expectedMaterial`, by default it produces no candidate (the expected material is only used to check results, see the next section); when "Truth expected material score" in the matching profile is above 0, it enters the list as a candidate with that score.
3. The `category` and `packageName` of that record are compared with the category and package of each candidate, which adds or subtracts points.

When several records of a customer share the same signature, the one with an `expectedMaterial` takes priority; if none of them has one, the first one is used. The choice does not depend on the order in which the records are read.

**By default the expected material is only used to check results and takes no part in matching** (since 2026-12-14; before that it was the top candidate by default, at 96). There are two reasons. The check has to stay independent: once the expected material is a candidate and ranks first, "the top candidate is not the expected material" necessarily passes on those rows and cannot find a problem. And the signature is as coarse as the refdes prefix, the category and the package: the rows under one refdes prefix (for example every resistor that starts with `R`) share one record, so binding one material applies it to every one of them. There are two ways to state an expected material: in the truth-table import file (the `期望物料` column, see [Import formats](/dev/import-formats#truth-expected)), or by hand on the truth table in the admin panel. To make matching use it after all, enter a score above 0 for "Truth expected material score" under post-scoring in the matching profile: it becomes a candidate with that score and competes with the other candidates (with 96, for example, a 100-point exact part-number hit still ranks ahead of it); from then on, on the rows where it ranks first, the check is no longer an independent one.

### Checking matching results against the truth table {#truth-check}

Outside matching itself, the truth table has one more use: checking matching results. A hit is found the same way as in matching (the refdes matches, and package and category do not conflict; when several records share a signature, the one with an expected material is preferred). For each hit, the top candidate (the one ranked first) is compared with what the truth record says:

| Situation | Result |
| --- | --- |
| The record binds an expected material and the top candidate is it | Agrees |
| The record binds an expected material and the top candidate is not it (including no candidate at all) | Top pick is not the expected material |
| The record gives a category and the top candidate's material category conflicts with it | Category conflict |
| The record gives a category and the row has no candidate | No candidate |
| The record gives a category and the top candidate's material has no category in the library | Cannot be checked (not counted as agreeing, not listed) |
| The record has neither a category nor an expected material | Not checked |

Whether categories agree uses the same test as the post-match scoring in matching (`truthCategoryRelation`): both sides need a category, and they are compared by containment, so `电阻` and `厚膜贴片电阻器:1001` agree. When an expected material is bound it takes precedence: the row agrees as soon as the top candidate is that material; a material whose category differs from the truth category is a matter for the material library. Rows that agree are not listed.

There are two entry points. The "Truth-table check" tab of the Reports page checks real matching results, using each BOM's latest completed match run (the API is described in [Deliveries and reports](/api/deliveries-reports)). The pre-publish simulation dialog checks the baseline and the draft each (see [Rules](/api/rules)). Only the category and the expected material are compared; the expected parameters stored in a truth record (resistance, capacitance and so on) take no part. Expected materials take no part in matching by default, so "the top candidate is not the expected material" can be found; when a profile uses expected materials, that kind of mismatch cannot appear on the rows where the expected material ranks first (the check is no longer independent there).

## Explainability {#explainability}

Every candidate carries two things, both visible in the interface:

- `reasonSummary`: one sentence that says why this candidate, for example `PN 精确命中` ("exact PN hit") or `参数签名吻合 4 项 · 封装一致` ("4 parameter items match · same package").
- `scoreBreakdown`: an object with the details of the score, recording the exact values contributed by each source and each bonus or penalty.

When tuning matching results, look at these two first. It is faster than inferring from the score table.

## Carrying over manual conclusions {#carry-over}

On a re-run, for every row:

1. Take the latest manual conclusion for this row from the **most recent successfully completed** run. If there is none, do nothing.
2. Compare the **sequence of candidate materials** (the list of material IDs by rank) with the previous round. **Two empty rounds also count as identical.**
3. Identical: append a review record with the same conclusion to the new run (the reviewer is still the original reviewer), and keep the row status unchanged.
4. Different: do not carry it over. The row goes back to "matched" and waits to be confirmed again.

Two pitfalls:

- The baseline is the most recent run that **completed successfully**, not simply the most recent run. A re-run that fails midway carries only part of the carried-over records. Using it as the baseline would make rows after the point of failure lose their conclusions.
- Rows with no candidates in either round must be carried over: manual binds, ignores and rejections are in fact most common on rows without candidates.

These carried-over review records are **not audited**. They are the system replaying an original conclusion, not a new manual action, and the original review was audited when it was saved.

## Tuning {#tuning}

The parameters below can all be adjusted with environment variables. The defaults are listed in [Configuration](/dev/configuration).

| Parameter | Effect |
| --- | --- |
| `MATCHING_CANDIDATE_LIMIT` | How many candidates are kept per row |
| `PN_FUZZY_THRESHOLD` / `PN_FUZZY_SCAN_LIMIT` | Similarity threshold and scan limit of the fuzzy PN match |
| `TRUTH_SCAN_LIMIT` | Scan limit of the truth table |
| `TRUTH_CATEGORY_BOOST` / `TRUTH_CONFLICT_DEMOTION` | Bonus for a matching truth-table category and penalty for a conflicting one |
| `PACKAGE_MATCH_BONUS` / `CLASSIFICATION_RULE_BONUS` | Bonuses for a matching package and for a matching classification rule |

After changing parameters or rules, run "Re-run matching" on a sample BOM and compare the `stats` of the two runs. For a bulk comparison, use `pnpm fixture:batch` (it reads the regression sample directory `test_bom/` and the list `test_bom/fixture-batch.json`; both are the maintainer's private data and are not part of the public repository). One file for one customer is kept as a single BOM, so run it on an empty or a throwaway database: on a database that has already imported these samples, every sample is skipped with `相同 Hash 的 BOM 已存在`.

## Benchmark gate and no-regression of matching quality {#benchmark}

`compareRunOutputs` and `evaluateBenchmarkGate` in `@autobom/core` are the pure functions that compare two matching outputs row by row and decide the gate: each row is classified as **lost / top pick changed / gained / score changed / unchanged**, and the summary reports the change in match rate and confidence distribution; the gate passes or fails on "did the match rate drop more than allowed" and "is it below the minimum baseline", with the reasons spelled out. The pre-publish simulation and the golden benchmark share this one definition; the simulation gate that refuses a publish is decided separately from the simulation record (see "Pre-publish simulation" below).

**Golden benchmark** (`modules/matching/services/benchmarkBaseline.ts`) is a set of 12 locked cases run through the real matching pipeline with no database: exact / cleaned / fuzzy PN, full-parameter hits without a PN (resistors, capacitors), package and classification-rule bonuses, a truth record with an expected material (under the default profile it gives no candidate, and the row is matched by its exact part number), and two unmatched reasons (PN not in library, no identifiable fields). The locked baseline is 10 of 12 matched, and every anchor (top material, confidence level, unmatched reason) is checked individually. The case runs in `pnpm verify:fixtures` and in the CI unit tests; a matching-quality regression fails immediately and names the case and the difference. If a change to the matcher, strategies or scoring genuinely requires a new baseline, update `GOLDEN_BASELINE_RATE` and the expected values, and explain why in the commit message.

**Pre-publish simulation** (the computation is in `modules/matching/services/ruleSimulation.ts`; records, enqueueing and the gate are in `modules/rules/services/simulations/`) runs the matching pipeline over real BOM rows once with the baseline version and once with the draft: both sides use the same rows, the same effective matching profile and the same truth records, and only the rule bundle differs, so what the simulation shows is what a re-match of the same BOM would produce after publishing. It only reads and computes: no matching run is created, no candidates are written, BOM rows are not touched. Samples can be chosen (at most 20 BOMs per simulation), default to the fixed sample list from the system settings when one is set, and otherwise are the latest 3 BOMs; whole BOMs are compared, at most 5,000 rows per simulation, and the row diffs are ordered "lost → top pick changed → gained → score changed" with at most 2,000 kept. The simulation also checks both the baseline and the draft against the truth table (the rule is in [Checking matching results against the truth table](#truth-check) above), and at most 2,000 mismatching rows are kept. Each row is queried once per version; on the development machine the latest 20 parsed BOMs in the development database (3,290 rows) took 55 seconds, about 17 ms per row. Regex operators take effect at import time, so the simulation covers the matching step only: after changing operators in a draft, re-import the samples to see the difference. Two checks guard publishing: the rule-version lifecycle (all three rule families present) and the optional simulation gate (a match rate drop above the allowed amount is refused, see [Data model · Rule version](/dev/data-model#rule-version)).

**Before/after the refactor**: when v0.21.0 moved the matcher onto the strategy pipeline, the v0.20.0 matcher and the refactored one were compared row by row in the same process on the same database over 10 real BOMs (1,726 rows, 73,780 materials): top material, score and candidate count were all identical on every row.

:::note Truth-table refdes patterns cannot contain a pipe
The input signature separates "customer|refdesRE|category|package" with `|`, and matching splits on `|`, so `refdesPattern` must not contain a pipe — to match several designator prefixes use a character class or quantifier (`^R[14]$`, `^C\d+$`), never `^R1|R4$`.
:::
