---
title: Review queue
description: BOMs whose matching has finished queue up for manual review - what open, overdue and completed mean, how triage, claim, assign and release work, the workload board and filters, and bringing the review plan along at upload
sidebar_position: 5.5
---

import { AppLink } from '@site/src/components/AppLink';

A finished conversion is not a delivery yet: rows with candidates need someone to confirm them, rows without candidates need someone to bind a material by hand. The <AppLink to="/review">review queue</AppLink> lines up every BOM waiting for manual review and answers three questions: **which one first, whose job is it, and is there still time**.

## What the queue counts {#concepts}

Each row of the queue is one BOM (not one material line).

| Term | Meaning |
| --- | --- |
| In the queue | A BOM whose matching has finished. BOMs still being parsed or matched, and failed conversions, are not in the queue |
| Open rows | Rows in state "Matched" (candidates exist, no decision yet) or "Needs review" (no candidates, bind a material by hand) |
| Open | The review is not finished: at least one open row remains |
| Completed | Recorded at the moment the last open row gets a decision. If open rows appear again later (for example after re-running matching), the BOM goes back to open |
| Overdue | Open, and the due date has passed. Numbers turn red when something is overdue |
| No deadline | No due date set |

:::note Not the same count as "Rows to review" on the overview
"Rows to review" on the overview counts only rows in state "Needs review"; the queue's open rows also include "Matched" rows. The two numbers differing is normal.
:::

## How to work the queue {#flow}

1. **Triage**: set the priority (Normal / High / Urgent), the due date and the project. Usually done by a Material Engineer; the more urgent a BOM, the higher it sits.
2. **Claim or assign**: click "Claim" to take a BOM yourself, or "Assign" to hand it to someone else.
3. **Work**: click "Open" to go to the [review workbench](/user-guide/review-workbench) and confirm rows one by one or in bulk.
4. **Done**: the moment the last open row gets a decision, the BOM is recorded as completed and leaves the open list. **There is no "Complete" button to click.**

## The page {#page}

### Number cards {#kpi}

The six cards show the whole of your data scope; click a number to open the matching filter:

| Card | Meaning |
| --- | --- |
| Open BOMs | BOMs in the queue that are open |
| Overdue | Open BOMs past their due date; turns red when not 0 |
| Unclaimed | Open BOMs with no assignee yet |
| My open items | Open BOMs assigned to you |
| Due in 24 h | Open BOMs due within 24 hours that are not overdue yet |
| Completed in 7 days | BOMs recorded as completed in the last 7 days |
| Waiting for my approval | Shown only to accounts with the "Review: four-eyes approval" permission: BOMs for customers that require approval before delivery, currently pending approval, where you are neither the requester nor a reviewer on any row |

### Workload {#workload}

Open BOMs per assignee: open count, overdue count, high / urgent count, open rows, completed in the last 7 days. "Unclaimed" is its own row. Click a name to see only their BOMs — a team lead uses this to decide who gets the next job.

### Filters and sorting {#filters}

| Filter | Notes |
| --- | --- |
| Status | Open (default), Completed, Waiting for my approval (shown only with the "Review: four-eyes approval" permission), All |
| Customer | The list only contains customers within your own scope |
| Priority | Normal / High / Urgent |
| Assignee | All, Mine, Unclaimed, or a person from the workload board |
| Due | Overdue, Due in 7 days, No due date |
| Project / model | Fuzzy match on the project name |
| Keyword | Matches the BOM name, customer name or project name |
| Sort | Due date, earliest first (default); priority, highest first; open rows, most first; entered the queue |

Filters live in the URL, so you can bookmark a filtered view or pass it on.

### The table {#table}

