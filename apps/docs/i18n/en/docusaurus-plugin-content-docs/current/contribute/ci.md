---
title: Continuous integration
description: "What runs automatically on pushes and PRs: quality checks, unit and integration tests and end-to-end tests, with the image build, smoke test and Odoo interop added for pushes to main and PRs; code scanning, coverage and the one-time repository settings"
sidebar_position: 4
---

The CI of the project runs on **GitHub Actions** and is free for public repositories. Passing everything is a precondition for merging. The pipeline definitions live in `.github/workflows/` in the repository.

## The big picture {#overview}

```mermaid
flowchart LR
  push[Push / PR] --> quality[quality<br/>types · lint · fixture regression<br/>docs build · app build]
  quality -->|passes the build output| test[test<br/>migrate · create bucket · unit + integration · coverage<br/>end-to-end]
  push --> docker[docker<br/>build the production image · smoke-test both Compose files]
  push --> codeql[codeql<br/>static security scanning]
  quality --> odoo[odoo<br/>interop with a real Odoo 17 / 18<br/>does not block releases yet]
  quality --> release{Pushed to main?}
  test --> release
  docker --> release
  release -->|Yes| rel[release<br/>semantic-release]
  release -->|No| stop[No release]
  test -.->|coverage| extras[codecov · sonar<br/>optional, never block]
```

## The checks {#checks}

### quality {#quality}

Needs no database and reports first.

| Step | Command | What it checks |
| --- | --- | --- |
| Install dependencies | `pnpm install --frozen-lockfile` | The lockfile matches the dependency declarations of every workspace package. When it does not, a fresh clone cannot install and no later step can run (this happened once, in v2.23.0); commit `pnpm-lock.yaml` together with any dependency change, and the guard test `workspaceLockfile` in `verify:fixtures` catches it locally as well |
| Type checking | `pnpm typecheck`, `pnpm --dir apps/docs typecheck` | Type errors under TypeScript strict mode (app and docs site) |
| Commit message convention | `commitlint` | The PR title follows Conventional Commits. With a squash merge the title becomes the commit message, and that decides the version number |
| Code style | `pnpm lint` | ESLint errors (existing warnings do not count as failures) |
| Secrets and sensitive data | `pnpm secrets:check` | Whether any tracked file holds a secret, a login credential or a file that must not be committed (environment files, private keys, captures, database dumps); when the maintainer keeps a word list on the machine, wording that must not appear in files that go into the public repository is checked as well (the list is not committed, so a clone of the public repository skips that part). The rules live in `scripts/secrets-check.mjs` and are the same ones the pre-commit hook uses; **needs no database** |
| Importer fixture regression | `pnpm verify:fixtures` | That the importer still parses the historical BOM samples the same way, together with the unit tests in the source code. **Needs no database** |
| Odoo addon offline check | `python3 -I integrations/odoo/tests/test_connector_payload.py` (together with Python compilation and XML well-formedness) | The request body and idempotency key the Odoo addon sends to AutoBOM. Standard library only, no Odoo runtime; installing and pushing against a real Odoo is covered by the `odoo` job below |
| Docs build | `pnpm docs:build` | Links, MDX and Mermaid diagrams in the docs are valid; **a broken link fails the build** |
| App build | `pnpm build` | The production build succeeds. This step connects to no database, which proves that the build does not depend on database state |

The build output (`.next` and the docs site) is packaged and passed to the test job, so nothing is built twice.

### test {#test}

Runs against **real infrastructure**, following the same procedure as a production deployment:

1. Start service containers: PostgreSQL 16, Redis 7 and the RustFS object storage (the same image the production Compose file uses).
2. **Create the schema with migrations** (`pnpm migrate`, not push). Every PR verifies that the whole migration chain runs on an empty database.
3. Create the storage bucket (`pnpm --dir apps/web storage:ensure-bucket`).
4. Run the unit and integration tests with coverage (`pnpm --dir apps/web test:ci`). Because object storage is configured, the storage cases in the integration suite talk to a real S3 service instead of falling back to the local directory.
5. Load the minimal data set for the end-to-end tests (`pnpm seed:e2e`).
6. Start the app and the worker in **production mode** and wait for the health check to pass.
7. Run the Playwright end-to-end cases. Uploaded files are written to object storage and read back by the worker, so this path really runs end to end in CI.

So before a PR merges, every step in the chain has actually been exercised once: migrate → build → start → upload → match → confirm → export.

