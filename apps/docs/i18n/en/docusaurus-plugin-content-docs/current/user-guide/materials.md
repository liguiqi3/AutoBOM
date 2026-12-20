---
title: Material Search
description: Search the material library by code, name or manufacturer PN (codes are AB codes, and the code from before the conversion is found as well), view a material's normalized parameters and PN aliases and reuse, and the entry to the material data governance page
sidebar_position: 6
---

import { AppLink } from '@site/src/components/AppLink';

## Search {#search}

The <AppLink to="/materials">Material Search</AppLink> page finds materials in the material library. You can filter by material code, standard name, manufacturer, manufacturer PN and default package. Keywords support fuzzy matching, and the list is paginated. The last column, "Reuse count", is the number of BOMs that used the material; clicking the header sorts the list by it, descending — the quickest way to see which materials keep reappearing. The "Data governance and categories" button at the top opens the [Material data governance](/user-guide/material-governance) page: completeness scores, merging duplicates, categories and manufacturers, submitting and deciding change requests, and reuse statistics.

The material library is open to all signed-in users (with the "Materials: view" permission point) and is the data source for candidate matching. **For a material that does not match, check here first whether it is in the library.**

## Material detail {#detail}

Click a row to open the detail page:

| Section | Content |
| --- | --- |
| Master record | Material code, standard name, category, manufacturer, manufacturer PN, default package and lifecycle status |
| Normalized parameters | The normalized values and units of parameters such as resistance, capacitance, inductance, tolerance, voltage rating, power and operating temperature |
| PN aliases | Other ways this material is written in the documents of different customers or vendors. The more aliases there are, the more easily fuzzy matching hits |
| Reuse | Reuse count, project count, first and last use, and the project list grouped by customer and project (see [Material reuse rate](#reuse) below) |
| Source | Which import job wrote the material, and whether it is valid |
| Cost & processing | Process category, package family, processing fee code (raw text and normalized key), cost basis, purchase cost, library total cost, rule list version |

"Request a change" and "Request deactivation" in the header open the [new change request](/user-guide/material-governance#request-submit) dialog on the governance page with this material, its fields prefilled with the current values. Use them when your account does not hold "Materials: edit" or when an approval trail is wanted; somebody else decides.

## Material reuse rate {#reuse}

How many BOMs use a material, and whether each use is its first, is visible in four places:

- **The "Reuse count" column of the material list**: the number of BOMs that used the material; click the header to sort by it, descending.
- **The "Reuse" block of the material detail**: reuse count, project count (distinct customer plus project name), first and last use, and below them the project list grouped by customer and project — each group lists the BOMs that used the material (up to five, linking straight into the BOM detail), newest use first, paginated.
- **The "Reuse rate" tab of the [Material data governance](/user-guide/material-governance#reuse) page**: the twenty most reused materials, the number of materials used only once, and the reuse rate per customer.
- **The metric bar of the BOM detail**: the reuse rate of this one BOM — the rows using a material that "was already used in another (customer, project) combination before this BOM was first imported" divided by the rows with a confirmed material.

How it is computed: when an engineer confirms "this row of this BOM uses this material" during the review, the system records one use; reuse counts and rates are derived from those confirmed decisions and are **never written by the import itself**. The derivation runs once a minute in the background worker, so a freshly confirmed row can take up to a minute to show up (an administrator can also trigger a round manually, see [the material API](/api/materials#usage)); after a confirmation is undone (the row is reopened) it likewise stops counting after up to a minute. Reusing the same material within one project does not count — reuse means "another project used it first".

Data scope: an account restricted to a customer scope only sees the usage under its own customers (the reuse counts, the project list and the per-customer rates); accounts with the global scope see everything. The material master data itself is visible to every account holding "Materials: view", regardless of the data scope.
## Cost & processing {#cost-processing}

The "Cost & processing" section is written by the material library import: the three columns of the workbook (installation method, processing fee code, total cost) are normalized and split with the same rules as everywhere else (the installation method becomes the process category, the package is reduced to its package family, and the total cost is split into purchase cost and baseline processing fee - the total cost is read as purchase cost plus processing fee). Everybody who can see the material can see this section, with the same visibility as the normalized parameters and no separate permission point. A legacy row that has not been backfilled yet, or a workbook without these columns, shows an em dash in the empty spots.

The four cost basis values:

| Cost basis | Meaning |
| --- | --- |
| Cost split | The total cost was split with the rule list of that moment: total cost minus baseline processing fee gives the purchase cost; the row records which rule list version was used and which baseline rule (rule ID and baseline fee), so the split can be recomputed later |
| No rule | There was no rule list yet, or no rule matched this material: the purchase cost is recorded as the total cost for now. After the rule list is published (or a new version is published), the next backfill re-splits these rows with the current list |
| Placeholder total | The total cost is a placeholder value (1,000,000 or more, or 0 or less): not split, both fields empty |
| No total cost | The workbook has no total cost (or it is not a number): not split, both fields empty |

### Backfill and re-splitting {#cost-backfill}

After an upgrade the three cells of the existing materials (in the parameter JSON) are moved onto the new fields: the worker runs one backfill round 45 seconds after startup; alternatively run `pnpm materials:backfill-costs` on the server. It reports how much was processed (scanned, updated, of which firstFill first-time fills and noRuleResplit no-rule re-splits, what remains in remaining, and the rule list version used in feeListVersion). Rows without the three cells are recorded as "No total cost" and are not scanned again; running it again only processes what is left. Run it once more after the rule list has been published and the rows recorded as "No rule" before that are re-split with the current list (running it again under the same list version changes nothing; rows with other cost basis values such as "Cost split" are not touched).

## Where materials come from {#source}

Materials are imported by administrators or Material Engineers through [Import Jobs](/user-guide/admin#import-jobs) in the administration pages (or with the command line `pnpm import:materials:fast`). This is also idempotent by file hash. The indexes used by the matching engine (parameter signature, PN, package) are built during the import.

## Material codes (AB codes) {#ab-code}

Material codes in the library are **AB codes**: `AB` followed by digits (for example `AB00000000001`). Since 2026-12-19 the import of a material library converts the "material code" column to AB codes automatically: a purely numeric original code becomes `AB` plus the digits padded with zeros to 11 places (more than 11 digits are appended after `AB` as they are); a code containing letters or symbols becomes an 11-digit number starting with `AB9`, assigned in order; a code that is already an AB code stays unchanged. Importing the same workbook again creates no new materials and keeps the codes; a row whose converted code would collide with another material is not written into the library - it goes to the staging records of this import with the reason, and never overwrites another material silently. A library that was imported earlier is converted by a database migration when you upgrade to this release; take a backup before upgrading as usual. After the upgrade the material codes on pages, in exports and through the open API are the converted AB codes. This applies to imports only: when a material is created or edited by hand in the admin panel, or its code is changed through a material change request, the code field stores exactly what is typed - this release does not enforce the rule there, so enter an AB code directly.

The original code is kept only in the internal field "legacy material code" (`legacyCode`) of the material record: only accounts holding the "Data: maintain" permission can see it in the admin panel; pages, exports and the open API never return the original code. Three places still accept it: the "expected material" column of the truth-table import, manual binding on the review workbench, and the "material code" column of the price data import - the new code and the original code both resolve to the material. Material search also finds a material by its original code. The material codes in the sample data pack (`samples/`) have the same shape: 11-digit sequential numbers grouped by category.

## FAQ {#faq}

- **Cannot find a material you just imported?** Open the import job detail and confirm that the job status is "Completed", then check the row count in the committed statistics.
- **The material clearly exists but is not a candidate?** Open its detail and check whether the manufacturer PN is consistent with the way the customer writes it, and whether aliases are missing. When the parameters are written very differently, consider adding a regex operator or a truth table entry in the Rule Center.
- **The reuse count stays at 0?** Usage data is derived by the worker every minute from the review decisions: wait a minute after confirming, or have an administrator trigger a round of the sync. Rows whose confirmation was undone (reopened) do not count.