| Column | Meaning |
| --- | --- |
| BOM | The version label; click to open the BOM detail |
| Customer, Project / model | Ownership and grouping label |
| Priority | Normal / High / Urgent, coloured by urgency |
| Due | Overdue ones are red and say "Overdue"; no due date shows "No deadline"; completed BOMs show when they were completed |
| Assignee | Who claimed or was assigned the BOM, with the time of the claim or assignment underneath. "Unclaimed" when nobody has it |
| Progress | Rows with a decision / all rows, with a progress bar. Hover to see how many open rows have no candidates and need a manual binding |
| Open rows | Rows without a decision yet. When the customer requires review attention and some of them have a substitute as top candidate, "Substitutes N" is shown underneath - look at these rows first; the review workbench has a "Substitutes" filter, see [Review workbench · Substitutes and review attention](/user-guide/review-workbench#substitutes) |
| Approval | Shows "—" when the customer does not require approval; otherwise "Needs approval", "Pending approval", "Approved", or "Rejected" |
| Actions | Open, Claim / Release, Assign, Triage |

## Claim, release, assign, triage {#actions}

| Action | Who | Rules |
| --- | --- | --- |
| Claim | Material Engineers; Users (within their own customer scope) | Takes the BOM for yourself. A BOM claimed by someone else cannot be claimed; the message tells you to ask someone with the assign permission to reassign it |
| Release | The assignee; Material Engineers can release anybody's claim | Puts the BOM back to "Unclaimed". Releasing for somebody else asks for confirmation first — their work suddenly returns to the queue |
| Assign | Material Engineers | Only to **active** accounts that hold the "BOM: manual review" permission and can access this customer; otherwise they could not open it anyway. A BOM can be reassigned; every assignment is audited |
| Triage | Material Engineers | Change the priority, due date and project. Enter the due date in your own time zone; clear it to go back to no deadline |

:::tip Also available on the BOM detail page
The info bar of the BOM detail page shows the assignee, due date and priority, and the toolbar has the same Claim / Release / Assign / Triage buttons plus a link back to the queue, so you do not have to return to the queue page between BOMs.
:::

"Open" on a row goes to the [review workbench](/user-guide/review-workbench), where the decisions for that BOM are made (rows on the left, candidates on the right, keyboard driven, with batch actions and undo); the link on the BOM name still goes to the BOM detail page.

## Bringing the review plan along at upload {#upload}

The <AppLink to="/bom-import">BOM conversion</AppLink> page has three optional fields: review priority, review due date and project / model. If you fill them in, the BOM joins the queue with these settings once conversion finishes, which saves a triage step. Anyone who can upload a BOM can fill them in; the triage permission is not needed.

When a customer has a **review time limit** (the "Review time limit (hours)" field on the customer form in the admin panel), a BOM uploaded without a due date gets one automatically when matching finishes: the moment matching finished plus the limit. Customers without a limit fall back to the system-wide default review SLA, which is off by default (no due date); see [Administration](/user-guide/admin#system-settings). Re-parsing a BOM carries its review plan over to the new BOM.

## Due and overdue BOMs get noticed {#reminders}

The queue watches the due times by itself; nobody has to sit on the page. Assignment, release, due soon and overdue all show up as notifications under the bell in the page header (assignment and overdue also send email), and each one links straight to the BOM. When they are sent and to whom is described under [Notifications and reminders](/user-guide/notifications). Two points bear directly on working the queue:

- **A BOM without an assignee has its due reminders sent to the people who run the queue** (active accounts holding both the manual review and the assign permission points). To bring a reminder to one particular person, assign the BOM first.
- **Changing the due time in triage starts the reminders over**: earlier "due soon" or "overdue" reminders no longer count, and the new due time is judged afresh.

## Other places {#elsewhere}

- **Workbench overview**: a "BOMs to review" card (red when something is overdue), two more columns "Assignee" and "Due" on the review worklist, and a "Review queue" link next to the worklist title.
- **Audit log**: one entry each for claim, assign, release and triage (module "Review"), so who handed which BOM to whom and when can be traced.

## FAQ {#faq}

| Symptom | Cause and fix |
| --- | --- |
| A BOM is not in the queue | Matching has not finished (or the conversion failed); it is outside your customer scope; it is already completed — switch to "Completed" |
| No "Claim" or "Assign" button | Buttons follow permission points: a Read-only Auditor only gets "Open"; a User only gets "Claim", not Assign or Triage |
| "Assign" cannot be clicked | No account can be assigned for this customer (none holds the manual review permission, or none can access the customer) |
| Where does the due date come from | Computed from the customer's review time limit (or the system-wide default review SLA when the customer has none), or set by triage. Change it under "Triage" |
| Nobody was reminded when the due time came | A BOM without a due time is never reminded about (triage one, set a review time limit on the customer, or set the default review SLA in the system settings); the check runs hourly, so a reminder lags by an hour at most; email is only sent when SMTP is configured, see [Notifications and reminders](/user-guide/notifications) |
| A completed BOM is back in the open list | Someone re-ran matching, or rows needed handling again — as long as there are open rows, it stays in the queue |
| The assignee or priority cannot be edited in the admin panel | These fields are only changed through claim, assign and triage in the queue; editing them directly in the admin form is refused with a pointer to the queue |

The endpoints are described under [Manual review APIs](/api/review#queue).