This job runs on `ubuntu-24.04`, not `ubuntu-latest`: it installs Playwright's Chromium, `ubuntu-latest` is already 26.04, and Playwright 1.58 does not support it (the other jobs keep using `ubuntu-latest`). The credential variables of the RustFS service container are `RUSTFS_ACCESS_KEY` and `RUSTFS_SECRET_KEY` — under any other name RustFS starts silently with its default credentials and the bucket step gets a 403 (that is how CI kept failing between v0.10.0 and the v0.14.0 development).

### odoo {#odoo}

Exercises AutoBOM against a **real Odoo**: it starts an Odoo instance from the official `odoo` image (one job each for 17 and 18), migrates an empty database, starts the app in production mode, and then:

1. Copies the addon `integrations/odoo/autobom_plm_connector` into the Odoo container and installs it (initializing a fresh database together with its dependencies such as `mrp`), then upgrades the same version once (`odoo -u autobom_plm_connector`). Installing and upgrading run different code: the manifest values are only written back to the module record, and validated, during an upgrade, so a fresh install alone cannot catch a wrong manifest.
2. Runs `apps/web/tests/e2e/odooInterop.e2e.spec.ts`:
   - **Server-side push**: AutoBOM creates a live connection to that Odoo (only the name of an environment variable is recorded for the secret) and pushes a converted BOM — `created` the first time, `updated` on a re-push, exactly one `mrp.bom` in Odoo whose lines are replaced rather than appended, and unmatched rows are never written;
   - **Addon callback**: triggers **Convert with AutoBOM** inside Odoo, the addon calls back to AutoBOM on the host, the line's product is replaced by the standardized one, the original product is remembered and a summary lands in the Chatter; clicking again hits the same conversion, and only a changed quantity triggers a new one.

Checking views against the official source, offline tests and test doubles cannot replace "really install it once, really push once" — the v0.32.0 addon view problem (the component list is a `<tree>` in Odoo 17, not a `<list>`) was only found by reading the source, and this job turns that into a check that runs on every push to `main` and on every PR. It **does not block releases yet** (`release` does not depend on it); once it has run reliably for a while it will become a prerequisite. Without `ODOO_INTEROP_URL` set, the whole spec is skipped.

The same suite runs on a machine without Docker: start Odoo from source (the 17.0 or 18.0 branch) against an empty database, install the addon with `odoo-bin -d <db> -i autobom_plm_connector --stop-after-init --without-demo=ALL`, start the server, then run the spec in production mode with `ODOO_INTEROP_URL`, `ODOO_INTEROP_DB`, `ODOO_INTEROP_USER`, `ODOO_INTEROP_PASSWORD` and `ODOO_INTEROP_CALLBACK_URL` pointing at it. This is how the addon was first installed on a real Odoo 18 during v0.44.0 — and it found what reading the source had not: the scheduled job's data file still set `numbercall` and `doall`, two fields Odoo 18 has removed, so the addon could not be installed there at all (`Invalid field 'numbercall'`). Rule of thumb for data files shared by both versions: only write what exists in both, and move version-specific values into an install hook that checks for the field.

Another problem only shows up on upgrade: the manifest's license was set to a value Odoo does not accept (`MIT`), so a fresh install still succeeded while the upgrade (`odoo-bin -d <db> -u autobom_plm_connector --stop-after-init`) failed and rolled back. When verifying the addon on a local machine, run an upgrade as well as a fresh install.

### docker {#docker}

Build the production image (the `Dockerfile` in the repository root), then bring the whole stack up with `docker-compose.prod.yml`: the migrate service runs the whole migration chain, the bucket service creates the storage bucket, the app starts as a non-root user. The job waits until the health check of the web container returns 200, confirms that the worker has started (its log contains the line that schedules the hourly review reminder) and has not restarted — the worker runs the TypeScript source through tsx, so a missing runtime dependency only shows up there as a restart loop — requests the login page and the docs site, and finally tears everything down. It then also brings up the development `docker-compose.yml` to validate it. This verifies **the deployment path itself**.

### codeql {#codeql}

GitHub's CodeQL performs static security scanning of the TypeScript code; the results appear on the Security page of the repository. It runs on every PR, on every push and once a week on a schedule. Private repositories need GitHub Advanced Security for scanning; on a public repository this check runs automatically.

