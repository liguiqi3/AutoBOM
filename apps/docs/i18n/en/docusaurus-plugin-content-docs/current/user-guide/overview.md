---
title: Interface Overview
description: The workbench navigation structure, header controls, theme and language switching, and the entries each of the four roles can see
sidebar_position: 1
---

import { AppLink } from '@site/src/components/AppLink';

After you sign in, you land on the **workbench**. This page describes the skeleton of the interface. The following chapters explain how to use each page one by one.

## Layout {#layout}

The workbench has three parts:

- **Left sidebar**: brand, grouped navigation, version number and service status, and theme switch. On wide screens (above 1200px) the button at the top right of the sidebar collapses it to a rail of icons; click again to expand. Whether it is collapsed is remembered in your browser and reused next time. Hover an icon to see the name of the entry.
- **Top bar**: breadcrumb, language switch, the "Help" and "CMS Admin" entries, the current user (avatar initials and email; hover to see the role) and "Sign out".
- **Content area**: the title, filter bar and table of each page.

At a window width of 1200px or below the sidebar becomes a drawer that starts closed and takes no page width: open it with the menu button in the top bar; it closes when you navigate, press `Esc` or click the backdrop outside it. At phone width the top bar keeps only the menu button, language, notifications and the account, and "Sign out" moves to the bottom of the drawer. Tables hide their secondary columns on narrow screens and the remaining content scrolls horizontally; on the Overview the metric cards sit two per row; on the BOM detail page the action column is no longer pinned to the right; side-by-side diff tables become one cell per field with the column name written in the cell, so the page itself never scrolls sideways.

## Navigation structure {#navigation}

The sidebar is organized in four groups, and **the entries change with the permission points**. An entry you have no permission point for does not appear at all, instead of showing a permission error only after you click it:

