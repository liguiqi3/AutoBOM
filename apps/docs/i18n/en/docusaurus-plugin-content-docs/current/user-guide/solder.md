---
title: Solder view
description: "A soldering aid: upload pick-and-place files (optionally with a BOM and a board outline) or an InteractiveHtmlBom export page, then tick off soldering progress row by row against the interactive board view"
sidebar_position: 9.5
---

import { AppLink } from '@site/src/components/AppLink';

<AppLink to="/solder">Solder view</AppLink> is an aid for the soldering stage: it places the components of one board on an interactive board drawing, with the BOM rows grouped by value and package on the left and a zoomable, flippable board view on the right; you tick off one row after another as you solder, and the progress is kept per person. The entry sits in the Workbench group of the sidebar and requires the **Solder view: view** permission point.

## What it does {#what}

- **Solder against the board**: one row on the left (a group of references with the same value and footprint), and on the board all of that group's components light up together; clicking a component on the board selects the matching row in the table. Components on the other side light up as well — when the board hides them, their outline remains visible.
- **Progress is kept per person**: every account has its own soldered list for every board; ticking a row saves immediately, and a failed save reverts the change and says so. Progress is not a business record: a tick is a tick, unchecking simply removes the reference from the list, and there is no history.
- **Traceable sources**: the uploaded originals (pick and place, BOM, outline or ibom page) and the generated board data go to object storage and are registered in the file library; creating and deleting a board is written to the audit log.

## Supported inputs {#inputs}

One form on the upload page, with two ways to create a board — pick one:

| Input | Required | Formats | Notes |
| --- | --- | --- | --- |
| Pick and place | Required, instead of the ibom page | `.txt` / `.csv` / `.xlsx` / `.xlsm` | Altium Designer pick-and-place text. The header may name the reference column Designator / RefDes and the coordinate columns Mid X / Center-X / X; the file header should carry a Units declaration (without one, millimetres are assumed and a note says so); the layer column decides whether a row sits on the top or the bottom side (T, TopLayer, BottomLayer and so on); rows without a layer are treated as top side, with a note. A file without a footprint column still works: footprints come from the BOM sheet; without a BOM (or without that reference in the BOM) parts are drawn as placeholder boxes and one note says so; the board outline and pads are estimated from that footprint name. A `.txt` file is split on whitespace; comma-separated content is read as CSV. Several files can be selected at once (for example one per side); the rows are merged |
| BOM table | Optional | `.csv` / `.txt` / `.xlsx` / `.xlsm` | Adds value, footprint and notes to each reference. A Designator column is required; several references in one cell and ranges like `R1-R5` are both read; without a quantity column the count is the number of references |
| Board outline DXF | Optional | `.dxf` | The board shape. Only the ASCII text format is supported; units follow `$INSUNITS` in the file (millimetres or inches). Without an outline, a rectangle around the components, 3 mm out from their centres, is used |
| ibom export page | Optional (replaces the three inputs above) | `.html` | A page exported with InteractiveHtmlBom by someone else: only the board data inside it is taken, and the page itself is always rendered by this site's own template. Exports saved with compression cannot be read and are rejected |

Coordinates of both kinds are converted to millimetres; the direction of the Y axis is converted by the platform, so nothing needs to be flipped before uploading.

## Exporting from Altium Designer {#altium}

The pick-and-place file, the BOM and the board outline can all be exported straight from Altium Designer. The menu paths and dialog names below were checked against Altium's official documentation ("Preparing Assembly Data", "Preparing a BOM in the Report Manager" and "AutoCAD-DXF Import-Export Support"):

1. **Pick and place**: open the PCB and run `File » Assembly Outputs » Generates pick and place files` (or add an Assembly Output in an OutputJob). In the **Pick and Place Setup** dialog:
   - set **Units** to Metric;
   - tick CSV and/or Text under **Formats** (both parse);
   - enable the Center-X and Center-Y columns (the coordinates of the component centre);
   - the generated report carries the position, rotation and board side of every component, and the layer column is kept as is.
2. **Do not tick Y-Flip Bottom Side Components** (the Output Settings option that negates the Y values of bottom-side components): the platform reads top and bottom in one coordinate direction, and with the option on, bottom-side components come out mirrored vertically in the board view.
3. **BOM**: run `Reports » Bill of Materials` to open the Report Manager, make sure the Designator column is not folded away into grouping, then pick `MS-Excel (*.xls, *.xlsx, *.xlsm)` or `CSV (Comma Delimited)` in the File Format drop-down of **Export Options** and export. Several references in one cell (`R1, R2, R3`) and range notation both parse.
4. **Board outline DXF**: in the PCB editor run `File » Export » DXF/DWG` (or add an export output under "AutoCAD dwg/dxf PCB" in an OutputJob). In the **Export to AutoCAD** dialog pick DXF as the Format, set Units to Metric, and tick the layer that carries the board outline in the layer list below (usually a mechanical layer or the Keep-Out layer). The platform reads the LINE / ARC / CIRCLE / LWPOLYLINE / POLYLINE primitives of an ASCII text DXF; units follow `$INSUNITS` in the file (millimetres or inches; without a declaration or with an unrecognised value, millimetres are assumed and a note says so).

