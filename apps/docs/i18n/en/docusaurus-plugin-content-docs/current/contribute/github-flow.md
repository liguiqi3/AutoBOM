---
title: Collaboration workflow on GitHub
description: The complete flow from opening an issue, branching, committing, passing CI and review, to merging and releasing
sidebar_position: 1
---

Thank you for your interest in contributing to AutoBOM. The project is built on Git. The main repository is hosted on GitHub, with mirrors on GitLab and Gitee (see [Collaborating through GitLab and Gitee](/contribute/gitlab-gitee)). Whichever platform you come from, the process follows the same **GitHub Flow**: short-lived feature branches that merge into `main` after CI and review.

## Where to start {#start}

- First time contributing code: read [Development conventions and testing](/dev/conventions), which covers code style, layering principles and the minimum verification to run before committing.
- Looking for something to do: filter the issues by the `good first issue` and `help wanted` labels.
- Code of conduct: [Code of conduct](/contribute/security#code-of-conduct).
- You found a security vulnerability: **do not** open a public issue. Report it privately as described in [Security issues](/contribute/security).

## Opening an issue {#issues}

| Type | When to use it | What the template asks for |
| --- | --- | --- |
| Bug report | The behaviour does not match what you expect | Steps to reproduce, expected result, actual result, version, deployment method, relevant logs or screenshots |
| Feature request | A new requirement or an improvement | The problem to solve, the outcome you want, alternatives considered |

A few things that help an issue get handled faster:

- **Search first** to see whether someone has already reported it.
- State the **version** (bottom left of the sidebar, or in `package.json`) and the **deployment method** (Docker Compose / local / other).
- When the issue involves specific data, give the IDs that locate it (job ID, BOM ID, matching run ID). **Do not paste the real contents of a customer BOM.**
- If it can be reproduced, give minimal steps to reproduce; if not, say how often it happens.

## Creating a branch {#branch}

```bash
git clone https://github.com/liguiqi3/AutoBOM.git
cd AutoBOM
git checkout -b feat/short-description main     # new feature
git checkout -b fix/short-description main     # bug fix
```

Name branches with a prefix such as `feat/`, `fix/`, `docs/` or `refactor/` followed by a short description, and keep one branch to one thing.

## Developing and self-testing {#develop}

1. Follow the development conventions for code and comments.
2. Run **the most relevant layer of tests**, then run `pnpm typecheck`.
3. New behaviour needs a test to go with it. When fixing a bug, first write a case that reproduces the problem and confirm that it fails before the fix.
4. If you changed the interface, take screenshots yourself and check both the light and the dark theme and a narrow screen.

## Committing {#commit}

Commit messages follow the [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/) specification: `<type>(<scope>): <summary>`. The type prefix is in English; the summary and the body are written in Chinese. This is a requirement rather than a suggestion, because **the version number is computed automatically from commit messages**. See [Commits and releases](/contribute/commits-releases).

```text
feat: add import job health check
fix: align bom detail tabs
docs: explain how rerun carries manual reviews
```

The repository has a `commitlint` hook (enabled automatically after `pnpm install`). A commit message that breaks the convention is rejected, with the reason shown.

## Opening a pull request {#pull-request}

After pushing your branch, open a PR on GitHub that targets `main`. Go through the checklist in the PR template item by item:

- [ ] What changed and why
- [ ] Which verifications you ran (commands and results)
- [ ] Screenshots attached for interface changes
- [ ] New behaviour covered by tests

The PR title must also follow Conventional Commits: it becomes a line in the release notes after the merge.

## Continuous integration {#ci}

PRs and pushes to `main` trigger the automated pipeline described in [Continuous integration](/contribute/ci). Passing it is a precondition for merging; any failure is marked on the checks page of the PR.

## Review and merge {#review}

- At least one maintainer has to approve.
- When review comments come in, respond with new commits. Do not force-push over history that has already been reviewed (unless the reviewer explicitly asks for it).
- Merge with **squash** (one PR becomes one commit) or **rebase** so that the history of `main` stays linear; do not use a merge commit. Branch protection in the repository can enforce this.
- The merged change ships with the next version: the version number is computed from the commits in the development repository, the public repository is a release mirror and receives one snapshot per version (see [Commit conventions and automated releases](/contribute/commits-releases)).

## Your first contribution {#first-contribution}

If this is your first PR to an open-source project, there is no need to be nervous. Start small (a typo in the docs, a missing translation, a small bug) and ask in an issue whenever you are unsure. The maintainers will help you through the process.
