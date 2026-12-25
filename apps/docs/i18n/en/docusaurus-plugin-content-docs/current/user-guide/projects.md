---
title: Projects and customer preferences
description: Grouping the BOMs of one customer by project (model), what the project detail page offers, and where each customer preference takes effect (preferred export template, preferred matching profile, substitute policy, review SLA, preferred brands, four-eyes approval)
sidebar_position: 4.5
---

import { AppLink } from '@site/src/components/AppLink';

A BOM belongs to one customer; a customer usually has several models or projects, and each project has versions V1, V2, V3. The <AppLink to="/projects">Projects</AppLink> page gathers the BOMs of one project together and keeps the default behaviour of each customer in one place.

Seeing the page needs the "Customers: view" permission point; creating, editing and deleting projects and changing customer preferences needs "Customers: edit", and the customer has to lie inside your own data scope. An account with a limited data scope only sees the projects of its assigned customers.

## Customer list {#customers}

The sidebar entry "Workbench → Customers" (<AppLink to="/customers">/customers</AppLink>) keeps customer master data (since v2.35.0): search by name, code, alias or notes, filter by status (active / inactive), and page through customers, with aliases, contact / phone / email and project and BOM counts on each row. Viewing needs the "Customers: view" permission point (narrowed by customer scope); creating, editing and deleting need "Customers: edit" and the customer must be within your data scope.

- **New / edit**: customer name (required), code (derived from the name when empty), status, aliases (comma separated), contact person, phone, email and notes. Customer names are unique case-insensitively; fields left unchanged stay as they are.
- **Delete**: asks for confirmation. A customer with BOMs, matching runs, projects, quotations or quotation profiles cannot be deleted and the page explains why; deal with those records first.
- **Export Excel**: exports .xlsx under the current search and status filter (columns: name, code, status, aliases, contact, phone, email, notes).
- **Import customers**: download the import template, fill it in and upload it (.xlsx / .xlsm, the same columns); needs "Customers: edit" and "Data import". Parsed rows go to the staging of an import job first; valid rows update an existing customer by code or name (case-insensitive) or create one; the same file is not run twice. After acceptance, follow progress and results from "View import job" (reasons for invalid rows are on the job and its staging records), then click "Refresh list".

Customer preferences (preferred export template, preferred matching profile, substitute policy, review SLA, preferred brands and four-eyes approval) are still maintained on the "Customer preferences" tab of "Projects and customer preferences", see below.

## Project list {#projects}

Four numbers at the top: projects in total, active projects, BOMs linked to a project, and how many of those BOMs await review. Below is the list, filterable by name or code, by customer and by status.

| Column | Content |
| --- | --- |
| Customer, project name, project code, status, notes | The status is "Active", "On hold" or "Archived" |
| BOMs, open review, completed, last upload | The shape of this project's BOMs |
| Actions | Details, edit, delete |

- **New project**: pick the customer and enter a name; leave the code empty and it is derived from the name (unique per customer, case-insensitive). Notes are optional.
- **Edit**: renaming a project updates the project name on its BOMs; **a project that already has BOMs cannot move to another customer**, and the page says so.
- **Delete**: a confirmation comes first. A project that still has BOMs cannot be deleted — move those BOMs to another project first. Deleting a project affects neither the export files already generated nor the audit log.

## Project detail {#detail}

Open it with "Details" in the list:

