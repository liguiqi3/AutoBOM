---
title: Workbench Overview
description: The metric cards, review worklist, recent jobs and recent BOMs on the home page
sidebar_position: 3
---

import { AppLink } from '@site/src/components/AppLink';

<AppLink to="/dashboard">Workbench Overview</AppLink> is the first screen you see after signing in. It answers three questions: how much was done today, what has not been handled yet, and whether the job you just started has finished.

## Metric cards {#metrics}

| Metric | Meaning |
| --- | --- |
| Imports today | The number of BOM conversion jobs created today |
| Rows to review | The number of rows waiting for manual review across all BOMs in the current scope |
| BOMs to review | The number of open BOMs in the [review queue](/user-guide/review-queue); turns red when something is overdue. Click to open the review queue |
| 7-day success rate | Among the matching runs completed in the last 7 days, the share of all rows that have a candidate |
| Failed jobs | The number of import jobs whose status is "Failed". The number turns red when it is not 0 |
| Latest rule version | The code of the most recently published rule version |

The metric cards are clickable and take you straight to the corresponding page. At phone width they sit two per row.

## BOM compare {#compare}

Below the metric cards is the "BOM compare" panel (shown with the **BOM: view** permission point; the "BOM compare" button at its top right leads to the compare page): two entries, "Compare two versions" and "Compare two uploaded files", and below them up to three pairs of **ready-to-compare versions**: two adjacent versions of the same project (the pair imported most recently comes first). Click "Show side by side" to open the [version compare](/user-guide/bom-detail#version-compare). "BOM compare" in the Workbench group of the sidebar and the "BOM compare" quick button lead to the same compare page. When no project has two versions yet, the panel says what makes a pair appear. Each entry under "Recent BOMs" also has a "Conversion diff" link that opens the [conversion diff](/user-guide/bom-detail#conversion-diff) of that BOM.

## Review worklist {#worklist}

Lists the BOMs that still have rows to review, ordered from the most rows to review to the fewest. The list only shows the first few; to work through the whole queue by assignee and due date go to the [review queue](/user-guide/review-queue) (there is a link next to the title):

| Column | Meaning |
| --- | --- |
| BOM file | Click to open the BOM detail |
| Customer | The customer the file belongs to |
| Match rate | The share of rows with a candidate in the most recently **completed** matching run. While a re-run is in progress, the previous result is still shown |
| Needs review | The number of rows waiting for manual handling |
| No candidate | The number of rows to review that have no candidate and need a material to be bound manually |
| Done | Rows confirmed, rejected or ignored / total rows |
| Assignee | Who claimed or was assigned the BOM in the review queue; "Unclaimed" when nobody has it |
| Due | The review due date, red when overdue; "No deadline" when there is none |
| Actions | "Review" opens the detail page already filtered to "Needs review" |

## Recent import jobs and recent BOMs {#recent}

The two cards list the recent import jobs and the recent BOM files with their statuses. Regular users see only the jobs they triggered and the BOMs within their own customer scope.

## Statistics scope {#scope}

**All numbers are filtered by the customer scope of the current account**. Regular users cannot see any file name or count for customers outside their scope. Administrators, Material Engineers and auditors see all the data.

:::tip Use the overview as your daily entry point
At the start of the workday, first check whether "Failed jobs" is 0, then start working from the first row of the "Review worklist". The one at the top is the BOM with the largest backlog.
:::
