---
title: Regex preview and backtracking protection
description: How the live preview of operators and personal rules shares the extraction code with import, the compile and backtracking checks before saving, and why the browser side runs in a worker
sidebar_position: 7
---

Users can write their own regular expressions to extract parameters (the [regex operator library](/user-guide/rules#regex) and [My regex rules](/user-guide/my-rules)). Regular expressions cause two kinds of trouble. When one is written wrong, you only find out by importing files again and again. When one is written badly it causes **catastrophic backtracking**, and a single expression can stall the whole import queue. This page explains how both are handled.

## One extraction code base, running in two places {#shared-extract}

The pure functions for parameter extraction live in `packages/importers/src/shared/paramExtract.ts`: cleaning text, normalizing packages, extracting resistance, capacitance, inductance, tolerance and voltage rating, normalizing parameter text, and `applyParameterPatterns`, which applies operators to a piece of text.

- **Server**: the importer calls them in the `normalize` stage.
- **Browser**: the preview component imports the very same code through the subpath `@autobom/importers/shared/param-extract`.

So the values extracted in the preview are exactly the values the import will produce. There is no second set of logic in which "the preview shows a value but the import does not".

:::warning Do not import all of @autobom/importers on the client
The main entry carries Node dependencies such as `fs`, which would pollute the browser bundle of the whole site. On the browser side you may only use the `shared/*` subpaths, and these files must be kept free of Node dependencies.
:::

## How an operator decides what to extract {#type-keyword}

The **type of parameter an operator produces is decided by the type keyword in its name**, not by the `extractType` field. The keyword table is in `packages/importers/src/shared/paramTypes.ts`:

`阻值` (resistance), `容量` (capacitance), `电感量` (inductance), `公差` (tolerance), `功率` (power), `封装` (package), `电压` (voltage), `电流` (current), `工作温度` (operating temperature), `寿命` (life), `温度特性` (temperature characteristic). The Chinese words are the keywords actually recognized.

An operator with none of the keywords in its name **produces no parameter at all** at import time. This is an easy trap to fall into, so the preview area says explicitly that the operator does not take effect at import time. The type keyword in the name should be the one the operator **wants to extract**. For example, the operator named `电容封装标准化` ("capacitor package standardization") wants to extract the package.

The `封装` (package) type does not take effect at present either: the package comes from the built-in recognition only (see [the package hint](/dev/matching-engine#package-hint)), the fragment matched by an operator of the package type is not written to the parameter hints, and the preview area flags it as well (see the [known gaps](/dev/status-roadmap#gaps)).

## The two checks before saving {#server-checks}

`assertUsablePattern` (`src/modules/rules/services/regex/validate.ts`) is the single check that runs before operators and personal rules are saved, and the shared operator library and personal rules both use it. When a check fails it throws an error with `status: 422`, and the API returns a readable reason.

### 1. Basic constraints and compilation {#compile}

| Check | Rule |
| --- | --- |
| Name | Not empty, at most 120 characters |
| Expression | Not empty, at most 4000 characters |
| flags | May only contain `d g i m s u v y`, at most 8 |
| Syntax | `new RegExp` must construct it successfully |

### 2. Backtracking measurement {#backtracking-test}

Static analysis (such as checking for nested quantifiers) produces both false negatives and false positives, so the decision here is based on **actual measurement** (`src/modules/rules/services/regex/performance.ts`):

1. In a separate **worker thread**, the expression runs against a set of **adversarial samples**: a short fragment repeated several times, followed by an ending that "almost matches". This is the classic way to trigger catastrophic backtracking.
2. A normal expression finishes instantly. Two things count as severe backtracking: the **time grows steeply with sample length** (samples are grouped into short / medium / long by length; when the slowest run in the long group takes at least 4 ms and at least six times the slowest run in the medium group) — judging by total time alone misses cases on fast machines, since `(a|aa)+$` takes only a few million steps within 32 characters and a fast runner finishes it under 150 ms — or the **whole run takes more than 150 ms**. **More than 800 ms** terminates the thread outright.
3. If the check fails, saving is rejected.

What gets measured is wall-clock time. On a busy machine the thread can be preempted by other processes, so a sample that finishes instantly may still measure tens of milliseconds and be misjudged as "growing steeply with length" (this happened on continuous integration: an expression as simple as `p\d+` was rejected). So every sample that takes at least 4 ms is run two more times and the smallest of the three runs is kept; a sample with real backtracking is slow every time, so its minimum stays large. Re-measurement has a total budget (400 ms since the start): an expression whose first pass already exceeded the budget is not re-measured, because its verdict would not change.

Running this in a separate thread is essential: an expression that really backtracks simply cannot be stopped on the main thread.

The measurement runs only when an operator is **newly created** or its **expression or flags changed**. Just toggling the enabled state or changing the priority does not trigger it. Copying or merging drafts copies operators that already exist in the library, and the caller skips the repeated measurement with `context.skipPatternCheck`.

## The preview in the browser {#browser-preview}

The preview component (`src/components/regex/RegexPreview.tsx`) also runs its execution inside a **Web Worker** (`src/modules/rules/services/regex/execWorker.ts`), with a timeout:

- An expression the user is trying out in the input box may be catastrophic, and running it on the main thread would freeze the whole page.
- Results are keyed by "the input at that time": only a result that corresponds exactly to the current input is accepted. Otherwise the late result of a slow expression that timed out would be mistaken for "no hit" for the next input.
- Input is debounced, and after a timeout the thread is terminated and recreated.

The preview area shows: the highlighted match positions on each line, the content captured by each group, the **final extracted parameter values**, the parameter type inferred from the name, and a hint about nested quantifiers.

## Limits {#limits}

| Item | Limit |
| --- | --- |
| Expression length | 4000 characters (one legacy operator in the library is 2716 characters long; the limit has to let existing rules pass validation) |
| Personal rules per user | 50 (personal rules run on every row the user uploads) |

## Tests {#tests}

- `src/modules/rules/services/regex/safety.test.ts`, `performance.test.ts`: the compile check, star height computation, and rejection of adversarial samples.
- `tests/int/personalRules.int.spec.ts`: saving is rejected, and rules take effect by user and customer.
- `tests/e2e/my-rules.e2e.spec.ts`: the preview agrees with the import, and an expression with catastrophic backtracking does not freeze the page.
