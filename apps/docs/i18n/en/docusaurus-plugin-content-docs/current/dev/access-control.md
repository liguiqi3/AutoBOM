---
title: Permissions, access control and auditing
description: "Permission points, roles and data scope, the single entry point for permission checks and its guards, the access functions of collections, why the Local API must turn off overrideAccess explicitly, and how audit entries are written and sanitized"
sidebar_position: 6
---

The permission model of AutoBOM has three layers, "permission points + roles + data scope", and auditing is an append-only record of every key operation. This page is for people who change permissions or add data. **Permissions are the easiest place for security defects to creep in**, so please read the section "Turn off overrideAccess explicitly" all the way to the end.

## Permission points {#permissions}

The complete set of permission points (44) is defined in one file: `permissionCatalog` in `src/lib/access/permissions.ts`, named `domain.action`, with the types as the documentation. What an account may do depends only on whether it holds the matching permission point, no longer on "which role it is".

| Domain | Permission points |
| --- | --- |
| Admin panel | `admin.access` open the admin panel |
| Accounts and roles | `users.read`, `users.manage`, `roles.read`, `roles.manage` |
| Rules | `rules.read`, `rules.write`, `rules.publish` (copy, merge, publish and archive rule versions), `rules.personal` (personal rules) |
| Imports and exports | `jobs.read`, `jobs.retry`, `jobs.rollback` (undo the data an import produced), `jobs.import` (data import in the admin panel), `exports.read` |
| BOM conversion | `bom.import`, `bom.read`, `bom.review`, `bom.reparse`, `bom.export`, `bom.lifecycle` (deliver, reopen a delivery, archive, freeze), `runs.rerun` |
| Review queue | `review.claim` (claim, release your own claim), `review.assign` (assign, release on behalf of others), `review.triage` (set priority, due date, project) |
| Row comments | `review.note` (see and write internal notes under a row; questions to the customer only need `bom.review`). The collection is written only through the review module's services |
| Four-eyes approval | `review.approve` (approve or reject a BOM finished by someone else; neither the requester nor anyone who reviewed a row of the BOM can approve it). Status is written only through the review module's services |
| Master data | `customers.read`, `customers.write`, `materials.read`, `materials.write`, `libraries.own` (create your own material libraries, import materials into them, maintain the libraries and their materials; pick them when matching) |
| Cost and quotations | `prices.read`, `prices.manage` (price lists, price items, exchange rates and quotation terms), `quotes.read` (quotations, items, costs and margins, export and download), `quotes.create` (create, reprice, quote in batches), `quotes.issue` (issue, and later accept / reject / cancel), `fees.read` (processing fee library versions, base fees, checks and code mappings), `fees.manage` (copy drafts, replace draft content, uniform uplift, publish, register codes and set mappings) |
| Files, audit and data | `files.read`, `audit.read`, `data.maintain` (update or delete BOMs, matching runs, import profiles, stored files and staging records; set or remove the sub-BOM reference of a BOM row) |
| Enterprise sign-in | `sso.manage` (configure enterprise sign-in providers in the admin panel: endpoints, claim mapping, secrets and the enabled switch; among the built-in roles only the system administrator has it) |

### Adding a permission point {#add-permission}