The official pages behind these steps: [Preparing Assembly Data](https://www.altium.com/documentation/altium-designer/preparing-for-manufacture/output-jobs/assembly-data), [Preparing a BOM in the Report Manager](https://www.altium.com/documentation/altium-designer/preparing-for-manufacture/output-jobs/bom-report-manager) and [AutoCAD-DXF Import-Export Support](https://www.altium.com/documentation/altium-designer/design-tools-interfacing/autocad-dxf-import-export).

## Uploading, and the board list {#upload}

1. In the "Upload a new solder board" form on the <AppLink to="/solder">Solder view</AppLink> page, fill in the title (optional; it defaults to the board name in the files or page) and the customer (optional; the drop-down lists the active customers within your customer scope).
2. Choose the files and click "Create board". Parsing runs synchronously inside the request (no queue, no waiting for the Worker); on success you land on the board page directly. Unrecognised formats, files over the size or reference limit and empty files show their reason in the form.
3. Below, "My solder boards" lists boards newest first: title, components, top, bottom, source (pick and place + BOM / pick and place / ibom page), customer, created, 20 per page. Accounts holding the **Solder view: upload & delete** permission point also get "Delete" in the actions column.

## The board workbench {#workbench}

Open a board and you get the row table on the left and the "Board view" on the right (the InteractiveHtmlBom viewer, embedded in this site's own page):

- **Left table**: columns Done (checkbox), Value, Footprint, References, Qty, Side. The toolbar has a search box (searches value, footprint or references, case-insensitive), a side filter (All sides / Top / Bottom) and a soldered filter (All / To solder / Soldered), plus the current progress (soldered / total references).
- **Keyboard**: `↑` `↓` move the current row (after filtering, only between the rows still visible); Space marks the whole current row as soldered or clears it. When focus sits in a text box, a button or a checkbox, Space is not intercepted (so it cannot un-tick something by accident).
- **Locating each other**: clicking a row — or walking into one with the keyboard — highlights that group on the board; clicking a component on the board selects the matching row and scrolls it into view.
- **Board view**: switch between front / both / back (F / FB / B); the settings menu holds dark mode, silkscreen, pad visibility and saving an image; the theme follows the light/dark switch in the page header. The view is generated from the pick-and-place data: it draws approximations of component bodies and pads (pads only for the two-pin parts whose size code is recognised), not the full graphics read from a PCB design file.
- **Split and full screen**: a vertical splitter sits between the table and the board view — drag it to resize the two panes (25%–75%), double-click to reset (table 46%), or focus it and use the arrow keys (2% each, 5% with Shift), Home / End for the ends and Enter to reset; the ratio is remembered in your browser. The "Full screen" button at the top right of the page puts the whole page into full screen so the table and the board view fill the window; click "Exit full screen" again or press Esc to return.
- **Import notes**: issues found while parsing (missing unit declaration, missing layer column, duplicated references, footprints whose size code is not recognised and so on) are collapsed into the "Import notes" list at the top of the page.
- **References only in the BOM**: references present in the BOM but missing from the pick-and-place file are listed on their own last row of the table (without a checkbox); they cannot enter the board view.

## Progress and deletion {#progress}

- One progress row per person and per board: a tick or an un-tick saves the whole list immediately (`PUT /api/solder/boards/{id}/progress`), and a failure rolls back and says so. Reading and writing your own progress only needs the **Solder view: view** permission point.
- Deleting a board needs the **Solder view: upload & delete** permission point and is limited to boards you created yourself (accounts whose data scope is "all" are the exception). Deletion reaches far: everyone's progress on that board is deleted with it; the original files and the board data in object storage remain and are handled by the storage reconciliation and orphan cleanup of the data maintenance console. A confirmation dialog names both consequences before anything is deleted.

## Permissions and data scope {#permissions}

| Permission point | What it allows | Built-in roles holding it |
| --- | --- | --- |
| `solder.read` (Solder view: view) | View solder boards, board details, viewer data and your own soldering progress (reading and writing your progress need only this one) | System Administrator, Material Engineer, Read-only Auditor, User |
| `solder.upload` (Solder view: upload & delete) | Upload pick-and-place files, BOM tables, board outlines or ibom pages to create boards; delete your own boards | System Administrator, Material Engineer, User |

The data scope follows the same rule as compare records: accounts with the "all" scope see everything; customer-scoped accounts see the boards of their customers; a board without a customer is visible only to the account that created it. Permission points are configured in [Administration › Roles and permissions](/user-guide/admin#roles); accounts and sign-in are described in [Accounts and sign-in](/user-guide/account).

## Limits and known gaps {#limits}

- A single file is limited to 10 MB, and a board to 20,000 references.
- The old `.xls` format is not read (when exporting the BOM from Altium, pick `.xlsx`, `.xlsm` or CSV as the file format); the file pickers of the pick-and-place and BOM inputs list the four formats the parser reads.
- Board outline DXF supports the ASCII text format only; a binary DXF is rejected.
- The board view has no tracks or nets: without an outline, a rectangle 3 mm around the components is used, and components whose footprint name has no recognisable size code are drawn as a 2 × 2 mm placeholder (the count is written into the import notes).
- `pnpm seed:demo` creates a fictional demo board (`ExampleWorks_ControlBoard_R03`, a good seventy references) for the trial account, so the live demo can show what Solder view looks like.

The endpoints behind the pages are listed in [Solder view API](/api/solder).