Dependency vulnerabilities are handled by Dependabot: once a week it checks for new versions of npm dependencies, GitHub Actions and base images, and opens a PR for each update, which the same CI verifies. Every pipeline run also audits the production dependencies for high-severity vulnerabilities (`audit`, a reminder only, never blocking). The audit is kept at **0 critical and 0 high** (restored for v0.14.0, see `docs/releases/`): when a critical or high advisory appears, upgrade the direct dependency that carries the fix first; when a parent package does not follow, pin the transitive dependency in `pnpm.overrides` of the root `package.json`, and re-check those pins whenever the parent is upgraded.

Advisories that were reviewed and deliberately not upgraded are named in the audit command with `--ignore` and recorded here (one at present):

- **GHSA-2756-j7rr-9464** (Zip Slip in `unzipper` 0.12.4 and earlier; found on 2026-12-12; a transitive dependency brought in by `exceljs`). The flaw is in path validation when an archive is extracted to disk; `exceljs` only uses the streaming parser of `unzipper` (read into memory, nothing written to disk), and the application never uses the streaming reader of `exceljs` (imports, exports and templates all use the ordinary read and write paths, and a guard test keeps it that way), so there is no path that could exploit it. It was not upgraded to 0.12.5: measured on that version, the streaming reader of `exceljs` fails with an error. The entry goes away when `exceljs` is replaced or ships a fixed `unzipper`.

### release {#release}

Runs semantic-release only when there is a new commit on `main` and quality, test and docker have all passed. See [Commits and releases](/contribute/commits-releases). If you run a mirror repository of your own, add a repository variable `RELEASES_FROM_HERE` with the value `false` under its Settings → Secrets and variables → Actions → Variables: version numbers are computed only in the repository where development happens, the mirror follows, and this job does not run there.

## Coverage and code quality {#quality-gates}

Both are well-known solutions that open-source projects can use for free, and **both are informational only, never a merge gate**:

