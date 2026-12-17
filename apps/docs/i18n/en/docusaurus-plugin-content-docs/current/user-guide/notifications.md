---
title: Notifications and reminders
description: "The bell in the page header and the notifications page: what triggers a notification, who receives it, when email is sent as well, and how to mark notifications read"
sidebar_position: 5.6
---

import { AppLink } from '@site/src/components/AppLink';

Once review work is handed out, the two things that hurt most are "it was assigned to me and I never knew" and "the deadline passed and nobody noticed". Notifications bring both to the surface: the bell in the page header shows the unread count, and every reminder links straight to the [BOM detail](/user-guide/bom-detail) it is about.

## The bell and the notifications page {#bell}

- The **bell** sits in the header of every page, to the left of your account name. When something is unread a number appears at its top-right corner (`99+` beyond 99).
- The unread count refreshes every **60 seconds**. A browser tab in the background does not poll; switching back refreshes at once, so the number lags by a minute at most.
- Clicking the bell opens the 10 most recent reminders; unread ones are in bold. **Opening one counts as reading it** - it is marked as read and the BOM it points to opens.
- "Mark all as read" clears every unread item at once.
- "View all notifications" opens the <AppLink to="/notifications">notifications page</AppLink>: all notifications, newest first, with "All" and "Unread" tabs that show their counts. Unread rows have "Mark as read" and "Open", and "Mark all as read" sits next to the title when anything is unread.

Notifications are **personal**: you only see your own, and nobody else can see yours or change their read state.

## What triggers a notification, and who gets it {#kinds}

