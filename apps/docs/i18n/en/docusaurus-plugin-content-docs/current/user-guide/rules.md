---
title: Rule Center
description: Customer truth tables, the regex operator library, the rule version publishing flow (publication gate, simulation before publishing), benchmark and rule quality, and customer import profiles
sidebar_position: 8
---

import { AppLink } from '@site/src/components/AppLink';

The Rule Center decides "how the system understands a BOM". It has four parts. **Classification rules, package rules and regex operators** are published together as rule versions, while **customer truth tables** and **customer import profiles** are maintained per customer.

The Rule Center is open to administrators and Material Engineers. Both roles can edit rule content and truth tables, but **creating drafts, publishing and archiving take the "Rule versions: copy, merge, publish, archive" permission point** (among the preset roles only the System Administrator holds it). Read-only Auditors get a read-only view and cannot see the write actions. Regular users cannot enter.

## Where to maintain it {#where}

The three pages of the Rule Center live in the **admin panel** (the entries in the "Administration" group of the workbench sidebar, or "CMS Admin" in the page header → the "Rules" group in the sidebar). The pages of the same names that used to be in the workbench have been removed; their old addresses redirect to these three pages.

- **Truth Tables**: the customer switch bar sits above the list. Click a customer to see only its truth entries; each chip carries the count. "Group by" turns the list into one table per customer. The refdes, category, package and notes of every row can be edited in place: click the pencil and press Enter to save. "New customer" sits at the right of the switch bar, and the list switches to the new customer once it is created.
- **Regex Operators**: the toolbar above the list filters by rule version. With a draft version selected you can add operators and click the "Enabled" switch in the list. With a published or archived version selected the whole version is read-only and "Copy to new draft" is offered. Below the toolbar is the **test bench**: paste a spec string and see what the enabled operators of the current version extract. Nothing is written.
- **Rule Versions**: the status column of the list says where each version stands: whether a draft is a "Candidate" or "missing something and cannot be published", and whether a published version is the one used for matching. Open a version and the action bar shows the rule counts of the three families (click one to see its rules), the verdict of the latest simulation, the state of the simulation gate, and five actions: Publish, Archive, simulation (the button reads "Run simulation"), Copy to new draft and Merge other versions. Publish and Archive ask for confirmation first and spell out what will happen; for a draft that lacks rules, "Publish" is greyed out and the reason is right next to it. A draft version can also go through a [simulation before publishing](#simulate) first.

## Rule versions {#versions}

A <AppLink to="/admin/collections/rule-versions">rule version</AppLink> is a snapshot of the classification rules, package rules and regex operators. It has three states:

| State | Meaning | Can the rules be modified |
| --- | --- | --- |
| Draft | Being edited | Yes |
| Published | The version actually used in matching | **No**. Locked after publishing |
| Archived | No longer used, kept for the record only | No |

### Publication gate {#gate}

For a draft to be published, by default it must pass one gate: **all three kinds of rules present — classification, package and regex operators**. If a kind is missing, the publish button explains why. This prevents an "empty rules" publish from degrading matching results across the whole system in an instant.

An administrator can switch on a second gate, the **simulation gate**, in the admin panel's **System settings** ("Check the simulation gate before publishing a rule version", off by default). When it is on, the draft also has to pass the [simulation before publishing](#simulate): there must be a simulation that still counts, and the match rate must not have dropped by more than "Maximum allowed match rate drop (percentage points)" (default 0: any drop blocks).

### Copy and merge {#copy-merge}

- **Copy as draft**: use a version as the starting point for your changes.
- **Merge other versions**: on the page of one version, tick up to five other versions. They are merged with the current version into a new draft; the rules are copied into it and de-duplicated by content, and the source versions stay unchanged. Use this to combine several sets of rules that are maintained per customer into one set.

Drafts can be deleted. Versions that are published or archived, or have already been referenced by a matching run, can neither be deleted nor changed. They carry the traceability of past matching. To take a version offline, **archive** it. To adjust rules, publish a new version.

### When you need a new version {#when}

After you have changed any classification / package / regex rule and verified the effect. Old BOMs are not affected automatically: use "Re-parse" or "Re-run matching" on them.

### Simulate before publishing {#simulate}

To know before publishing whether this version raises or lowers the match rate and which rows change: on the draft version's page click **"Run simulation"** (needs the "Rule versions: copy, merge, publish, archive" permission point; the button is greyed out when there is no published version to compare with or no comparable BOM, and the reason is in the tooltip). In the dialog pick the baseline (leave it empty for the version in use right now) and the samples:

- **Fixed sample list**: the BOMs an administrator named under "Fixed sample BOMs for pre-publish simulations" in the system settings, at most 20. When the list is set it comes first, and at publish time only simulations made with it count.
- **Latest 3**: the three most recently uploaded and parsed BOMs you can reach.
- **Choose BOMs**: tick BOMs from the latest 20, at most 20.

Once you click "Run simulation" in the dialog, the computation runs in the background (both versions for every row, about 17 ms per row: a few hundred rows take seconds, about three thousand rows take a minute, and the 5,000-row limit about a minute and a half); the dialog shows the progress and, when done, gives:

- **Match rate**: the match rate on the baseline side and on the draft side, and the change.
- **Row counts per kind of difference**: gained hit, lost hit, top pick changed, score changed, unchanged. When there are differences it offers the "Row differences" link, and every row links back to its BOM.
- **Truth-table check**: the matching results on both sides are checked against the sample customers' [truth tables](#truth). When a truth record hits a row's refdes, the row's top candidate is compared with what the record says. The dialog gives how many rows were hit by the truth table and how many of them can be checked, and for the baseline and the draft each how many rows agree, have a category conflict, have no candidate, have a top pick other than the expected material, and cannot be checked. The first 50 mismatching rows are listed (row number, refdes, what the truth table says, the result on each side); every row opens the row in the BOM, and all mismatching rows are seen under "Simulation row diffs" filtered by the kind "Truth-table mismatch". The rules of the check are the same as on the [Truth-table check](/user-guide/deliveries-reports#truth-check) tab of the reports page.
- **Gate verdict**: "Gate passed" when the match rate did not drop more than allowed, otherwise "Gate failed".

The simulation is **read-only**: it writes no candidates, changes no matching result and touches no review decision already made. Every simulation leaves a **simulation record** (who, when, which BOMs, how many rows, both match rates and the row counts per kind of difference) under <AppLink to="/admin/collections/rule-simulations">Simulation runs</AppLink> in the admin panel's "Rules" group; the row diffs are seen under <AppLink to="/admin/collections/rule-simulation-rows">Simulation row diffs</AppLink>, filtered by record. The action bar of the draft version's page shows the verdict of the latest simulation and links to the record.

Two limits: one simulation compares at most 5,000 rows, and rows beyond that are not compared (the dialog says so); at most the 2,000 most severe row diffs are kept, plus at most 2,000 rows that mismatch the truth table, while the exact counts per kind still go onto the simulation record. The simulation covers the matching step only: regex operators take effect at import time, so after changing operators in a draft, re-import the samples before simulating. Also, copying a version verbatim into a draft and then simulating can still show "score changed" on a few rows — when one priority holds several classification rules with different output categories, which one comes first is decided by the order of the rules in the database, and that order changes on copy.

When the **simulation gate** (see [Publication gate](#gate)) is on, a simulation that **still counts** is required before publishing, and three things have to line up:

- the draft's rules were not changed after the simulation;
- the baseline of the simulation is the version in use right now;
- when a fixed sample list is set, this simulation was made with the list.

When they do not line up, the draft's page says that a new simulation is needed. When the gate fails, "Publish" stays clickable: the confirmation dialog spells out where it fails (for example the match rate going from what to what, and how many rows lost their hit). If you are sure, write a reason (at least 5 characters) and override: the reason, the simulation it was based on and the override are recorded on the version and written to the audit log.

## Benchmark and rule quality {#benchmark}

The <AppLink to="/admin/benchmark">Benchmark and rule quality</AppLink> view in the admin panel (`/admin/benchmark`, needs the "Open the admin panel" permission point) puts "how good are the rules" on one page:

- **Golden benchmark**: a locked set of samples checked on every matching run — when the actual results match the expectations and the match rate is not below the locked baseline the gate "passed", otherwise "failed". Look at it before touching the rules.
- **Confidence grades and unmatched reasons of recent runs**: across the last 15 matching runs, how many rows were high, medium and low confidence and how the unmatched reasons distribute, which tells whether the problem is "no match" or "a match with little confidence".
- **Classification rule effectiveness**: for every rule, how many times it was hit and how many of the top candidates it produced were confirmed by hand and how many were overridden, sorted by overrides. A rule with a high override rate either matches too broadly or sorts into the wrong category, and is the first thing to change in the next round. "Overridden" only counts the latest manual decision of each row: a rejection, a manual bind to another material or the choice of another candidate all count. Rules with the same name inside one version are shown as one row.

The figures come from the same code as the simulation before publishing and the benchmark gate in CI. The endpoint is in [Rule APIs · Rule effectiveness](/api/rules#effectiveness).

## Regex operator library {#regex}

The operators in <AppLink to="/admin/collections/regex-patterns">Regex Operators</AppLink> extract fields from description and parameter text. The built-in extraction already covers the common ways of writing, and operators take effect as a supplement.

- Each operator belongs to a rule version. You must choose a version when you create an operator.
- **The type keyword in an operator's name decides the type of parameter it extracts**. Only when the name contains a keyword such as `阻值` (resistance), `容量` (capacitance), `封装` (package) or `工作温度` (operating temperature) does the extracted value take part in matching as the corresponding parameter. An operator whose name has no type keyword only matches and produces no parameter, and the interface tells you so clearly.
- While you edit, there is a **live preview** under the pattern field. Paste a few lines of sample text and you immediately see the match positions, each group and the final extracted value, without importing files again and again to test.
- Before saving, a **syntax check and a real backtracking test** are run. An expression that is written wrongly or would cause catastrophic backtracking is rejected, so that it cannot drag down import jobs.

## Customer truth tables {#truth}

<AppLink to="/admin/collections/truth-records">Customer Truth Tables</AppLink> record past confirmed results of the form "customer, reference designator pattern → category / package":

| Field | Meaning |
| --- | --- |
| Customer | The customer this entry belongs to |
| Refdes RE | A regular expression for the reference designator prefix, such as `^C\d+` |
| Category | The device category for this kind of reference designator, such as `电容` (capacitor) |
| Package | The default package for this kind of reference designator, such as 0603 |
| Expected material | Optional: the material that this kind of reference designator maps to directly |

It plays two roles in matching. A **reference designator category hit** adds points to a candidate, and an **expected material** takes part in ranking directly as a high-confidence candidate. The next time the same kind of reference designator appears, the system reuses the past conclusion directly.

Outside matching, the truth table is also used to check matching results: for a row whose refdes hits a record, is the top candidate what the record says? See [Truth-table check](/user-guide/deliveries-reports#truth-check) and [Simulate before publishing](#simulate).

You can also add a customer directly on the truth table page (the customer code is generated automatically from the Chinese name), so you do not need to create the customer somewhere else first.

## Customer import profiles {#profiles}

Spreadsheet formats vary a lot between customers: which row the headers are on, how the columns are named, and whether there is a multi-board header. Engineers can **create several import profiles for the same customer** and choose which one to use at upload.

A profile contains:

| Field | What it does |
| --- | --- |
| Profile name | The name shown in the drop-down on the upload page |
| Sheet rules | Which worksheet to select |
| Header mappings | Customer column name → system field (reference designator, part number, quantity, description, package, and so on) |
| Row start rules | Which row the data starts from |
| Required fields | Fields that make a row invalid when they are missing |
| Preprocess rules | How to split merged cells, multi-board headers and so on |
| Default profile | When ticked, it is used when no profile is selected for an upload of this customer |

Import profiles are maintained in the **CMS Admin** (page header "CMS Admin" → BOM Import Profiles) or through the `bom-import-profiles` API. Only administrators and Material Engineers can create and modify them. Regular users can only see the profiles of their own customers, to choose from when uploading.

:::tip When to create a profile
After an upload you get "No BOM data rows were recognized", or the reference designators and part numbers of many rows end up in the wrong columns. This means the default header recognition does not understand this format. Creating a profile is much faster than fixing rows by hand one by one.
:::