- **Codecov**: reports the coverage change on every PR and marks the lines that no test reaches. Configured in `codecov.yml`. Uploading needs a token: import the repository on [codecov.io](https://codecov.io) and add the token to the repository secrets as `CODECOV_TOKEN`. Without a token this step is skipped automatically.
- **SonarCloud**: overall code quality management (bugs, vulnerabilities, complexity, duplication, maintainability), and it imports the coverage above. Free for public repositories only: import the repository on [sonarcloud.io](https://sonarcloud.io), add `SONAR_TOKEN` to the repository secrets, and set the organization and project keys in `sonar-project.properties` to the values shown on that page. Without a token, or when the repository is private, this step is skipped automatically.

Coverage only counts business logic (`apps/web/src/lib` and the importer package). Pages and components are covered by the end-to-end cases and are not included.

## Publishing the docs site {#docs}

A separate workflow handles the docs site (`apps/docs`):

| Event | What happens |
| --- | --- |
| PR, or push to `main` with docs changes | Build only, to confirm there are no broken links |
| Docs changed on `main`, manual trigger | Build a standalone version and publish it to **GitHub Pages** at `https://<account>.github.io/<repository>/` |

Publishing a new version is not a separate trigger: the release commit updates the changelog under `docs/releases/` and `package.json`, which counts as "docs changed".

Private repositories on the Free plan do not have Pages, so the publishing step is skipped. The `/docs` inside the app does not use this workflow; it is built together with the app.

## Automated deployment after a release {#deploy}

A third workflow, `.github/workflows/deploy-production.yml` (listed as `上线部署` under Actions), does one thing: when a Release is published in the public repository, it ships that version to the official site — build and push the image, then back up, switch and health-check the server over a deploy key that can do nothing but deploy, rolling back if anything fails. It is independent of the pipeline above (pre-releases only build the image and are not deployed; one deployment runs at a time). An overview is in [Commits and releases](/contribute/commits-releases#auto-deploy); to connect your own server, read `deploy/production/README.md` at the repository root.

## Triggers {#triggers}

| Event | What runs |
| --- | --- |
| Push to `main` | All checks + release + docs publishing |
| Push that only changes docs (`docs/**`, `**/*.md`, `LICENSE`) | Does not trigger this workflow: the docs site has its own, and docs alone cannot affect the app |
| Push to `feature/**` | Quality + test (no image build, no Odoo, no release) |
| PR against `main` | All checks (no release) |
| PR from Dependabot | Quality + test (the push to `main` that merges the upgrade runs the image and Odoo jobs) |
| Weekly schedule | CodeQL |
| Manual (Run workflow on the Actions page) | All checks on the selected branch; only `main` releases |

A new push to the same branch cancels the previous pipeline if it has not finished yet, to save quota. Pipelines on `main` always run to the end.

### Run time and "the job was not started" {#minutes}

Actions on a public repository is free; on a private repository it is billed against the account's minute quota, so the two most expensive jobs, the image build and the Odoo interop, only run for pushes to `main`, for PRs and for manual runs. Until 2026-12-03 every push ran everything: 52 complete runs succeeded in the five days before that date (each 32–35 minutes summed over its jobs), after which jobs stopped starting because the account's Actions billing was declined. Job durations measured on GitHub on 2026-12-03: quality 8–9 minutes, test 16 minutes, image and deployment smoke test 7–9 minutes, dependency audit under 1 minute. The Odoo job (one run each for 17 and 18) was added afterwards and has run on GitHub since 2026-12-15, on the public repository (the run on the v2.14.1 snapshot passed). By that arithmetic a push to a feature branch costs about 25 minutes; a PR or a push to `main` adds the image and Odoo jobs.

A job that **was not started** and a job that ran and failed both show as a red cross in the Actions list. Look at the job's steps to tell them apart:

```bash
gh run list --branch main --limit 5      # conclusions of the latest runs
gh run view <run id> --json jobs         # conclusion and step count of every job
```

When the step count is 0 and the annotation reads "The job was not started because recent account payments have failed or your spending limit needs to be increased", the cause is the account's Actions quota or payment method (GitHub → Settings → Billing and plans). No code ran at all, so changing the code does not help. Once the quota is back, start a run by hand with **Run workflow** on the Actions page.

## One-time repository settings {#setup}

The pipeline files travel with the repository, but a few things have to be turned on once in the GitHub repository settings (maintainers only):

| Setting | Where | Purpose |
| --- | --- | --- |
| Actions permissions | Settings → Actions → General → Workflow permissions, choose **Read and write permissions** | The release job needs write access to create tags and publish Releases |
| Allow Actions to push to `main` | Settings → Branches. If branch protection is enabled for `main`, add `github-actions[bot]` to the bypass list | The release commit must be able to advance `main` |
| Required checks | Settings → Branches. Select the jobs of the CI workflow in the protection rule for `main` | Branch protection is what enforces "everything must pass before merging" |
| GitHub Pages | Settings → Pages, choose **GitHub Actions** as the source | Automatic publishing of the docs site. Private repositories need the Pro or Team plan or above |
| `CODECOV_TOKEN` (optional) | Settings → Secrets and variables → Actions | Coverage upload, see above |
| `SONAR_TOKEN` (optional) | Same | SonarCloud scanning, see above |
| Deployment secrets (optional) | Settings → Secrets and variables → Actions, and Settings → Environments | The five repository secrets and the `production` environment used by the `上线部署` workflow; not needed unless you connect a server, see `deploy/production/README.md` at the repository root |

:::note Only make the CI workflow a required check
The docs workflow only triggers when docs change, and CodeQL does not run on private repositories. Making them required checks would leave unrelated PRs waiting forever.
:::

## Reproducing CI locally {#local}

```bash
pnpm typecheck && pnpm --dir apps/docs typecheck && pnpm lint
pnpm secrets:check                        # secrets and sensitive data, needs no database
pnpm verify:fixtures                        # needs no database
pnpm docs:build && pnpm build               # needs no database
pnpm migrate                                # needs a database
pnpm --dir apps/web storage:ensure-bucket   # needs object storage
pnpm --dir apps/web test:ci                 # unit + integration + coverage
pnpm seed:e2e
# in two other terminals: pnpm start and pnpm worker (production mode)
pnpm test:e2e
```

The image build and the smoke test of both Compose files need a machine with Docker. Follow the steps of the `docker` job in CI one by one.

## On GitLab {#gitlab}

The repository also ships a `.gitlab-ci.yml` that mirrors the GitHub side: quality checks, then unit and integration tests after a migration on an empty database. The end-to-end suite is triggered manually. It needs a runner with Docker. See [Collaborating through GitLab and Gitee](/contribute/gitlab-gitee). The `odoo` job and the "Odoo addon offline check" in the quality job currently exist only in the GitHub `ci.yml`.