| Notification | Sent when | Sent to | Email too |
| --- | --- | --- | --- |
| Review assigned to you | Someone else assigns a BOM to you. Assigning to yourself or claiming does not count | The assignee | Yes |
| Review released | Someone with the "Review: assign" permission releases a BOM you had claimed back to the queue. Releasing your own claim does not count | The previous assignee | No |
| Review due soon | Within 24 hours before the due time, **once only** | The assignee; when there is no assignee (or the assignee's account is disabled) the people who run the queue | No |
| Review overdue | The first check after the due time; then **once a day** until the BOM's review is completed or someone changes the due time | Same as above | Yes |
| New row comment | Someone else writes a comment (an internal note or a question) under a row of a BOM. Your own comments do not count | The assignee of the BOM | No |
| You were mentioned in a comment | Someone ticks you under "Mention" while writing a comment | The mentioned accounts | Yes |
| BOM waiting for your approval | Review is complete and approval is requested for a BOM whose customer requires second-person approval | Accounts with "Review: four-eyes approval" in customer scope who are neither the requester nor a reviewer on this BOM | Yes |
| Approval granted | A second person approved your approval request | The requester and the BOM's assignee | No |
| Approval rejected | A second person rejected your approval request (with a reason) | The requester and the BOM's assignee | Yes |
| Material change request awaiting approval | Someone submitted a material change request (create, update, deprecate a material, or merge a duplicate); see [Material data governance](/user-guide/material-governance#requests) | Active accounts with "Materials: edit", except the requester (at most 500) | Yes |
| Material change request approved | Someone else approved a material change request you submitted | The requester | No |
| Material change request rejected | Someone else rejected a material change request you submitted (with a reason) | The requester | Yes |
| BOM conversion completed | BOM upload parsing and automatic matching finished | The uploader (also pushed to IM) | No |
| BOM conversion failed | BOM import or matching failed (with error summary) | The uploader (also pushed to IM) | No |
| BOM export ready | Asynchronous export finished generating the result file | The user who triggered the export | No |
| New BOM awaiting review | A newly imported BOM finished matching with open rows | Customer-scoped reviewers who can claim or triage | No |
| Automatic sync succeeded | The automatic sync after a conversion delivered the result to every target (see [External system sync](/user-guide/integrations#auto-sync)) | The person who switched "Auto-sync after conversion" on (also pushed to IM) | No |
| Automatic sync had a failure | At least one connection failed in that automatic sync (with the failure reason); once a retry succeeds no failure notification follows | Same as above (also pushed to IM) | No |
| API key quota almost used up | An API key you own with a daily conversion quota has reached the alert threshold for today (80% by default). Each threshold is announced **once** per day for a given quota; after the quota is changed the same threshold is announced again | The account the key is bound to | Yes |
| API key quota used up | The same key has reached 100% of today's quota (the default threshold). When several thresholds are crossed at once only this one is sent | The account the key is bound to | Yes |

The notifications center supports filtering by **five categories** (Jobs / Review / Approval / Reminders / Open API) and displays the live status of Email, SMS, and IM webhook (`wecom` / `dingtalk` / `feishu` / `mock`) channels at the top; administrators can click "Send IM test" to verify webhook delivery. Failed import notifications open the import job detail page; comment and BOM approval notifications open the [review workbench](/user-guide/review-workbench); material change request notifications open that request on the [material data governance](/user-guide/material-governance#requests) page; API quota alerts open [My API usage](/user-guide/account#api-usage); all others open the BOM detail page.

"The people who run the queue" means active accounts that hold both the manual review and the assign permission points - usually the Material Engineers. System Administrators are not included.

## How reminders decide {#rules}

- A background job checks **on the hour**; it also runs once 20 seconds after the worker starts, so a BOM that became overdue during downtime does not wait for the next full hour.
- It only looks at BOMs whose matching has finished, whose review is not complete, that have a due time and that still have open rows. A BOM without a due time is never reminded about - to get reminders, triage a due time in the [review queue](/user-guide/review-queue) or set a review time limit on the customer.
- **Changing the due time starts the reminders over**: earlier "due soon" or "overdue" reminders no longer count and the new due time is judged afresh.
- When the due time is set less than 24 hours ahead (say two hours away), the next check already sends "due soon" without waiting; if the due time has already passed at that check, it goes straight to "overdue".
- Email is sent only for the kinds whose "Email too" column reads "Yes" in the table above: assigned, overdue, mentioned in a comment, BOM approval requested and rejected, material change requests awaiting approval and rejected, and the API quota alerts. Without an SMTP server the email is skipped silently and the in-app notification still arrives; a failed email is only logged and never fails the action that triggered it.

:::note Which language email is written in
Email is written in your account's [notification language](/user-guide/account#notification-language), or in the system default (Chinese) when none is chosen. It is a separate setting from the interface language in the page header: switching the interface to English does not turn the email into English. When one notification goes to several people, each email is written in that person's language. Messages pushed to group bots (WeCom / DingTalk / Feishu) go to one group and cannot be split per person: one push per language among the people notified, each in its own language. Links in email point to the application's public address (`PAYLOAD_SERVER_URL`).
:::

## Read state and retention {#retention}

Notifications that have been read for more than 90 days are cleaned up automatically. Notifications are reminders, not the record of what happened - for who assigned which BOM to whom and when, the [audit log](/user-guide/admin#audit) is authoritative.

## FAQ {#faq}

| Symptom | Cause and fix |
| --- | --- |
| The number on the bell did not change right away | It lags by a minute at most; switching browser tabs refreshes it immediately |
| No notifications at all | Nobody has assigned you anything and no BOM with a due time has come due |
| No email arrived | SMTP is not configured; "released" and "due soon" never send email; if the link does not open, check `PAYLOAD_SERVER_URL` |
| The email arrived in Chinese | No "Notification language" is chosen on the account, so the system default (Chinese) is used; pick a language on the [account security](/user-guide/account#notification-language) page and click "Save" |
| The group received several pushes for one event | The people notified chose different notification languages; one push goes out per language, and each person reads their own |
| No "due soon" reminder | The BOM has no due time; or the due time had already passed between being set and the next check, so it went straight to "overdue" |
| "Overdue" arrived twice for the same BOM | Someone changed the due time in between; the reminders start over |
| Stop getting reminders about a BOM | Complete its review, or clear the due time under "Triage" |
| The assignee says they saw nothing | Ask them to click the bell; notifications go to the assignee only, and nobody else can see them on their behalf |

The endpoints are described under [Notification APIs](/api/notifications).
