// 英文版用户与工程师指南：章节 id 与中文版（helpContent 的 user-guide）一一对应，便于两种语言之间互相定位。
// 块类型与中文版相同：steps / note / table / list / para / code。
import type { HelpPart } from './helpContent'

export const userGuideEn: HelpPart = {
  id: 'user-guide',
  title: 'User & Engineer Guide',
  description: 'For daily users and material engineers: signing in, BOM conversion, rule maintenance and administration.',
  chapters: [
    {
      id: 'ug-start',
      title: '1. Getting started',
      sections: [
        {
          id: 'ug-overview',
          title: '1.1 Platform overview',
          blocks: [
            {
              type: 'para',
              text: 'AutoBOM is a workbench for converting BOMs: customer BOM sheets are parsed and normalized, matched against your material library, reviewed line by line by engineers, and exported as a converted BOM. Every step is traceable and audited. The language switcher in the header opens from the current language name and offers the six languages; the workbench and the admin panel share that choice, and error messages, this guide, the files you export and the verification-code email follow it. The theme icon at the bottom of the sidebar (a sun when light, a moon when dark) switches between light and dark with one click; with nothing chosen it follows the system, shown by a small dot in the icon\'s bottom-right corner; after you pick by hand, Shift-click the icon to follow the system again. The choice is kept in your browser.',
            },
            {
              type: 'table',
              head: ['Area', 'What it solves', 'Where'],
              rows: [
                ['BOM conversion', 'Upload → parse → match → manual review → export', 'Workbench / BOM Conversion'],
                ['Projects and customers', 'Group the BOMs of one customer by project (model); keep each customer\'s preferences (preferred export template, preferred matching profile, substitute policy, review time limit, preferred brands, four-eyes approval)', 'Workbench / Projects'],
                ['Review queue', 'Work through manual review by priority and due date: triage, claim, assign', 'Workbench / Review queue'],
                ['Notifications and reminders', 'Assigned, released, due soon and overdue, plus comments, four-eyes approval, material change requests, conversion finished, auto-sync results and API quota reminders — each links to its record', 'Bell in the header / Notifications'],
                ['Review workbench', 'Work through one BOM row by row with the keyboard; apply a decision to checked rows and undo a batch', '"Open" in the review queue / BOM detail page'],
                ['Quotations', 'Turn a matched BOM into a quotation: cost, markup, tax, margin and savings potential; batch quoting, Excel export, a customer PDF and a line-by-line comparison of two pricing runs', 'Workbench / Quotations'],
                ['Delivery and reports', 'Generate delivery packages recorded in a delivery ledger; operations, quality and reviewer reports, sent on a schedule', 'Workbench / Reports and delivery'],
                ['External system sync', 'Push converted results to Odoo / Jira / Confluence, or to your own systems by webhook; sync automatically once conversion finishes', 'Sync bar on the BOM detail page / Integrations desk in the admin panel'],
                ['Data lookup', 'Find materials and inspect matching runs', 'Workbench / Material Search, Matching Runs'],
                ['Material data governance', 'Missing-field list, duplicate merging, category templates and manufacturers, submitting and deciding material change requests', 'Workbench / Material Search → Data governance and categories'],
                ['Rule center', 'Customer truth tables, regex operators and rule versions', 'Sidebar / Rules'],
                ['Open API', 'Upload BOMs and fetch results from a program with an API key: scopes, rate limits, daily quota and idempotency; Python / Node SDKs', 'Documentation / Open API usage specification'],
                ['Account security', 'Two-factor authentication, notification language, signing sessions out, single sign-on, my API usage', 'Account menu in the header / Account security'],
                ['Administration', 'Import jobs, users, roles, audit logs, the integrations desk, system settings, the ops console and data maintenance', 'Sidebar / Administration'],
              ],
            },
            {
              type: 'para',
              text: 'The overview page puts work first: the review worklist lists every BOM that still has rows waiting for review, sorted by count. "Review" opens that BOM filtered to the pending rows.',
            },
            {
              type: 'para',
              text: 'Tables across the workbench (list pages, detail pages, the review workbench, reports and others) let you drag the right edge of a header cell to change the width of that column (long content is no longer cut off); double-click the edge to restore the default widths of that table. The widths you set are kept in your browser and reused the next time you open the same table. Columns collapsed on a narrow screen are left out of the count, and what you drag on a narrow screen and on a wide screen is kept separately. Not supported: tables with spanning header cells; tables whose columns change with the data (the preview of an export template, the content tables of the help center, the small tables of the “Summary” tab of a quotation); and the per-cluster tables of the “Duplicates” tab in material data governance. The tables on the pages the application adds to the admin panel itself (the ops console, the integrations desk, data maintenance, benchmarks and rule quality, the detail of an import job, the change comparison of an audit log, the test runs in the regex operator library) support it too; the lists and document pages that come with the admin panel do not. The “System diagnostics” table on the ops console has no header row and is not supported.',
            },
          ],
        },
        {
          id: 'ug-quickstart',
          title: '1.2 Quick start (first conversion in five steps)',
          blocks: [
            { type: 'para', text: 'A new user completes a first conversion in about ten minutes:' },
            {
              type: 'steps',
              items: [
                'Sign in with the account your administrator provided (password or SMS code). The header shows who is signed in; on a shared computer, click "Sign out" when finished — the session is revoked on the server.',
                'Open "BOM Conversion": choose the customer, pick an .xlsx/.xlsm file, optionally choose an import profile, then submit.',
                'When the job is created, follow "View job detail" until the status turns Completed.',
                'Open the BOM detail page and switch to the "Candidates" tab to confirm candidates row by row. Use the worklist on the overview page to jump straight to pending rows.',
                'Click "Export", then "Download result" to get the converted BOM file.',
              ],
            },
            {
              type: 'para',
              text: 'No account and no BOM at hand: in a deployment with the live demo, the "Live demo" page on the public site shows the public trial account and password, and the demo data is already there after signing in. To upload without a file of your own, pick one of the samples provided by this deployment under "Try a sample file" on the BOM Conversion page, click "Use it", choose the customer and submit. Everything after that is exactly the same as a manual upload (see 2.1).',
            },
            {
              type: 'note',
              text: 'Regular users only see BOMs inside their customer scope. If a job is missing, ask an administrator to check the customer scope of the account.',
            },
          ],
        },
        {
          id: 'ug-account',
          title: '1.3 Accounts, roles and customer scope',
          blocks: [
            {
              type: 'table',
              head: ['Role', 'Can do', 'Cannot see or do'],
              rows: [
                ['System administrator', 'Everything: users, roles, publishing rule versions, integrations and API keys, data maintenance', '—'],
                ['Material engineer', 'BOM conversion, rules (truth tables, operators), import jobs, material governance, data maintenance', 'Managing users and roles, publishing rule versions'],
                ['User', 'Upload, review and export BOMs within the assigned customers; projects and reports; their own regex rules and material libraries', 'Quotations, truth tables and rule versions, prices, administration'],
                ['Read-only auditor', 'View everything, read-only (including audit logs and quotations)', 'Any change'],
              ],
            },
            {
              type: 'para',
              text: 'There are three ways to sign in: with a password; with a phone number and an SMS code (the phone number has to be registered by an administrator; when the deployment has no working SMS service, the sign-in page does not offer this method); and, when administrators have configured enterprise sign-in, one button per provider on the sign-in page (each shows the name the administrator gave it). Forgot password: use "Forgot password" on the sign-in page to reset by email link or SMS code (when the deployment has no working email or SMS service, the page says that the service is not configured). After 5 wrong passwords in a row the account is temporarily locked for 10 minutes; the page says how long to wait, and SMS code sign-in still works. An email address that has no account gets the same message after the same number of wrong passwords. On a deployment with a public live demo, the published trial account is not locked out. Contact an administrator if the account is disabled or locked.',
            },
            {
              type: 'para',
              text: 'When self-registration is switched on, the sign-up page offers two paths: the email code path (enter your email, a display name and a password, agree to the terms of service, and finish with the 6-digit code from the email); and, when the deployment has a working SMS service, the phone number path (receive an SMS code; the account becomes active when you submit). When an administrator has set a registration invite code in the system settings, it must be entered correctly to register (case-sensitive); without one the form has no such field. A self-registered account is always a regular user without any customer scope; an administrator has to grant customers under "Users" in the admin panel before it can upload BOMs. Administrators can also switch self-registration off in the system settings; the email path hides itself while the deployment has no working email service and the phone path does not appear without a working SMS service, and both come back once the service is configured. Sidebar entries follow permission points: an entry you hold no permission point for does not appear at all, instead of failing only after you click it. On a wide screen, the button next to the brand at the top of the sidebar collapses it to a rail of icons (remembered in your browser); in a narrower window (1200px or below) the sidebar becomes a drawer — open it with the menu button in the top bar; it closes when you navigate, press Esc or click the backdrop. Which permission points a role grants, and whether its data scope is everything or selected customers, is configured by a system administrator under "Roles" in the admin panel — no code change needed.',
            },
            {
              type: 'note',
              text: 'The colored dot at the bottom of the sidebar shows service health: green = healthy, yellow = partially degraded, red = unreachable. Hover for details.',
            },
          ],
        },
        {
          id: 'ug-profile',
          title: '1.4 Profile, favorites and my BOMs',
          blocks: [
            {
              type: 'para',
              text: '"Profile" in the account menu of the page header (/account/profile) manages how you appear to others: the display name (shown in the page header and the account menu instead of the email once set, up to 40 characters), job title, organization, and the avatar.',
            },
            {
              type: 'table',
              head: ['Feature', 'How to use it'],
              rows: [
                ['Avatar', 'Pick a PNG / JPEG / WebP file (up to 512 KB) and upload it: the server checks the file header, crops it to a centered square and builds a 384-pixel WebP master; the square preview shows exactly how it will be cropped, and pages fetch 96 / 192 / 384 sizes as needed. The header updates right after a change; "Delete avatar" removes the stored file and its record and returns you to the initial circle'],
                ['User ID', 'A fixed identifier generated when the account was created (a U followed by 8 characters), unique and immutable. Share it instead of your email when you want somebody to find your profile — neither the avatar address nor the header shows your email. "Copy" next to it copies the ID to the clipboard'],
                ['Email and phone', 'Read-only on this page: ask an administrator to change the phone number, and change the password and two-factor settings on the account security page. The header refreshes right after saving'],
              ],
            },
            {
              type: 'para',
              text: 'Favorites: the material search list and the header of a material\'s detail page both have a star button — click "Favorite", click again to remove it. Favorites are private to your account, one per material, and tapping the same star repeatedly never errors. "My favorites" in the "Account" group of the sidebar (/account/favorites) lists the materials you favorited: material code, name, manufacturer, part number and the time, with every row linking to the material detail. Deleting your account deletes your favorites, and deleting a material removes it from everybody\'s list.',
            },
            {
              type: 'para',
              text: 'My BOMs (/account/my-boms) has two tabs: "Uploaded by me" lists the BOMs whose uploader is you; "Reviewed by me" lists the BOMs where you recorded a review decision (one row per BOM, with the most recent review time). Both tabs are filtered by your data scope — anything outside it does not appear; rows link to the BOM detail.',
            },
          ],
        },
        {
          id: 'ug-security',
          title: '1.5 Account security',
          blocks: [
            {
              type: 'para',
              text: 'The account security page (/account/security, opened from the account menu in the page header) is your own security settings page. Its labels follow the interface language; the table lists the English names next to the Chinese ones:',
            },
            {
              type: 'table',
              head: ['Feature (English name, Chinese name in brackets)', 'How to use it'],
              rows: [
                ['Two-factor authentication (双因素认证)', 'Besides the password you enter a 6-digit code from an authenticator (changes every 30 seconds; Google Authenticator, Microsoft Authenticator and 1Password all work). Start enabling it (开启双因素认证) to get the Base32 key, add it to the authenticator, store the 8 one-time backup recovery codes offline (they are shown only once), then enter the current code and confirm (验证并启用)'],
                ['Turning it off', 'Enter the current code or one backup recovery code, then disable it (停用双因素认证). With the phone lost and the backup codes used up, ask an administrator holding the "Users: manage" permission to turn it off for you in the admin panel'],
                ['Active sessions (当前在线会话)', 'Lists the sign-in time and expiry of every session. Sign one session out (下线) to revoke it at once — use it after forgetting to sign out on a shared computer; sign out everywhere (全部设备下线) signs you out on every device including this one — use it after changing the password or suspecting an account takeover'],
                ['Enterprise accounts (企业账号)', 'When administrators have configured enterprise sign-in, this block lists the external identities linked to your account (provider, linked at, last sign-in) and offers to link a new provider: click "Link" to jump to the company\'s authorization page and come back. Unlinking asks for confirmation twice; an account whose enterprise identity is its only remaining way in cannot unlink it. Enterprise sign-in replaces the sign-in step only; permissions, roles and customer scope are still managed inside AutoBOM. When an enterprise sign-in button on the sign-in page does not get you through, you get a short message (in the interface language): enterprise sign-in is temporarily unavailable, contact an administrator (the deployment is misconfigured, or the company service is unreachable); your email address was not verified by the company side; no usable email address was returned; the account is not registered yet and an administrator has to set it up — none of these reveals whether that email address has an account. If the account is disabled or locked, contact an administrator; when a message tells you to start the sign-in again, go back to the sign-in page and click the button once more'],
                ['Notification language (通知语言)', 'Notification emails sent to you (review assignments and overdue reminders, approval results, mentions in comments, material change requests, API quota alerts) are written in the language chosen here. While nothing is chosen the page shows "System default (Chinese)"; pick a language and click "Save", it takes effect at once and every email sent afterwards uses it. This setting is separate from the interface language in the page header: the bell and the notifications page follow the interface language'],
                ['My API usage (我的 API 用量)', 'A link to /account/api-usage: today\'s conversions against the daily quota of every API key under your name, and the requests and conversions of the last 7 days, exportable as CSV'],
              ],
            },
            { type: 'note', text: 'Sign-in gains a step after enabling two-factor authentication: password sign-in and SMS-code sign-in both ask for an authenticator code or a backup code afterwards (on SMS sign-in it comes after the SMS code). Sessions that are already signed in stay valid, API keys calling the open API are not affected, and single sign-on does not ask for a code.' },
            { type: 'para', text: 'Signing out and revoking a session both delete the session record on the server, so the earlier tokens stop working at once. A "Remember me" session lasts 30 days, otherwise 8 hours. Successful sign-ins, failed sign-ins (the account that was tried is recorded, never the password), sign-ins blocked by the account status and sign-outs all go to the audit log. The default password that the initial administrator uses in the quickstart is meant for your own machine only: a production deployment refuses to sign in with it, and the page says why and how the administrator should change the password.' },
          ],
        },
      ],
    },
    {
      id: 'ug-bom',
      title: '2. BOM conversion',
      sections: [
        {
          id: 'ug-upload',
          title: '2.1 Upload and import jobs',
          blocks: [
            {
              type: 'para',
              text: 'After upload the system stores the file, recognizes the header, parses rows, extracts parameters and generates match candidates. Uploading the same file for the same customer twice is skipped as a duplicate.',
            },
            {
              type: 'steps',
              items: [
                'Open "BOM Conversion" and pick the customer this BOM belongs to (required).',
                'Choose the Excel file (.xlsx and .xlsm are supported).',
                'Under "Material library", choose which material library this BOM is matched against: the system library or a library you created yourself (when you have one, it is preselected; see 3.2).',
                'When the customer has import profiles (header row, column aliases, preprocessing), pick one; the customer\'s default profile is used otherwise.',
                'After submitting, the page confirms that the job was created and links to its details; parsing runs in the background queue.',
                'On the job detail page follow the staging validation counts, the parsed rows and the matching progress; a failure shows a readable reason.',
              ],
            },
            {
              type: 'para',
              text: 'Before uploading, click "Preview parsing before upload" to inspect the first 10 parsed rows and any skipped lines using the exact same parser as the worker (nothing is stored). For non-standard headers, total/DNP rows, or deriving quantities from refdes counts, open "Rules → Import profiles" from the sidebar to design and preview customer profiles visually without hand-writing JSON. To reuse a fixed combination of import profile, matching profile, and export template together, bundle them under "Rules → Conversion profiles" and apply them in one click during upload.',
            },
            {
              type: 'para',
              text: 'No BOM at hand? Use "Try a sample file": the drop-down lists the sample BOMs bundled with this deployment ("Recommended samples" come first, with row counts and what each one suits; the rest are grouped by folder). Pick one and click "Use it"; the file enters the upload flow, and preview parsing and submission are no different from a file you chose yourself. Recommended samples come with the customer they belong to: once one is picked, the customer switches to it and the page says so; pick another customer yourself if you want a different one. "Download this sample" saves it to your computer, and "Use my own file" switches back to a manual upload. Samples go through the normal import: the same file is imported only once per customer, and uploading it again shows the message that a BOM with the same hash already exists. The block does not appear in a deployment without a sample directory.',
            },
            {
              type: 'table',
              head: ['Message', 'Meaning and what to do'],
              rows: [
                ['Unsupported file type', 'Only .xlsx and .xlsm are accepted.'],
                ['The workbook cannot be read', 'The file cannot be opened: it is not an Excel workbook that can be opened, or it is damaged. Open it in Excel, save it as .xlsx, and upload that.'],
                ['File exceeds the size limit', 'Split the workbook or ask an administrator to raise the limit.'],
                ['No BOM data rows were recognized', 'Check that the header contains recognizable columns (customer PN / refdes / description) or choose a customer import profile.'],
                ['Your account cannot convert BOMs for this customer', 'The customer is outside the account scope; contact an administrator.'],
              ],
            },
          ],
        },
        {
          id: 'ug-projects',
          title: '2.2 Projects and customer preferences',
          blocks: [
            {
              type: 'para',
              text: 'A BOM belongs to one customer; one customer often has several models or projects, and each project has several revisions (V1, V2, V3). "Workbench → Projects" in the sidebar groups the BOMs of one project together and keeps each customer\'s defaults in one place. Viewing the page takes the "Customers: view" permission; creating, editing and deleting projects and changing preferences takes "Customers: edit", and the customer has to be inside your data scope. "Customers" (Workbench → Customers, `/customers`, since v2.35.0) keeps customer master data on its own page: search by name, code, alias or notes and filter by status, create, edit and delete customers, and import or export Excel (imports go through an import job\'s staging and queue); viewing needs "Customers: view", writing and importing need "Customers: edit" (importing also needs "Data import").',
            },
            {
              type: 'table',
              head: ['Project list', 'What it does'],
              rows: [
                ['Four numbers at the top', 'Projects in total, projects in progress, BOMs assigned, and how many of those await review'],
                ['New project', 'Pick the customer and enter a name; the code is generated from the name when left empty. The status is In progress, On hold or Archived'],
                ['Edit', 'Renaming is carried to the BOMs of the project; the customer cannot be changed once the project has BOMs'],
                ['Delete', 'Asks for confirmation first. A project that still has BOMs cannot be deleted — move those BOMs to another project first. Deleting a project does not touch generated export files or audit entries'],
              ],
            },
            {
              type: 'para',
              text: 'The project detail page lists every revision of the project with its status and review progress. "Upload BOM for project" at the top opens the upload page with the project preselected, the review-queue link opens the queue filtered to the project, and "Compare latest 2" appears when the project has two or more BOMs whose matching has finished and goes straight to version compare.',
            },
            {
              type: 'para',
              text: 'A BOM can be assigned to a project in three ways: pick the project when uploading; set or change it while triaging in the review queue; pass the project field when calling the open API. The assignment only affects grouping and filters, not the conversion itself. When uploading you can also tick automatic carry-over: once matching finishes, the decisions of unchanged rows are carried over from the latest finished BOM of that project (it takes the "BOM: manual review" permission and can be switched off as a whole in the system settings).',
            },
            {
              type: 'table',
              head: ['Customer preference (tab "Customer preferences")', 'Where it takes effect'],
              rows: [
                ['Preferred export template', 'When generating an export or a delivery package without naming a template: the customer\'s preferred template → the customer\'s default enabled template → the global default enabled template → the traditional 30-column layout'],
                ['Preferred matching profile', 'Used when a matching run starts without an explicitly chosen profile (nothing picked on the upload page, nothing bound by the conversion profile, nothing picked when re-running); after it come the customer\'s default enabled profile → the global default enabled profile → the system default policy'],
                ['Substitute policy', 'All three values take effect. Strict manufacturer PN switches off all four substitute routes, so matching goes by the truth table and the manufacturer PN (exact and alias) only; Require review attention asks for a written reason before a substitute is confirmed, and batch or one-click confirmations without a reason leave the substitute rows for row-by-row handling; Allow substitutes marks substitute rows and confirms them as usual'],
                ['Review SLA (hours)', 'Sets the due date when this customer\'s BOMs enter the review queue, with reminders before and after it; when empty the default review SLA in the system settings applies'],
                ['Preferred brands', 'Several brands separated by commas; adds a brand bonus when the matching profile configures no preferred manufacturers of its own'],
                ['Four-eyes approval', 'When on, this customer\'s BOMs need a second person\'s approval after review before they can be exported, downloaded or packed for delivery'],
              ],
            },
            {
              type: 'note',
              text: 'A substitute is the material matching falls back to with a similar specification when the library has no material for the part number (a candidate found by fuzzy PN match, parameter match, gear fallback or descriptor keywords; the truth table, exact PN hits and exact alias hits do not count). Every matching run records the rows whose top candidate is a substitute and where it came from: the review queue shows the number of substitute rows under the open rows, the matching run detail has a Substitute rows section, and the review workbench marks those rows and has a Substitutes filter. Matching completed before the upgrade has no per-row mark; match again and it appears. The written reason for confirming a substitute is not affected. The check follows the customer\'s current setting: when the customer is switched to review attention while the review workbench page is already open, the next confirmation of a substitute is refused with a message and the page refreshes its data; confirm again and the reason dialog opens first.',
            },
          ],
        },
        {
          id: 'ug-detail',
          title: '2.3 BOM detail and manual review',
          blocks: [
            {
              type: 'para',
              text: 'The detail page is the main work area. The strip at the top summarizes the whole file: status, customer, row count, match rate, rows awaiting review (click it to open only those rows) and the rule version that produced the results.',
            },
            {
              type: 'table',
              head: ['Tab', 'Content', 'When to use'],
              rows: [
                ['Raw rows', 'Source columns, row status and row actions', 'Reject, hold, ignore or bind a material manually'],
                ['Normalized', 'Package, layer and the normalized data of each row', 'Check how a description was parsed'],
                ['Candidates', 'Ranked candidates with scores and reasons', 'Confirm the candidate to use'],
                ['Reviews', 'Manual decisions with reviewer and time', 'Who decided what, and when'],
                ['Timeline', 'Upload, parsing, matching, review and export events', 'Reconstruct the history of the BOM'],
                ['Audit', 'Audit entries related to this BOM', 'Traceability'],
              ],
            },
            {
              type: 'table',
              head: ['Action', 'Effect'],
              rows: [
                ['Confirm', 'Marks the candidate as selected; the row becomes Confirmed'],
                ['Reject', 'Rejects all candidates of the row'],
                ['Hold', 'Puts the row back into "Needs review"'],
                ['Ignore', 'Excludes the row from the result'],
                ['Bind', 'Binds a material by hand when no candidate is right: the inline panel searches by code, name or PN, or accepts a full material code'],
              ],
            },
            {
              type: 'para',
              text: 'Rows are paged (100 per page). The status filter and the keyword box (row number, refdes or PN) are applied on the server, so they also work on BOMs with thousands of rows, and a filtered view can be shared as a link.',
            },
            {
              type: 'para',
              text: 'Placement layers: when the rows carry a layer column, a "Placement layer" bar sits under the tabs — "All", each layer and "No layer" with their row counts (for the whole file) — plus a "Group by layer" switch. Layer numbers are derived from the wording of that column: Top or a top-side word is layer 1, Bottom or a bottom-side word is layer 2, a plain number is taken as written (up to four digits), and a row placed on both sides counts in both layers; empty cells and unrecognized wording fall under "No layer". Click a layer to see only its rows (the address bar carries the layer, and it combines with the status filter and the keyword box). With "Group by layer" on, rows are sorted by layer and each group gets a header row (the layer and its row count, marked "cont." when it continues the previous page). The "Layer" column of the "Normalized" tab shows the derived name; the original text is in the tooltip. To export one layer only, pick it in "Export scope" in the toolbar and click "Generate export" (same permission as the full export): the file holds that layer only, downloads by itself once ready, carries the layer in its file name (for example -Layer 1) and does not replace the full "Download result". The compare page filters by layer as well (the six figures follow the layer; carrying over decisions still covers the whole BOM). Export templates gain the "Layer No." and "Layer" data sources. The sample BOMs of the sample data pack have no layer column.',
            },
            {
              type: 'para',
              text: 'When a link points at one row — from the "Truth-table check" tab of "Reports & Delivery" or from a pre-publish simulation — the page turns to the page that holds the row and highlights it: a row with candidates opens on the "Candidates" tab, a row without candidates stays on the "Raw rows" tab. The highlight is gone once you page or filter.',
            },
            {
              type: 'note',
              text: 'Re-run matching keeps manual decisions: rows whose candidate list did not change stay confirmed or rejected, and manual bindings or ignored rows without candidates are kept as well. Only rows whose candidates changed need a fresh review. Re-parsing rebuilds the rows from the source file; both actions ask for confirmation first.',
            },
            {
              type: 'para',
              text: 'Which candidates each row gets is decided by a "matching profile" (candidate count, weights and thresholds, strategy switches, material filters and preferred manufacturers). The system default policy suits most customers; to adjust it, open "Rules → Matching profiles" from the sidebar and, before saving, pick a BOM and "Run trial" to see which rows would change. A profile can be set as a customer\'s default, and it can also be picked ad hoc next to "Re-run matching".',
            },
            {
              type: 'para',
              text: 'Version compare and carry-over: when a customer sends a new revision of a BOM, the whole BOM does not have to be reviewed again. The compare page has four entries: "BOM compare" in the Workbench group of the sidebar, the "BOM compare (Git-style diff)" panel on the Overview, "Compare revisions" in the BOM detail toolbar and "Compare latest 2" on a project detail page. When you first open it, the start panel lists ready-made pairs of versions of the same project (click "Show side by side"); you can also pick the baseline (old) and the target (new) revision of the same customer in the two selects at the top. Every row is classified as Unchanged, Refdes moved, Changed, Added or Deleted. Rows that have a decision in the old revision, no decision yet in the new one and are completely unchanged are marked as carryable; "Carry over unchanged" applies the old decisions to the matching rows of the new revision — decisions are appended, so rows that already have a decision in the new revision are never overwritten, and a material confirmed in the old revision that is no longer among the candidates is carried over as a manual binding to that material. With automatic carry-over ticked at upload this happens by itself once matching finishes. A sub-BOM referenced by a carried baseline row is brought over to the same row of the target as well (every reference is checked again first, and a reference already set on the target row is not overwritten; rows whose reference could not be brought over are listed one by one with the reason in the notice after the carry-over, and the decisions are carried over all the same). Changed and added rows always need a fresh review; carrying over takes the "BOM: manual review" permission.',
            },
            {
              type: 'para',
              text: 'Side by side: the compare page has three views, "Side by side" (the default), "Row by row" and "By material". "Side by side" lines the two revisions up like a Git diff, the old one on the left and the new one on the right, each with its row number; cells whose value changed are tinted red on the left and green on the right, added rows appear on the right only (marked +) and removed rows on the left only (marked −). Tick "All fields" to add the customer part number and the layer; "Diffs only" and "Carry-over eligible" narrow the list as before, and each unchanged or refdes-moved row has "Carry over this row". "Previous" and "Next" above the table step through the differences, and the keyboard works too: ↑↓ select a row, c carries over the current row, Enter opens its review page; clicking a row selects it as well. Inside a changed cell, when the two values are close, the words that changed are marked on their own (struck through on the left, green on the right), so the exact change is visible at a glance.',
            },
            {
              type: 'para',
              text: 'Usage by material across the two revisions: the "By material" view groups the rows of both revisions by material and shows how much of each material each revision uses, on which refdes, and which parts were swapped; every material is classified as "New material", "Removed material", "Usage up", "Usage down", "Refdes changed" or "Unchanged". The material is the one chosen by the human decision (marked "Confirmed"), or the auto-matched candidate when the row has no decision (marked "Auto-matched"); rows with neither are grouped by manufacturer part number, and target rows with the same part number join the material confirmed elsewhere in the baseline; rows whose candidates were all rejected use no material. A pair of rows that resolves to different materials before and after is recorded as a part swap. With the "BOM: export" permission, "Export Excel" generates the file in the background and downloads it once it is ready; the three sheets (Summary, By material, Row by row) follow the interface language.',
            },
            {
              type: 'para',
              text: 'Conversion diff: open "Conversion diff" in the toolbar of the BOM detail page to see the original BOM and the converted materials side by side — the rows of the customer file on the left, the materials matched from your library on the right, with changed cells highlighted, so you can see for every part whether it was substituted or kept. Each row has a state: "Pending" has candidates but no decision yet; "No match" has no candidate; "Substituted" is a row where a part different from the original was confirmed; "Original kept" is a row whose candidates were all rejected, or whose confirmed material is the original part; "Ignored"; "Awaiting match" rows have not been matched yet. On a pending row, "Accept" confirms the suggested material and "Keep original" rejects every candidate, so the converted BOM keeps the customer part number; "Ignore" leaves the row out of the conversion, and an unmatched row can be bound by hand in the review workbench. Tick several rows to apply "Accept top candidate" or "Keep original" in bulk, and a wrong decision can be undone from the same row. "Only rows with a changed part" is ticked by default; filters and paging go through the address bar. Decisions go into the review records, exactly as in the review workbench; deciding takes the "BOM: manual review" permission. "Previous" and "Next" sit above the table, and once a row is selected a panel follows at the bottom of the window with every candidate of that row: click the numbered button in front of a candidate, or press the number key 1–9, to confirm that candidate (not only the top one); r keeps the original part, i ignores and o undoes, the same keys as in the review workbench; Space ticks the current row; after a decision the selection moves on to the next undecided row. Left description against right material name, and left against right manufacturer part number, are marked word by word in the same way.',
            },
            {
              type: 'para',
              text: 'Compare two uploaded files: switch to "Upload two files" at the top of the compare page, pick the old file on the left and the new one on the right (Excel, .xlsx or .xlsm) and click "Validate and compare". Each file is first checked to be a BOM — it needs a refdes column plus a description or manufacturer part number column — and is then parsed into data rows; a file that is not a BOM, has no data rows or cannot be opened is reported together with its side. The differences are shown in the same side-by-side view, and each difference (refdes moved, changed, added, removed) is decided with "Keep left" or "Take right"; "Keep left for all undecided" and "Take right for all undecided" handle the rest at once. Once every difference is decided, "Export merged result" downloads an Excel file whose first sheet is the merged BOM (each row marked unchanged, take right or keep left, with the row numbers of both files) and whose second sheet lists the differences. The files are parsed for that one request only; a compare record is created with the first decision, and only then are the two files stored (no job is created), see 2.11. Comparing takes the "BOM: upload and convert" permission, exporting also "BOM: export". "Previous" and "Next" sit above the table; the keyboard is quicker: ↑↓ select a row, 1 keeps the left side and 2 takes the right side, and after each decision the selection moves on to the next undecided one.',
            },
            {
              type: 'table',
              head: ['Lifecycle bar (top of the detail page)', 'What it does', 'Permission needed'],
              rows: [
                ['Stage', 'Derived automatically from parsing, review, four-eyes approval and delivery / archive status: Converting → Awaiting review → In review → Awaiting approval → Awaiting delivery → Delivered → Archived', '—'],
                ['Mark delivered / Reopen delivery', 'Available once every row has been reviewed and, when the customer requires it, approval has passed; a delivered BOM is locked read-only, and reopening needs a reason', 'BOM: lifecycle & freeze'],
                ['Freeze / Unfreeze', 'While frozen, review, carry-over, triage, approval, comments, re-matching and re-parsing are all paused, while viewing and exporting stay available', 'BOM: lifecycle & freeze'],
                ['Archive / Unarchive', 'An archived BOM leaves the awaiting-review and awaiting-approval queues and stays read-only; unarchiving restores the active stage', 'BOM: lifecycle & freeze'],
                ['Split rows', 'Tick rows on the "Raw rows" tab, give the new BOM a version label, and split them into a new BOM; the rows, candidates, decisions and approvals of the source BOM are untouched', 'BOM: upload and convert'],
                ['Merge BOMs', '"Merge BOMs" in the toolbar combines 2 to 20 BOMs of the same customer into one new BOM, keeps the origin of every row in the chosen order and can trigger matching; merged and split BOMs cannot be re-parsed from a source file', 'BOM: upload and convert'],
              ],
            },
            { type: 'note', text: 'Every transition and every freeze / unfreeze appends a read-only transition record, visible under "Transition history" in the lifecycle bar and on the "Timeline" tab. A delivered or frozen BOM can still be exported and packed for delivery — what is locked are the write operations that change the result.' },
          ],
        },
        {
          id: 'ug-export',
          title: '2.4 Export',
          blocks: [
            { type: 'para', text: '"Export" creates a converted BOM file in the background from the latest matching run and the current review decisions. Export again after changing decisions; earlier export files are kept. Sheet names, column headers and generated values (row status, confidence grade, unmatched reason, candidate source, review outcome and match reason summary) are written in the export language: the interface language by default, or any of the six languages chosen in the "Export language" drop-down of the export dialog.' },
            {
              type: 'steps',
              items: [
                'Once the review is finished, click "Export" in the toolbar of the detail page; the export job enters the background queue.',
                'When it is done the toolbar offers the download of the xlsx.',
                'The export is also written to the timeline and the audit log, so every exported file can be traced to who triggered it.',
              ],
            },
            {
              type: 'para',
              text: 'The workbook has two sheets: the converted BOM and the manual review results (row status, confirmed material, whether it came from a candidate or a manual binding, reviewer, time and note of every row). While rows are still open the export is a draft: the footer states how many rows are open and the download button carries a draft mark. For the complete result to hand to a customer see "Delivery packages, reports and scheduled reports" below.',
            },
            {
              type: 'para',
              text: 'Internal columns are hidden by default: the six internal columns of the legacy 30-column sheet (customer name, standardized performance parameters, manufacturer PN column, material code, material name (second sheet), brand/specification) are hidden in the export (since 2026-12-19). These are Excel hidden columns, not deletions - the data stays in the file, and you can unhide them by selecting the neighboring columns in Excel or by expanding the outline buttons above the columns. The material code column carries the AB code of the material library. The export panel gains a checkbox for showing the internal columns, unticked by default; when it is ticked the six columns appear as usual, and the per-layer export under the export scope follows the same toggle. The manual review results sheet is not affected and keeps showing every column; in export templates every column also has a hide-this-column toggle, and a column whose data source is an internal data source defaults to hidden when it is created.',
            },
            {
              type: 'note',
              text: 'Two more columns of the legacy 30-column sheet carry material library data: the total cost column writes the original value from the material library (it used to write the candidate rank, which has been fixed), and the processing fee code column reads the material\'s processing fee code field (see the "Cost & processing" paragraph under Material search in this guide). After an upgrade and before the backfill of the existing materials has run, these two columns fall back to the parameter JSON for rows that have not been backfilled yet (the old behavior) and read the new fields afterwards; the total cost column always writes the original value, never the newly computed total cost.',
            },
            { type: 'note', text: 'Downloads are audited together with uploads and reviews. When the customer requires approval before delivery, exporting and downloading stay blocked until the approval has passed.' },
          ],
        },
        {
          id: 'ug-queue',
          title: '2.5 Review queue',
          blocks: [
            {
              type: 'para',
              text: 'Every BOM whose conversion has finished waits for manual review in the review queue; one row is one BOM. The queue answers three questions: which one first, whose job is it, and is there still time.',
            },
            {
              type: 'table',
              head: ['Term', 'Meaning'],
              rows: [
                ['Open rows', 'Rows that are "Matched" (candidates exist, no decision yet) or "Needs review" (no candidates, bind a material by hand)'],
                ['Open', 'At least one open row remains'],
                ['Completed', 'Recorded automatically the moment the last open row gets a decision; there is no "Complete" button'],
                ['Overdue', 'Open, and the due date has passed (shown in red)'],
                ['No deadline', 'No due date set'],
              ],
            },
            {
              type: 'steps',
              items: [
                'Triage: set the priority (Normal / High / Urgent), the due date and the project; the more urgent a BOM, the higher it sits.',
                'Claim or assign: click "Claim" to take a BOM yourself, or "Assign" to hand it to someone else — only to an active account that can review manually and can access this customer.',
                'Click "Open" to confirm rows one by one on the BOM detail page, or use "Confirm all top candidates".',
                'The moment the last open row gets a decision, the BOM leaves the open list on its own.',
              ],
            },
            { type: 'note', text: 'The assignee can "Release" a BOM back to the queue; Material Engineers can release anybody\'s claim, but only after a confirmation — the other person\'s work suddenly returns to the queue.' },
            {
              type: 'para',
              text: 'The number cards at the top show the whole picture (open, overdue, unclaimed, my open items, due in 24 hours, completed in 7 days); "Workload" sums up the open BOMs per assignee, and clicking a name shows only theirs. Filters live in the URL and can be bookmarked.',
            },
            {
              type: 'para',
              text: 'When uploading a BOM you can fill in the review priority, the review due date and the project, and the BOM joins the queue with these settings once conversion finishes. When the customer has a review time limit (on the customer form in the admin panel), a BOM uploaded without a due date gets one automatically from that limit when matching finishes.',
            },
            { type: 'note', text: 'Nobody has to watch the due dates: the assignee is reminded 24 hours before the due date and again once it has passed, see the next section "Notifications and reminders".' },
          ],
        },
        {
          id: 'ug-notifications',
          title: '2.6 Notifications and reminders',
          blocks: [
            {
              type: 'para',
              text: 'The bell in the page header is where notifications live: it shows the number of unread items, opens the most recent reminders, and clicking one marks it read and opens the BOM it is about. "View all notifications" opens the notifications page with "All" and "Unread" tabs, where items can be marked read one by one or all at once. Notifications are personal: you only see your own.',
            },
            {
              type: 'table',
              head: ['Notification', 'Sent when', 'Sent to', 'Email'],
              rows: [
                ['Review assigned to you', 'Somebody else assigns a BOM to you (claiming it yourself or assigning it to yourself does not count)', 'The assignee', 'Yes'],
                ['Review released', 'Somebody releases a BOM you had claimed back to the queue', 'The previous assignee', 'No'],
                ['Review due soon', 'Once, within the 24 hours before the due date', 'The assignee; the people who run the queue when there is no assignee', 'No'],
                ['Review overdue', 'The first check after the due date, then once a day', 'Same as above', 'Yes'],
                ['New comment on a row', 'Somebody writes a comment (internal note or question) under a row of a BOM; your own do not count', 'The assignee of the BOM', 'No'],
                ['You were mentioned in a comment', 'Somebody ticks you under "Mention" while writing a comment', 'The mentioned person', 'Yes'],
                ['A BOM awaits your approval', 'A BOM that requires approval before delivery finished review and an approval was requested', 'Eligible approvers', 'Yes'],
                ['Approval passed / rejected', 'A second person handled your approval request (a rejection carries a reason)', 'The requester and the assignee of the BOM', 'Rejection only'],
                ['Material change request awaiting approval', 'Somebody submitted a material change request (create, update, deactivate a material, or merge a duplicate)', 'Active accounts with "Materials: edit", other than the requester', 'Yes'],
                ['Material change request approved / rejected', 'Somebody else handled a material change request you submitted (a rejection carries a reason)', 'The requester', 'Rejection only'],
                ['BOM conversion finished / failed', 'Upload, parsing and automatic matching finished, or the import or matching failed (with the error)', 'The account that triggered the upload', 'No'],
                ['BOM export finished', 'An asynchronous export produced the result file', 'The account that triggered the export', 'No'],
                ['New BOM awaiting review', 'A newly imported BOM finished matching and has open rows', 'Reviewers holding the claim or triage permission within the customer scope', 'No'],
                ['Automatic sync finished / a target failed', 'The automatic sync after conversion pushed the results to every external target, or some connection failed (with the reason)', 'The person who switched on "Auto-sync after conversion"', 'No'],
                ['API key quota almost / fully used', 'A key with a daily conversion quota reached the alert threshold today (80 % and 100 % by default); each threshold reminds once a day', 'The account the key is bound to', 'Yes'],
              ],
            },
            { type: 'note', text: 'A background job checks once an hour. A BOM without a due date is never reminded about — triage one, set a review time limit on the customer, or set a default review SLA in the system settings. Changing the due date in triage starts the reminders over.' },
            {
              type: 'para',
              text: 'The notifications page can be filtered by category (Jobs / Review / Approval / Reminders / Open API), and its top shows the current provider of the email, SMS and instant-messaging channels (WeCom / DingTalk / Feishu). People with admin access can send an IM test message to check the channel; when the channel is not fully configured the test message cannot be sent, and the line under the button says what is missing. Mail is sent only for the kinds marked "Yes" above: without an SMTP configuration it is silently skipped and the in-app notification still arrives. Mail is written in the notification language of your own account (chosen on the account security page; Chinese when none is chosen) and does not follow the interface language in the header. Messages pushed to group bots go to one group and cannot be split per person: one push per language among the people notified. Material change request notifications open that request on the material data governance page. Notifications are reminders, not evidence — who assigned which BOM to whom and when is a matter for the audit log.',
            },
          ],
        },
        {
          id: 'ug-review-workbench',
          title: '2.7 Review workbench',
          blocks: [
            {
              type: 'para',
              text: 'The review queue lines up the BOMs; the review workbench is where the decisions are made. Open one BOM ("Open" in the queue, or "Review workbench →" on the BOM detail page): the rows sit on the left, the selected row\'s candidates, history and fields on the right, so a whole BOM can be worked through without leaving the keyboard.',
            },
            {
              type: 'table',
              head: ['Key', 'What it does'],
              rows: [
                ['↑ ↓', 'Select the previous or next row'],
                ['1 – 9', 'Confirm the nth candidate as the decision for this row'],
                ['B', 'Manual binding: the focus goes to the search box; type and press Enter'],
                ['R / P / I', 'Reject / hold / ignore'],
                ['O', 'Reopen: a row that has a decision goes back to open'],
                ['C', 'Write a comment: the focus goes to the comment box; Ctrl + Enter posts'],
                ['Space', 'Check or uncheck the current row'],
                ['? / Esc', 'Shortcut help / close the panel'],
              ],
            },
            {
              type: 'para',
              text: 'After a row is handled the selection moves to the next one; on a failure it stays, and the binding panel stays open so the input can be corrected. With several rows checked, one decision can be applied to all of them - confirm top candidate / reject / hold / ignore / reopen - after a confirmation that states how many rows are affected. "Undo this batch" at the bottom of the page appends "Reopen" to those rows; nothing is deleted.',
            },
            {
              type: 'note',
              text: 'Reopen is the sixth kind of decision: the row goes back to open, the confirmation marks on its candidates are cleared, and a re-run no longer carries the earlier conclusion. The exported workbook has one more sheet, "Manual review results"; while rows are still open the export is a draft.',
            },
            {
              type: 'para',
              text: 'To tailor exported columns and worksheets for specific customers or ERP / MES systems, open "Rules → Export templates" from the sidebar for the visual designer (3 ready-to-use presets, 40 field sources (Layer No. and Layer were added in v2.22.0), fallbacks and template expressions, row status filters, filename tokens, and live preview on real BOMs). Once saved, pick a template next to "Generate export" on the BOM detail page or review workbench; without a template the default 30-column layout is preserved.',
            },
            {
              type: 'para',
              text: 'Every row can carry comments, in two kinds: internal notes are visible only to accounts with the "Review: internal notes" permission; a "question to the customer" is visible to everyone within the customer\'s scope. A comment can reply to an earlier one, and people can be ticked under "Mention" - mentioned accounts get an in-app notification and, when email is configured, an email linking straight to that row; the assignee of the BOM is notified of every comment someone else writes. A question can be "Mark resolved"; internal notes have no resolved state.',
            },
            {
              type: 'note',
              text: 'Comments are append-only: once posted they cannot be edited or deleted - if something is wrong, add another comment. A row with comments cannot be deleted, and an import cannot be rolled back while the rows it created have comments.',
            },
            {
              type: 'para',
              text: 'When the customer requires review attention for substitutes, confirming a substitute (a candidate found by fuzzy PN match, parameter match, gear fallback or descriptor keywords) first asks for what you checked: it cannot be confirmed without a reason, and the reason is kept in the review record of the row. The row list of the review workbench marks rows whose top candidate is a substitute and has a Substitutes filter; the dialog of a batch "Confirm top candidate" has a field for the reason, and without one the substitute rows are left alone and the page reports how many; the one-click "Confirm all top candidates" leaves them as well. When the customer allows substitutes, confirming works as usual.',
            },
            {
              type: 'para',
              text: 'Rows whose top candidate is tied (another candidate has the same score but a different spec, for example a 1% and a 5% resistor) are not decided for you: every candidate in the tied group drops one confidence level and the evidence says so; the row list marks them "Tied" and offers a "Tied" view; with one selected, a small table above the candidate table shows the parameters the tied candidates differ in, and you confirm the one you pick as usual. Packages are compared by key: spellings that differ only in case or in hyphens and the like are the same package and do not appear in the table; when the packages really differ, the table shows them with those spelling differences removed. The matching run detail counts the tied top candidates and marks them row by row. "Confirm top candidate" and "Confirm all top candidates" both skip these rows, and the page reports how many were left with a link to the "Tied" view. Matching completed before the upgrade has no record of ties; match again to get it.',
            },
            {
              type: 'para',
              text: 'When a customer has "Second-person approval before delivery" enabled in the admin panel, a four-eyes approval bar appears at the top of the review workbench and BOM detail page: once review completes, someone with "BOM: manual review" clicks "Request approval" to notify every eligible approver (active account with "Review: four-eyes approval" in the customer scope, neither the requester nor anyone who reviewed a row of this BOM). Export generation and conversion-result download stay blocked until approved; rejecting requires a reason and allows re-requesting; any later decision change (single-row, batch, undo, reopen, or re-match) automatically invalidates the approval.',
            },
          ],
        },
        {
          id: 'ug-quotations',
          title: '2.8 Quotations (cost and quoting)',
          blocks: [
            {
              type: 'para',
              text: 'Once every line maps to a material, click "Create quotation" on the BOM detail page: it prices every line from the price lists and exchange rates, adds the customer\'s markup and tax from the quotation terms, and totals the material cost, the margin and the savings potential. A BOM has one draft at a time; after it is issued or accepted you can create a new draft.',
            },
            {
              type: 'table',
              head: ['Prepare first', 'Where to maintain', 'What it is'],
              rows: [
                ['Price lists and price items', 'Back office, "Cost & quotations"', 'Supplier prices (purchase cost) or agreed customer prices; one currency, one validity period. Only active lists inside their period count; items can carry tiers and a minimum order quantity'],
                ['Exchange rates', 'Sidebar, "Exchange rates"', 'How many yuan one unit of foreign currency is worth, by date; the quotation uses the latest rate on or before the rate date'],
                ['Quotation profile', 'Back office, "Quotation profile"', 'Per customer: currency, markup, tax rate, validity in days, incoterm, payment terms, agreed price list. Defaults when none are recorded (CNY, 15 %, 13 %, 30 days)'],
              ],
            },
            {
              type: 'para',
              text: 'When there is a lot of price data, import it in bulk: in the data import bar above the "Import jobs" list in the admin panel, pick "Price data Excel", click "Download template" and fill it in (three sheets - price lists, price items, exchange rates; only the sheets you need; one material spread over several rows is a tiered price), then choose the file and click "Import". It creates only and never changes: price lists, items and rates that already exist are skipped and listed in the result; the job shows a table with created / skipped / invalid counts per sheet and, below it, the reason for every row that was not imported. It takes both the "Data import" and the "Prices: edit" permissions.',
            },
            {
              type: 'table',
              head: ['Pricing result', 'Meaning', 'What to do'],
              rows: [
                ['Priced', 'A supplier price was found; sold with markup', '—'],
                ['Customer price', 'Sold at the agreed price, no markup', '—'],
                ['No price', 'No valid price for the material on the rate date', 'Add a price item in the back office, then "Reprice"'],
                ['Unmatched', 'The line has neither a confirmed material nor a candidate', 'Finish the review, then "Reprice"'],
              ],
            },
            {
              type: 'para',
              text: 'A draft can be repriced (the whole quotation is recalculated from current prices and rates). Issuing needs two things: no matched or unmatched lines left, and an explicit confirmation "issue with unpriced lines" when lines have no price. The validity is computed from the customer\'s terms when issuing. An issued quotation can be accepted, rejected or cancelled; after issuing the items never change.',
            },
            {
              type: 'para',
              text: 'The "Quote in batches" panel above the list shows the quotable BOMs (matching completed, no draft yet): tick a few and click "Quote now"; the quotations are created in the background, progress and results refresh in the panel, up to 200 per run. The detail page exports three files: the "internal version" (with cost, margin and savings suggestions) and the "customer version" (selling prices only) as Excel, and the customer version as a PDF — the copy sent to the customer, with the same content as the Excel customer version; numbers and dates follow the export language. Every export is kept, each one labelled with its version and format, and each one can be downloaded.',
            },
            {
              type: 'para',
              text: 'Every time a quotation is calculated (creating it and every "Reprice") a pricing record is kept. The "Pricing runs" tab of the detail page lists every run; pick any two to compare them line by line: which lines changed in unit price, cost, line amount, quantity, material, price source or pricing result, which lines were added or removed, and how much the totals moved — and "Export differences" produces the internal Excel workbook. A quotation created before this feature existed gets records only after it is repriced once; old quotations that are already issued have none.',
            },
            {
              type: 'para',
              text: 'When one board uses another board (for example a line of the whole-machine BOM for its power supply assembly), reference that line to the BOM of the other board in the "Sub-BOMs" bar under the title of the BOM detail page (the "Data: maintain" permission is needed): pick a row, pick a sub-BOM and click "Reference". Each drop-down has a search box in front of it: with nothing typed it lists the rows on the current page and the most recently uploaded sub-BOMs; with a keyword it searches all rows of this BOM (line number, reference designator, part number, description) or all BOMs of the same customer (version label, project) and lists at most the first 50 matches. Only BOMs of the same customer can be referenced, cycles are rejected and there are at most 10 levels; frozen, delivered or archived BOMs cannot be changed. In the quotation the items list every level parent first, and the cost of a sub-assembly line is rolled up level by level from the lines of its sub-BOM (lines inside a sub-BOM pick their price tier by the total qty, and the markup is applied once); "Top level only" folds the lower levels away. A sub-BOM must finish matching before it can be quoted. The customer version (Excel and PDF) lists the top level only; the internal Excel lists every level.',
            },
            {
              type: 'para',
              text: '"Re-parse" creates a new BOM and leaves the original unchanged; the references on the rows are carried over to the same row (same worksheet and row number) of the new BOM after being checked again by the same rules. A reference that cannot be carried over (for example because the new BOM has no such row, or the row cannot be matched to one row of the new BOM) is listed with the reason in the "Sub-BOM references" section of the import job detail page, and it has to be set again on the new BOM if it is still needed. When decisions are carried over on a version upload, only the review decisions are carried over, not the references.',
            },
            {
              type: 'para',
              text: 'A quotation also carries the processing fee and the DFM review (they need an active fee library, see section 2.9): the items table gains a "Fee (unit)" column — the active library resolves it per line from the confirmed material (manual mapping first, uplift included); lines it cannot resolve show "No rule", and a note below the table says how many there are. The totals gain "Processing fees" and "DFM adjustments" rows, and below the items a "Design for manufacturability review" block lists the hit checks grouped by risk with their hints, lines, quantities, per-piece adjustments and subtotals, headed by the library version the review used. Exports follow along: the internal Excel gains four columns (fee and adjustment, unit and extended) and two total rows plus a "DFM review" sheet; the customer Excel gains one "Fee (unit)" column and a "Manufacturability notes" sheet (check titles and hints only, no internal cost numbers); the customer PDF gains the fee column. Quotations created before these existed open and export as before: fee cells show "—", and the review block and sheet are absent.',
            },
            {
              type: 'note',
              text: 'A quotation carries cost and margin: the "Quotations: view" permission is needed to see it, and creating and issuing each have their own permission. Batching and export rely on the background Worker — with only the app running, the panel stays at "processing". Once a BOM has a quotation, the import it came from cannot be rolled back.',
            },
          ],
        },
        {
          id: 'ug-fee-library',
          title: '2.9 Processing fee library and DFM review',
          blocks: [
            {
              type: 'para',
              text: 'The "Processing fees" page in the sidebar\'s cost group maintains the processing fee rules. Each version stores a base fee table (per-piece fees by process and package family), design-for-manufacturability checks (each with a risk level, a hint and a per-piece adjustment), public references and a uniform uplift. Quotations resolve a per-piece fee for every line against the active version (manual mapping first, uplift included) and review the whole BOM against that version\'s checks; the adjustments are added per line in the quotation. Without an active version quotations are priced as before, just without the processing fee and the DFM adjustment.',
            },
            {
              type: 'table',
              head: ['Status', 'Meaning', 'What you can do'],
              rows: [
                ['Draft', 'A copy of some version, not published yet', 'Replace the base fees and checks wholesale, apply a uniform uplift; publish when ready'],
                ['Active', 'The version quotations and the DFM review currently use (only one at a time)', 'Read-only. Copy it into a draft to change it'],
                ['Archived', 'A version replaced by a newer one', 'Read-only, kept for traceability'],
              ],
            },
            {
              type: 'para',
              text: 'Changes follow "copy into a draft → edit → publish": the "New draft from active" button above the list, or "Copy as draft" on any version. A draft is edited wholesale — base fees, checks and the version note — and "Uniform uplift" adds a fixed per-piece amount on top of the base fees (a reason is required and is kept in the note). "Publish" asks for confirmation: after publishing, this version can no longer be changed, it becomes the active one and the previous active version is archived automatically. The gate: at least one base fee rule. There is no separate "retire" action — the only way an active version steps down is publishing a new version, which archives the old one; to drop an item, remove it from a draft and publish.',
            },
            {
              type: 'para',
              text: 'The "Code mappings" tab maps the workbook\'s fee codes to base fee rules: register the codes you have seen (idempotent; already registered ones are skipped), then map each one to a rule of the active version\'s base fees, or pick "confirmed unmatched". A mapped code is priced by its rule, an unmapped one is resolved automatically by process and package family, and a confirmed-unmatched one is never resolved automatically. After changing mappings, reprice a quotation to pick up the new mapping.',
            },
            {
              type: 'note',
              text: 'Processing fee amounts and checks are cost data: viewing them needs the "Processing fees: view" permission, and drafts, publishing and mappings need "Processing fees: edit". Of the built-in roles, administrators and engineers hold both, read-only auditors hold view only, and normal users hold neither (they also get no sidebar entry). seed:demo generates an active version of the baseline plus 0.30 CNY per piece for the demo library; the amounts are developer-chosen magnitudes, not real quotes, and re-running the demo seed does not rebuild them.',
            },
          ],
        },
        {
          id: 'ug-deliveries',
          title: '2.10 Delivery packages, reports and scheduled reports',
          blocks: [
            {
              type: 'para',
              text: 'To hand the result to a customer there is more than the converted BOM itself: the toolbar of the BOM detail page generates a delivery package (it takes the "BOM: export" permission). It produces an Excel workbook with three sheets, and every generation adds a row to the delivery ledger. The reports page and the labels of these delivery buttons follow the interface language. The sheets:',
            },
            {
              type: 'table',
              head: ['Sheet', 'Content'],
              rows: [
                ['Delivery result', 'The delivered material of every row, its confidence grade, the manual decision and the review note'],
                ['Match quality report', 'Rule version, total rows, match rate, confidence grades and every unmatched reason'],
                ['Unmatched and to-be-stocked list', 'Rows without a standard material yet, for the other side to stock or handle by hand'],
              ],
            },
            {
              type: 'list',
              items: [
                'Which export template is used: the one selected in the template drop-down on the detail page; when none is selected, the customer\'s preferred template → the customer\'s default enabled template → the global default enabled template → the traditional 30-column layout. The filename, sheet names and headers of the package follow the interface language at the time of generation.',
                'When the customer requires approval before delivery and the BOM has not passed it yet, generating a delivery package is refused — it cannot bypass the approval.',
                'After generation the ledger row is in the state Generated; "Mark delivered" in the lifecycle bar of the detail page marks the BOM as delivered. The generation itself is audited and emits the outbound event delivery.created (systems subscribed by webhook receive it).',
                'A delivered or frozen BOM can still be exported and packed for delivery: what is locked are write operations that change the result, such as review and re-matching.',
              ],
            },
            {
              type: 'para',
              text: '"Workbench → Reports & Delivery" in the sidebar answers two questions: how the recent conversions went, and which BOMs have been delivered and where the packages are. The time window at the top (last 7 / 30 / 90 / 365 days) applies to the first four tabs (the truth-table check looks at the latest match of each BOM and ignores the time window); the data only covers your own customer scope, and an account without any customer sees nothing but zeros.',
            },
            {
              type: 'table',
              head: ['Tab', 'What it shows'],
              rows: [
                ['Operations', 'A per-day table of conversions and match rate; the average review cycle (hours from upload to completed review) and the on-time SLA rate'],
                ['Quality and restocking suggestions', 'Confidence distribution and the manual correction rate; the top 15 unmatched part numbers or traits to stock — work through this table from the top, then re-run matching on the affected BOMs; since v2.36.0 unmatched reasons are counted from the current diagnostics of rows pending review in the window, and suggestions show the number of BOMs involved and the main reason with a "Search materials" link'],
                ['Reviewer performance', 'Rows reviewed per reviewer, the distribution of decisions, and how often those decisions were later overridden (counted on the latest decision of each row only)'],
                ['Delivery ledger', 'One row per generated delivery package: delivery number, customer, state, recipient and time; the package itself can be downloaded'],
                ['Truth-table check', 'Rows whose top candidate does not agree with what the truth table says: the kind of mismatch, the BOM, the row, what the truth table says and the top candidate; each row opens the BOM detail page at that row'],
              ],
            },
            {
              type: 'para',
              text: 'The truth-table check works one customer at a time: pick a customer, and optionally one BOM and one kind of mismatch. Every BOM that is not archived is checked at its latest completed match, against the truth table as it is now. Agreeing rows are not listed. Three kinds of mismatch are listed: the truth record gives a category and the category of the top candidate\'s material conflicts with it; the truth record gives a category but the row has no candidate; the truth record binds an expected material and the top candidate is not it. The line above the table gives the number of BOMs checked, the rows hit by the truth table, how many agree and how many cannot be checked (the material of the top candidate has no category in the library). "Open in BOM" on a row opens the BOM detail page at that row. The check reads the candidates of the latest match only: after adding or changing truth records, re-run matching on the BOM before the check shows the difference.',
            },
            {
              type: 'para',
              text: 'Scheduled reports send the summary report to the people who need it on a schedule: by email to the recipients, optionally pushed to an instant-messaging channel as well. They are configured in the admin panel (the link at the top of the reports page); each entry has a name, a type (operations / quality / reviewers / summary — only a label today, what is sent is always the complete summary report), a cron expression (Monday 09:00 by default, in the time zone of the server running the Worker), the statistics window, the customer and the recipients. Each entry also has a report language, in which the email and the instant-message summary are written; it is taken from the interface language when the entry is created and can be changed later in the admin panel. The "run now" action on the scheduled-report row of the reports page (it takes the "Open the admin panel" permission) runs and sends immediately, which is the quickest way to check that the recipients are reachable after the first configuration.',
            },
            {
              type: 'note',
              text: 'The Worker checks the enabled entries once a minute and compiles the statistics as the system, not limited by anybody\'s customer scope — with only the app running and no Worker, nothing is sent; and with the mail provider still on mock (the repository default) nothing really goes out either. The dates of the per-day table are grouped by UTC, so a conversion after 20:00 Beijing time counts towards the next day.',
            },
          ],
        },
        {
          id: 'ug-integrations',
          title: '2.11 External system sync (Odoo / Jira / Confluence / webhooks)',
          blocks: [
            {
              type: 'para',
              text: 'Converted results do not have to be copied into other systems by hand. AutoBOM can write a converted BOM to three places and records every sync in a traceability ledger:',
            },
            {
              type: 'table',
              head: ['External system', 'What is written', 'On a later sync'],
              rows: [
                ['Odoo (mrp.bom)', 'The finished product is matched to a product template by code (created when missing) and the components are written line by line; unmatched rows are not written', 'One mrp.bom per connection and BOM: created the first time, then updated in place with all lines replaced'],
                ['Jira', 'The unmatched and to-be-stocked rows become one issue (with priority and a link straight to the review workbench)', 'An open issue for this BOM is updated; a new one is created only after it was closed'],
                ['Confluence', 'One page with the conversion quality report and the unmatched restocking table', 'Created on the first publish; later publishes of the same BOM add versions to the same page'],
              ],
            },
            {
              type: 'para',
              text: 'Connections are configured by administrators: in the integrations desk of the admin panel (/admin/integrations) or the "Integration Connections" collection; creating and changing them takes the "Roles: manage" permission. Mode mock only rehearses and sends no request at all, while live really connects to the external system (new connections default to mock); the credential field only takes the name of an environment variable — the secret itself lives in the server environment, never in the database. Once configured, test the connection: in mock mode it answers MOCK OK, in live mode it really authenticates once, and a failure says whether it is the credentials, the address or the network. The labels of these buttons in the integrations desk follow the admin language; the sync bar follows the interface language.',
            },
            {
              type: 'note',
              text: 'A manual sync sends its requests from the app process, the automatic sync runs in the Worker process: the credential\'s environment variable has to be set for both the app and the Worker, otherwise the manual sync succeeds while the automatic one fails because the environment variable is not set.',
            },
            {
              type: 'para',
              text: 'When the customer has an active connection, or this BOM was synced before, the BOM detail page shows an "External system integration" bar: one button per connection (push to Odoo, sync Jira, publish Confluence), an Odoo CSV download, and "sync all" — shown when more than one connection is active — which syncs to every active connection in order and reports the summary in one go (one failing connection does not stop the others). After a sync a traceability badge appears: it links to the external record, says whether it was created or updated, and carries an "auto" mark when the automatic sync wrote it. These buttons are shown only to accounts with the "BOM: export" permission — a sync writes BOM content out of AutoBOM, so it is protected like an export.',
            },
            {
              type: 'para',
              text: 'With "Auto-sync after conversion" switched on for a connection, the Worker syncs the results to it whenever a BOM of that customer finishes converting. At run time the permissions and customer scope of the person who switched it on are checked again: when that account was disabled since, or can no longer access the customer, this target fails. The summary is written back to the import job (the sync panel on the job detail page) and the person is notified. On failure use "Retry failed connections" on the job detail page: only the failed connections run again, the successful ones are left alone.',
            },
            {
              type: 'para',
              text: 'Your own MES or ERP is better served by subscribing to events: create an outbound webhook subscription in the admin panel (it takes the "Roles: manage" permission) with the callback URL (it must be https:// and must not be an intranet address), the signing secret and the events, optionally limited to one customer. Events cover job finished and failed, export finished, four-eyes approval passed and rejected, delivery, and external sync finished and failed; the payload carries an HMAC-SHA256 signature (header X-AutoBOM-Signature) that the receiver uses to confirm the request really comes from your AutoBOM. Failed deliveries are retried automatically; every delivery is listed under the recent delivery logs of the integrations desk, where failed ones can be replayed one by one or in bulk. The test push sends one test payload to that subscription only, and is refused while the subscription is disabled. Events are delivered by the Worker.',
            },
            {
              type: 'para',
              text: 'It can also start from the Odoo side: on an mrp.bom form click Convert with AutoBOM and the bundled Odoo 17 / 18 add-on calls AutoBOM to convert and writes the result back (matched rows get the standard material); bills of materials over 500 rows switch to the asynchronous endpoint automatically.',
            },
          ],
        },
        {
          id: 'ug-compare-records',
          title: '2.12 Compare records and decisions',
          blocks: [
            {
              type: 'para',
              text: 'Every decision made on the three compare pages (see 2.3) is stored as a compare record: two versions, one BOM before and after conversion, or two uploaded files. Just looking at a comparison creates nothing; the record is created with the first decision (bulk carry-over on the version compare counts too), and one pair of versions (or one BOM) has at most one record in progress. The record keeps both inputs, the summary at the time and every decision; decisions are only appended, never rewritten — changing your mind is another entry.',
            },
            {
              type: 'list',
              items: [
                'A status bar appears above the table: in progress / finalized, decided / to decide, how many are left, and "Finalize"; the "Decision log" at the bottom of the page lists every decision (decision, kind of difference, which row, which review decision it wrote, who and when), and the latest row-by-row decision has "Undo this decision". After each decision the selection moves on to the next one.',
                'Undo: appends an undo entry; nothing is deleted. Only row-by-row decisions can be undone, and the review decision they wrote is reopened as well when nobody has touched the row since; entries recorded for a carry-over or a bulk action cannot be undone here — change those in the review workbench.',
                'Finalize: possible only once everything is decided (on the conversion compare, once the BOM has no open row left). A finalized record is read-only — the decision buttons are gone from the page and the endpoints refuse changes; to keep deciding, click "Start a new record" for the same inputs.',
                'Reopen: the address bar carries the record ID, so a refresh opens the same record (a finalized one too); without an ID the page looks for the one in progress. Version compare and conversion compare are recomputed from the current data with the stored decisions applied; when the BOM rows or the matching run changed after the record was created, the status bar says the decisions follow the data as it is now. Two uploaded files use the stored result as it is.',
                'List: "Compare records" in the Workbench group of the sidebar lists the records within your data scope, 20 per page, filterable by kind (version compare, conversion compare, two files) and status (in progress, finalized); "Open" goes back to the matching compare page, finalized records included.',
                'Permissions: viewing records takes the "BOM: view" permission; decisions on the version compare and the conversion compare take the "BOM: manual review" permission, decisions on two uploaded files take the "BOM: upload and convert" permission. An account with view-only access sees the records but no decision buttons.',
              ],
            },
            {
              type: 'note',
              text: 'The "Compare records" and "Compare decisions" collections in the admin panel are read-only; creating a record, deciding, undoing and finalizing each write an audit entry (a bulk carry-over writes one).',
            },
          ],
        },
        {
          id: 'ug-solder',
          title: '2.12 Solder view',
          blocks: [
            {
              type: 'para',
              text: 'Solder view is an aid for the soldering stage; the entry sits in the Workbench group of the sidebar under "Solder view". Upload the pick-and-place files of one board, optionally with a BOM table and a board-outline DXF, or an InteractiveHtmlBom export page instead, and the components are placed on an interactive board drawing — the left table lists the BOM rows grouped by value and footprint, the right side is a zoomable, flippable board view, and you tick off one row after another, with progress kept per person. Viewing takes the "Solder view: view" permission.',
            },
            {
              type: 'steps',
              items: [
                'In the "Upload a new solder board" form, fill in the title (optional; it defaults to the board name in the files or page) and the customer (optional).',
                'Pick the pick-and-place files (several at once is fine, for example one per side); add the BOM table and the board-outline DXF if you have them. Without pick-and-place files you can instead select a single InteractiveHtmlBom export page.',
                'Click "Create board": parsing runs synchronously inside the request (no queue), and on success you land on the board page right away. Unrecognised formats, files over the size or reference limit and empty ones show their reason in the form.',
                '"My solder boards" below lists boards newest first (components, top, bottom, source, customer), 20 per page; the title opens the board workbench.',
              ],
            },
            {
              type: 'table',
              head: ['Input', 'Required', 'Formats', 'Notes'],
              rows: [
                ['Pick and place', 'Required (or the ibom page)', '.txt / .csv / .xlsx / .xlsm', 'Altium Designer pick-and-place text. The header may name the reference column Designator / RefDes and the coordinate columns Mid X / Center-X / X; the file header should carry a Units declaration, and the layer column (T, TopLayer, BottomLayer and so on) decides the side. Rows without a layer count as top side, with a note; a file without a footprint column still works (footprints come from the BOM sheet; without a BOM, parts are drawn as placeholder boxes and one note says so); a .txt file is split on whitespace, and comma-separated content is read as CSV'],
                ['BOM table', 'Optional', '.csv / .txt / .xlsx / .xlsm', 'Adds value, footprint and notes to each reference. A Designator column is required; several references in one cell and ranges like R1-R5 are both read; without a quantity column the count is the number of references'],
                ['Board outline DXF', 'Optional', '.dxf', 'The board shape, ASCII text format only; units follow $INSUNITS in the file. Without an outline, a rectangle around the components, 3 mm out from their centres, is used'],
                ['ibom export page', 'Optional (replaces the three inputs above)', '.html', 'A page exported with InteractiveHtmlBom by someone else: only the board data inside it is taken, and the page itself is always rendered by this site. Exports saved with compression cannot be read and are rejected'],
              ],
            },
            {
              type: 'para',
              text: 'Exporting from Altium Designer (the steps were checked against Altium\'s official documentation): open the PCB and run File » Assembly Outputs » Generates pick and place files; in the Pick and Place Setup dialog set Units to Metric, tick CSV and/or Text under Formats and enable the Center-X and Center-Y columns. Do not tick Y-Flip Bottom Side Components (the option that negates the Y values of bottom-side components) — the platform reads top and bottom in one coordinate direction, and with the option on, bottom-side components come out mirrored vertically in the board view. For the BOM run Reports » Bill of Materials and export through Export Options as MS-Excel or CSV, keeping the Designator column in the output. For the board outline run File » Export » DXF/DWG in the PCB editor (or add an export output under AutoCAD dwg/dxf PCB in an OutputJob), and in the Export to AutoCAD dialog pick DXF as the Format, set Units to Metric and tick the layer that carries the board outline (usually a mechanical layer or the Keep-Out layer); the platform reads ASCII text DXF, with units following $INSUNITS in the file.',
            },
            {
              type: 'list',
              items: [
                'Left table: the columns are Done (checkbox), Value, Footprint, References, Qty and Side. The toolbar has the search box ("Search value, footprint or reference", case-insensitive), the side filter (All sides / Top / Bottom), the soldered filter (All / To solder / Soldered) and the progress (soldered of total references).',
                'Keyboard: ↑ ↓ move the current row (after filtering, only between the rows still visible); Space marks the whole current row as soldered or clears it. When focus sits in a text box, a button or a checkbox, Space is not intercepted.',
                'Locating each other: clicking a row — or walking into one with the keyboard — highlights that group on the board (components on the other side too, visible by their outline when the board hides them); clicking a component on the board selects the matching row and scrolls it into view.',
                'The "Board view" on the right is the InteractiveHtmlBom viewer embedded in this site\'s own page: switch between front / both / back (F / FB / B), and the settings menu holds dark mode, silkscreen, pad visibility and saving an image; the theme follows the light/dark switch in the page header. The view is generated from the placements: approximations of component bodies and pads (pads only for two-pin parts whose size code is recognised), not the full graphics read from a PCB design file.',
                'Split and full screen: a vertical splitter between the table and the board view resizes the two panes (25%–75%); double-click it to reset (table 46%), or focus it and use the arrow keys (2% each, 5% with Shift), Home / End for the ends and Enter to reset; the ratio is remembered in your browser. The "Full screen" button at the top right of the page puts the whole page into full screen; click "Exit full screen" again or press Esc to return.',
                'Import notes: findings from parsing (missing unit declaration, missing layer column, duplicated references, footprints without a recognisable size code and so on) are collapsed into the "Import notes" list at the top of the page.',
                'References only in the BOM: references present in the BOM but missing from the placements are listed on their own last row (without a checkbox); they cannot enter the board view.',
              ],
            },
            {
              type: 'note',
              text: 'Progress is one record per person and per board: a tick or an un-tick saves the whole list immediately, and a failed save reverts the change and says so. Reading and writing your own progress only needs the "Solder view: view" permission.',
            },
            {
              type: 'table',
              head: ['Permission point', 'What it allows', 'Built-in roles holding it'],
              rows: [
                ['solder.read ("Solder view: view")', 'View solder boards, board details, viewer data and your own soldering progress (reading and writing your progress need only this one)', 'System Administrator, Material Engineer, Read-only Auditor, User'],
                ['solder.upload ("Solder view: upload & delete")', 'Upload pick-and-place files, BOM tables, board outlines or ibom pages to create boards; delete your own boards', 'System Administrator, Material Engineer, User'],
              ],
            },
            {
              type: 'para',
              text: 'Deleting a board takes the "Solder view: upload & delete" permission and is limited to boards you created yourself (accounts whose data scope is "all" are the exception). Deleting reaches far: everyone\'s progress on that board goes with it, while the original files and the board data in object storage remain and are handled by the storage reconciliation and orphan reclaim of the data maintenance console. A confirmation dialog names both consequences; creating and deleting a board each write an audit entry.',
            },
            {
              type: 'note',
              text: 'Limits: a single file is capped at 10 MB and a board at 20,000 references; the file pickers of the pick-and-place and BOM inputs list the four formats the parser reads (.csv / .txt / .xlsx / .xlsm), and the old .xls format is not read. pnpm seed:demo creates a fictional demo board (ExampleWorks_ControlBoard_R03) for the trial account, so the live demo can show what Solder view looks like.',
            },
          ],
        },
      ],
    },
    {
      id: 'ug-data',
      title: '3. Data lookup',
      sections: [
        {
          id: 'ug-materials',
          title: '3.1 Material search',
          blocks: [
            { type: 'para', text: 'Combine a keyword with category, manufacturer, package and lifecycle filters. The material page shows the master record, normalized parameters (shown in engineering notation, for example 1000 R as 1 kΩ) and PN aliases.' },
            {
              type: 'steps',
              items: [
                'Enter a keyword (material code, standard name, manufacturer PN or manufacturer all work).',
                'Narrow it down with category, manufacturer, package and lifecycle conditions, then apply the filters.',
                'Click a material code to open its detail page with the parameters, aliases and the rest of the master record.',
              ],
            },
            {
              type: 'para',
              text: 'Material codes are AB codes (AB followed by digits, for example AB00000000001, since 2026-12-19): importing a material library converts the material-code column to AB codes automatically - a purely numeric code is zero-padded to 11 places (more than 11 digits are appended after AB as they are), a code with letters or symbols becomes an 11-digit number starting with AB9 assigned in order, and an existing AB code is kept. Importing the same workbook again creates no new materials and keeps the codes; a row whose converted code would collide with another material goes to the staging records of that import with the reason and never overwrites another material. A library that was imported earlier is converted by a migration when you upgrade to this release. The original code is kept only in the internal legacy material code field (legacyCode) of the material record: only accounts holding the "Data: maintain" permission can see it in the admin panel, and pages, exports and the open API never return it. The expected-material column of the truth-table import, manual binding on the review workbench and the material-code column of the price data import accept the new code and the original code, and material search also finds a material by its original code.',
            },
            {
              type: 'para',
              text: 'The detail page also has a "Cost & processing" section: process category, package family, processing fee code (raw text and normalized key), cost basis, purchase cost, library total cost and rule list version. They are computed by the material library import from three columns of the workbook (installation method, processing fee code, total cost); everybody who can see the material can see the section, with the same visibility as the normalized parameters. A legacy row that has not been backfilled yet, or a workbook without these columns, shows an em dash in the empty spots. The four cost basis values: "Cost split" means the total cost was split with the rule list of that moment (total cost minus baseline processing fee gives the purchase cost; the row records which list version and which baseline rule were used); "No rule" means there was no rule list yet or no rule matched, so the purchase cost is recorded as the total cost for now; "Placeholder total" and "No total cost" are not split and leave both fields empty. After an upgrade the three cells of existing materials (in the parameter JSON) are moved onto the fields: the worker runs one backfill round 45 seconds after startup, or run pnpm materials:backfill-costs on the server. Rows without the three cells are recorded as "No total cost" and not scanned again; running it again only processes what is left. After the rule list has been published, run it once more and the rows recorded as "No rule" are re-split with the current list (running it again under the same list version changes nothing, and rows with other basis values such as "Cost split" are not touched).',
            },
          ],
        },
        {
          id: 'ug-libraries',
          title: '3.2 My material libraries',
          blocks: [
            { type: 'para', text: 'Material data is kept in separate material libraries. The system library is maintained by the platform and available to every account; you can also create your own library, import your company\'s material workbook into it and match BOMs against it. A library you created is visible and usable only by you and the accounts you share it with (and by management roles whose data scope is "All"): other accounts see neither the library nor its materials and import jobs.' },
            {
              type: 'steps',
              items: [
                'Open "My material libraries" in the sidebar, fill in a name (required, up to 60 characters) and a description under "New material library", then click "Create".',
                'In that row, pick your material workbook with "Choose file" (.xlsx or .xlsm, headers in the first row); you can click "Preview" first to see how many materials would be added or changed (nothing is written), then click "Import materials". The list refreshes every 4 seconds; when the job finishes, the material count and the revision of that row update and the status column shows "Completed".',
                'Go back to "BOM Conversion" and pick your library under "Material library" (when you have one, the most recently changed is preselected); the remaining steps are the same as usual.',
              ],
            },
            { type: 'para', text: 'Workbook format: it needs at least a material code column and a material name column. Manufacturer part number, package, category and parameter columns such as resistance, capacitance, tolerance, voltage, power and inductance are all recognised, with Chinese or English headers (English spellings include MaterialCode, Name, ManufacturerPN, Package, Category, Resistance, Capacitance, Tolerance, Voltage, Power, Inductance). If you are unsure, click "Download the example workbook" above the list and follow it.' },
            { type: 'para', text: 'Unlike the system library, your own library keeps the material codes from the workbook; they are not converted to AB codes. Updates go by material code: importing the same code again overwrites that material (its parameters and aliases are rebuilt from the new file), while materials that do not appear in the file are left untouched. Each account can create up to 20 libraries.' },
            { type: 'para', text: "One matching run searches exactly one library. With your own library selected, the candidates for that BOM come only from this library; materials in the system library do not take part. The matching run records which library and which revision it used (visible on the run's detail page), and later reruns keep the library recorded on the BOM by default." },
            { type: 'para', text: 'Every successful import and every restore records a revision (newest first, with the source file, who did it and a diff summary: how many materials were added, changed, unchanged and removed, plus sample codes). Click "Revisions" on the row to see them; accounts with the right to restore (the owner, an importer or manager member, or a role with data scope "All" and "Materials: edit") can "Restore this revision": it is recorded as a new revision (the number increases again, history is kept) and brings the materials, parameters and aliases back to that revision; materials that exist only in the latest revision are deleted when no matching candidate, review decision, usage record, price, quotation, truth record or change request references them, otherwise they are deactivated. Click "Export Excel" on the row to download the library as a workbook with the same columns as the import format. "Backup and restore" above the list (since v2.35.0) exports all private material libraries you own as one JSON backup, or restores a backup as new private libraries (existing ones are never overwritten, a name clash with different content gets a number suffix, restoring the same backup again is skipped; the system library and libraries shared with you are not included). Reuse report (since v2.36.0): click "Reuse report" on the row to see how BOMs confirmed the materials in this library — materials used / total and the usage rate, BOMs and projects, the most reused materials and the ones not used yet; usage is counted within the customers this account can see.' },
            { type: 'para', text: 'The trial account of the online demo comes preloaded with two demo private libraries (common passives, and devices and interfaces, a dozen or so sample materials each): open "My material libraries" to see private libraries, revisions and your own material codes, and pick a library on the upload form to match against; running `pnpm seed:demo` locally creates them too.' },
            { type: 'note', text: 'A private library belongs to the account that created it and can be shared with other accounts as members: click "Members" on the row and add a member by email or username as Viewer (read and match only), Importer (also import material sheets and restore revisions) or Manager (also rename and manage members); removing a member immediately takes away read and match access. Only the owner can delete a library. Without sharing, colleagues who have the customer in their scope can see the BOM and its candidates, but the material a candidate points to is in your library, so they cannot read it (the material column stays empty; the score breakdown still carries the material code and part number from the match); to give a team one shared set of material data, share it with members or have an administrator import it into the system library. Deleting a library also deletes its materials, parameters and aliases. A library whose materials are referenced by matching candidates, review decisions, prices or truth records cannot be deleted: rename it, or create another library and import there. Manual binding in the review workbench, material favorites and material usage records can only name materials in libraries you can use (the system library, your own libraries and libraries shared with you); material change requests only target the system library.' },
          ],
        },
        {
          id: 'ug-governance',
          title: '3.3 Material data governance',
          blocks: [
            {
              type: 'para',
              text: 'The bigger a material library grows, the more problems pile up: materials missing their package or parameters, the same part number entered twice, categories and manufacturers spelled inconsistently. The material data governance page (/materials/governance, opened with "Data governance and categories" on Material Search) puts these four kinds of problem in one place. Viewing it takes the "Materials: view" permission; merging materials directly and deciding change requests takes "Materials: edit".',
            },
            {
              type: 'table',
              head: ['Tab', 'What it shows, what to do'],
              rows: [
                ['Data quality and missing fields', 'The fields missing most often (checked item by item against the parameter template of the category) and the lowest-scoring materials to complete; click a material code to open its detail page and fill in parameters. The score is computed when the page is read, so a changed template needs no re-import'],
                ['Duplicates', 'Materials grouped by their normalized manufacturer part number: when one part number maps to several active materials they are listed as a cluster whose first row is the primary material and the others duplicates. The number at the top is the total number of clusters in the library; the list only has room for the 30 largest, so type part of a manufacturer part number into the search box to reach the one you want. A duplicate row has "Merge into …" (needs "Materials: edit"; a confirmation dialog opens first; no approval) and "Request merge" (goes through a change request decided by somebody else)'],
                ['Category templates and manufacturers', 'The material category tree (the effective parameter template of each level; child categories inherit from their parents) and the manufacturer master data (grade, country or region, aliases). Read-only here; create and change them on the "Material categories" and "Manufacturers" forms in the admin panel'],
                ['Change requests', 'Four filters — All / Pending / Approved / Rejected — with 20 rows per page; each row states the target, the proposed change, the reason and who submitted it. In the proposed-change column a pending request shows "current → proposed" and an approved request shows "before → after". People with "Materials: edit" click "Approve" or "Reject", and a rejection needs a reason'],
                ['Reuse rate', 'The twenty most reused materials (reuse count, project count), the number of materials used only once, and the reuse rate per customer — rows using a material that was already used in another project before the first import, over the rows with a confirmed material. The data is derived by the worker every minute from the review decisions, so a freshly confirmed row can take up to a minute to show up; an account restricted to a customer scope only sees the usage under its own customers'],
              ],
            },
            {
              type: 'list',
              items: [
                'After a merge: the primary material stays and is the only active one from now on; the duplicates are not deleted — they are disabled and set to the lifecycle state EOL, so the candidates and decisions of historical BOMs still resolve to them. The merge writes one audit entry.',
                'The codes and part numbers of the duplicates become aliases of the primary material, and their structured parameters are copied over — values the primary material already has are never overwritten, only empty fields are filled. A merge cannot be undone, so check the primary row before confirming.',
              ],
            },
            {
              type: 'steps',
              items: [
                'There are three entry points for a request: "New request" at the top right of the Change requests tab; "Request a change" and "Request deactivation" in the header of the material detail page (the dialog opens with that material and its fields prefilled with the current values); "Request merge" on a duplicate row of the Duplicates tab.',
                'In the dialog pick the request type (create a material, update, deactivate, or merge a duplicate), pick the target material (type part of a code, a name or a manufacturer part number to search), fill in the fields to change and the reason (mandatory). An update only submits the fields that differ from the current values.',
                'After submitting you are back on the list, with the new request pinned at the top and highlighted; the other accounts with "Materials: edit" get the notification "Material change request awaiting approval". The request is checked when it is submitted: a code that is already taken, an invalid value, a relation that does not exist, or an update that changes nothing is refused, with the reason shown in the dialog.',
                'Whoever decides clicks "Approve" or "Reject" on a pending row (a rejection needs a reason). Once approved the change takes effect by type: the material is created, the target is changed, it is deactivated and marked EOL, or the merge runs; the values of the fields from before the change are stored on the request and in the audit record of that decision at the same time. The requester gets a notification whose link goes straight to that request.',
              ],
            },
            {
              type: 'note',
              text: 'Rules: nobody decides their own request (system administrators excepted); a decided request cannot be decided again — when two people decide almost at the same time, the second one waits for the first to commit and then gets the same "already decided" refusal, so a request is decided once; the approval and the data change are committed in the same transaction. "current → proposed" is shown for pending requests only; an approved request shows "before → after", with the values from before the change stored at the moment of approval (when somebody changed the field in the meantime, the value at approval counts); rejected requests and requests approved before the upgrade show the proposed values only. A field that was empty shows an em dash on the before side; "(cleared)" on the proposed side means the field is to be cleared. When the code was taken, the category node or manufacturer record was deleted, or the target material was deleted after submitting, approving is refused: the request stays pending and can be rejected.',
            },
          ],
        },
        {
          id: 'ug-runs',
          title: '3.4 Matching runs',
          blocks: [
            { type: 'para', text: 'Every matching run is recorded with its row count, match rate, duration and the rule version used. The run page shows the distribution of top-1 match sources and the top candidate of each row, including score and reason.' },
            {
              type: 'steps',
              items: [
                'Filter the runs by status (completed / failed / running).',
                'Open a run to see the candidates of every row and how their scores are made up.',
                'After adjusting rules, use "Re-run matching" to produce a new round of results; earlier runs are kept and can be compared.',
              ],
            },
          ],
        },
        {
          id: 'ug-reuse',
          title: '3.5 Material reuse rate',
          blocks: [
            {
              type: 'para',
              text: 'The material reuse rate answers how many BOMs use a material and whether another project used it first. When an engineer confirms that a row uses this material during the review, the system records one use; the reuse counts and rates are derived from those confirmed decisions and are never written by the import itself. The worker runs the derivation once a minute: a freshly confirmed row can take up to a minute to show up, and after a confirmation is undone (the row reopened) it likewise stops counting after up to a minute.',
            },
            {
              type: 'table',
              head: ['Where to look', 'What it shows'],
              rows: [
                ['Material search list', 'The "Reuse count" column (the number of BOMs that used the material); click the header to sort by it, descending'],
                ['The "Reuse" block of the material detail', 'Reuse count, project count (distinct customer plus project name), first and last use, and below them the project list grouped by customer and project, each group with the BOMs that used the material (up to five, linking into the BOM detail), newest use first, paginated'],
                ['The "Reuse rate" tab of the material governance page', 'The twenty most reused materials, the number of materials used only once, and the reuse rate per customer'],
                ['The metric bar of the BOM detail', 'The reuse rate of this one BOM: the rows using a material that was already used in another customer-plus-project combination before this BOM was first imported, over the rows with a confirmed material, as a percentage with one decimal place'],
              ],
            },
            {
              type: 'note',
              text: 'Reusing the same material within one project does not count — reuse means another project used it first. An account restricted to a customer scope only sees the usage under its own customers (the reuse counts, the project list and the per-customer rates alike); the material master data itself is visible to every account holding "Materials: view". An administrator can trigger a round of the sync manually (needs "Data: maintain").',
            },
          ],
        },
      ],
    },
    {
      id: 'ug-rules',
      title: '4. Rule center',
      sections: [
        {
          id: 'ug-truth',
          title: '4.1 Customer truth tables',
          blocks: [
            {
              type: 'para',
              text: 'A truth table is confirmed experience per customer: a mapping from refdes pattern to category and package (for example, refdes starting with R means resistor for customer Aurora). A truth hit during matching raises category confidence and reorders candidates.',
            },
            {
              type: 'para',
              text: 'Outside of matching, the truth table is also used to check matching results: when a truth record hits the refdes of a row, is the top candidate what the record says? The "Truth-table check" tab of "Reports & Delivery" checks the real matches, and the pre-publish simulation checks both the baseline and the draft (see Rule versions).',
            },
            {
              type: 'para',
              text: 'The expected material is only used to check results by default and takes no part in matching: when a truth record hits the refdes of a row, matching still only raises or lowers the candidates by the category of the record, and only the check looks at whether the top candidate of the row is the expected material. The bulk import can carry an expected-material column (the column headed 期望物料; without it everything is as before): the cell holds a material code, or a manufacturer PN that maps to exactly one material in the library - a material code resolves whether it is the AB code or the code from before the conversion. A row with an empty cell is imported as before, without an expected material. A cell that names no material, or a PN that maps to several materials so that the one meant cannot be told, keeps its row out of the import; the reason is on the detail page of the import job, under "Committed statistics" (invalid is the number of rows not written, and issues lists the first 50 reasons with their row numbers). To make matching use the expected material after all, open "Rules → Matching profiles" from the sidebar and enter a value above 0 for "Truth expected material score": rows hit by the truth table then get the expected material of the record as a candidate at that score, and it competes with the other candidates; on the rows where it ranks first, the truth-table check is no longer an independent check.',
            },
            { type: 'note', text: 'The signature (customer|refdes pattern|category|package) is maintained by the system. Truth entries affect later matches only; existing results do not change.' },
            {
              type: 'steps',
              items: [
                'Open "Customer Truth Tables" and click a customer chip to see that customer\'s entries (the number on the chip is the count).',
                'Add an entry: fill in the refdes pattern (such as R\\d+ or R), the category (such as resistor) and, optionally, the package.',
                'Edit a row in place to change the mapping, and search for a material code to bind it as the expected material.',
                'For a customer that is not in the system yet, click "New customer" (the code is generated when left empty).',
                'Bulk import: upload a truth-table Excel through "Administration → Import jobs" (columns: customer name, refdes pattern, category, package, and optionally an expected-material column, see below).',
              ],
            },
          ],
        },
        {
          id: 'ug-regex',
          title: '4.2 Regex operators',
          blocks: [
            {
              type: 'para',
              text: 'Operators normalize the many ways customers write specifications into standard parameters: 2N2 = 2.2 nF, 22K2 = 22.2 kΩ, 3V3 = 3.3 V, ±1% = tolerance F. Operators belong to a rule version and can be enabled, disabled and tested.',
            },
            {
              type: 'table',
              head: ['Operator name keyword', 'Parameter type', 'Example'],
              rows: [
                ['电阻 (resistance)', 'Resistance', '22K2 → 22.2 kΩ'],
                ['容量 (capacitance)', 'Capacitance', '2N2 → 2.2 nF'],
                ['电压 (voltage)', 'Voltage', '3V3 → 3.3 V'],
                ['公差 (tolerance)', 'Tolerance', '±1% → F'],
              ],
            },
            {
              type: 'para',
              text: 'Voltage units: a voltage written as alternating current (275VAC, AC 220V) is normalized to VAC, VRRM is kept as written, and everything else (100V, 100VDC, 3V3) becomes VDC. When matching, VDC and VRRM are compared by value as one parameter, while VAC is a separate quantity. Capacitance and inductance units are case-insensitive (2.2UF is read).',
            },
            {
              type: 'note',
              text: 'Operators are editable in draft versions only. A published or archived version is locked; use "Copy to new draft" to change operators. Built-in extraction covers the common formats; operators fill the gaps.',
            },
            {
              type: 'steps',
              items: [
                'While adding or editing an operator, the "Pattern preview" below the form updates as you type: it highlights the match in each sample line, lists the captured groups and shows what the operator extracts at import.',
                'The operator type is inferred from the keyword in its name. An operator whose name has no keyword is treated as a generic regex and skipped at import; operators of type "package" are not written to the parameter hints today either. The preview flags both cases.',
                'Saving runs a timing check on the pattern: a regex that backtracks heavily (for example nested quantifiers such as (a+)+) is rejected.',
              ],
            },
          ],
        },
        {
          id: 'ug-versions',
          title: '4.3 Rule versions',
          blocks: [
            {
              type: 'para',
              text: 'Rules (classification, operators, package aliases) are isolated per version. A matching run reads exactly one published version, so the version recorded on a run always describes the rules it used.',
            },
            {
              type: 'para',
              text: 'Published and archived versions, and the rules in them, cannot be modified. To adjust rules, select one or more versions and click "Copy to new draft" ("Merge other versions…" for several) to create a new draft, change the draft, then publish it. A draft can be published only when it contains all three kinds of rules — classification, package and operators; otherwise the reason is shown under the version code.',
            },
            {
              type: 'table',
              head: ['State', 'Meaning'],
              rows: [
                ['Draft', 'Editable. Before publishing, a simulation can compare its effect with the version in use. Can be published only when it contains classification, package and operator rules; otherwise the reason is shown under the version code.'],
                ['Published', 'Locked. The most recently published version is used by new conversions; older published versions stay available for traceability.'],
                ['Archived', 'Retired. It is no longer used and cannot be edited; it is kept for the history of matching runs, and its rules can be reused by copying it as a new draft.'],
              ],
            },
            {
              type: 'steps',
              items: [
                'Select one or more versions and click "Copy to new draft" (or "Merge other versions…") to create a new draft that combines their rules.',
                'Adjust operators in the draft version.',
                'Publish the draft. This takes the "Rule versions: copy, merge, publish, archive" permission (among the preset roles, only the system administrator has it).',
                'Archive the previous published version when it is no longer needed.',
              ],
            },
            {
              type: 'para',
              text: 'Simulate before publishing: to know whether a draft raises or lowers the match rate and which rows change, click "Run simulation" on the page of the draft version (it takes the "Rule versions: copy, merge, publish, archive" permission and is greyed out when there is no published version to compare with or no comparable BOM). In the dialog pick the baseline (leave it empty for the version in use right now) and the samples: the fixed sample list an administrator set in the system settings (when one is set, the gate accepts only simulations made with it), the latest three BOMs you can reach, or BOMs you tick yourself ("Choose BOMs", at most 20). The computation runs in the background, every row with both versions, and is read-only: it writes no candidates, changes no matching result and touches no review decision already made. When it is done the dialog shows the match rate on both sides and the change, the number of rows per kind of difference (gained hit, lost hit, top pick changed, score changed, unchanged), the gate verdict, and a "Row differences" link when some rows differ; every row there links back to its BOM. The dialog also checks both sides against the truth tables of the sample customers: how many rows the truth table hits and how many of them can be checked, and for the baseline and the draft each how many rows agree, have a category conflict, have no candidate, have a top pick other than the expected material or cannot be checked. The first 50 mismatching rows are listed (row number, refdes, what the truth record says and the result on both sides), and each links back to the row in its BOM.',
            },
            {
              type: 'para',
              text: 'Every simulation leaves a "Simulation record" (who ran it, when, which BOMs, how many rows, both match rates and the row counts per kind of difference) under "Simulation runs" in the Rules group of the admin panel; the row diffs are under "Simulation row diffs", filtered by record; all the rows that mismatch the truth table are listed there as well, with the kind "Truth-table mismatch", and the row number of every row there links back to the row in its BOM. The action bar of the draft version page shows the verdict of the latest simulation and whether it still counts. Two limits: one simulation compares at most 5,000 rows and rows beyond that are not compared (the dialog says so); at most the 2,000 most severe row diffs are kept and at most 2,000 rows that mismatch the truth table, while the exact counts per kind still go onto the record. Each row takes about 17 ms, so a few hundred rows take seconds and the 5,000-row limit about a minute and a half. The simulation covers the matching step only: regex operators take effect at import time, so after changing operators in a draft, re-import the samples first. Copying a version verbatim into a draft can also show "score changed" on a few rows: when one priority holds several classification rules with different output categories, which one applies first depends on the order of the rules in the database, and that order changes on copy.',
            },
            {
              type: 'para',
              text: 'Simulation gate: an administrator can switch it on under "System settings" ("Check the simulation gate before publishing a rule version", off by default) together with the allowed drop ("Maximum allowed match rate drop (percentage points)", 0 by default: any drop blocks). With the gate on, publishing needs a simulation that still counts: the rules of the draft were not changed after it, its baseline is the version in use right now, and when a fixed sample list is set it was made with that list. When they do not line up, the page of the draft says that a new simulation is needed. When the gate fails, "Publish" stays clickable and the confirmation dialog says where it fails (the match rate on both sides and how many rows lost their hit); someone who is sure writes a reason (at least 5 characters) and overrides. The reason, the simulation it was based on and the override are recorded on the version and written to the audit log.',
            },
            {
              type: 'note',
              text: 'Single-file imports of legacy rule files cannot be published on their own; merge them into one draft first. Publishing and archiving take the "Rule versions: copy, merge, publish, archive" permission and are audited. Which permissions a role grants is configured by a system administrator under "Roles" in the admin panel.',
            },
          ],
        },
        {
          id: 'ug-my-rules',
          title: '4.4 My regex rules',
          blocks: [
            {
              type: 'para',
              text: 'Besides the shared operator library, every user can keep personal regex rules and name the customers they apply to. When that user uploads a BOM for one of those customers, the rules run during parsing, ahead of the shared operators: whenever the built-in extraction misses a parameter, the rules written here for that customer are tried first.',
            },
            {
              type: 'steps',
              items: [
                'Open "Rules → My regex rules" and click "New rule".',
                'Enter a name that contains a parameter type keyword (for example 工作温度范围), the pattern and the flags.',
                'Paste a few descriptions from a BOM into the "Pattern preview" (one per line) and confirm the matched text and the "Extracted at import as" value.',
                'Open "Applicable customers" and pick the customers. Selecting none means every customer you can upload for.',
                'Saved rules apply to new uploads. Existing BOMs pick them up after "Re-parse" on the BOM detail page.',
              ],
            },
            {
              type: 'note',
              text: 'Regular users can only pick customers within their own scope and can keep up to 50 rules. Administrators and material engineers can switch to another user on the same page and maintain rules on their behalf; auditors have read-only access.',
            },
          ],
        },
        {
          id: 'ug-benchmark',
          title: '4.5 Benchmarks and rule quality',
          blocks: [
            {
              type: 'para',
              text: 'The "Benchmarks & rule quality" view in the admin panel (/admin/benchmark, it takes the "Open the admin panel" permission) puts "how good are the rules" on one page:',
            },
            {
              type: 'list',
              items: [
                'Golden benchmark: a locked set of samples checked on every matching run — the gate "passed" when the actual results match the expectations and the match rate is not below the locked baseline, otherwise "failed". Look at it before touching the rules.',
                'Confidence grades and unmatched reasons of the last 15 matching runs: how many rows were high, medium and low confidence and how the unmatched reasons distribute, which tells whether the problem is "no match" or "a match with little confidence".',
                'Classification rule effectiveness: for every rule, how many times it was hit and how many of the top candidates it produced were confirmed by hand and how many were overridden, sorted by overrides. A rule with a high override rate either matches too broadly or sorts into the wrong category, and is the first thing to change in the next round. "Overridden" only counts the latest manual decision of each row: a rejection, a manual bind to another material or the choice of another candidate all count.',
              ],
            },
            { type: 'note', text: 'These figures come from the same code as the simulation before publishing and the benchmark gate in continuous integration.' },
          ],
        },
      ],
    },
    {
      id: 'ug-admin',
      title: '5. Administration',
      sections: [
        {
          id: 'ug-admin-jobs',
          title: '5.1 Import jobs',
          blocks: [
            {
              type: 'para',
              text: 'Import jobs are listed in the admin panel (sidebar: "Administration → Import jobs"): each job shows a status badge and its failure reason, and can be filtered by status, type and time; open a job to retry it. The "Data Import" panel above the list uploads rule, truth table, material and price data files (for price data, pick the type first and "Download template" appears). A failed job shows its failure reason at the top of the detail page, with the stack trace collapsed below it.',
            },
            {
              type: 'para',
              text: 'A wrong import can be rolled back (this takes the "Import jobs: rollback" permission): in the admin panel, open the job and, under "Job actions", click "Roll back this import". It deletes the BOM created by the import together with its rows, matching records and conversion result, or the draft rule version the import created. The source file is kept. A BOM that already has manual reviews cannot be rolled back; truth table and material library imports update existing records and cannot be rolled back, and a price data import only creates and never changes, so it cannot be rolled back either (if the wrong file went in, delete or archive the records in the back office).',
            },
            {
              type: 'para',
              text: 'Regular users follow their own uploads under "Recent jobs" on the BOM conversion page and can open the job detail from there. The full job list takes the "Open the admin panel" and "Import jobs: view" permissions (with the preset roles: system administrators, material engineers and read-only auditors).',
            },
          ],
        },
        {
          id: 'ug-admin-users',
          title: '5.2 Users and roles',
          blocks: [
            {
              type: 'para',
              text: 'Accounts holding "Users: manage" create users, assign roles and limit a user to specific customers. What a role may do and how much data it sees is decided by its permission points and data scope, maintained under "Roles" in the admin panel — adding a role takes no code change. You cannot disable or change your own account here. Changes are written to the audit log.',
            },
            {
              type: 'steps',
              items: [
                'An account holding "Users: manage" creates accounts under "Users" in the admin panel and assigns roles.',
                'For regular users, tick the customers they may access (the customer scope controls which BOMs and materials they see).',
                'An account can be enabled and disabled at any time; nobody can disable or demote their own account. The permissions of the four preset roles are listed under "Roles" in the admin panel.',
              ],
            },
          ],
        },
        {
          id: 'ug-admin-audit',
          title: '5.3 Audit logs',
          blocks: [
            {
              type: 'para',
              text: 'Key operations are recorded with who performed them: rule changes, manual reviews, uploads, exports and downloads, re-runs and re-parses, retries, and user management. In the admin panel, filter by module, action, user and date range; "System" lists background tasks. Open an entry to compare the data before and after the change, field by field.' },
            { type: 'note', text: 'Audit entries cannot be changed or deleted. Administrators and auditors can read them.' },
          ],
        },
        {
          id: 'ug-admin-ops',
          title: '5.4 System settings and the ops console',
          blocks: [
            {
              type: 'para',
              text: '"System settings" in the admin panel is the one configuration shared by the whole site. Everyone who can open the admin panel can read it; changing it takes the "Roles: manage" permission (only the System Administrator among the preset roles). Every save is audited and takes effect right away: site name, default review SLA (used for customers without a time limit; off by default), read notification retention, whether self-registration is allowed, whether automatic carry-over on upload is allowed, whether IM push is enabled, the maintenance notice (shown in a banner under the header on every workbench page when filled in), and the four data maintenance settings: the orphan object grace period (7 days by default), whether daily maintenance reclaims orphan objects automatically (off by default), and the retention of dispatched job outbox rows and delivered webhook delivery logs (30 and 90 days by default; 0 keeps them forever).',
            },
            {
              type: 'para',
              text: '"Platform ops & diagnostics" on the admin panel home page opens the ops console (/admin/ops): app version, migration count, storage used and dependency health; waiting, active, delayed, completed and failed counts for each of the six queues (import, matching, export, quotation, notification, maintenance) plus recently failed jobs — a failed job can be retried ("Import jobs: retry") or removed ("Data: maintain"), and each operation is audited; storage per file type; Node and PostgreSQL versions, Redis and object storage connectivity, and the most recent migrations. The "Capacity and multi-instance" panel on the ops console (since v2.36.0) shows the database connection limit and counts by state, the per-process pools and the estimated number of processes, login sessions (active / expired) and multi-instance readiness items. The "Capacity and session trend" panel on the ops console (since v2.39.0) shows daily capacity snapshots for the last 14 days (the worker checks every 5 minutes after startup and records one row on the first run of the day): peak connection usage, peak expired sessions, alert level (80% warning and 95% critical by default; thresholds are in System settings) and per-day rows (current / limit connections, usage percentage, sessions total and expired, processes that fit), with a CSV export.',
            },
          {
            type: 'para',
            text: 'The ops console also has "Look up a request error by tracking ID": when an API answers that the request could not be completed, the response carries a tracking ID (requestId in the body, or the x-request-id header). Enter the tracking ID and click "Look up" to see which API it was (method and path, without the query string), when, the status code, the message and the stack, which signed-in account it happened to and the app version at the time; "All records" opens the request error records of the admin panel (System group, read-only). Below the input the latest 20 records are listed, and each tracking ID opens its record. The tracking ID is case-insensitive; a malformed ID and an unknown one each get one sentence. Common reasons why nothing is found: the record predates the upgrade to this version, it is past the 90-day retention period, or the database was unavailable when the error happened so nothing was stored — the server log still has it under the tracking ID. The message and the stack in the record are the redacted form; the request body, query string and headers are not recorded.',
          },
          ],
        },
        {
          id: 'ug-admin-integrations',
          title: '5.5 Integrations desk (API keys, webhooks and external connections)',
          blocks: [
            {
              type: 'para',
              text: 'The integrations desk of the admin panel (/admin/integrations) puts everything that faces outward on one page. Everyone who can open the admin panel can read it; issuing and revoking keys and changing quotas takes the "Roles: manage" permission (only the System Administrator among the preset roles), and each action is audited. The labels of the desk follow the admin language; the names in this section are the ones shown in the English admin panel.',
            },
            {
              type: 'table',
              head: ['Section', 'Content'],
              rows: [
                ['API keys', 'Keys issued to programs calling the open API. The table only shows the prefix; the full key is shown only once, when it is issued. Issuing takes a name, scopes, a per-minute rate limit and a daily conversion quota, and the key can be bound to another account; afterwards the daily quota can be adjusted and the key revoked right in the table'],
                ['API usage', 'Daily totals of the last 7 days, requests per endpoint and a per-key breakdown; the "Alerted today" column of the key table lists the quota thresholds the key owner was already reminded of today. "Export last 30 days (CSV)" takes the "Open the admin panel" permission'],
                ['Outbound webhook subscriptions', 'Subscriptions to job finished, export finished, external sync and other events. The test push sends one test payload to the subscription being tested only, and the button shows right away whether it was delivered; it is refused while the subscription is disabled'],
                ['Recent deliveries', 'Status, HTTP status code, attempts and duration of every delivery; failed ones can be replayed one by one or in bulk'],
                ['External system connections', 'Odoo PLM / Jira / Confluence connections. Only the name of the environment variable holding the credential is stored, never the secret; the connectivity test really authenticates once in live mode'],
                ['Two-way traceability ledger', 'The correspondence and result of every sync between an internal BOM and a record in an external system'],
              ],
            },
            {
              type: 'para',
              text: 'The top of the page links to the OpenAPI specification, connection management, subscription management and the ops console, and shows the health of the external connections over the last 24 hours. Key owners see their own usage under "My API usage" on the account security page. The daily conversion quota only counts the conversion endpoints: when the usage reaches the alert thresholds (80 % and 100 % by default) the owner gets an in-app notification and an email; once the quota is used up the conversion endpoints answer 429 (Retry-After holds the seconds until the quota resets) and recover the next calendar day.',
            },
          ],
        },
        {
          id: 'ug-admin-maintenance',
          title: '5.6 Data maintenance',
          blocks: [
            {
              type: 'para',
              text: '"Data maintenance" on the admin panel home page reconciles object storage with the stored-file registry: a storage overview (object and registry record counts and bytes, orphan and missing object counts), and after "Scan now" the statistics per file type, the 20 largest orphan objects, and the records whose object is missing or whose size does not match. Both seeing the results and starting a run take the "Data: maintain" permission (System Administrator and Material Engineer among the preset roles).',
            },
            {
              type: 'note',
              text: 'Reclaiming orphan objects cannot be undone: the button appears only when there is something to reclaim, and it opens a confirmation dialog that states how many objects and how many bytes will be deleted before anything starts. Only objects past the grace period that no stored file references are deleted. "Prune now" only removes dispatched job outbox rows, delivered webhook delivery logs, maintenance runs that finished 90 days ago and request error records older than 90 days; audit logs, candidates, manual decisions and import jobs are never pruned. Expired login sessions (past expires_at) are deleted in the same run (cleared at expiry, not a system setting).',
            },
            {
              type: 'para',
              text: 'Scans, sweeps and prunes run as background jobs; the page only starts them and refreshes itself every 3 seconds while runs are queued or executing. There is also an automatic run every day at 03:30 (reconcile, sweep or not according to the settings, prune by retention), and an audit entry is written only when something was actually deleted.',
            },
          ],
        },
      ],
    },
    {
      id: 'ug-ref',
      title: '6. Reference',
      sections: [
        {
          id: 'ug-faq',
          title: '6.1 FAQ',
          blocks: [
            {
              type: 'table',
              head: ['Question', 'What to do'],
              rows: [
                ['A BOM has many rows without candidates', 'Bind materials by hand, maintain the truth table for the customer, or import more package and classification rules and publish a new version.'],
                ['A conversion finished but rows are invisible', 'Use the pager below the table or the status filter; large BOMs show 100 rows per page.'],
                ['Publishing is disabled', 'The draft lacks one of the three rule kinds; the reason is shown under the version code. Merge with another version to complete it.'],
                ['Buttons are disabled after publishing a version', 'Published versions are locked. Copy the version as a new draft and edit the draft.'],
                ['I cannot open an administration page', 'The role does not allow it; ask a system administrator.'],
                ['The password was right but another code is asked', 'The account has two-factor authentication on: enter the 6-digit authenticator code or one backup recovery code. With the phone lost, ask an administrator holding "Users: manage" to turn it off in the admin panel, see "Account security"'],
                ['"Preferred matching profile" or "Require review attention" seems to have no effect', 'Both take effect, each with a precondition. The preferred matching profile only applies when no matching profile is given explicitly: if one is picked on the upload page, bound by the conversion profile or picked when re-running, that one is used - to let the preference apply, leave the matching profile on "profile / default". Require review attention does not change matching results; it changes review: confirming a substitute asks for a written reason first, and batch or one-click confirmations without a reason leave the substitute rows for row-by-row handling. To stop substitutes from being recommended, use Strict manufacturer PN'],
                ['The BOM detail page has no "Push to Odoo" or "Sync Jira" buttons', 'The customer has no active external connection, or the account lacks the "BOM: export" permission (then only the existing traceability badges are shown)'],
                ['The automatic sync did not run', 'Check that "Auto-sync after conversion" is on for the connection, the connection is active and the Worker is running; the result is on the sync panel of the job detail page'],
                ['The scheduled report was not sent at its time', 'First check that the Worker is running (scheduled reports are sent by the Worker), then whether the mail provider is still mock'],
                ['The reports show nothing but zeros', 'The account has no customer scope, or there really is no data in the window; try a larger time window'],
                ['The dates of the per-day table are one day off', 'Dates are grouped by UTC, so a conversion after 20:00 Beijing time counts towards the next day'],
                ['I want to submit a material change request', '"New request" on the Change requests tab of the material data governance page, or "Request a change" / "Request deactivation" in the header of the material detail page; another person with "Materials: edit" decides it'],
                ['The "before" of an approved change request is not what I saw when I submitted it', '"Before" is the value of the material at the moment of approval: when somebody changed the field directly in the meantime (or another request was approved first), the newer value is the one stored. Requests approved before the upgrade did not store the values from before the change and show the proposed values only; look the material up in the audit log for their earlier values'],
                ['An API call returns 429', 'The key\'s per-minute rate limit or daily conversion quota was exceeded: retry later (the daily quota resets with the calendar day of the statistics time zone); ask an administrator to raise the quota in the integrations desk'],
                ['Can a merged or split BOM be re-parsed', 'No: it has no source file of its own. For traceability, look at the origin information kept on the new BOM'],
              ],
            },
          ],
        },
        {
          id: 'ug-glossary',
          title: '6.2 Glossary',
          blocks: [
            {
              type: 'table',
              head: ['Term', 'Meaning'],
              rows: [
                ['BOM', 'Bill of materials: the parts list delivered by a customer.'],
                ['Candidate', 'A material from the library proposed for a BOM row.'],
                ['Manual review', 'An engineer confirming, rejecting or binding the material of a row.'],
                ['Rule version', 'A versioned set of classification rules, package aliases and operators.'],
                ['Truth table', 'Confirmed refdes → category/package mappings per customer.'],
                ['Operator', 'A regular expression that extracts a parameter from a description.'],
                ['Staging', 'The checked-but-not-yet-committed rows of an import.'],
                ['Audit log', 'Append-only record of who did what and when.'],
                ['Project', 'A group of BOMs under one customer (a model or a project); a project has several revisions and can group, filter and compare its latest two'],
                ['Four-eyes approval', 'A second person must approve before delivery when the customer requires it; until then export, download and delivery packages are blocked'],
                ['Delivery package', 'The three-sheet workbook generated on the BOM detail page (delivery result, match quality report, unmatched and to-be-stocked list); every generation adds a row to the delivery ledger'],
                ['Export template', 'A configuration of custom export columns and worksheets, maintained in the visual designer'],
                ['Conversion profile', 'Bundles an import profile, a matching profile and an export template so they can be applied in one click at upload'],
                ['Webhook', 'The HTTP request AutoBOM pushes to a subscriber when an event happens, signed with HMAC-SHA256'],
                ['API key', 'The credential for calling the open API, carrying scopes, a per-minute rate limit and a daily conversion quota'],
              ],
            },
          ],
        },
      ],
    },
  ],
}
