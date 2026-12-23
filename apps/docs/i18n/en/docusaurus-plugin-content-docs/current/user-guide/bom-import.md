---
title: Uploading BOMs and Import Jobs
description: What each option means when you upload a customer BOM, the recent jobs list, and the job detail page
sidebar_position: 4
---

import { AppLink } from '@site/src/components/AppLink';

The <AppLink to="/bom-import">BOM Conversion</AppLink> page is the starting point of the whole pipeline. Choose a customer, upload a file, and leave the rest to the background queue.

## Upload form {#form}

| Field | Description |
| --- | --- |
| Customer | **Required**. The drop-down lists only the customers you have permission for |
| BOM file | `.xlsx` or `.xlsm`, at most 50 MB per file |
| Arrangement | How the customer's spreadsheet is laid out. "Column layout: PN / manufacturer info" is the most common (one component per row). "Row layout: PN1 / PN2 / PN3" is for spreadsheets laid out horizontally. "Column layout with merged cells" first splits merged cells |
| Match mode | "Performance parameters first" compares parameters before part numbers, and suits customers whose parameters are written in a standard way. "MPN first" first looks for an exact hit on the manufacturer part number, and then falls back to parameters |
| Material library | Which material library this BOM is matched against: the system library, or a library you created yourself (when you have one, the most recently changed is preselected). The candidates come only from the chosen library; later reruns keep it by default. See [Material Search › My material libraries](/user-guide/materials#libraries) |
| Import profile | "Auto" means the customer's default profile is used. If an engineer has created several profiles for this customer (for example English headers or multi-board headers), you can pick one here |
| Enable gear candidate hints | When the algorithm finds no candidate, it gives hint candidates based on the nearest gear, for manual reference only |
| Review priority | Optional. The priority this BOM gets when it enters the [review queue](/user-guide/review-queue) after conversion; the default is "Normal" |
| Review due date | Optional. Enter it in your own time zone. When the customer has a review time limit and this is left empty, the due date is computed from that limit once matching finishes |
| Project / model | Optional. A grouping label of at most 100 characters, used to filter the BOMs of one project in the queue |

After you click "Upload & convert", the job enters the queue immediately and the page shows the message "Job created and queued for BOM conversion."

## Try a sample file {#samples}

When you have no BOM at hand, the upload form has a "Try a sample file" block. The drop-down lists the sample BOMs bundled with this deployment: "Recommended samples" come first, with their row counts and what each one suits; the rest are grouped by folder.

1. Pick a sample and click "Use it". The page shows "Selected sample: …", and the file field is no longer required. Recommended samples come with the customer they belong to: once one is picked, the customer drop-down switches to it and the page says so under the selected sample; pick another customer yourself if you want a different one.
2. Click "Preview parsing before upload" first if you like.
3. Click "Upload & convert". From here on it is the same path as a manual upload — import, duplicate check and audit: the same sample is imported only once per customer, and uploading it again shows "A BOM with the same hash already exists; duplicate business data creation is skipped."

"Download this sample" saves the file to your computer, which is handy when you want to look at the spreadsheet first. "Use my own file" clears the selected sample and returns you to a manual upload.

The sample files live in a directory on the server, by default the sample data pack `samples/bom` in the repository (the environment variable `AUTOBOM_SAMPLE_BOM_DIR` changes it). Which ones are recommended and which are left out is written in `samples.json` in that directory; only `.xlsx` and `.xlsm` files are listed, and folders are searched up to four levels deep. The sample data pack ships with the repository and with the production image: it holds four fictional sample BOMs (every customer, manufacturer and part number is made up), and all four of them are recommended. Three are preloaded into the demo data; the fourth (the multi-MPN IO board from Lakeshore Controls) is not and is left for you to import: picking it switches the customer to the customer it belongs to. To use your own files as samples, put the workbooks and a `samples.json` into a directory and point the environment variable at it; when the directory holds no workbooks, the block does not appear on the upload page.

## Pre-upload parse preview and visual import profiles {#preview-and-profiles}

Before clicking "Upload & convert", click **"Preview parsing before upload"** right after selecting a file: the server runs the exact same parse pipeline used by the worker in memory and shows the detected sheet, header row, first 10 normalized rows, and any rows skipped by filter rules (nothing is stored and no job is created).

When a customer uses non-standard headers, multiple sheets, total/DNP rows, or omits the quantity column, you no longer have to hand-write JSON in the admin panel — open "Rules → <AppLink to="/import-profiles">Import profiles</AppLink>" from the sidebar:

- **Live preview on a real file**: pick a sample BOM to detect sheets and header rows and get one-click suggested column mappings.
- **Column mappings and cleanup**: map any raw columns (first non-empty priority or concatenation) to the 11 standard BOM fields, with optional regex find/replace and fallback values.
- **Row filters**: one-click presets to skip total/subtotal rows and DNP / NC / not-fitted rows, plus empty-column, keyword, and regex filters.
- **Derived and required fields**: derive quantity automatically from RefDes counts (`R1,R2` → 2, `C1-C4` → 4), mark required standard fields, and set a single customer default.
- **Backwards compatible**: legacy five-column JSON profiles continue to work unchanged; setting a new default clears any previous default for that customer.

## One-click conversion profiles {#conversion-profiles}

When a customer uses a recurring combination of "Import profile + Matching profile + Export template", open "Rules → <AppLink to="/conversion-profiles">Conversion profiles</AppLink>" from the sidebar to bundle the three steps into one named profile (each step is optional and falls back to the customer/global default when left empty).

After selecting a customer in the upload form, pick a conversion profile to auto-fill all three step selectors; you can still override any individual step before submitting (changing the matching profile or the export template on its own switches the conversion profile back to "Auto"). The background worker runs the full chain (import spec → matching profile → custom export template), records the applied chain in the job detail page, and carries it over automatically on re-parse and retry.

With "No profile" nothing is applied and each step uses what you picked, or its own default: the import profile falls back to the customer's default profile; the matching profile resolves as "the customer's preferred matching profile → the customer's default enabled profile → the global default enabled profile → the system default policy"; the export template resolves as "the customer's preferred template → the customer's default enabled template → the global default enabled template → the traditional 30 columns". The same happens when no profile is picked and the customer has no default one.

:::note Who can upload
Regular users can upload only for customers within their own customer scope. Uploads outside the scope are rejected with a reason. Read-only Auditors cannot upload.
:::

## Recent jobs {#recent-jobs}

"Recent jobs" below the form lists the jobs you triggered most recently. Click "Detail" to open the job detail page. This section is also open to regular users, and it is their entry point for following job status.

## Job detail page {#job-detail}

| Section | Content |
| --- | --- |
| Status card | Job status, job type, retry count, and who triggered it |
| Basic information | Job ID, source file name, SHA-256, object storage location, and created and updated time |
| Related data | The generated BOM (click to open its detail), BOM status, and number of committed rows |
| Conversion result | The "Download result" button and the export file ID |
| Sub-BOM references | Only on re-parse jobs: how many sub-BOM references were carried over from the rows of the original BOM (with a link back to the original), and for each one that was not, which line of the original BOM it was on and why; a reference that was not carried over has to be set again on the new BOM, see [Sub-BOMs (multi-level BOMs)](/user-guide/bom-detail#sub-bom) |
| Staging statistics | Total rows, valid rows, invalid rows and skipped rows in the parse stage, and the list of problems |
| Committed statistics | Matching run, number of rows with a candidate, number of rows to review, the import profile used, the match mode, the rules used, and so on |
| Error details | The reason for the failure or cancellation, listed one by one in the order of occurrence |

The **"Retry job"** button is open only to administrators and Material Engineers, and is available only when the job has failed or been cancelled.

## De-duplication and idempotency {#idempotent}

- When a file with the **same content for the same customer** is uploaded again, it is not imported again, and the API returns "A BOM with the same hash already exists". To parse it again, use "Re-parse" on the BOM detail page.
- **Background data imports** (rules, materials, truth tables) are de-duplicated by file hash in the same way, so you can run them repeatedly without worry.

## Projects and customer preferences {#projects-and-preferences}

The project picked in the upload form ("Project") links this BOM to a project (model) under **Projects** (`/projects`) in the workbench sidebar; the project list, the project detail page and the customer preferences are described in [Projects and customer preferences](/user-guide/projects). What matters for uploading:

- Selecting a project during BOM upload syncs the BOM's project label, and renaming a project updates all linked BOMs. The review queue (`/review`) filters by project, and the project detail page (`/projects/{id}`) links to an upload form with the project prefilled.
- The upload form also offers automatic carry-over (the check box reads "Automatically carry over human review decisions from the previous BOM in this project for unchanged rows"): once matching finishes, the decisions of the unchanged rows are carried over from the newest completed BOM of that project.
- Customer preferences are kept on the "Customer preferences" tab and apply to later uploads: the **preferred export template** (used when no template is given, resolved as customer preference → customer default → global default → system default), the **preferred matching profile** (used when the upload picks no matching profile of its own and the conversion profile binds none, resolved as the customer's preferred profile → the customer's default → the global default → the system default), the **substitute policy** ("Strict manufacturer PN" matches by the truth table and the manufacturer PN only; "Require review attention" asks for a written reason before a substitute is confirmed), the **preferred brands** (applied when the matching profile defines no preferred manufacturers of its own), the **review SLA (hours)** and **four-eyes approval**. See [Projects and customer preferences · Customer preferences](/user-guide/projects#preferences).

## Common causes of failure {#failures}

| Error message | Cause and fix |
| --- | --- |
| No BOM data rows were recognized in the file | The headers could not be recognized. Check that the headers contain columns such as reference designator, part number and description, or create an [import profile](/user-guide/rules#profiles) for this customer |
| Unsupported file type | Only `.xlsx` and `.xlsm` are supported. Save the file as one of these two formats |
| The workbook cannot be read: the file may not be a valid Excel workbook (.xlsx or .xlsm), or it may be damaged | The file cannot be opened. Usually it is a file in some other format that was renamed to `.xlsx`, or a damaged workbook: open it in Excel, save it as `.xlsx`, and upload that |
| Your account cannot convert BOMs for this customer | This customer is not in the customer scope of your account. Ask an administrator to grant access |
| File exceeds the size limit | Split the file, or adjust the environment variable `BOM_UPLOAD_MAX_BYTES` |
