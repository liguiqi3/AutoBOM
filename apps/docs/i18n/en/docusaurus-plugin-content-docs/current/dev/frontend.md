---
title: Frontend architecture
description: "App Router route groups and page inventory, how pages fetch data and handle interaction, components and styles, i18n, Payload admin customization, build notes, and frontend testing"
sidebar_position: 1.3
---

import { AppLink } from '@site/src/components/AppLink';

The frontend is Next.js 16 with the App Router (React 19, strict-mode TypeScript) and no UI component framework; styling is one hand-written CSS codebase. All pages run in a single web process that shares its code with the Worker process (modules and repository layout in [System architecture](/dev/architecture), API and module details in [Backend architecture](/dev/backend)). This page answers three questions: which pages exist, how a page is written, and what to watch out for when changing the frontend.

## Overall shape {#overview}

Server Components carry the page; client components add interaction. Of the 208 tsx files in the app, 87 start with `use client`. Page files (55 `page.tsx`) are almost all server components, with interaction extracted into client components next to them (`BomImportForm.tsx`, `ReviewWorkbench.tsx` and so on).

Division of labour between pages and APIs: **pages never write to the database themselves**. Data reaches a page through three paths, each with a real example:

1. **Server components fetch through a business module's public entry.** Modules wrap queries in functions that enforce access control; pages only render. Example: the review workbench `app/(workbench)/review/[bomId]/page.tsx` calls `loadReviewWorkbench` from `modules/review`; the material detail page calls `loadMaterialDetail` from `modules/materials`; the BOM detail page calls `loadBomDetail` from `modules/bom`.
2. **Server components query Payload directly with the Local API** (`getPayloadClient()` plus `payload.find`). Used when one page aggregates several collections. Example: the BOM upload page `app/(workbench)/bom-import/page.tsx` fetches customers, recent jobs, the four profile kinds and projects in a single `Promise.all`; workbench dashboard statistics live in `src/lib/dashboard/stats.ts`, which aggregates over direct SQL (the same query also feeds the admin overview in `components/admin/Overview.tsx`). Local API calls pass the current user and explicitly set `overrideAccess: false` so the collections' access control applies (why, and the rule, in [Access control and audit](/dev/access-control)).
3. **Client components `fetch` the app's own `/api/...` routes.** Writes and reads that need interactive feedback take this path. Example: the upload form `BomImportForm.tsx` POSTs to `/api/bom/import/preview` (parse preview before upload) and `/api/bom/import` (submit); the review workbench POSTs row decisions to `/api/bom-rows/{rowId}/review`.