1. Add a row to `permissionCatalog`: a name and a one-line description in Chinese and English (`entry()`), and add the Japanese, French, German and Korean names and descriptions in `lib/payload/labelTranslations.ts` (the role form displays them in the admin language, and `labelTranslations.test.ts` catches missing rows).
2. Decide which built-in roles hold it by default: edit `modules/identity/services/builtInRoles.ts`. The lists are written out on purpose, so that each new permission point is decided per role instead of "everything minus a few".
3. Use it in the `access` of a collection, in a route guard or in a page guard (see [the single entry point for permission checks](#policy) below).
4. Add cases: a collection-level permission point goes into the table in `tests/int/permissions.int.spec.ts`; one that is guarded only inside a business module's service (such as `review.claim`, `rules.publish`) goes into the same table with the operation written as a call to that service; one that exists only on routes goes into `tests/e2e/permissions.e2e.spec.ts`, with one allowed and one refused real request.
5. Built-in roles on an existing database do not pick up the new permission point by themselves: write a migration that adds it to the roles in question, or let an administrator tick it in the admin panel.

## Roles {#roles}

Roles are data, kept in the `roles` collection: a name in each language, a code, permission points, a data scope, whether it is built-in and whether it is active. The four built-in roles are preset data written by a migration. Afterwards administrators can adjust them or add roles in the admin panel. **Adding a role needs no code change.**

| Built-in role | Code | Holds | Does not hold | Data scope |
| --- | --- | --- | --- | --- |
| System Administrator | `admin` | Everything. This role always holds every permission and cannot be weakened or deactivated | — | All data |
| Material Engineer | `engineer` | Everything except the five on the right | Everything about accounts and roles except viewing (`users.read`, `users.manage`, `roles.manage`), enterprise sign-in (`sso.manage`), rule version transitions (`rules.publish`) | All data |
| User | `user` | Upload and convert, view, review, re-parse, export, re-run matching, view customers and materials, personal rules, view import jobs, claiming in the review queue, uploading and viewing solder boards, own material libraries (`libraries.own`) | Everything else, including `admin.access`, assigning and triage | Data within the assigned customers |
| Read-only Auditor | `auditor` | Open the admin panel; view roles, rules, import jobs, stored files, the audit log, BOMs, customers, materials, prices, quotations and processing fees (`prices.read`, `quotes.read`, `fees.read`) | Every write permission point | All data |

An account is linked to one role (the `role` relation field of `users`). When an account is read, the read hook of the collection fills in three fields that are not stored (`modules/identity/services/roleResolution.ts`). Permission checks look only at them:

| Field | Meaning |
| --- | --- |
| `roleCode` | The code of the role; empty when the role is inactive or missing |
| `permissions` | The permission points on the role; an empty array when the role is inactive |
| `dataScope` | The data scope of the role; "own" when the role is inactive |

Every read uses the current value of the role, so changing the permission points of a role, changing the role of an account or deactivating a role takes effect on the next request. No restart and no cache clearing.

### Guards on roles and accounts {#guards}

The rules live in collection hooks (`modules/identity/services/roleGuards.ts`) and are shared by the admin form and the API. Calls without a signed-in user (imports, seeds, migrations) are not restricted.

| Rule | On refusal |
| --- | --- |
| The code and the "built-in" flag of a role cannot change after creation | 422 |
| Built-in roles cannot be deleted; a role still used by accounts cannot be deleted | 422 |
| The System Administrator role cannot be weakened or deactivated: when other permission points, scope or status are submitted, the old values are written back | No error, the values stay |
| A non-system administrator who adjusts a role cannot grant permissions or a data scope beyond their own | 422 |
| Only a system administrator may assign the System Administrator role, and only a system administrator may change or delete the account of a system administrator | 403 |
| Nobody may assign a role whose permissions or data scope exceed their own (otherwise they could escalate through that account) | 422 |
| No account may change its own role or deactivate itself | 422 |
| An account without `users.manage` editing its own profile submits a different role, account status or customer scope | 403 |

Together these rules close one path: a role that can "only manage accounts" could, if unrestricted, reset the password of a system administrator, or assign a more powerful role and then change its password, which amounts to escalating itself.

**An application route that writes accounts has to pass the acting user and must not write as the system.** The rules all live in hooks, and a `payload.create({ …, overrideAccess: true })` without `user` looks like a system call to them, so the whole set of guards is skipped. `POST /api/admin/users` had exactly this problem: the route only checked whether the caller held `users.manage` and then created the account as the system, so an account holding nothing but "Users: manage" could mint a system administrator for itself (found and fixed in the self-review before this iteration was committed; the regression case is in `tests/e2e/permissions.e2e.spec.ts`). The right form is `payload.create({ …, user: auth.user, overrideAccess: false })`: access control and hooks run as usual, and the audit trail is written once by the hook.

**Where the last row comes from:** role, account status and customer scope are protected by field-level write access, and when the permission is missing Payload does not raise an error — it quietly puts the old value back and the request still succeeds. An account editing its own profile with these fields included was told "saved" although nothing had changed. So the users collection notes the submitted values when the operation starts (`noteProtectedFields`) and compares them with the current values before validation (`explainProtectedFields`): when something really would change, the request is refused with the reason. Submitting the unchanged values does not count as a change, because the admin form sends every field on save. Note that the `data` a collection `beforeValidate` hook receives has already been through the field-level pass and cannot tell "the same value was submitted" from "a change was dropped" — which is why the raw submission has to be captured in `beforeOperation`.

## Data scope {#data-scope}

The access policy = the permission point + a scope constraint. The scope sits on the role, the list of customers sits on the account (`accessibleCustomers`).

| Data scope of the role | Collections with a customer field (customers, import profiles, BOMs, matching runs, …) | Collections with an owner but no customer field (import jobs) | Collections with neither |
| --- | --- | --- | --- |
| `all` all data | No restriction | No restriction | No restriction |
| `customers` within the assigned customers | Only data under the customers in `accessibleCustomers`; nothing at all when no customer is assigned | Only jobs the account triggered itself | Nothing |
| `own` records created or triggered by the account itself | Only records whose owner is the account | Only jobs the account triggered itself | Nothing |

"Nothing" shows up as access control returning `false`, and the request gets a 403 through both the Local API and Payload REST; pages turn it into a 404 where that is wanted. Import jobs narrow by person under the "customers" scope: two regular users of the same customer do not see each other's jobs. List services (the quotation list and its totals, for example) return an empty result outright for an account scoped to assigned customers that has none, so the page does not fail with a 403.

### Materials and material libraries {#material-libraries}

Materials, parameters and aliases gained an ownership dimension: the material library (`material-libraries`, since v2.32.0). The system library is maintained by the platform; a private library belongs to the account that created it. The three collections share one access rule (`services/libraryAccess.ts`):

| Account | Read | Write (create, update, delete) |
| --- | --- | --- |
| Data scope "All", with "Materials: view" or "Material libraries: manage own" | All libraries | With "Materials: maintain": all libraries |
| Data scope other than "All", with "Materials: view" | The system library | — |
| Data scope other than "All", with "Material libraries: manage own" | Their own private libraries | Their own private libraries |
| None of the above | Not visible | Not writable |

With both permission points, reading covers the system library plus the account's own private libraries, and writing covers whichever of them "Materials: maintain" allows. A few details:

- The `material-libraries` collection itself: reading follows the same rule; creating needs "Material libraries: manage own", and the kind and the owner are set by the change hook, never by the request (submitting `system` still creates the account's private library); renaming and deleting are for the owner, or for a role with "Materials: maintain" and data scope "All"; the owner and the kind cannot be changed (submitting a different value is a 403); deletion only goes through the service `deleteLibrary`, which first checks whether materials in the library are referenced.
- Materials do not move between libraries: updating with a different `library` is a 400. The library of a parameter or an alias follows its material (filled in from the material before validation).
- Writes without a signed-in account (seed scripts, imports, `overrideAccess` in tests) skip the "may this account write into this library" check: access control runs before the change hooks, so reaching the hook without an account can only mean a write that bypasses access control.
- Import jobs have one more readable case: an account with only "Material libraries: manage own" also sees the material imports whose target is one of its own private libraries, besides the BOM imports it triggered.
- The SQL behind "sort by reuse count" on the material search page does not pass through collection access control, so it carries the same library scope itself (`listMaterialIdsByReuse` in `services/usage.ts`); the completeness report and duplicate detection of material data governance only look at the system library.
- Entry points where the caller names a material do not rely on collection access control: services usually fetch the material with access overridden, so each one checks the library itself — manual binding in the review workbench (`canUseMaterial`; a lookup by code also adds the libraries the account can use), the usage-record route and material favorites (`findReadableMaterial` fetches under access control, and the favorites list only shows materials that are still readable), the truth table and price data (system library only). Material change requests only target the system library: on submit and on approval the target material and the duplicate to merge must be in the system library, and "is this code taken" only looks there.

### Quotations are a read-only collection {#quotations}

`quotations` carries cost and margin: reading it needs `quotes.read` and is narrowed by the customer scope; **create, update and delete are all `() => false`** — closed to both the admin form and Payload REST. Status and items change only through the services of the `quotation` module (create, reprice, issue, decide; each checks the permission point and the customer scope first and then writes one semantic audit entry). `quotation-runs` (batch runs) is read-only in the same way and needs `quotes.create`. `quotation-revisions` (pricing records, one snapshot per calculation) is read-only too: reading it needs `quotes.read` and is narrowed by the customer scope, create, update and delete are all `() => false`, and records are only appended by creating and repricing through the Local API. Export files of a quotation go through the file download endpoint: allowed with `quotes.read` when the quotation's customer is in scope (looked up through `exportFile`, the latest, and `exportHistory`, every export).

### The two processing fee collections are read-only too {#processing-fees}

`processing-fee-lists` (versions of the processing fee library) carries cost data; reading it needs `fees.read`, and **create, update and delete are all `() => false`** — versions are written only by the services of the `processingFee` module (copy draft, replace draft content, uniform uplift, publish; each checks `fees.manage` and writes one semantic audit entry; publishing is append-only: a change is copied into a new draft and published, a published version is never modified in place). `processing-fee-code-maps` (fee code mappings) is read-only as well and needs `fees.read`; writes go only through the service's register and map operations (idempotent, an overwrite writes an audit entry with `previousRuleId`). The plain user role has no `fees.read` by default — cost data does not leak; the workbench page `/processing-fees` and its Server Actions each check these two permission points, so the page-level check cannot be bypassed at the action layer.

### Collections that belong to one account {#personal}

One kind of collection ignores the role's data scope and only looks at the owner. `notifications` (in-app notifications) is the inbox of each account, and its access control is written as "the account itself":

- **Read**: `({ req: { user } }) => user ? { recipient: { equals: user.id } } : false`. Once signed in, an account only ever queries its own rows; reading somebody else's notification by ID falls under the same read constraint and gets a 404.
- **Create, update, delete**: all `() => false`, completely closed to Payload REST and the admin panel. Rows are written only through the services of the notify module (as the system); marking as read goes through the app route `POST /api/notifications/read`, and the update condition in the service carries the recipient, so the ID of somebody else's notification changes nothing either.

Personal regex rules (`user-regex-rules`) are narrowed by owner as well, but the owner may create and change them through REST; in-app notifications are append-only. That is the difference.

## The single entry point for permission checks {#policy}

The access control of collections, custom routes, pages and admin components all call `src/lib/access/policy.ts` and no longer each carry their own role check. The file holds pure functions only, so both server and client components can use it.

| Function | Used in | Meaning |
| --- | --- | --- |
| `can(user, …points)` | anywhere | Holds if any of the points is held. Without a user, with a missing or inactive role, always `false` |
| `allow(…points)` | `access` of a collection | Allow or refuse as a whole |
| `scoped(point, { customer, owner })` | `access` of a collection (read) | Check the point first, then narrow by data scope into a query constraint |
| `scopeConstraint(user, { customer, owner })` | when writing access control by hand | Only the scope narrowing; returns `true`, `false` or a query constraint |
| `canAccessCustomer(user, customerId)` | routes that judge one customer at a time | Whether the account may read or write data under that customer |
| `seesEverything(user)` | the few places that need "scope is all" | Whether the data scope is `all` |
| `accessibleCustomerIds(user)` | places that need the list of customers | The `accessibleCustomers` of the account (an array of IDs) |
| `deniedMessage(point)` | when a route answers 403 because a permission point is missing | | `当前账号没有「…」权限。` names the missing point with the same wording as the role form; `i18n/apiMessages` localizes it into all six languages for the request |

```ts
// Collection: read checks the point first and narrows by scope; writes are allowed or refused as a whole
access: {
  read: scoped('bom.read', { customer: 'customer' }),
  create: allow('bom.import'),
  update: allow('data.maintain'),
}

// Route: permission first, then load the record, then the scope
if (!can(auth.user, 'bom.export')) return jsonError(deniedMessage('bom.export'), 403)
const bomFile = await payload.findByID({ collection: 'bom-files', id, overrideAccess: true }).catch(() => null)
if (!bomFile) return jsonError('BOM 不存在。', 404)
if (!canAccessCustomer(auth.user, relationId(bomFile.customer))) return jsonError('当前账号无权导出该客户的 BOM。', 403)

// Pages and server components: entries follow permission points; reading data in a page has to turn overrideAccess off explicitly (see below)
const user = await requireAuthenticatedUser()
const canWrite = can(user, 'rules.write')
```

**Permission first, then load the record.** The other way round, the difference between "404 not found" and "403" tells people without the permission whether a record exists.

**Word refusals by permission point, not by role.** Roles are data: an administrator can create an "auditor who may publish rules" at any time, so "only system administrators may …" is a sentence waiting to become false. Routes use `deniedMessage('point')`; reasons raised in hooks come from the dictionary (`adm.*.reason.*`) and likewise name the point.

**Bulk operations by query have no single ID for access control**: access control then returns `true` and lets the hooks judge row by row (`updateDraftOnly` of rule versions works this way).

## The admin panel gate {#admin-gate}

`admin.access` decides who may enter the admin panel. A regular user does not hold it: every page of the Payload admin panel shows "No access to the admin panel", and the header and the sidebar show no entry to the admin panel. Regular users keep using their own features through the workbench, and each API is guarded by the access control of its collection. The gate itself is only a barrier in the interface; the real boundary stays in the access control of collections and routes.

Implementation: `app/(payload)/admin/[[...segments]]/layout.tsx` is a layout added on top (do not edit the `page.tsx` Payload generates in the same folder). Since v0.14.0 the hand-written admin pages of the workbench are gone: the admin panel is the only place these pages exist, and this is the only gate. The old addresses redirect permanently in `next.config.ts` to the matching pages of the admin panel; the mapping lives in one place, `src/lib/adminRoutes.ts`.

**Visitors without a session** asking for `/admin/…` are sent by `src/proxy.ts` to the workbench sign-in page (`/login?next=<original address>`) and return to the page they asked for after signing in. This is the only way in: the sign-in and logout pages that come with Payload go through it as well. `next` accepts local paths only (`src/lib/auth/nextPath.ts`): forms a browser would treat as another site, such as `//host` or `/\host`, are rejected, otherwise the sign-in page would work as a redirect to external sites. `src/proxy.ts` only checks whether the session cookie is present and does not verify the token; an expired token is handled by Payload as usual. Creating the first account, forgot-password and reset-password pages need no session and are not intercepted.

## Permission matrix {#matrix}

The complete operation × role matrix is in the user guide under [Roles and permissions](/user-guide/admin#roles). Whenever you add an API or a page, use it to decide whether a permission point or scope check is needed, and add the new entry to the matrix.

## Turn off overrideAccess explicitly {#override-access}

:::danger This is the most important rule
The **Local API** of Payload (calling `payload.find`, `payload.findByID`, `payload.create` and the like in server code) defaults to `overrideAccess: true` and **does not enforce** the access control of the collection at all. Only the Payload REST API enforces it by default.
:::

Before v0.12.0, the server-side queries of four pages (BOM details, import job details, matching details and the matching runs list) passed `user` but not `overrideAccess: false`. Their comments said "when it is not passed, access takes care of it", which was not actually true, and a regular user with a restricted scope could open the data of any customer by URL. The permission matrix review in v0.8.0 only tested the custom APIs and REST and did not cover pages, so this was never found.

**The rule**: in pages and in `lib`, for every collection that is restricted by customer scope or by person, Local API queries must pass `overrideAccess: false` explicitly together with the `user`.

```ts
// Wrong: access control is not enforced, and any user can read everything
const job = await payload.findByID({ collection: 'import-jobs', id, user })

// Right: authorize through access control first. An unauthorized read throws, and the page turns it into a 404
const job = await payload.findByID({ collection: 'import-jobs', id, user, depth: 0, overrideAccess: false })
```

### Check the return value when deleting by query {#delete-where}

`payload.delete` with a `where` deletes row by row. When one row is stopped by a `beforeDelete` hook (for example the user still owns business records and must not be deleted), **nothing is thrown**: the error for that row is collected in `errors` of the return value and the rest proceeds. Only deleting by `id` throws. Cleanup code that only has a `try / catch` believes the row is gone:

```ts
// Wrong: nothing is thrown when a row is refused, so nothing is noticed
await payload.delete({ collection: 'users', where: { email: { equals: 'dev@autobom.local' } }, overrideAccess: true })

// Right: check the return value
const deleted = await payload.delete({ collection: 'users', where: { email: { equals: 'dev@autobom.local' } }, overrideAccess: true })
if (deleted.errors.length > 0) throw new Error(deleted.errors.map((item) => item.message).join('; '))
```

This is how the shared end-to-end test account stayed in the database (on top of the missing `overrideAccess`); see `tests/helpers/seedUser.ts`.

### The "authorize, then load" pattern {#authorize-then-load}

Some pages need to read the record again with its relations expanded after authorization, for display. If `overrideAccess: false` were added to that whole query, related collections the regular user may not read (such as rule versions or users) would not expand, and the interface would degenerate into a string of IDs. So do it in two steps:

```ts
// 1. Authorize: read the ID only, without expanding relations
await payload.findByID({ collection: 'bom-files', id, user, depth: 0, overrideAccess: false })
// 2. Display: authorization has passed, so the follow-up queries for its related records keep the default overrideAccess
const bomFile = await payload.findByID({ collection: 'bom-files', id, depth: 2 })
const runs = await payload.find({ collection: 'matching-runs', where: { bomFile: { equals: id } }, depth: 2 })
```

This keeps the boundary intact while fields such as the rule version and the reviewer still display properly.

### How to verify {#verification}

- **Open the pages by URL with an account of each role** and check that the page shows no data from outside that account's scope. Testing the REST APIs alone does not count as verification. That is exactly what v0.8.0 missed.
- At least one allowed and one refused case for every permission point: `tests/int/permissions.int.spec.ts` has an account that holds only that one point perform guarded operations, then an account that holds only an unrelated point perform **the same operations one by one**; `tests/e2e/permissions.e2e.spec.ts` lets the four built-in roles open the admin pages by address, covers the permission points that exist only on routes with real requests, and shows that a role added in the admin panel takes effect without a code change.
- **When one permission point guards several checks, write one operation per check and refuse them one at a time.** "List all accounts" and "read someone else's account by ID" are two separate checks: with only the first one covered, the second could be changed to allow everybody and the suite stayed green (one break slipped through reverse validation on 2026-11-27).
- **Reverse-validate every new guard**: break the checks one at a time, confirm that the matching case fails and fails on the expected assertion, then put the source back as a whole and run again. **Do it on a throwaway copy of the development database**: once a guard is broken, the operations the cases expect to be refused really succeed, and running that against the development database weakens the built-in roles. Write the cleanup of such cases for the fact that these operations may have succeeded: remove only what the case created, by ID, and restore the built-in roles to their preset definition.
- In integration tests, call the loading function of the page directly and assert that it throws for records out of scope (see `tests/int/scopedRead.int.spec.ts`).
- In end-to-end tests, open an out-of-scope page with a low-privilege account and assert that it returns 404 (see `tests/e2e/scoped-user.e2e.spec.ts`).

### When writability depends on the document's state {#state-locked}

Some documents must stop being editable once they reach a certain state: published and archived rule versions, and the rules inside them. It takes three layers, and none of them can be left out:

1. **Access control answers "can this be changed right now".** The collection's `access.update` decides from the document's current state (`modules/rules/services/versions/access.ts`): true for a draft, false for everything else. The admin panel renders the whole form read-only on that basis and shows no save button, and a plain update through Payload REST answers `403`. Do not use field-level write permission for this: this version of Payload does not render it as read-only, so the fields look editable and are only rejected on save.
2. **Changing the state itself goes through a dedicated API** (`POST /api/rule-versions/{id}/transition`). It requires the `rules.publish` permission point and writes with system rights, outside access control (`overrideAccess: true`), so it has to check the acting user itself. The publish and archive buttons in the admin panel call this API.
3. **The rules live in collection hooks** (one-way transitions, the same permission point, publication gate) and do not depend on who is calling: bulk updates, imports and scripts, which bypass access control, are stopped all the same.

Pre-publish simulations and their gate use the same permission point, `rules.publish`: starting a simulation and viewing or deleting simulation records and row diffs all require it — the diffs contain rows and materials of the sample BOMs, and the fixed sample list spans customers. In a database with the gate switched on, a draft can be published by passing `overrideReason` to the same transition API (5 to 500 characters): the reason reaches the collection hook through `req.context.rulePublishGateOverride`, and the hook writes it onto the version and into the audit log. The length is checked once by the API's input validation and once more in the hook, so a path that skips the API and calls the Local API directly is stopped as well. Overriding needs no second person's approval, which is why the gate is a reminder and not an approval step.

Deciding the state needs a database read. Several documents in the same request ask the same question again and again, so the answer is shared on `req.context` instead of being queried once per document.

**A rejection has to carry a status code.** A rejection meant for people uses `APIError(message, 422)` (or 403): a plain `Error` becomes a 500 through Payload's REST API and the reason is replaced by "Something went wrong". The admin form, inline editing and the former hand-written pages all rely on this to show the reason. In the routes the application writes itself (`app/api`) the counterpart is `PublicError`, returned with its status by `handleRouteError`; see the "Failed requests" row in [Development conventions and testing](/dev/conventions#coding).

Integration cases are in `tests/int/ruleLifecycle.int.spec.ts` and `tests/int/regexOperatorRules.int.spec.ts`.

**Another situation: fields that may only be changed along one path.** The review queue fields (assignee, priority, due date, completion time and project on `bom-files`) carry no state check, but claim, assign and triage each need their own permission point, data scope and audit, so they are done only in the services of the review module (`modules/review/services/queue.ts`, written inside a transaction that locks the BOM). To keep the admin form and Payload REST from bypassing them, the change hook of `bom-files` refuses a real change to these fields on update and says where to change them; values the form submits unchanged, and empty values, are simply dropped, and setting them when a BOM is created is allowed (`guardReviewQueueFields` in `modules/bom/collections/BomFiles.ts`). Cases are in `tests/int/reviewQueue.int.spec.ts`.

## How the 404 works {#not-found}

Detail pages have no loading skeleton (the skeleton is attached only to list routes), so `notFound()` can return a real HTTP 404. If you add a `loading.tsx` to a detail page, the page becomes stream-rendered and the status code of the 404 turns into 200.

## Auditing {#audit}

### Two ways to write an entry {#audit-paths}

| Way | Where | Suited for |
| --- | --- | --- |
| Collection hook | `modules/platform/services/audit/hooks.ts`: `auditAfterChange`, `auditAfterDelete` | Creating, changing and deleting data: records the actor and the before and after snapshots automatically |
| Explicit call | `modules/platform/services/audit/record.ts`: `recordAudit(payload, { actor, module, action, targetType, targetId, afterData, meta })` | User actions that do not pass through collection hooks: upload, re-run, retry, review, export, download, login |

Keep action names semantic wherever possible, so that auditors can filter by action:

| Scenario | Practice |
| --- | --- |
| Status transitions of a rule version | Record `publish` and `archive`, not a generic `update` |
| Manual review | Record `review_confirm_candidate`, `review_manual_bind` and the like |
| Account management | When an account holding `users.manage` creates an account or changes or deletes someone else's, record `admin_create_user`, `admin_update_user` or `admin_delete_user` in the "users" module. Editing one's own profile still records a plain `update`. One operation, one record: application routes no longer keep a record of their own, the collection hook is the single writer |
| System replay | Manual conclusions carried over on a re-run are **not** audited again (`context: { skipAudit: true }`) |

What happens when the audit write fails depends on whether the request runs inside a transaction. Without a transaction the audit entry is a stand-alone statement: a failure only logs a warning and does not affect the business write that has already completed. Inside a transaction the audit write and the business write share one transaction and succeed or fail together: a failed statement has already made the transaction impossible to commit, so the hook throws the real cause instead of letting things run on into a more confusing commit error.

### The audit write has to join the current transaction {#audit-transaction}

When a collection hook writes an audit entry it has to pass `req` along (`payload.create({ …, req })`), so that the audit write joins the transaction of the current request. Without `req` the audit entry is written on a different connection, and the "actor" foreign key of the audit row has to check the user row: if the change is to the actor's own account, the update transaction still holds a lock on that row and the two connections wait on each other forever. This hung for real when an administrator edited their own profile in the admin panel; the regression case is `tests/int/selfEdit.int.spec.ts`.

### Sanitizing snapshots {#sanitize}

`audit-logs` is open to auditors, so snapshots pass through `modules/platform/services/audit/sanitize.ts` before they are written. It recursively removes passwords, salts, sessions, reset and verification tokens and similar fields, including expanded user relations inside snapshots of other collections. When you add a field that holds sensitive information, remember to add it to the sanitize list.

The role in an account snapshot is recorded as the **role code**, not as the ID of the role record, and the permission fields filled in from the role stay out of the snapshot. The document from before the change has not passed through the read hook, so the users collection hands the audit hooks a resolver (`accountSnapshot`, see `modules/identity/services/roleResolution.ts`) that looks the code up by ID before sanitizing. When another collection also has a field that "stores an ID but has to be translated for people", pass a resolver the same way instead of writing business rules into the platform layer.

### Read-only {#immutable}

`update` and `delete` on the `audit-logs` collection are forbidden entirely by access control. Only accounts holding the `audit.read` permission point can read it.

### The trap in the login hook {#login-hooks}

When the `afterLogin` hook of the users collection runs, the login transaction is still open: Payload has done a full-row update of the user row to write the session and holds an exclusive lock on it. Updating that user **synchronously** at this point, or inserting an audit row that carries a foreign key to that user, makes the two wait on each other and the login hangs. That is why "last login time" and the login audit entry are written back asynchronously and do not block the login. The same restriction applies to any hook that fires inside a transaction.

The login hook is the special case: it has no `req` to pass along (a login operation has no "current request user"), so writing back asynchronously is the only option. The hooks of the other collections do have `req`, and the right approach for them is to put the audit write into the same transaction (see "The audit write has to join the current transaction" above) rather than copying the asynchronous pattern of the login hook.

## Related pages {#next}

- [System architecture](/dev/architecture)
- [Payload REST and query syntax](/api/payload-rest)
- Testing: [Development conventions and testing](/dev/conventions)
