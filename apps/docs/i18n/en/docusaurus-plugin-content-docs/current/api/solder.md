---
title: Solder view API
description: "Creating, listing, reading and deleting solder boards, per-account soldering progress, viewer data, and the viewer page route"
sidebar_position: 3.5
---

import { AppLink } from '@site/src/components/AppLink';

The endpoints behind the workbench's <AppLink to="/solder">Solder view</AppLink> pages. The permission points are `solder.read` (Solder view: view) and `solder.upload` (Solder view: upload & delete); how the pages use them is described in [User guide › Solder view](/user-guide/solder). Parsing runs synchronously inside the request (no queue); the original files and the generated board data go to object storage and are registered in the file library; creating and deleting a board is written to the audit log.

## Create a board {#create}

`POST /api/solder/boards` (`multipart/form-data`)

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `placements` | file, repeatable | Either this or `ibomHtml` | Pick-and-place files: `.txt` / `.csv` (the parser also reads `.xlsx` / `.xlsm`). One per side is fine; the rows are merged |
| `bom` | file | No | Solder BOM: `.xlsx` / `.csv` (the parser also reads `.xlsm` / `.txt`) |
| `outline` | file | No | Board outline DXF (ASCII text format only) |
| `ibomHtml` | file | Either this or `placements` | A page exported with InteractiveHtmlBom; exports saved with compression cannot be read |
| `title` | text | No | Board name; defaults to the file name or the name inside the page |
| `customerId` | text | No | Owning customer; the API does not check your customer range (the page's drop-down lists only enabled customers within your range), and an out-of-range customer ID still creates the board |

```json
{ "success": true, "id": "…" }
```

Parsing and building finish inside the request: counting the references, merging the BOM rows and the outline and generating the pcbdata all happen here, and the response carries the ID of the new board (the page moves on to the board page right away). Non-fatal findings from parsing (missing unit declaration, missing layer column, duplicated references and so on) are not returned in the response — they are stored in the board record's `warnings` field and come back with the detail endpoint.

| Status code | Reason |
| --- | --- |
| `401` | Not signed in |
| `403` | Without the `solder.upload` permission point |
| `413` | A file over 10 MB, or more than 20,000 references in total |
| `422` | Empty file, neither placements nor an ibom page, an unrecognised format, no references and no outline geometry parsed at all, or headers and structure of the BOM / DXF unreadable (the reason is the parser's own wording) |

## List {#list}

`GET /api/solder/boards?page={page}`

Lists only the boards the account can see, through the collection's data scope: 20 per page, newest first. Returns `docs`, `page`, `totalPages`, `totalDocs`; each entry carries `id`, `title`, `source` (`pick-place+bom` / `pick-place` / `ibom`), `createdAt`, `customerId`, `customerName`, `components`, `top`, `bottom`, `groups`, `createdBy`. The board data itself is not included. A `page` that is not an integer from 1 to 100000 returns `422`; not signed in `401`; without the `solder.read` permission point `403`.

## Detail {#detail}

`GET /api/solder/boards/{id}` (requires `solder.read`; the board must be within your data scope)

Returns the metadata and the left-table data, without the pcbdata body (viewer data goes through [pcbdata](#pcbdata)):

```json
{
  "success": true,
  "board": {
    "id": "…", "title": "…", "source": "pick-place+bom", "createdAt": "…",
    "customerId": "…", "customerName": "…",
    "stats": { "components": 73, "top": 65, "bottom": 8, "groups": 35, "withPads": 0 },
    "bbox": { "minx": 5, "miny": 5, "maxx": 95, "maxy": 75 },
    "rows": [ { "key": "…", "value": "10kΩ", "footprint": "R0603", "refs": ["R1", "R2"], "ids": [0, 1], "qty": 2, "layer": "F" } ],
    "refs": ["R1", "R2"],
    "doneRefs": ["R1"],
    "warnings": ["…"]
  }
}
```

`rows` are the rows grouped by value and footprint: `ids` are the indexes of each reference inside the pcbdata (used to highlight in the viewer); references present in the BOM but missing from the placements form their own row (`virtual` is `true`, `ids` empty). `refs` is the full list of references on the board (progress saves are intersected against it), and `doneRefs` is the soldered list of the current account. The statistics and the bounding box in the JSON above are the real numbers of the demo board (`ExampleWorks_ControlBoard_R03`). The first four numbers of `stats` come from what was stored when the board was built; `withPads` is always 0 for boards built today (only early ibom-source boards without stored statistics get it computed from the pcbdata).

A board that does not exist or is outside the data scope is always `404` (the two are not distinguished).

## Delete {#delete}

`DELETE /api/solder/boards/{id}` (requires `solder.upload`)

Deletes the board record and everyone's progress on it. **Only the account that created a board may delete it**; accounts whose data scope is "all" are not bound by this. The original files and the pcbdata in object storage remain (they are de-duplicated by content hash and may be referenced by other records) and are handled by the storage reconciliation and orphan cleanup of the data maintenance console. Creating and deleting a board each write one audit entry (`solder_board_create` / `solder_board_delete`). A missing or out-of-scope board returns `404`; a board you did not create returns `403`.

## Viewer data {#pcbdata}

`GET /api/solder/boards/{id}/pcbdata` (requires `solder.read`)

Returns the pcbdata JSON itself (component bodies, pads, BOM groups and outline drawings), with `Cache-Control: no-store` — progress and board changes must be reflected immediately. The viewer page does not fetch this endpoint: it reads the pcbdata on the server and embeds it into the page (see [Viewer page](#viewer)); the endpoint currently has no caller in the interface and is kept for external consumers or a future viewer rework. Existence and permission checks are the same as for the detail (`404`).

## Progress {#progress}

One progress record per account and per board (one row of "one person + one board"); progress is not a business record: the row is replaced as a whole, nothing is appended.

- `GET /api/solder/boards/{id}/progress`: returns `{ "success": true, "done": ["R1", "R2"] }` — the references the current account has soldered on this board; an empty array when there is no row yet.
- `PUT /api/solder/boards/{id}/progress`: body `{ "done": ["R1", "R2"] }`, replacing the whole list. The submitted references are intersected with the board's list of references before storing: unknown references, empty strings, over-long entries and duplicates are dropped, and an abnormally large submission is truncated at the cap. Returns the stored list.

Both methods need only `solder.read` — reading and writing your own progress does not need the upload permission. A `done` that is not an array returns `422`; not signed in `401`; a missing or out-of-scope board `404`.

## Viewer page {#viewer}

`GET /solder/{id}/viewer?theme=dark|light` (not an endpoint under `/api` but a page route)

The same-origin iframe page behind the "Board view" on the right of the workbench: the server renders the InteractiveHtmlBom viewer with this site's own template and injects the board's pcbdata; the `theme` parameter follows the parent page's light/dark setting (the parent reloads the iframe when the theme changes). Requires `solder.read` and a board within the data scope; not signed in `401`, without the permission `403`, missing or out of scope `404`. A user-uploaded ibom page is never returned to the browser as it is — only its data is extracted at upload time, and the page is always this site's own template.