Writes never happen in pages: route handlers under `app/api` accept the request and call the module services (48 of the 198 route files are `/api/v1` open-API routes, 147 are public routes used by the pages, and 3 are Payload's own endpoints). The Payload admin's own CRUD goes through Payload's REST, not through app routes.

Error-handling convention: queries are wrapped in `.catch(() => empty value)` — statistics that fail to load show 0 instead of breaking the page; detail pages call `notFound()` when the record cannot be loaded (a real HTTP 404, see [Route groups and layouts](#route-groups)).

Rendering: 52 of the 57 pages declare `export const dynamic = 'force-dynamic'`; the four auth pages and the Payload-generated admin page do not declare it but also read cookies and request parameters, so in practice everything renders dynamically. Language and session state are cookie-driven; there is no statically generated content.

```mermaid
flowchart LR
  subgraph browser[Browser]
    SC[HTML rendered by server components]
    CC[Client components]
  end
  subgraph web[Web process]
    RSC[Pages and layouts RSC]
    API[app api route handlers]
    MOD[modules domain services]
    ADM[Payload admin and REST]
  end
  DB[(PostgreSQL)]
  SC --> RSC
  CC -->|fetch| API
  RSC --> MOD
  API --> MOD
  MOD --> DB
  ADM --> DB
```

## Route groups and layouts {#route-groups}

There is no root `layout.tsx` under `src/app`; each of the four route groups carries its own root layout (Next.js multiple root layouts) and renders its own `html` and `body`:

| Route group | Pages | Purpose | What the layout does |
| --- | --- | --- | --- |
| `(site)` | 7 | Marketing site: home, product, feature detail, solutions, deploy and support, release plan, online demo | `generateMetadata` per language; theme script and i18n context |
| `(auth)` | 4 | Sign-in, registration, the terms page, forgot password | No auth guard; floating language and theme switches (available before sign-in) |
| `(workbench)` | 45 | The workbench after sign-in | `requireAuthenticatedUser()` guard; unread notification count and system settings (site name, maintenance notice); wraps content in `WorkShell` (sidebar + header + content) |
| `(payload)` | 1 | Payload admin `/admin` | Payload-generated layout (do not hand-edit); an extra `layout.tsx` gate shows a no-permission page to signed-in users without the `admin.access` permission |

All four layouts share three jobs: `<html lang>` follows the interface language; `ThemeScript` reads the stored `autobom-theme` (light / follow the system / dark; the rules are under [Theme](#theme)) before the first paint and resolves it to light or dark on the `<html>` element (no flash); `I18nProvider` injects the locale into the client context. The workbench layout additionally passes the signed-in user (display fields and permissions only) to the sidebar and header.

Auxiliary files:

- `loading.tsx` exists 9 times (dashboard, BOM upload, review queue, review workbench, material search, matching runs, my rules, notifications, help), each rendering the `PageSkeleton` skeleton. The detail pages for BOMs, materials, matching runs and import jobs deliberately have no skeleton: `notFound()` must be able to return a real 404 instead of being covered by a skeleton.
- `not-found.tsx` exists 3 times (site, workbench, admin), rendering `NotFoundPanel`.
- `src/proxy.ts` is the single entry to `/admin`: without a session cookie, any admin page redirects to the workbench sign-in page with the original address (`next`) and returns there after login. The workbench sign-in page is the only sign-in page; Payload's built-in login and logout pages are redirected through it too.

## Workbench navigation and page inventory {#navigation}

The sidebar navigation is defined in `src/components/SidebarNav.tsx`: a `navGroups` array declares four groups and the **permission requirements** of every entry. The pages it links to (<AppLink to="/review">review queue</AppLink>, <AppLink to="/bom-import">BOM upload</AppLink> and friends) are the workbench pages in the inventory below. The groups map to the dictionary keys `nav.group.workbench`, `nav.group.rules`, `nav.group.pricing` and `nav.group.admin`. Each entry is either `'any'` (visible to every signed-in user) or a list of permission points (**all** of which must be held) — the same `lib/access` source backs navigation, collection access control and route guards (the 44 permission points in [Access control and audit](/dev/access-control)). Entries in the rules and administration groups that point into the Payload admin take their addresses from `ADMIN_ROUTES` in `lib/adminRoutes.ts`; none are hand-written. The same file exports `Breadcrumb` (the header trail "site name / current page"), which maps paths back to dictionary keys.

The 57 `page.tsx` files, grouped by function:

| Area | Pages | Purpose |
| --- | --- | --- |
| Overview and conversion main line | `dashboard` | Key metrics, the pending-review worklist, recent jobs and BOMs |
| | `bom-import` | Upload with parse preview and recent conversion jobs |
| | `review` | Review queue: BOMs awaiting review by assignee and due date |
| | `review/[bomId]` | Review workbench: row-by-row decisions on one BOM, fully keyboard driven |
| | `bom/[id]` | BOM detail: rows, candidates, lifecycle, approval, export and the sub-BOMs bar under the title |
| | `bom/compare` | Revision compare: side-by-side, row-by-row and by-material views of two versions with one-click carry-over of old decisions; changed words marked inside a cell, with Previous/Next and the keyboard to step through; switch to "Upload two files" at the top to validate and compare two files; the row-by-row decisions and bulk carry-over are written to a compare record, with a status bar above the table (in progress / finalized, progress, "Finalize") |
| | `bom/compare/sessions` | Compare record list: filter by kind and status, 20 per page; "Open" goes back to the matching compare page |
| | `bom/[id]/diff` | Conversion diff: the original rows next to the converted materials, a keep-or-substitute decision per row; the current row gets a candidate panel at the bottom of the window, with number keys confirming the nth candidate |
| | `bom/merge` | Merge several BOMs of one customer into a new one |
| | `matching-runs` and `[id]` | Matching run list and the candidate detail of one run |
| | `import-jobs/[id]` | Job detail: ordinary users can follow the jobs they triggered (the job list itself lives in the admin) |
| | `solder` and `[id]` | Solder view: upload pick-and-place files, a BOM table or a board outline (or a page exported by ibom) to build a board; the board workbench is an interactive soldering view with progress kept per person |
| Master data and governance | `materials` and `[id]` | Material search list and material detail (parameters, aliases, source job) |
| | `materials/governance` | Material data governance: completeness checks, change requests and approvals |
| | `libraries` | My material libraries: the libraries the account can use (system library first, plus its own private ones), creating, renaming, deleting and downloading the sample material workbook; needs `libraries.own` |
| | `projects` and `[id]` | Projects and customer preferences: project line and per-customer defaults for the four profile kinds |
| | `my-rules` | Personal regex rules maintained per user, optionally scoped to customers |
| Quotations and reports | `quotations` and `[id]` | Quotation list and detail; the list page hosts the batch quotation panel |
| | `processing-fees` | Processing fee library: draft / active / archived versions, wholesale editing, uniform uplift, publishing, and the manual mapping of fee codes |
| | `reports` | Operational metrics, match quality and restock suggestions, reviewer performance, delivery ledger, scheduled reports |
| | `account/api-usage` | API usage of your own keys: daily quota and per-day usage |
| Four profile kinds (list / new / edit each) | `import-profiles` ×3 | How a customer's spreadsheet is read into rows |
| | `matching-profiles` ×3 | Candidate strategy, scores and filters |
| | `conversion-profiles` ×3 | One-click bundle of import profile + matching profile + export template |
| | `export-templates` ×3 | Columns and sheets of the delivered workbook |
| Account and help | `account/security` | Two-factor authentication, recovery codes, signing out sessions |
| | `account/profile`, `account/my-boms`, `account/favorites` | User profile (avatar and profile fields), my BOMs (two tabs: uploaded by me and reviewed by me), material favorites |
| | `notifications` | In-app notification centre with per-category filters and channel status |
| | `help` | In-app help: six-language user guide plus the docs-site entry |
| Marketing site | 7 pages in `(site)` | Home, product and feature detail, solutions, deploy and support, release plan, online demo (content registered in `src/lib/content/`) |
| Auth | 4 pages in `(auth)` | Sign-in (password / code / SSO), registration, the terms page, forgot password |
| Admin | 1 page in `(payload)/admin` | The Payload admin catch-all route; customization in [Admin customization](/dev/admin) |

Per-page operating instructions live in the user guide (for example [review queue](/user-guide/review-queue), [review workbench](/user-guide/review-workbench), [BOM detail](/user-guide/bom-detail)); this page only covers architecture.

## Typical page patterns {#patterns}

### List pages: filters, pagination, tables {#lists}

A list page is a server component: filter inputs sit in a GET `<form>` (submitting turns them into query parameters), the page reads conditions from `searchParams`, parses page and page size with `parsePagination` from `lib/utils/pagination.ts`, and builds a `Where` for the Payload query. The pager is `ListPager` (keeps current filters, changes only the page); the page-window and link-building helpers live in the same utility file. Representative file: the material search `app/(workbench)/materials/(list)/page.tsx`.

Table styling conventions: the `.table-wrap` container scrolls horizontally, the header sticks to the top, cells use `white-space: nowrap` with ellipsis on overflow (long text goes into `title`), numeric columns use `mono-num`. Tables of the workbench and of the custom admin pages (112 in all: 87 in the workbench, 25 in the admin panel) write the outer element as `ResizableTable` (`src/components/ResizableTable.tsx`): the markup inside the table stays as it was, the right edge of a header cell can be dragged to change that column's width, and a double-click on the edge restores the default widths of that table; the widths dragged are kept in the browser under the key the page passes in; the class names, inline style, test id and `aria-busy` the outer element used to carry are passed in through the `className`, `style`, `testId` and `busy` props; the pure functions for the arithmetic and the storage live in `src/components/columnWidths.ts`. The styles of the drag itself (the hit area on the right edge of a header cell, the vertical line, lifting the cells' maximum width while a table is locked, and the positioning of header cells) live in the component's own style sheet `src/components/ResizableTable.module.css`. It is the only component-level style sheet in the repository: the workbench and the admin panel load different global style sheets, so the styles travel with the component and the wrapper works in both. Do not start another one for another component; global styles still go into the style sheet of their area. The outer element is responsible for horizontal scrolling itself (`.table-wrap` in the workbench, `.ab__table-wrap` and the like in the admin panel), and the admin pages pass their outer class names to the wrapper unchanged through `className`. One wrapper and one `storageKey` per table (unique across the application; lowercase letters and digits, words joined by `-`, groups joined by `.`). Columns a style sheet collapses on narrow screens (`display: none`) are left out of the count: the visible ones resize as usual, and the widths are kept per visible column count (when some are collapsed the storage key carries `#` and the visible count); when the window crosses the breakpoint that collapses columns, the table first returns to automatic layout and is then restored with the widths remembered for that set of columns. On restoring, a table that fills its outer element on its own in automatic layout (as the workbench tables do) gets the shortfall against a wider outer element added to its last column; a table that is narrower than its outer element to begin with (a few admin tables take the width of their content) is restored with the remembered widths as they are and is not stretched. When a drag starts the table becomes a fixed layout and carries the `is-col-locked` class (in that state the style sheet lifts the cells' maximum width, so the column widths are the ones written on the header cells); a double-click returns to automatic layout and puts back the widths a page wrote in the inline style of its header cells. A column that is naturally narrower than the drag floor (48 pixels), such as a check box or a row number, cannot be dragged narrower, does not jump to 48 when dragged wider, and is remembered at its actual width. Tables whose first header row has a visible spanning cell are not resizable; a finger keeps scrolling, only the mouse and the pen resize. A new table swaps its outer element for this wrapper: the guard `src/components/resizableTables.test.ts` looks up every `<table>` in the workbench and in `components/admin`, and any table left out must be registered in its `EXEMPT` list with a reason and a count (five are registered at this point: three whose columns change with the data, the per-cluster tables of the “Duplicates” tab, and “System diagnostics” on the ops console, which has no header row). The wrapper sets `data-resizable-ready` on its container once it has taken over; the end-to-end tests wait for it before dragging.

Status columns use `StatusBadge`: the dictionary key is `status.<value>` and the tone comes from `lib/statusTone.ts`, shared with the admin status cell (`components/admin/StatusCell.tsx`).


The side-by-side diff table `DiffSplitTable` (`src/components/DiffSplitTable.tsx`) is shared by the three comparisons (revision compare, conversion diff, two uploaded files): it renders one `<table>` with a single header row — a row-number gutter plus the columns on each side, the left edge of the right gutter being the divider; the optional checkbox column is pinned to the left edge and the actions column to the right; cells carry `data-col` (the column key) and rows `data-kind` (the diff kind), and the caller decides the tint of each cell (`diff-tone-*`). The caller wraps it in `ResizableTable`, so the column widths can be dragged as usual. Its styles live in the workbench's global stylesheet like the pages' own (the last section of `styles.css`).

Changed words, the current row and the keyboard (checklist section 189) live in the same file and in the core package: the word-level marking is computed by the core package's `diffCellText` (`packages/core/src/bom/textDiff.ts`: a longest common subsequence over tokens, where a run of letters and digits is one token and each CJK character is one; nothing is marked when the words in common are under four tenths of the shorter value), and the page swaps both sides of the cell for a `<mark>`-based rendering with `diffCellNodes`; `useDiffNav` remembers the current row by its key (after a decision the server sends fresh rows, so rows move or disappear, and a key still lands on the same row) and `DiffNav` draws Previous/Next with the position; `useDiffKeys` is the shared global shortcut hook of the three compare pages, and the callback it invokes always comes from the latest commit. Space and Enter are left to the browser when the focus is on a button, checkbox or link, and the other keys still work while the focus is on a checkbox — both rules live in `lib/utils/keyboard.ts`, which the review workbench uses as well.

### Forms and validation {#forms}

The four profile editors (import profiles, matching profiles, conversion profiles, export templates) share one skeleton: the server page loads initial data, the editor is a client component next to it (`ConversionProfileEditor.tsx` and friends). The client performs minimal "can this be submitted" checks (required fields, shape); **business validation lives on the server**: submission goes through `fetch` to an app route (or Payload REST), the server checks against module service rules and collection hooks, and puts the reason in the response's `message`; the editor shows the failure above the form (`saveError` state) or next to the field. Example: `app/(workbench)/conversion-profiles/ConversionProfileEditor.tsx` shows the API's reason at the top of the panel when saving fails.

The upload form (`bom-import/BomImportForm.tsx`) adds a preview step: after picking file and import profile it POSTs `/api/bom/import/preview` and lets the user confirm the header mapping before submitting. How API errors are localized per request language is covered in [i18n](/dev/i18n) and the error-contract section of [Backend architecture](/dev/backend).


Form layout: fields sit in `.form-grid` (the upload page and other forms) or `.et-basic-grid` (the header section of the four editors) in columns with an upper bound (240–320 pixels each, aligned to the left, dropping to one column on narrow screens); fields on the same row align to the top, and a select is at most 360 pixels wide instead of stretching with the panel; an element that takes the whole row (a textarea, a note, a preview result, a row of buttons) sets `gridColumn: '1 / -1'`. Forms inside narrow panels (sign-in, sign-up) are not affected and still fill the panel.

Single-line inputs and textareas that span the whole row do not stretch either (480 pixels at most), and the select that picks a BOM in the editors is capped at 480 as well. Checklist section 189 measured every workbench page with a form: the fields of BOM merge (they used to stretch to 1,150 pixels), the Purpose, File name template and Preferred manufacturers fields of the four editors and the search box of My regex rules were all narrowed; `tests/e2e/formWidths.e2e.spec.ts` guards ten pages at 1440 and 1024 pixels and fails when a visible input, select or textarea is wider than 480 pixels. The admin is Payload's own forms and is out of scope.

Form validation inside the Payload admin lives in collection hooks, shared by the admin form and the APIs; rejections visible to users must use error classes with a status code — see the conventions list in [Admin customization](/dev/admin).

### Confirmations {#confirmations}

Destructive or expensive operations ask first, in two shapes:

- The workbench uses the native `window.confirm` with dictionary wording. Example: the review workbench's confirm-all-top action `bulkConfirmAll` (`ReviewWorkbench.tsx`).
- The admin uses `components/admin/ConfirmActionButton.tsx`: it wraps Payload's `Button` and `ConfirmationModal`, opens a dialog that states what will happen, toasts on success and calls `router.refresh()`, and shows the API's reason on failure. Publishing, archiving, copying and merging rule versions all use it.

### Updating after submit {#after-submit}

The frontend **does not do optimistic updates** (`useOptimistic` is not used): local state only moves after the write succeeds; everything else is delegated to the server — `router.refresh()` re-runs the server components of the current route, so on-screen numbers always come from the database and concurrent changes (permissions revoked, data edited by someone else) show up naturally.

The review workbench pushes this pattern furthest: a single-row decision moves the selection to the next row only after the server confirms (on failure it stays, and the code comment explains why it must not jump first); batch confirmation returns a `batchId` and the panel offers per-batch undo; row comments are returned by the API as the created record and merged into the local list, avoiding a full refresh. Representative file: `app/(workbench)/review/[bomId]/ReviewWorkbench.tsx`.

### Where state lives {#state}

- **The address bar is the list state**: filter conditions and the page number exist only as query parameters; the page reads them from `searchParams`, and paging or filtering simply changes the URL (server components re-render with the new parameters). Refreshing, sharing and bookmarking all carry the state.
- **Server components are the single source of truth**: the submit-then-refresh pattern above depends on it — client components do not cache business data, and the app pulls in no global state library at all (no Redux, Zustand or SWR; nothing of the sort in `package.json`).
- **Server components do not pass functions to client components**: React can only pass serializable data from a server component to a client component; a function does not cross the boundary — the whole page fails at runtime (all that is left on screen is "This page couldn't load"), and the type check does not catch it. Text with a count is resolved on the server with `countText`, one finished string per item, and the client only receives strings. The guard `src/lib/clientProps.test.ts` walks the syntax tree of server components rendering client components and reports any prop that is a function, or an object or array containing one; any hit fails. It cannot see a function imported from another module, returned by a call, or passed on through a spread — those rely on the end-to-end tests.
- **Interaction state stays local** (`useState`): the review workbench's selected row, checked set and dialog toggles are component-local and reset on navigation. The few client-side polling loops are component-internal too, writing results into local state: the header notification bell checks the unread count every 60 seconds (`NotificationBell.tsx`), and the quotation page's batch panel polls queue-job progress by job id (`quotations/QuotationBatchPanel.tsx`).
- **The only global context is the language**: `I18nProvider` (`src/i18n/I18nProvider.tsx`) puts the locale read from cookies by the layout into a React context — the only `createContext` in the whole `src` tree.
- `NavProgress` shows a progress bar under the header during route transitions (appears on click, collapses when the navigation commits, with a 10-second fallback); lists show the `PageSkeleton` skeleton while loading and the `empty-state` wording when there is no data.

### Keyboard operation {#keyboard}

The review workbench is fully keyboard driven (keys respond only when focus is outside inputs and no dialog is open):

| Key | Action |
| --- | --- |
| `↑` / `↓` | Move the selected row up / down (scroll follows) |
| `1` to `9` | Confirm the candidate with that number |
| `b` | Open the manual binding panel (search materials, Enter binds) |
| `r` / `p` / `i` | Reject all candidates / mark pending / ignore the row |
| `o` | Reopen a decided row |
| Space | Check / uncheck the current row (for batch actions) |
| `c` | Focus the row-comment input |
| `?` | Open the shortcut help |
| `Esc` | Close the binding panel or dialog |

The implementation is one `keydown` listener on `window` inside `ReviewWorkbench.tsx` (a thousand-line component), registered and cleaned up by a dedicated `useEffect`; dialogs are native `<dialog>` elements that focus their input on open.

## Component layer {#components}

`src/components` holds 90 files in four tiers:

- **Top-level shared components (27)**: shell and navigation (`WorkShell`, `PageTitle`, `Brand` in `AppShell.tsx`, `BrandMark`, `SidebarNav`, `HeaderActions`, `NavProgress`), data display (`ResizableTable`, `DiffSplitTable`, `StatusBadge`, `ListPager`, `BomTimeline`, `BomLifecycleBar`), interaction (`ConfirmActionButton` under `admin/`, `ExportLanguageSelect`, `LanguageSwitcher`, `ThemeToggle`, `DownloadButton`, `ReviewActions`, `ApprovalActions`), feedback and placeholders (`NotificationBell`, `UserMenu`, `ServerStatus`, `PageSkeleton`, `NotFoundPanel`).
- **`admin/` (51)**: customization of the Payload admin — the admin overview, integrations desk, maintenance desk, ops desk (including looking up request errors by tracking ID), import job detail, rule version lifecycle bar, the pre-publish simulation dialog and its row records, the permission checklist field, and more. The rules and pitfalls (regenerate the import map after moving component paths, server-rendered cells must not be client components, button style class names) are collected in [Admin customization](/dev/admin).
- **`site/` (6)**: the marketing site shell and cards (`SiteShell`, `SiteHeader`, `SiteFooter`, `SectionHead`, `SolutionCard`, `SiteCTA`).
- **`auth/` (1) and `regex/` (1)**: the sign-in aside panel, and the regex preview shared by the workbench and the admin test bench.

The shared components touched most often:

| Component | Purpose |
| --- | --- |
| `WorkShell` / `PageTitle` in `AppShell.tsx` | Workbench shell (sidebar + header + content) and the per-page title bar |
| `SidebarNav` / `Breadcrumb` | Sidebar navigation (filtered by permission) and the header trail "site / current page" |
| `HeaderActions` | Right side of the header: language switcher, docs and help links, the CMS entry (only with `admin.access`), the notification bell, the user menu |
| `StatusBadge` (with `lib/statusTone.ts`) | Status badge wording and tone, shared with the admin status cell |
| `ListPager` (with `lib/utils/pagination.ts`) | List pager and pagination parsing (keeps current filters) |
| `ResizableTable` | Resizable-column wrapper for tables of the workbench and of the custom admin pages: leaves the table markup alone; drag a header edge to resize, double-click to restore, widths kept locally per visible column count; the styles of the drag live next to it in `ResizableTable.module.css` |
| `ExportLanguageSelect` | Export language dropdown: first option follows the interface language, the rest pick one explicitly |
| `LanguageSwitcher` / `ThemeToggle` / `ThemeScript` | Language switcher (a custom list; on pick, writes both `autobom-locale` and `payload-lng`), the theme icon toggle (light / follow the system / dark, all state handling in `lib/theme.ts`) and the pre-paint theme script; see [Theme](#theme) |
| `ReviewActions` / `ApprovalActions` | Claim / release / assign / triage buttons for the review queue and the four-eyes approval bar; the server decides what is allowed, the client shows the entries and the API's reasons |
| `DownloadButton` | File download (native `<a download>`, file name on its own truncated line) |
| `NavProgress` / `PageSkeleton` / `NotFoundPanel` | Route-transition progress bar, list loading skeleton, 404 panel |
| `BomTimeline` / `BomLifecycleBar` | The BOM detail event timeline and lifecycle status bar |

**Business modules have no component directories of their own** (0 component files in all 14 modules): page-level client components sit next to their page, reusable ones move up into `src/components`. When a client component needs something from a business module it may only import from that module's `client.ts` (`ReviewActions.tsx` importing types from `@/modules/review/client` is the canonical example) — `index.ts` carries the collection configs, and importing it from the browser would pull Payload into the client bundle (enforced by the architecture guard test, see the dependency rules in [Backend architecture](/dev/backend)).

### Styles {#styles}

- Colors, radii, shadows and fonts are defined only in `src/styles/tokens.css` (the single source of design tokens): a cool-grey base (the `--bg: #f6f7f9` family) plus the brand color (`--brand`, a steel-blue) and semantic colors (success / warning / danger) whose text variants keep at least 4.5:1 contrast on light backgrounds; the dark theme flips the same variables under `[data-theme='dark']`. Only `light` and `dark` ever appear on `data-theme` (the styles and the `color-scheme` of native controls know these two values only); the user's raw choice is written to `data-theme-preference`.
- Native controls follow the theme: `html[data-theme='light' | 'dark']` each declare a `color-scheme`, so in dark mode the browser paints the `<select>` option pop-up and the scrollbars dark; the `<option>` pop-up does not inherit the select's variables in some browsers, and `styles.css` writes the same colors onto it explicitly.


- The brand mark has a single source, `src/app/icon.svg` (a rounded tile with a blue-to-teal gradient, three white lines and a dot): the component `BrandMark.tsx` draws that same picture in the sidebar, the website header, the sign-in page and the Payload admin panel (configurable size; several copies on one page do not clash); the browser tab icon `favicon.ico` and the home-screen icon `apple-icon.png` are rendered from that SVG by `pnpm --dir apps/web brand:icons` using the Chromium from the dev dependencies, and `--check` only compares. After changing the SVG, regenerate and commit all three files together.
- The workbench, auth pages and admin share `src/app/styles.css` (about 3,700 lines) which imports the tokens; the marketing site adds `src/app/site.css`, split by responsibility under `src/styles/site/` (tokens, base, header, footer, home, pages, demo, auth; the entry file only sets the load order); the Payload admin pulls in the same tokens through `app/(payload)/custom.scss` and maps Payload's neutral scale onto the app's base. The site's own tokens (`styles/site/tokens.css`) cover only the site's paper, ink, spacing and shadows; the colors derive from the workbench tokens (`--site-card` takes `--panel`, `--site-line` takes `--line`) and the two radii match the workbench `--radius-lg` / `--radius` (10 / 6 px). The controls in the top-right corner of the site header (language, theme, bell, account) are the same components with the same look as the workbench (in the workbench, language, bell and account sit in the header and the theme button in the sidebar footer).
- The marketing site must not scroll sideways under wider system fonts. Linux has neither Segoe UI nor the Chinese fonts of Windows, so Latin text falls back to fonts such as DejaVu Sans and runs 10–30% wider; long German and French words then push boxes past the edge of the screen — that is how v2.24.0 failed the public repository's cloud check (it had only been measured on the development machine). Now: a word in a heading that does not fit breaks anywhere (`overflow-wrap: anywhere`; a word that fits on the next line still moves there whole), long words in body text break when they do not fit, and text blocks inside grids and flex rows take their minimum width from the container rather than the content (`minmax(0, 1fr)`, `min-width: 0`). The site header has its own mechanism: `components/SiteHeaderFit.tsx` measures how wide the row needs to be at each level and writes the result to `data-fit` on `.site-header` — `full` when everything fits on one line, otherwise the navigation moves into the menu at the top right (`compact`, the same layout as below 980px; before v2.30.1 there was a level in between, `nolabel`, which first dropped the theme button's label — the button is an icon button now, so that level is gone); below 980px it writes `auto`. Before the script runs, and with scripts disabled, the attribute is absent and the stylesheet fallback lets the account controls wrap inside the header's own height. The end-to-end tests in `frontend.e2e.spec.ts` guard this: every page at phone widths in Chinese, every page from phone to laptop widths in French and German, then the same with the text artificially widened by about 20% (`tests/helpers/pageOverflow.ts`, which also asserts that the header does not grow, the account controls stay on one row and nav items never wrap); one more test blocks the application's script files (no script runs on the page), widens the text and measures again, guarding the stylesheet fallback that applies when there is no fit level. New site layouts and new controls in the header have to pass these.
- Tables do not wrap (ellipsis instead), sticky headers, and draggable column widths (`data-table` styles) set the tone for long tables; admin customization uses class names prefixed `ab-`.
- No icon library: `AppIcon.tsx` is a set of inline SVGs shared by navigation, empty states and the marketing site.

### Theme {#theme}

The theme of the front end (site, sign-in page, workbench) has three states: **light / follow the system / dark**, reached through one icon button (since v2.30.1, the same idea as the icon in the documentation site's header; up to v2.30.0 it was a button that opened a three-item menu modeled on v2ex, replaced at the maintainer's request on 2026-12-21). The rules live in the pure utility module `src/lib/theme.ts`; change theme behavior there:

- The storage key is `autobom-theme` (`THEME_STORAGE_KEY`, browser `localStorage`) with the values `light` / `dark` / `auto`. A missing value, unavailable storage (private mode and the like) or an unrecognized value all fall back to `auto` (follow the system); `light` / `dark` / `auto` written by older versions keep working.
- `resolveTheme(preference, systemPrefersDark)` resolves the preference to an actual theme (`auto` follows `prefers-color-scheme: dark`); `applyTheme` writes the resolved theme to `<html data-theme>` (only `light` / `dark`) and the raw preference to `<html data-theme-preference>`. `syncTheme` refreshes the `<html>` attributes from the current storage and system preference.
- `ThemeScript` is rendered once per layout and runs before any bundle: it cannot import other modules, so the inline script duplicates those rules (change both together), so dark-mode users get no white flash on load.
- The entry point `ThemeToggle` is shared by the site header, the sign-in page's top-right corner and the workbench sidebar footer (in the site header it moves into the top-right menu at 640px and below, and on a narrow screen the workbench keeps it in the drawer's footer — the rules are in `styles/site/header.css`): one 32×28 icon button, a sun when light and a moon when dark; one click flips between the two. It carries `aria-pressed="true"` while dark, the raw preference on `data-theme-preference`, and a tooltip that names the current state and what a click switches to. Until the visitor picks by hand it follows the system, shown by a small brand-colored dot in the icon's bottom-right corner (`theme-toggle-auto`), and switches live when the system does; Shift-click (Shift + Enter / Space on the keyboard) returns to following the system. Both the stored preference and the system setting are read through `useSyncExternalStore` with a server snapshot of "follow the system / light" — reading `systemPrefersDark()` directly while rendering makes every page fail hydration for visitors whose system is dark (guarded in `lib/theme.test.ts`). In the workbench the sidebar footer is pinned to the bottom and only the navigation scrolls when it is taller than the window, so the theme icon is visible without scrolling; it sits on the version number's row at the right of the footer, and below the version dot when the sidebar is collapsed; the button carries no text, so its width is the same in all six languages and it is never clipped.
- `setThemePreference` writes the storage, dispatches the `autobom-theme-change` event and keeps the Payload admin cookie in step (`syncPayloadThemeCookie`); `subscribeTheme` listens to that event, to `storage` events and to system light/dark changes (live switching while on `auto`), which also covers cross-tab sync.
- **The Payload admin panel is weakly synced**: its theme is managed by the `ThemeProvider` of `@payloadcms/ui` (the `payload-theme` cookie, which only knows `light` / `dark`; there is no "follow system" value there — deleting the cookie falls back to the system preference). Picking light / dark on the front end writes the same value to `payload-theme`, returning to follow the system deletes it. The admin panel only starts from that cookie the next time it opens; switching the theme inside the admin panel does not touch the front end. Each side manages its own.

The language switcher `LanguageSwitcher` was also moved from a native `<select>` to a custom list (a native control shows its own border when rounded, and its option pop-up does not pick up the theme colors): the trigger button shows the current language name (`lang-switch-trigger`), and clicking it opens a `role="listbox"` menu (`lang-switch-menu` / `lang-switch-option`; the highlight is exposed to screen readers through `aria-activedescendant`, the current option carries a check mark). The key rules are factored into `languageSwitcherKeys.ts` (closed: ↑ / ↓ / Enter / Space open it; open: ↑ / ↓ move, Home / End jump to the ends, Enter / Space pick, Esc closes and returns focus to the button, Tab leaves it closed). On pick it still writes `autobom-locale` and `payload-lng` to the same value and calls `router.refresh()`; the site header passes `SITE_LOCALES` (all six), and each language is shown under its own name (the `label` of `LOCALE_META`). The menu's left edge lines up with the button's left edge (since v2.30.1; it used to line up on the right, and because the menu is wider than the button it stuck out 60–70px to the left and looked off to one side); when the button sits too close to the right edge of the screen for that, the component shifts the whole menu left and leaves an 8px margin; at 560px and below the stylesheet makes it a full-width strip under the sticky header. The end-to-end tests measure this on every page (`tests/helpers/languageSwitcher.ts`).

## Where i18n sits in the frontend {#i18n}

The frontend part: the dictionary lives in `src/i18n/dictionaries.ts` (one file, six language blocks, 4418 namespaced keys); server-side lookup `getT()` and per-request locale `localeOfRequest()` are in `src/i18n/server.ts`, client-side `useT()` / `useLocale()` in `src/i18n/I18nProvider.tsx`. Two cookies decide the language: `autobom-locale` (workbench) and `payload-lng` (Payload admin) — the workbench language switcher writes both to the same value, switching inside the admin writes only the latter, and lookups prefer it, so admin and workbench always share one language. Admin custom components read the language with `components/admin/useAdminLocale.ts`; wrap them in `AppLocaleProvider` to reuse workbench components that depend on `I18nProvider`.

Hard-coded Chinese is guarded against: `src/i18n/wiredText.test.ts` checks a file list (currently 80 files) for Chinese outside comments; `dictionaryKeys.test.ts` checks key completeness, placeholder parity, and that English, French, German and Korean values contain no Han characters; `enumKeys.test.ts` checks keys composed from enum values. The six-language procedure for adding copy, the lookup usage table and the not-yet-wired areas are documented in [i18n](/dev/i18n) and not repeated here.

## How the Payload admin is customized {#admin}

`/admin` is the Payload 3 admin panel (<AppLink to="/admin">open it</AppLink>) with four kinds of customization: six groups and six-language labels (`L()` / `N()` / `entry()` plus the four-language table in `lib/payload/labelTranslations.ts`); five custom views (admin overview `/admin`, benchmark `/admin/benchmark`, ops desk `/admin/ops`, integrations desk `/admin/integrations`, maintenance desk `/admin/maintenance`, registered under `admin.components.views` in `payload.config.ts`); a set of custom field components, list cells and action buttons; and one gate layout (a signed-in user without `admin.access` sees a no-permission page on every admin route, file `app/(payload)/admin/[[...segments]]/layout.tsx`). Payload-generated files in the `(payload)` directory (marked DO NOT MODIFY) must not be hand-edited; after moving a component path or attaching a component to a field run `pnpm generate:importmap`. All details, pitfalls and test cases: [Admin customization](/dev/admin).

## Build and runtime notes {#build}

| Command | What it runs | Notes |
| --- | --- | --- |
| `pnpm dev` | `next dev --webpack` | Development mode (webpack by default, not Turbopack; `dev:fast` adds `--turbopack`) |
| `pnpm build` | `next build` (Node heap cap 8 GB for the build process) | Production build |
| `pnpm start` | `next start` | Production server; used for e2e and release verification |
| `pnpm worker` | `tsx src/worker/index.ts` | The Worker is a separate process; workflows triggered from pages only finish when it runs (see [Queues and Workers](/dev/queues)) |

Three things to know about the frontend build:

- **No `NEXT_PUBLIC_` variables.** Variables with that prefix are inlined at build time, so setting them on the running image later silently does nothing (this bit once, before v0.13.0). Deployment configuration uses server-side, unprefixed names, and `src/lib/env.test.ts` runs a source-scan guard: any `.ts` / `.tsx` under `src` referencing `process.env.NEXT_PUBLIC_` fails the suite.
- **A known development-mode issue**: in local `next dev`, after visiting `/admin` once, newly compiled pages hang for 2–4 minutes (related to the `RegexTestBench` server rendering, observed since the 2026-12-01 dependency upgrade; production builds are unaffected). Not yet fixed; the workaround is to always verify in production mode: CI's end-to-end job runs `pnpm build`, then `pnpm start` plus the Worker (with `PLAYWRIGHT_NO_WEBSERVER=1` so Playwright reuses that server, see `.github/workflows/ci.yml`); locally, start a production server yourself too — Playwright's `webServer` only falls back to `pnpm dev` when no server is already running.
- **`src/instrumentation.ts` attaches HTTP metrics at server start** (subscribes to Node's diagnostics_channel, outside any route code); the runtime check (`NEXT_RUNTIME !== 'edge'`) must stay — Next compiles this file once per runtime (Node and Edge) and removing the check breaks `next dev`. After touching it, test both dev and production mode, as explained in [Observability](/dev/observability).

Other things worth knowing in `next.config.ts`: the `withPayload` wrapper; `@autobom/core` and `@autobom/importers` workspace packages in `transpilePackages`; 308 permanent redirects for legacy admin and site addresses driven by the tables in `lib/adminRoutes.ts` and `lib/site.ts`; the docs site (Docusaurus, `apps/docs`) builds into `public/docs` with rewrites mapping `/docs/<path>` to the matching `.html`; a few security response headers site-wide (see [Security design](/dev/security)). Environment validation lives in `src/lib/env.ts`: missing required variables fail startup, missing optional ones produce readable warnings.

## How the frontend is tested {#testing}

Two layers; how to run them and the layering principles are in [Conventions and testing](/dev/conventions):

- **Unit (Vitest)**: pure functions and source-scan guards live in `src/**/*.test.ts`; `pnpm --dir apps/web verify:fixtures` runs `vitest.fast.config.mts` (jsdom, no database or Redis needed) — dictionary integrity, the `wiredText` list and environment-variable naming guards are all in this layer.
- **End-to-end (Playwright)**: 70 spec files under `tests/e2e/`, Chromium, serialized to one worker (specs share one seed account). The app runs in production mode (CI uses `next start` plus the Worker); specs that assert on visible text set the language cookies explicitly — `setLanguage` in `i18n-six.e2e.spec.ts` writes both `autobom-locale` and `payload-lng` — because language is cookie-driven and defaults to Chinese.
- **English walkthrough**: `tests/helpers/englishChrome.ts` collects visible element text (including placeholders, tooltips and select options) and asserts there is no Chinese and no unfilled `{placeholder}`; the four profile suites (import, matching, conversion profiles, export templates) and the suite that looks up request errors on the ops desk use it. The selectors are limited to `main` by default; the pages of the Payload admin have no `main` element, so a walkthrough on the admin passes `within: ''` and spells the selectors out in full.

The minimal verification after changing pages or routes (run the layer you touched, always `pnpm typecheck`) is in the "before commit" section of [Conventions and testing](/dev/conventions).

## Known limitations and gaps {#gaps}

Stated as they are, so nobody mistakes them for intended behaviour:

- **Hard-coded Chinese remains outside the guard list**: `wiredText.test.ts` covers 80 files; files outside the list are not constrained and some pages are not wired to the dictionary yet (how the list grows: one file at a time, see the comment in `wiredText.test.ts` and [i18n](/dev/i18n)). There is no mechanical count of the remaining pages, so no number is given.
- **Text that is still Chinese or bilingual-only** (all of it data or generated text, not UI chrome): the validation hints generated by the importer package inside the import-profile preview are Chinese; custom role names are data with only Chinese and English; text users type into export templates (sheet names, headers, defaults) is not translated — only recognized built-in wording is switched to the export language (the preset templates' own parts are localized through dictionary keys).
- **Detail pages have no loading skeleton**: skeletons exist only on list routes, so detail pages wait as a whole; this is deliberate (so `notFound()` returns a real 404), not an omission, but first-paint behaviour differs between list and detail pages.
- **The `/admin` dev-mode compile issue** (see [Build and runtime notes](#build)) is not fixed yet; it only affects development mode.

## Related pages {#next}

- [System architecture](/dev/architecture): layers, repository layout and the BOM main flow
- [Backend architecture](/dev/backend): modules, API layering and the error contract
- [i18n](/dev/i18n): dictionaries, lookup helpers and the six-language guards
- [Admin customization](/dev/admin): Payload admin components and conventions
- [Access control and audit](/dev/access-control): where page visibility comes from
- [Conventions and testing](/dev/conventions): minimal verification and the three test layers
- [Queues and Workers](/dev/queues): how work triggered from pages completes
