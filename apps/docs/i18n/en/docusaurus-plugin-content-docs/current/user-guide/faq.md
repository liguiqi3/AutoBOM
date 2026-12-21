---
title: FAQ and Troubleshooting
description: The most common problems in daily use — stuck jobs, a low match rate, insufficient permissions, the interface language and more
sidebar_position: 11
---

import { AppLink } from '@site/src/components/AppLink';

## The job stays in "Queued" after upload {#stuck-queued}

**The most common cause is that the worker is not running.** Parsing, matching and export are all handled by the worker process:

```bash
pnpm worker
```

How to check: whether the health check dot next to the version number in the sidebar is green, and whether `redis` is healthy in the response of `GET /api/health`. The queue depends on Redis. When Redis is unavailable, jobs pile up in the database and need a retry after it recovers.

## The message "No BOM data rows were recognized" appears {#no-rows}

The system did not recognize the headers of this spreadsheet. First confirm that the headers contain columns such as reference designator, part number and description. If the customer writes its headers in a special way (in English, with multiple boards, with merged cells, or with data starting from the tenth row), ask an engineer to create an [import profile](/user-guide/rules#profiles) for this customer.

## The match rate is very low {#low-rate}

Check in this order:

1. **Are these materials in the material library?** Search in <AppLink to="/materials">Material Search</AppLink> for the part numbers the customer wrote.
2. **Is the parameter parsing right?** Open the "Normalized" tab of the BOM detail and check whether resistance, capacitance, inductance and package are extracted correctly. If not, you may need a regex operator.
3. **Has a rule version been published?** Rules in drafts do not take effect. See [Rule versions](/user-guide/rules#versions).
4. **Do this customer's reference designators follow a pattern?** If so, enter it in the truth table so it is matched directly next time.

After tuning, use "Re-run matching" on the BOM detail page to check the effect. All previous runs are kept, so you can compare the success rate of the two runs before and after.

## Are my reviews still there after a re-run {#rerun}

Yes. Rows whose candidates did not change keep their previous manual decision, including manual binds, rejections and ignores. Only rows whose candidates changed need to be reviewed again. See [Re-run matching](/user-guide/bom-detail#rerun).

## Many BOMs are waiting — which one first {#queue}

Look at the [review queue](/user-guide/review-queue): by default the earliest due date comes first and overdue ones are red; the workload board shows who still has what. "Triage" first to set the priority and due date, then "Claim" or "Assign". The moment the last open row gets a decision, the BOM counts as completed on its own.

## The message "No access to the admin panel" or "Page not found" appears {#forbidden}

- **An entry is missing from the sidebar**: your current role does not have this permission. For the permissions of each role, see [Roles & Permissions](/user-guide/admin#roles).
- **An address of the admin panel shows "No access to the admin panel"**: your current role does not hold the "Open the admin panel" permission point. When you can enter the admin panel but see "Nothing found" for a collection, your role has no view permission for it.
- **You cannot open a BOM, job or matching run**: it is not within your customer scope, or it has been deleted. The system does not distinguish between the two. When you need access, ask an administrator to add the customer for you in Users.
- **At upload, you are told you cannot convert for this customer**: same as above. It is a customer scope issue.

## Why can I not see the "Audit" tab / the audit log page {#audit-hidden}

The audit log is open only to System Administrators, Material Engineers and Read-only Auditors. Regular users cannot see it. This is by design.

## The interface language is wrong {#locale}

Use the language switcher in the page header: click the current language name to open the list of six languages and pick one. The workbench and the admin panel share the same choice and remember it. If an error returned by the API is in another language, just refresh the page. Error messages are returned in the language of the request.

## How to switch to the dark theme {#theme}

Click the theme icon at the bottom of the sidebar (a sun or a moon); each click switches between light and dark. On narrow screens (1200px and below) the sidebar becomes a drawer and the icon sits at the bottom of the drawer. Without a stored choice the theme follows the system setting, shown by a small dot in the icon's bottom-right corner, and switches in real time when the system does; after you have picked by hand, Shift-click the icon (Shift + Enter or Space on the keyboard) to follow the system again. Before signing in, you can switch in the top-right corner of the sign-in page; the site header has the same icon (inside the menu at the top right on phones, 640px and below).

## How to retry a failed job {#retry}

Open the job detail page. Administrators and Material Engineers can see the "Retry job" button. A retry first cleans up the half-finished data left by the previous attempt and then runs again, so you can repeat it without worry.

## Can the data be exported {#export}

- **BOM conversion results**: "Generate export" on the BOM detail page.
- **Delivery packages**: "Generate delivery package" on the BOM detail page — a three-sheet workbook recorded in the [delivery ledger](/user-guide/deliveries-reports).
- **Raw data**: all collections can be read through Payload REST (see [Payload REST](/api/payload-rest)). Roles with permission can export JSON page by page using `?limit=...&depth=...`.

## The password was right but another code is asked {#two-factor}

The account has two-factor authentication on: after the password you enter the 6-digit code from the authenticator, or one backup recovery code. With the phone lost, ask an administrator with the "Users: manage" permission point to turn it off in the admin panel. See [Two-factor authentication](/user-guide/account#two-factor).

## The BOM detail page has no "Push to Odoo" or "Sync Jira" buttons {#sync-buttons}

Two reasons: the customer has no active external system connection, or the account lacks the "BOM: export" permission point. Connections are configured by administrators; see [External system sync](/user-guide/integrations).

## "Preferred matching profile" or "Require review attention" in the customer preferences seems to have no effect {#preferences-no-effect}

Both take effect, each with a precondition that is easy to miss:

- The **preferred matching profile** only applies when no matching profile is given explicitly: if the upload page has a matching profile of its own, the conversion profile binds one, or one is picked when re-running (including "System default policy"), that one is used. To let the preference apply, leave the matching profile on "profile / default" when uploading. The documentation used to say it was "only recorded and takes no part in matching"; that was wrong and was corrected on 2026-12-06 after checking real matching runs.
- **Require review attention** does not change matching results; it changes review: confirming a substitute asks for a written reason first, and when a batch or the one-click confirmation has no reason, the substitute rows are left for you to handle row by row. It only concerns substitute rows - if every top candidate of the BOM is the material its manufacturer PN points to, you will not notice it. To stop matching from recommending substitutes at all, use "Strict manufacturer PN".

See [Projects and customer preferences · Customer preferences](/user-guide/projects#preferences) and [Review workbench · Substitutes and review attention](/user-guide/review-workbench#substitutes).

## The scheduled report was not sent at its time {#scheduled-reports}

Check first that the worker is running — scheduled reports are sent by the worker on the schedule, the app alone sends nothing; then check whether the email provider is mock (the default, which sends no real mail). See [Reports and the delivery ledger · Scheduled reports](/user-guide/deliveries-reports#scheduled).
