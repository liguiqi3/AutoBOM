---
title: Commit conventions and automated releases
description: How to write Conventional Commits, how the version number is derived from commit messages, what semantic-release does, how to describe a breaking change, and how a release is deployed automatically
sidebar_position: 3
---

The project manages version numbers with **Semantic Versioning** (SemVer) and uses [semantic-release](https://semantic-release.gitbook.io/) to automate "deciding the version, writing the changelog, tagging and publishing the GitHub Release". Nobody decides by hand what the next version is: **it is computed from the commit messages that land on `main`**.

## The format of a version number {#semver}

```text
major.minor.patch
  0   . 13  .  0
```

| Position | When it increases | What it means |
| --- | --- | --- |
| Patch | A bug was fixed and behaviour stays backward compatible | Upgrading is safe |
| Minor | A feature was added and behaviour stays backward compatible | There is something new to use |
| Major | There is an incompatible change | Read the notes before upgrading |

Before v1.0.0 the project was in the `0.x` stage: interfaces and data structures could still change, and minor versions could also contain incompatible changes. **From v1.0.0 the table above applies as written**: an incompatible change to the `/api/v1` API, to webhook event payloads or to data structures bumps the major version and is listed in its own "不兼容变更" (breaking changes) section of the changelog (in the changelog up to v1.0.0 that section is titled "BREAKING CHANGES"); a new capability bumps the minor version, a fix bumps the patch version.

## The format of a commit message {#conventional-commits}

```text
<type>(<optional scope>): <summary>

<optional body>

<optional footer, such as BREAKING CHANGE: ...>
```

The type prefix, the `BREAKING CHANGE:` marker and the scope are in English, because the tooling reads them to compute the version; **the summary and the body are written in Chinese**.

| Type | Effect on the version | Example |
| --- | --- | --- |
| `fix` | Patch +1 | `fix: 导入任务完成后保留上传参数` (keep the upload parameters when a job completes) |
| `feat` | Minor +1 | `feat: 我的正则规则` (personal regex rules) |
| With a `BREAKING CHANGE:` footer, or `!` after the type | Major +1 | `feat!: 匹配只能使用已发布的规则版本` (matching requires a published rule version) |
| `perf` | Patch +1 (performance improvement) | `perf: 批量写入暂存记录` (batch the staging inserts) |
| `docs`, `test`, `ci`, `chore`, `refactor`, `build`, `style` | **No release** | `docs: 更新部署指南` (update the deployment guide) |

### Writing a good commit message {#how-to-write}

- Start the summary with a verb and say what was done: `fix: 对齐 BOM 详情的页签` (align the BOM detail tabs), not just "fixed" or "update".
- One commit does one thing, and one PR is squashed into one commit.
- Keep the summary short; put the reasons, the background and the trade-offs in the body.
- The scope is optional and marks the area affected: `feat(api): ...`, `fix(import): ...`.
- **Language**: the type prefix and the `BREAKING CHANGE:` marker stay in English; everything else is in Chinese. The changelog and the GitHub Release are generated from the commits, and the documentation of the project is written in Chinese (the standard is `docs/文档规范.md` at the repository root). The English translation of a summary, when you need one, goes in the PR description.

### Breaking changes {#breaking}

Any change that requires users to make changes on their side as well (changing the inputs or outputs of an API, renaming an environment variable, changing a data structure in a way that a migration cannot reverse, removing a feature) must be **marked explicitly**:

```text
feat!: 去掉旧的 JSON 规则接口

BREAKING CHANGE: `/api/rules/legacy` 已移除。先用 `pnpm import:rules` 迁移规则并发布一个规则版本，再重新匹配。
```

The changelog lists these changes in a section of their own, and the version number takes a major bump.

## What the automated release does {#semantic-release}

Whenever a new commit is pushed to `main` in the development repository, the release pipeline runs semantic-release (when Actions is unavailable the maintainer runs the same tooling locally); the public repository is a release mirror where the release job is switched off (see [Continuous integration](/contribute/ci#release)), and it receives one snapshot per version. The pipeline:

```mermaid
flowchart LR
  A[Push to main] --> B[Analyze the commits since the last release]
  B -->|No releasable commits| X[Done<br/>no release]
  B -->|Yes| C[Compute the next version]
  C --> D[Generate the changelog<br/>write CHANGELOG.md]
  D --> E[Sync the package.json versions]
  E --> F[Commit and tag vX.Y.Z]
  F --> G[Create the GitHub Release]
```

| Step | Output |
| --- | --- |
| Analyzing commits | Decides whether to release, and at which level |
| Changelog | A new section at the top of `docs/releases/CHANGELOG.md` |
| Version number | The root `package.json` and `apps/web/package.json` are kept in sync; the version shown at the bottom of the sidebar in the interface comes from here |
| Tag | `v` followed by the version number |
| Release notes | The GitHub Release, grouped by commit type (新功能 features, 缺陷修复 bug fixes, 性能改进 performance, 不兼容变更 breaking changes), with the body of each commit |

The configuration lives in `release.config.js` in the repository root. **It only applies to the `main` branch**; feature branches never release.

### Releasing locally when the pipeline cannot run {#local-release}

Sometimes continuous integration cannot run (for example an Actions quota or billing problem). The maintainer can then run **the same** semantic-release locally; the artifacts are the ones the pipeline would have produced. v1.0.0, v2.0.0, v2.1.0, v2.2.0, v2.3.0, v2.4.0, v2.4.1, v2.5.0, v2.6.0, v2.7.0, v2.8.0, v2.9.0, v2.10.0, v2.11.0, v2.12.0, v2.13.0, v2.14.0, v2.14.1, v2.15.0, v2.16.0, v2.17.0, v2.18.0, v2.19.0, v2.19.1, v2.20.0, v2.20.1, v2.21.0, v2.22.0, v2.22.1, v2.23.0, v2.23.1, v2.24.0, v2.24.1, v2.24.2, v2.25.0, v2.26.0, v2.27.0, v2.28.0, v2.29.0, v2.30.0, v2.30.1, v2.31.0, v2.31.1, v2.32.0, v2.33.0, v2.33.1, v2.34.0, v2.35.0, v2.36.0, v2.36.1, v2.37.0 and v2.38.0 were released this way. Steps:

1. Make sure the commits on `main` have been verified locally (run the local checklist on the [Continuous integration](/contribute/ci) page).
2. Push `main` to the remote. The tool requires the local branch head to equal the remote one; otherwise it reports that the local branch is behind the remote and does not release.
3. Do a dry run to see the version and the generated notes:

```bash
GH_TOKEN=$(gh auth token) pnpm exec semantic-release --no-ci --dry-run --repositoryUrl git@github.com:liguiqi3/AutoBOM.git
```

4. Run it for real (drop `--dry-run`). Disable the credential manager first: otherwise the tool starts with a push dry run against an HTTPS URL without a username, and on a machine with several GitHub accounts stored the credential manager keeps asking which account to use:

```bash
export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=credential.helper GIT_CONFIG_VALUE_0=
export GCM_INTERACTIVE=never GIT_TERMINAL_PROMPT=0
GH_TOKEN=$(gh auth token) pnpm exec semantic-release --no-ci --repositoryUrl git@github.com:liguiqi3/AutoBOM.git
```

5. Afterwards run `git fetch origin` to update the tracking branch, then check the tag and the Release with `git ls-remote --tags origin` and `gh release view`.

A few things to know: `GH_TOKEN` is only used for the GitHub API; git pushes go over SSH, which is why `--repositoryUrl` must be the SSH URL. The release commit is authored by `semantic-release-bot` (on the pipeline it is `github-actions[bot]`). The date in the changelog heading is the UTC date. The pipeline checks (quality, tests, image, Odoo) did not run on GitHub this time, and the release notes must say so.

**When SSH to GitHub is intermittent, release over HTTPS instead** (v2.20.0 and v2.20.1 were released this way: that night three or four out of ten SSH connections to GitHub stalled during the key exchange, and an established session stalled as well, while HTTPS stayed stable). Give `--repositoryUrl` the HTTPS URL and let the helper built into the GitHub CLI supply the credential inside the process (nothing is stored and nothing pops up); everything else stays the same:

```bash
export GIT_CONFIG_COUNT=2
export GIT_CONFIG_KEY_0=credential.helper GIT_CONFIG_VALUE_0=
export GIT_CONFIG_KEY_1=credential.helper GIT_CONFIG_VALUE_1='!gh auth git-credential'
export GCM_INTERACTIVE=never GIT_TERMINAL_PROMPT=0
GH_TOKEN=$(gh auth token) pnpm exec semantic-release --no-ci --repositoryUrl https://github.com/liguiqi3/AutoBOM.git
```

Probe before choosing: if six connections in a row succeed on both SSH ports (22 and 443), use SSH. If they are intermittent, first wait for SSH to recover; if it does not, use HTTPS — after checking that `git ls-remote` over HTTPS succeeds several times in a row and that `gh api` works.

## Automated deployment after a release {#auto-deploy}

When a Release is published in the public repository, `.github/workflows/deploy-production.yml` (listed as `上线部署` under Actions) ships that version to the official site:

1. **Build and push the image.** The workflow checks out the Release tag, builds a `linux/amd64` image with the `Dockerfile` at the repository root and pushes it to `ghcr.io`.
2. **Deploy to the server.** Over SSH, with a deploy key that can do nothing but deploy: the only accepted command is `deploy --tag <version>`. On the server, in order: check that the Release exists in the public repository → fetch the version directory → pull the image → back up (database and object storage) → switch → health checks and smoke tests (health endpoint, home page, demo account login, long-running containers).
3. **Roll back if anything fails.** When the new version ran database migrations, the server restores the backup taken just before the upgrade; without migrations it only switches the containers back to the previous version. Either outcome sends a Telegram notification and is recorded in `deploy/history.log` on the server.

A deployment can also be started by hand from the Actions page with a version number (use this to go back to an older version). Pre-releases only build the image and are not deployed; one deployment runs at a time.

The server address and credentials live only in the repository's Actions secrets: neither the workflow file nor the repository contains them. The image is pulled with a short-lived credential from that workflow run, which the server discards after pulling. To connect your own server, and for how the deploy key is restricted and how deployments are inspected and operated, read `deploy/production/README.md` at the repository root.

## Release plan page {#devplan}

The "Release plan" page on the public site (`/devplan`) lists a timeline of planned work (the next Web iteration, the Android app, the Windows desktop client) and released version milestones; each released version links to the matching Release tag created by semantic-release in the public repository. After every release, add a released milestone to `apps/web/src/lib/content/devplan.ts` and fill in the six-language dictionary (`site.devplan.*`); guard tests check the entry copy and tag links. Planned items (including the two clients) are planning only and start development once the maintainer confirms.

## What this means in practice {#implications}

- **A commit whose message lacks the type prefix does not trigger a release.** The pipeline prints a reminder when that happens. Check the PR title before merging, because with a squash merge it becomes the commit message.
- **There is no manual tagging.** The tags of earlier versions in the repository were created by hand; from the moment the automation went live, the pipeline creates them.
- **Release notes can still be written by hand.** The Chinese notes for each version under `docs/releases/` (what changed, how problems were found, known issues) are written by the maintainers and complement the generated changelog: the former tells the full story, the latter guarantees that nothing is missed.

## Validating a commit message locally {#lint}

```bash
pnpm commitlint -- --from HEAD~3            # check the last three commits
echo "feat: something" | pnpm commitlint    # check a single message
```

After `pnpm install`, the `commit-msg` Git hook (husky) runs this check automatically. The `pre-commit` hook enabled at the same time checks the staged changes for secrets, login credentials and files that must not be committed (the rules are under "Secrets and sensitive data" in [Continuous integration](/contribute/ci)); for a justified exception use `git commit --no-verify`.

## Related pages {#next}

- [Continuous integration](/contribute/ci)
- Upgrading and rolling back: [Upgrade and backup](/deploy/upgrade)