| Group | Entries | Who can see them |
| --- | --- | --- |
| Workbench | Overview, BOM Conversion | All signed-in users |
| Workbench | [BOM compare](/user-guide/bom-detail#version-compare), [Compare records](/user-guide/bom-detail#compare-records) | Users holding the **BOM: view** permission point (all four built-in roles) |
| Workbench | [Review Queue](/user-guide/review-queue), [Matching Runs](/user-guide/matching-runs), [Reports and delivery ledger](/user-guide/deliveries-reports) | Users holding the **BOM: view** permission point (all four built-in roles) |
| Workbench | [Solder view](/user-guide/solder) | Users holding the **Solder view: view** permission point (all four built-in roles) |
| Workbench | [Material Search](/user-guide/materials) | Users holding the **Materials: view** permission point (all four built-in roles) |
| Workbench | [My material libraries](/user-guide/materials#libraries) | Users holding the **Material libraries: manage own** permission point (the system administrator, the material engineer and the user have it; the read-only auditor does not) |
| Workbench | [Projects](/user-guide/projects) | Users holding the **Customers: view** permission point |
| Workbench | [Customer list](/user-guide/projects#customers) | Users holding the **Customers: view** permission point |
| Workbench | [Quotations](/user-guide/quotations) | Users holding the **Quotations: view** permission point (by default System Administrator, Material Engineer, Read-only Auditor) |
| Workbench | [Processing fees](/user-guide/processing-fees) | Users holding the **Processing fees: view** permission point (by default System Administrator, Material Engineer, Read-only Auditor) |
| Rules | [Export templates](/user-guide/bom-detail#export-templates), [Matching profiles](/user-guide/matching-runs#matching-profiles) | Users holding the **BOM: view** permission point |
| Rules | [Import profiles](/user-guide/bom-import#preview-and-profiles), [Conversion profiles](/user-guide/bom-import#conversion-profiles) | Users holding the **Customers: view** permission point |
| Rules | [Customer Truth Tables](/user-guide/rules#truth), [Regex Operators](/user-guide/rules#regex), [Rule Versions](/user-guide/rules#versions) (in the admin panel) | Users who can open the admin panel and hold the **Rules: view** permission point: administrators, Material Engineers, auditors (read-only) |
| Rules | [My regex rules](/user-guide/my-rules) | All signed-in users |
| Cost and quotations | [Price lists](/user-guide/quotations#prepare), [Exchange rates](/user-guide/quotations#prepare) (maintained in the admin panel) | Users who can open the admin panel and hold the **Prices: view** permission point |
| Administration | [Import Jobs](/user-guide/admin#import-jobs) | Users who can open the admin panel and hold the **Import jobs: view** permission point |
| Administration | [Users](/user-guide/admin#users) | Users who can open the admin panel and hold the **Users: view** permission point (among the built-in roles only the System Administrator) |
| Administration | [Roles and permissions](/user-guide/admin#roles) | Users who can open the admin panel and hold the **Roles: view** permission point (administrators can change them; Material Engineers and auditors are read-only) |
| Administration | [Audit Logs](/user-guide/admin#audit) | Users who can open the admin panel and hold the **Audit log: view** permission point |
| Administration | [Admin panel](/user-guide/admin) | Users holding the **Open the admin panel** permission point |

Two more pages are not in the sidebar and are reached from other pages: [Material data governance](/user-guide/material-governance) (from the Material Search page) and [Account security](/user-guide/account#two-factor) (from the account menu in the page header).

Regular users cannot see the "Import Jobs" list, but they can open the detail of a job they triggered from "Recent jobs" on the <AppLink to="/bom-import">BOM Conversion</AppLink> page.

## Header controls {#header}

| Control | What it does |
| --- | --- |
| Language switcher | Click the current language name to open the list of six languages, each written in its own name (`中文`, `English`, `日本語`, `Français`, `Deutsch`, `한국어`), with a check mark next to the current one. The workbench and the admin panel share the same selection (switching in either switches both), exported files and API errors follow it, and the choice is reused on your next visit |
| Help | Opens the documentation set you are reading now |
| CMS Admin | Opens the admin interface that ships with Payload (direct create, read, update and delete on the data collections; for daily work, prefer the workbench pages) |
| Account menu | Shows the current user, and the role appears on hover. "Sign out" revokes the session on the server, and the previous tokens become invalid immediately |

## Theme and status {#theme}

- **Theme**: the theme icon at the bottom of the sidebar (at the bottom of the drawer on narrow screens) — a sun when light, a moon when dark; click it to switch between the two. Without a stored choice the theme follows the system light/dark setting in real time, shown by a small dot in the icon's bottom-right corner; after you have picked by hand, Shift-click the icon (Shift + Enter or Space on the keyboard) to follow the system again. The choice is kept in your browser, stays in sync across the tabs of the same browser and is reused on your next visit. The same icon sits in the top-right corner of the sign-in page and in the site header (in the site header it sits in the menu at the top right on phones).
- **Service status**: the small dot next to the version number is the result of the health check. Green means the database, Redis and object storage are all healthy. When it turns red, the `GET /api/health` endpoint tells you exactly which one is abnormal.

## Common conventions {#conventions}

- **Status badges**: statuses in tables are shown as colored badges (such as "Completed", "Needs review" and "Rejected"). The colors stay consistent across pages.
- **Pagination and filtering**: the filter conditions of list pages are written into the URL, so you can send a filtered link to a colleague directly.
- **Column widths**: tables across the workbench (list pages, detail pages, the review workbench, reports and others) let you drag the right edge of a header cell to change the width of that column (so long content is no longer cut off); double-click the edge to restore the default widths of that table. The widths you set are kept in your browser and reused the next time you open the same table. Columns collapsed on a narrow screen are left out of the count, and what you drag on a narrow screen and on a wide screen is kept separately. Not supported: tables with spanning header cells; tables whose columns change with the data (the preview of an export template, the content tables of the help center, the small tables of the “Summary” tab of a quotation); and the per-cluster tables of the “Duplicates” tab in material data governance. The tables on the pages the application adds to the admin panel itself (platform ops, the integrations desk, data maintenance, benchmarks and rule quality, the import job detail, the change comparison of an audit log, the test runs in the regex operator library) support it too; the lists and document pages that come with the admin panel do not. The “System diagnostics” table on platform ops has no header row and is not supported.
- **Error messages**: when an operation fails, a readable reason appears at the top of the page or next to the button. The error messages returned by the API switch with the interface language.
- **404 on detail pages**: when you open a record that does not exist or is outside your permissions, a "Page not found" message is shown instead of a blank page. The system does not distinguish between "does not exist" and "no access", so it cannot be used to probe for records.
