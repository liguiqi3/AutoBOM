---
title: Material Search
description: Search the material library by code, name or manufacturer PN (codes are AB codes, and the code from before the conversion is found as well), view a material's normalized parameters and PN aliases and reuse, and the entry to the material data governance page
sidebar_position: 6
---

import { AppLink } from '@site/src/components/AppLink';

## Search {#search}

The <AppLink to="/materials">Material Search</AppLink> page finds materials in the material library. You can filter by material code, standard name, manufacturer, manufacturer PN and default package. Keywords support fuzzy matching, and the list is paginated. The last column, "Reuse count", is the number of BOMs that used the material; clicking the header sorts the list by it, descending — the quickest way to see which materials keep reappearing. When you have your own material libraries, the filter bar has a "Material library" drop-down (all visible libraries, the system library, or one of yours) and the list has a "Material library" column (see [My material libraries](#libraries) below). The "Data governance and categories" button at the top opens the [Material data governance](/user-guide/material-governance) page: completeness scores, merging duplicates, categories and manufacturers, submitting and deciding change requests, and reuse statistics.

The system material library is open to every account holding the "Materials: view" permission point and is the default data source for candidate matching. **For a material that does not match, check here first whether it is in the library.**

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

Data scope: an account restricted to a customer scope only sees the usage under its own customers (the reuse counts, the project list and the per-customer rates); accounts with the global scope see everything. Materials in the system library are visible to every account holding "Materials: view", regardless of the data scope; materials in a private library an account created are visible only to that account (and to roles with data scope "All").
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

## My material libraries {#libraries}

Material data is kept in separate material libraries (since v2.32.0). The **system material library** is maintained by the platform and available to every account holding the "Materials: view" permission point — it is the library described above (AB codes). You can also create **your own material library**, import your company's material workbook into it and match BOMs against it. A library you created is visible and usable only by you and the accounts you share it with (and by management roles whose data scope is "All"), since v2.34.0; until you share it, other accounts see neither the library nor its materials and import jobs. It takes the "Material libraries: manage own" permission point (the built-in system administrator, material engineer and user have it).

The <AppLink to="/libraries">My material libraries</AppLink> page sits in the sidebar right after "Material Search":

1. Under "New material library", fill in a name (required, up to 60 characters) and a description, then click "Create".
1. In that row, pick your material workbook with "Choose file" (`.xlsx` or `.xlsm`, headers in the first row); click "Preview" first to see how many materials would be added or changed (nothing is written), then click "Import materials". The list refreshes every 4 seconds; the import runs as a background job, and when it finishes the material count and the revision of that row update, the status column shows "Completed", and the job link opens the job detail.
1. Go back to <AppLink to="/bom-import">BOM Conversion</AppLink> and pick your library under "Material library" (when you have one, the most recently changed is preselected); the remaining steps are the same as usual.

Workbook format: it needs at least a material code column and a material name column. Manufacturer part number, package, category and parameter columns such as resistance, capacitance, tolerance, voltage, power and inductance are all recognised, with Chinese or English headers (English spellings include `MaterialCode`, `Name`, `ManufacturerPN`, `Package`, `Category`, `Resistance`, `Capacitance`, `Tolerance`, `Voltage`, `Power`, `Inductance`). If you are unsure, click "Download the example workbook" above the list and follow it.

Unlike the system library, **your own library keeps the material codes from the workbook; they are not converted into AB codes**. Updates go by material code: importing the same code again overwrites that material (its parameters and aliases are rebuilt from the new file), while materials that do not appear in the file are left untouched. Each account can create up to 20 libraries, and one account's libraries have distinct names.

The trial account of the online demo comes preloaded with two demo private libraries (common passives, and devices and interfaces, a dozen or so sample materials each): the libraries page shows private libraries, revisions and your own material codes right away, and the upload form lets you pick a library to match against; `pnpm seed:demo` creates them.

**One matching run searches exactly one material library.** With your own library selected, the candidates for that BOM come only from this library; materials in the system library do not take part. The [matching run](/user-guide/matching-runs) detail records which library in which revision was used, and later reruns keep the library recorded on the BOM by default.

Every successful import and every restore records a **revision history** entry (since v2.34.0): click "Revisions" on the row to see the source file, who did it and a diff summary (how many materials were added, changed, unchanged and removed, plus sample codes). Accounts with the right to restore (the owner, an importer or manager member, or a role with data scope "All" and "Materials: edit") can "Restore this revision": it is recorded as a new revision (the number increases again, history is kept) and brings the materials, parameters and aliases back to that revision; materials that exist only in the latest revision are deleted when no matching candidate, review decision, usage record, price, quotation, truth record or change request references them, otherwise they are deactivated (inactive, lifecycle set to end of life).

**Sharing with members** (since v2.34.0): click "Members" on the row and add a member by email or username with one of three roles — Viewer (read the library and pick it for matching), Importer (also import material sheets, preview and restore revisions) or Manager (also rename, change the description and manage members). The owner is always a manager; a library holds at most 50 members and the system library is not shared; removing a member immediately takes away read and match access.

**Export** (since v2.34.0): click "Export Excel" on the row to download the whole library as a workbook with the same columns as the import format; after editing it can be imported back into the same library.

**Reuse report** (since v2.36.0): click "Reuse report" on the row to see how BOMs confirmed the materials in this library — materials used / total and the usage rate, BOMs, projects and confirmed rows, the most reused materials (material code, standard name, reuse count, projects, confirmed rows, last used) and the materials not used yet (up to 20 listed). Usage is counted within the customers this account can see; accounts with the "all" scope see the whole library. The definition matches the reuse statistics on the material detail page: a material's reuse count is the number of BOMs that confirmed it. API: see the [API reference](/api/materials#library-usage).

**Backup and restore** (since v2.35.0): in "Backup and restore" on the "My material libraries" page, click "Export backup" to export your private material libraries as one JSON backup (the complete data of every material: material, parameters and aliases); later click "Restore backup" and upload that JSON to restore them as new private libraries — existing libraries are never overwritten, a name clash with different content gets a number suffix (`Name (2)`), and restoring the same backup again is skipped. The backup contains only private libraries you created (not the system library or libraries shared with you) and needs "Material libraries: manage own".

A few limits, stated as they are:

- A material library belongs to the account that created it and is not shared through the customer scope; to let others use it, share it with members (see above). Without sharing, colleagues who have the customer in their scope can see the BOM and its candidates, but the material a candidate points to is in your library, so they cannot read it (the material column stays empty; the score breakdown still carries the material code and part number from the match). To share one set of material data across a team, share it with members or have an administrator import it into the system library.
- Deleting a library also deletes its materials, parameters and aliases. A library whose materials are referenced by matching candidates, review decisions, prices or truth records cannot be deleted: rename it, or create another library and import there.
- The truth table's "expected material" and the "material code" of price data imports still only resolve materials in the system library; manual binding in the review workbench, material favorites and material usage records can only name materials in libraries you can use (the system library, your own libraries and libraries shared with you); material change requests only target the system library; material data governance (completeness, duplicate detection) only looks at the system library too.
- The built-in user role has no "Data import" permission point, so importing into the system library is done by an administrator or a material engineer in the admin panel; what a user can do is import into their own libraries.

## FAQ {#faq}

- **Cannot find a material you just imported?** Open the import job detail and confirm that the job status is "Completed", then check the row count in the committed statistics.
- **The material clearly exists but is not a candidate?** Open its detail and check whether the manufacturer PN is consistent with the way the customer writes it, and whether aliases are missing. When the parameters are written very differently, consider adding a regex operator or a truth table entry in the Rule Center.
- **The reuse count stays at 0?** Usage data is derived by the worker every minute from the review decisions: wait a minute after confirming, or have an administrator trigger a round of the sync. Rows whose confirmation was undone (reopened) do not count.
- **Are materials in my own library converted into AB codes?** No. A private library keeps the material codes from the workbook; the conversion only happens in imports into the system library (see [Material codes](#ab-code) above).
- **Can a colleague match against my material library?** Not until it is shared: the library belongs only to the account that created it, and a colleague sees the candidate list of the same BOM but cannot read the materials in your library. For a team to share one, share the library with members (Viewer / Importer / Manager) on the "My material libraries" page, or have an administrator import it into the system library.
