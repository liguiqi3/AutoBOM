---
title: Material data governance
description: How to use the five tabs of the material governance page (quality and missing fields, duplicates, category templates and manufacturers, change requests, reuse rate), how duplicate materials are merged and what a merge keeps, how material change requests are submitted and decided, and how to read the reuse rate per customer
sidebar_position: 6.5
---

import { AppLink } from '@site/src/components/AppLink';

The longer a material library is used, the more problems pile up: materials without a package or parameters, the same part number entered twice, categories and manufacturers spelled inconsistently. The <AppLink to="/materials/governance">Material data governance</AppLink> page keeps these four problems in one place, together with how often materials are reused. Seeing the page needs the "Materials: view" permission point; merging materials and deciding change requests needs "Materials: edit".

The page follows the interface language: its headings, tabs and buttons switch with it, and the English names on this page are the ones shown in the English interface.

The four numbers at the top are the sampled average completeness, the suspected duplicate clusters, the number of categories and manufacturers, and the change requests awaiting a decision. Below are five tabs (the URL carries the current one in `?tab=`, so the link can be sent to a colleague as it is).

## Quality and missing fields {#quality}

- **Most frequently missing fields**: every field of the parameter template of the material's category is checked, and the ones missing most often are listed (the package, one of the parameters, and so on). This is where you learn which column to fill in first.
- **Materials to complete**: the lowest-scoring materials, in ascending order of completeness: material code, standard name, category, manufacturer and part number, score, and which fields are missing. Click the material code to open the [material detail](/user-guide/materials#detail) and fill in the parameters; a full score reads "Complete".

Completeness is computed from the parameter template of the category; a material with no category node uses the template of the category with the same name.

## Duplicates {#duplicates}

Materials are grouped by their normalised manufacturer part number (spaces and `-` `_` `/` removed, upper case); when one part number maps to several active materials they form a cluster: the first row is the **primary material**, the others are **duplicates**.

The number "Suspected duplicate clusters" at the top and the number on the tab are the **total number of clusters in the whole library**; the list only has room for the 30 largest (when some are left out, the card says "Showing the 30 largest"). A library often has thousands of clusters. To reach the one you want, type part of a manufacturer part number into the search box (for example `GRM188`) and press Enter: only clusters whose part number contains that fragment are listed, and the number follows. When nothing matches, the page says so, and "Reset" brings the full list back.

A duplicate row has two actions:

- **Merge into …** (needs "Materials: edit"): merges directly, without an approval. A merge cannot be undone, so the button opens a confirmation dialog first; it names both materials and states that the duplicate is deactivated, not deleted. Read it and click "Confirm merge".
- **Request merge** (needs "Materials: view" only): goes through a change request below (type "Merge duplicate") with the primary material and the duplicate already filled in; add the reason, submit, and somebody else decides.

Before merging, make sure they really are the same part (part numbers of two manufacturers sometimes differ by one letter). Before and after the merge:

| Data | After the merge |
| --- | --- |
| Primary material | Kept; it is the only active one from now on |
| Duplicate | **Not deleted**: set to inactive with lifecycle `eol`, so the candidates and manual reviews of historical BOMs still trace back to it |
| Aliases | The code and the part number of the duplicate become aliases of the primary, and the aliases the duplicate already had are all copied over (deduplicated by type and value) |
| Structured parameters | The parameters of the duplicate fill the gaps of the primary; **values the primary already has are kept**, only empty fields are filled |

Both merges write one audit entry (`merge_materials`); the one through an approval also leaves a decision record.

## Category templates and manufacturers {#taxonomy}

- **Category tree**: code, name, **effective parameter template** (the one defined on that level plus what is inherited along the parent chain) and status of every level. A child category inherits the templates of its parents, so common parameters (package, mounting) go on the upper level and only the parameters specific to the kind go on the leaf level.
- **Manufacturers**: name, tier (preferred / standard / restricted), country or region, aliases. The tier feeds the brand bonus during matching; aliases let "村田" and "Murata" both match whichever way they are written.

Categories and manufacturers are read-only on this page; add and change them in the "Material categories" and "Manufacturers" forms of the "Master data" group in the admin panel (the button "Maintain categories in the admin panel" at the top right of the tab goes there). It needs the "Materials: edit" permission point.

## Change requests {#requests}

Changes to material master data can go through an approval, which suits teams that separate duties finely: any account with "Materials: view" may submit a request, and somebody else with "Materials: edit" decides it.

### Submit {#request-submit}

Three entry points open the same "New material change request" dialog on the governance page:

- **New request** at the top right of the "Change requests" tab;
- **Request a change** and **Request deactivation** in the header of the [material detail](/user-guide/materials#detail) page: the dialog opens with this material and its fields prefilled with the current values;
- **Request merge** on a duplicate row of the "Duplicates" tab: the dialog opens with the primary material and the duplicate.

In the dialog:

1. **Request type**: create a material, update, deprecate, or merge a duplicate.
2. **Target material**: update and deprecate need one; merge needs the primary material and the duplicate. Type part of a code, a name or a manufacturer part number into the search box and pick one from the results (when the dialog was opened from one of the entry points, "Choose again" replaces the material).
3. **The fields to change** (create and update): material code, standard name, category, category node, manufacturer, manufacturer record, manufacturer PN, default package, lifecycle, active material. For an update **only fields that differ from the current value are submitted**; leave the others alone. Clearing a text field, or choosing "No category node" or "No manufacturer record", means the field is to be emptied.
4. **Reason**: required. It is the first thing the approver reads.

After submitting, the dialog closes, the list comes back, and the new request is pinned at the top and highlighted. Other accounts with "Materials: edit" get the notification "Material change request awaiting approval" (in-app and email).

The request is checked when it is submitted. Anything wrong is refused right there, with the reason shown in the dialog and no request left behind:

- the code of a new material is already taken, or an update would change the code into one that is taken;
- an invalid value: a lifecycle other than Active / Trial / EOL / Unknown, or an object where text is expected;
- the category node or the manufacturer record no longer exists;
- an update changes no field; a deactivation targets a material that is already inactive; a merge targets a duplicate that is already inactive;
- the primary material and the duplicate of a merge are the same record.

### Decide {#request-decide}

The "Change requests" tab filters by All / Pending / Approved / Rejected, with 20 rows per page. Each row states five things: type and status, target (a merge request also shows the duplicate), the **proposed change**, the reason, and who submitted it and when. The proposed change depends on the type:

| Type | "Proposed change" column |
| --- | --- |
| Update material | Pending: field by field, "current → proposed"; approved: field by field, "before → after" |
| Create material | The proposed values only; the target column carries the "New" badge |
| Deprecate material | Pending: two fixed lines, Active material Yes → No, Lifecycle → EOL; approved: "before → after", for example Active material Yes → No, Lifecycle Active → EOL |
| Merge duplicate | One sentence: when approved, the duplicate is deactivated (not deleted) and its aliases and the parameters the primary lacks move to the primary |

- "Current" is the value of the material at the moment the page is opened, and it **is shown for pending requests only**. Approved update and deactivation requests show "before → after": the values from before the change are stored on the request at the moment of approval, before the material is touched — when somebody changed the field in the meantime, the value at approval counts, and the row does not change when the material is changed again later. Rejected requests (the material was not touched) and requests approved before this version show the proposed values only.
- Somebody with "Materials: edit" clicks **Approve** or **Reject** on a pending row. A rejection needs a reason typed into the dialog, which the requester will see. The requester does not get these buttons on their own request; the row says "You submitted this request; someone else has to decide on it." Accounts with "Materials: view" only see the list without buttons and can still submit requests.
- The moment it is approved the change is executed by type: the material is created, the target is changed, the material is set inactive and marked end of life, or the merge above runs. The request becomes "Approved" or "Rejected" with who decided and when. The requester gets a notification (a rejection carries the reason and is also emailed), and the link in it goes straight to that request.
- When something changed since the request was submitted, approving is refused and the request stays pending, so it can still be rejected: the code of the new material was taken in the meantime, the category node or the manufacturer record was deleted, or the target material was deleted. The reason appears next to the buttons.

There are only three rules: **you cannot decide your own request** (the system administrator excepted); **a decided request cannot be changed** — to change again, submit a new one; the approval and the data change are written in the same transaction, so there is no "approved but not changed". When two people decide almost at the same time, the second one waits for the first to commit and then gets the same "already decided" refusal — a request is decided once.

Calling it from a script is described in [Materials and material governance APIs](/api/materials#change-requests).

## Reuse rate {#reuse}

The "Reuse rate" tab answers "which materials keep reappearing, and whose BOMs lean on reused parts": the twenty most reused materials (reuse count and project count), the number of materials used only once, and the reuse rate per customer — of all rows with a confirmed material in this customer's BOMs, how many use a material that "was already used in another project before the first import", as a percentage with one decimal place. The reuse count itself is also on the [Material Search](/user-guide/materials#reuse) page: the "Reuse count" column of the list, the "Reuse" block of the material detail and the reuse rate in the metric bar of a BOM detail — four views of the same data.

The data is derived by the worker every minute from the current review decisions: a freshly confirmed row takes up to a minute to show up, and after a confirmation is undone (the row reopened) it likewise stops counting after up to a minute. An account restricted to a customer scope only sees the usage and the customer rows of its own customers.

## FAQ {#faq}

- **Merged with the wrong primary material — now what?** A merge cannot be undone. Reactivating the material that was set inactive and restoring its status brings the data back, but the aliases and parameters are not moved back automatically and have to be handled by hand — look at the primary row carefully before merging.
- **Why does a cluster contain parts that should not be merged?** Detection only groups by the normalised part number and cannot know whether two numbers denote the same part. In that case make the manufacturer part number of one of them accurate (or add an alias) and the cluster dissolves on its own.
- **A request was submitted but nobody can decide it?** The decider needs the "Materials: edit" permission point and must not be the submitter; ask the system administrator or another material engineer.
- **The "before" of an approved request is not what I saw when I submitted it?** "Before" is the value of the material at the moment of approval. When somebody changed the field directly, outside of a request (or another request was approved first), what is stored is the newer value, the one in place right before this approval. When the material had already been changed into the proposed value, the row reads "0805 → 0805", which faithfully says that nothing changed at approval. Requests approved before this version did not store the values from before the change and show the proposed value only; for their earlier values, look the material up in the audit log.
- **What is in the audit record of a decision?** The entry written on approval stores before and after as a pair: which material and which fields were changed, and each field's value before and after. For an update request it is the target material; a create request has no earlier field values and records the values after the material was created; a merge request is about the duplicate that was merged away (it is deactivated) and records how many aliases and parameters were copied over. The audit of a rejection only has the status change of the request itself.
- **"Current" in the proposed change differs from the material page?** "Current" is the value at the moment the list is opened, after the request was submitted. When somebody changed the field in the meantime (another request was approved first), this is the newer value; approving still writes the proposed values of this request.
- **The category template changed — when does the completeness score follow?** The score is computed from the current template when it is read, so there is nothing to re-import; the next time the governance page opens the scores are new.
- **The numbers on the reuse rate tab are 0 or look stale?** Usage data is derived by the worker every minute from the review decisions, so a freshly confirmed row can take up to a minute; an administrator can trigger a round of the sync manually. The single-use count and the per-customer rates only count rows with a confirmed material, and a row whose confirmation was undone (reopened) likewise stops counting after up to a minute.
