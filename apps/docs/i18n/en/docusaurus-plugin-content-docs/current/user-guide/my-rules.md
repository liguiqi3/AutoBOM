---
title: My Regex Rules
description: Each user's own parameter operators — maintained per user, limited to selected customers, with a live preview, and applied before the shared operator library at upload
sidebar_position: 9
---

import { AppLink } from '@site/src/components/AppLink';

The shared <AppLink to="/admin/collections/regex-patterns">Regex Operators</AppLink> library is published by administrators as a whole, version by version, and individuals cannot change it as they wish. But every engineer usually has a few patterns that only work for their own customers. **My Regex Rules** is the place for these rules. They belong to you, can be changed at any time, and stay out of the version and publishing flow.

## What you can do with it {#what}

- Each user can maintain their own parameter operators and **specify the applicable customers** (selecting none means they apply to all of your own customers).
- When you upload a BOM for an applicable customer, these rules **take part in parameter extraction before the shared operator library**. When the built-in extraction misses a parameter of the same kind, your own rules are tried first.
- The import job records which personal rules were used, so the run can be reproduced afterwards.

## Creating and editing {#edit}

On the <AppLink to="/my-rules">My Regex Rules</AppLink> page, click "New rule":

| Field | Description |
| --- | --- |
| Name | The name of the operator. As in the shared operator library, **the type keyword in the name decides the type of parameter extracted**, such as "阻值" (resistance), "容量" (capacitance), "封装" (package) and "工作温度" (operating temperature) |
| Pattern | JS regular expression syntax, case-insensitive by default. Named groups are recommended, and the preview shows the extracted values by group |
| Flags | Default `i` |
| Priority | The smaller the number, the earlier it is tried. Default 100 |
| Applicable customers | Selecting none means the rule applies to all of your own customers. Regular users can only select customers within their own customer scope |
| Enabled | Lets you disable a rule first instead of deleting it |

### Live preview {#preview}

The preview area is right below the form. Paste a few lines of sample text, and the system immediately shows:

- The match position of each line (highlighted)
- The content captured by each group
- **The final extracted parameter value** (exactly the same extraction logic as at import)
- The parameter type inferred from the name. When the name has no type keyword, it warns that the rule is "skipped at import"
- Patterns such as nested quantifiers that may cause heavy backtracking are flagged

The preview and the import share the same extraction code, so the value you see in the preview is the value you get at import.

### Safety check before saving {#safety}

When you save, the server **actually runs** the expression in a separate thread. Expressions with syntax errors, or expressions that run too slowly on a set of deliberately constructed samples (heavy backtracking), are rejected. This prevents one badly written regular expression from dragging down the whole import queue.

## Ownership and permissions {#ownership}

| Role | Permission |
| --- | --- |
| User | Can only maintain their own rules, and can only select customers within their own scope as applicable customers |
| Material Engineer, administrator | Can maintain rules for any user (the page has a "Whose rules" selector) |
| Read-only Auditor | View only |

Each user can maintain at most **50** rules.

## When to use personal rules and when to use shared operators {#which}

| Situation | Recommendation |
| --- | --- |
| The way of writing appears only in the customers you are responsible for | Personal rule |
| The way of writing is common and useful to everyone | Hand it to an administrator to add it to the shared operator library and publish it with a version |
| The parameter needs to take part in matching scores | Either works, as long as the name contains a type keyword |

Personal rules do not enter rule versions, so they do **not** affect the replayability of historical matching. They take effect only at upload and are recorded in the import job.
