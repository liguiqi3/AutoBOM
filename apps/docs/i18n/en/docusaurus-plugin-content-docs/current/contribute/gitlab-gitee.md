---
title: Collaborating through GitLab and Gitee
description: "How to use mirror repositories on GitLab and Gitee: the differences between the platforms, how to stay in sync, and how to get a contribution into the mainline"
sidebar_position: 2
---

GitHub is the main repository of the project, and issues and pull requests are handled there. For faster access, or for use inside an intranet, you can use or set up mirrors on Gitee or GitLab (including self-hosted instances). This page explains how the three platforms differ and how contributions make it back to the mainline.

## Differences between the three platforms {#differences}

| | GitHub | GitLab | Gitee |
| --- | --- | --- | --- |
| Merge requests are called | Pull request (PR) | Merge request (MR) | Pull request (PR) |
| Pipeline | GitHub Actions (`.github/workflows/`) | GitLab CI (`.gitlab-ci.yml`) | Gitee Go (needs separate configuration) |
| Automated release | semantic-release + GitHub Release | Not automated | Not automated |
| Official mirror | **Main repository** | Mirror or community fork | Mirror or community fork |

The repository ships with pipeline definitions for both GitHub Actions and GitLab CI, and they cover the same checks. The Gitee pipeline has to be enabled in the repository settings before it can be used.

## Repository addresses {#urls}

| Platform | Address |
| --- | --- |
| GitHub | `https://github.com/liguiqi3/AutoBOM` |
| Gitee | As listed in the "Code hosting" section of the repository README |
| GitLab | Set up a self-hosted mirror as needed |

**The version on GitHub is authoritative.** If a mirror lags behind, rely on GitHub.

## I found a problem on a mirror {#report}

Please open an issue on **GitHub**. The numbering systems of the three platforms are not connected, and scattered reports lead to more duplicates.

## I want to contribute code {#contribute}

### Option 1: open a PR directly on GitHub (recommended) {#via-github}

The process is exactly the one described in [Collaboration workflow on GitHub](/contribute/github-flow).

### Option 2: starting from GitLab or Gitee {#via-mirror}

MRs and PRs on mirror platforms are **not synced to the mainline automatically**. There are two ways to get a contribution into the mainline:

**Work on GitLab, submit on GitHub**

```bash
# Your GitLab fork serves as the everyday remote
git remote add gitlab git@gitlab.com:<your-account>/AutoBOM.git
git remote add github https://github.com/<your-github-account>/AutoBOM.git

git checkout -b feat/short-description main
# ... develop and commit ...
git push github feat/short-description      # push to your fork on GitHub
# then open a PR against the main repository on GitHub
```

**Submitting from Gitee**

Only a limited set of repositories on Gitee support cross-platform PRs. The reliable approach is the same: fork on GitHub as well and open the PR there. Binding both accounts to the same email address makes the commits count for the same person.

### Intranet GitLab without access to the internet {#air-gapped}

Keeping an internal fork on a company's intranet GitLab is completely fine:

- Use the pipeline shipped with the repository, `.gitlab-ci.yml`. The runner needs Docker: PostgreSQL and Redis start as service containers. The checks match the quality and test jobs on GitHub, and the end-to-end suite is triggered manually.
- Keep internal changes on your own branches so that they are easy to merge with upstream later.
- To feed a general improvement back upstream, export it as a patch and attach it to a PR on GitHub:

  ```bash
  git format-patch main..feat/short-description   # produces .patch files
  ```

## Using automatic version numbers on GitLab {#gitlab-release}

semantic-release runs only on `main`, in GitHub Actions. The `main` on GitLab is a mirror and does not release again, so the two platforms do not tag separately. If an internal fork wants its own version numbers, add a manually triggered job to `.gitlab-ci.yml` that uses the same `release.config.js`, but use a **different tag prefix** (for example `internal-v1.2.0`) to avoid confusion with the upstream `v` tags.

## Keeping in sync {#sync}

Bring your own fork up to date regularly:

```bash
git remote add upstream https://github.com/liguiqi3/AutoBOM.git
git fetch upstream
git checkout main
git merge --ff-only upstream/main
git push origin main
```

The commit history is linear, so `main` can always fast-forward.