- **BOMs in this project**: every version with its status and review progress. "Upload BOM for project" at the top goes to the upload page with the project preselected.
- **View project review queue**: opens the [review queue](/user-guide/review-queue) filtered to this project.
- **Compare the latest two versions**: shown when the project has at least two BOMs that finished matching; it takes the two newest by creation time into [version compare](/user-guide/bom-detail#version-compare). On the compare page the BOMs of the same project are listed first as well.

## Linking a BOM to a project {#assign}

Three entry points; the link only groups and filters, it changes nothing in conversion:

1. Pick the project **when uploading** (it has to belong to that customer).
2. Set or change it **during triage**, see [Review queue › Claim, release, assign, triage](/user-guide/review-queue#actions).
3. The `projectId` field of the asynchronous JSON conversion endpoint, see the [Open API usage specification](/api/open-api#convert-async).

The upload page also has automatic carry-over (the check box reads "Automatically carry over human review decisions from the previous BOM in this project for unchanged rows"): once matching finishes, the decisions of the unchanged rows are carried over from the newest completed BOM of **this project** (needs the "BOM: manual review" permission point; the switch can be turned off for the whole system).

## Customer preferences {#preferences}

The "Customer preferences" tab has one row per customer: preferred export template, preferred matching profile, substitute policy, review SLA, preferred brands and four-eyes approval. Click "Edit preferences" to change them.

| Preference | Values | Where it takes effect |
| --- | --- | --- |
| Preferred export template | An export template, or "follow the default" | When an export or a delivery package is generated without a template: the customer's preferred template → the customer's default enabled template → the global default enabled template → the traditional 30 columns |
| Preferred matching profile | A matching profile, or "follow the default" | Used when a matching run starts without an explicitly chosen profile (nothing picked on the upload page, nothing bound by the conversion profile, nothing picked when re-running). After it come the customer's default enabled profile → the global default enabled profile → the system default policy. An archived profile, or one that no longer belongs to this customer, is skipped |
| Substitute policy | Allow substitutes / require review attention / strict manufacturer PN | All three values take effect, each in matching or in review; see "Substitute policy" below |
| Review SLA (hours) | A positive number | When a BOM of this customer enters the review queue the due time is computed from it, and the reminders follow; when empty, the default SLA in the [system settings](/user-guide/admin#system-settings) applies |
| Preferred brands | Several brands separated by commas | Adds a brand bonus when the matching profile configures no preferred manufacturers of its own |
| Four-eyes approval | Second-person approval required / not required | When on, a BOM of this customer needs a second person's approval after review before it can be exported, its result downloaded or a delivery package generated; see [Review workbench · Four-eyes approval](/user-guide/review-workbench#approval) |

### Substitute policy {#substitute-policy}

A **substitute** is not the material the manufacturer part number points to: the library has no material for that part number, so matching falls back to a material with a similar specification. Candidates found by four routes count as substitutes - fuzzy PN match (the similarity passed the threshold, the strings are not identical), parameter match (same specification), gear fallback (the nearest standard value) and descriptor keywords (device type + package). Historical confirmations in the truth table, exact PN hits and exact PN alias hits do not count: they all point to the same part.

| Value | In matching | In review |
| --- | --- | --- |
| Allow substitutes (default) | Substitutes are recommended as usual | Rows whose top candidate is a substitute carry a "Substitute" mark; check them yourself before confirming |
| Require review attention | Substitutes are recommended as usual | Confirming a substitute needs a written reason first; when a batch or the one-click confirmation has no reason, the substitute rows are left for you to handle row by row |
| Strict manufacturer PN | All four substitute routes are switched off; matching goes by the truth table and the manufacturer PN (exact and alias) only | There are no substitute rows |

Every matching run records which rows have a substitute as top candidate and where it came from. Three places show it:

- **Review queue**: under "Open rows", the number of those rows that are substitutes (when the customer requires review attention).
- **Matching run detail**: the "Substitute rows" section - the count, the breakdown by route and the customer policy this run used.
- **Review workbench**: the row list carries the mark and has a "Substitutes" filter; with a row selected the panel says which route the substitute came from, see [Review workbench · Substitutes and review attention](/user-guide/review-workbench#substitutes).

The customer's current setting is used: after the preference changes, the workbench follows it without a new matching run. Matching runs completed before the upgrade have no per-row mark; match again and it appears. The written reason for confirming a substitute is not affected (it is judged from the candidate's own source).

## FAQ {#faq}

- **The "Projects" or "Customer list" page is missing?** It needs the "Customers: view" permission point; ask an administrator to adjust the role in [User management](/user-guide/admin#users).
- **A customer cannot be deleted?** A customer with BOMs, matching runs, projects, quotations or quotation profiles cannot be deleted (to keep traceability); deal with those records first, or set the customer inactive.
- **Saving a preference says the template is not usable?** The preferred export template has to belong to this customer or be global, and it has to be enabled; another customer's dedicated template and archived templates are refused.
- **A project cannot change its customer?** Once a project has BOMs the customer is fixed, otherwise the customer scope of those BOMs would no longer match.
