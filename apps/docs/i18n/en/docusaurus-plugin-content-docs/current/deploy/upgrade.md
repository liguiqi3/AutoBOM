---
title: Upgrade and backup
description: The steps to upgrade and roll back, and how to back up and restore the database and object storage
sidebar_position: 3
---

## Upgrade {#upgrade}

### Where releases come from {#releases}

The version numbers of the project follow Semantic Versioning (SemVer): `MAJOR.MINOR.PATCH`. Every time a change is merged into `main`, the automated release process decides the next version number from the commit messages:

| Commit type | Version change | Example |
| --- | --- | --- |
| `fix:` bug fix | PATCH +1 | `0.12.0` → `0.12.1` |
| `feat:` new feature | MINOR +1 | `0.12.0` → `0.13.0` |
| Commits that carry `BREAKING CHANGE` or `!` | MAJOR +1 | `0.12.0` → `1.0.0` |
| `docs:`, `test:`, `ci:`, `chore:`, `refactor:` | No release | — |

Each version corresponds to one Git tag `v<version>`, one GitHub Release and one section in `CHANGELOG.md`. Patch and minor upgrades stay backward compatible. Before you upgrade across a major version, read the breaking change notes in that section first.

:::note From v1.0.0
Before v1.0.0 the project was in the `0.x` stage, so there may also be incompatible changes between minor versions. From v1.0.0 the rules above apply as written: an incompatible change bumps the major version and is listed in its own `不兼容变更` (breaking changes) section of the changelog (in the changelog up to v1.0.0 that section is titled "BREAKING CHANGES"). Skim that section before you upgrade.
:::

See [Commits and releases](/contribute/commits-releases) for the details.

### Upgrading a Docker Compose deployment {#upgrade-compose}

```bash
git fetch --tags
git checkout v0.13.0            # or main
docker compose -f docker-compose.prod.yml --env-file .env.production up -d --build
```

After the new image has been built, the `migrate` service runs once more and **executes only the migrations that have not run yet**. When it succeeds, web and worker restart with the new image. Migrations are idempotent, so running them again is safe.

:::caution Back up before you upgrade
Migrations may include data backfills. Every migration has been verified on an empty database and on the development database, but taking a backup before you upgrade is still the cheapest safety net.
:::

:::note Upgrading to the release of 2026-12-19: material codes are converted to AB codes automatically
This release ships a database migration that converts the material codes of the whole library to AB codes (`AB` followed by digits). It runs as part of the upgrade; there is no script to run by hand. Take a backup before upgrading as usual. After the upgrade the material codes on pages, in exports and through the open API are the converted AB codes, and external scripts or cross-check sheets that reference the old codes need to be updated to the new ones (the "expected material" column of the truth-table import, manual binding on the review workbench and the "material code" column of the price data import still accept the old codes); the material codes in historical quotation lines are the records of their pricing time and are not rewritten. The conversion rule is in [Import file formats - Material codes are converted automatically](/dev/import-formats#materials-ab-code).
:::

### Single sign-on (OIDC): situations in which the upgrade may lock you out {#oidc}

The release of 2026-12-19 (v2.23.0) tightens the protocol layer of single sign-on: the ID token's signature is always verified (the signing keys come from the issuer's discovery document or from `OIDC_JWKS_URI`), every URL that single sign-on touches must use https, and linking an existing account by email address requires the provider to have confirmed that address. A deployment whose configuration was already complete and that can still sign in after the upgrade has nothing to do. The situations below will be unable to sign in after the upgrade; go through them one by one:

| Situation after the upgrade | What to do |
| --- | --- |
| Only `OIDC_ISSUER_URL` and the client credentials are set, the provider has no discovery document (`<issuer>/.well-known/openid-configuration` does not answer), and `OIDC_JWKS_URI` is not set | Sign-in fails (before this release the signature was not verified, so it "worked"). Set `OIDC_JWKS_URI` (together with the authorization and token endpoints set explicitly, an unreachable discovery document no longer blocks the flow), or make the discovery document reachable |
| The authorization, token or JWKS URL is on a non-https, non-loopback address | Refused. Move the provider to https |
| The provider does not send `email_verified`, and some users have not linked their account yet | Those users are refused (a message that the email address is not verified). Once an operator has confirmed that this provider's addresses are trustworthy, set `OIDC_TRUST_EMAIL=true`; to allow accounts to be created with unverified addresses, also set `OIDC_ALLOW_UNVERIFIED_EMAIL_PROVISION=true` (together with `OIDC_AUTO_PROVISION=true`) |
| A provider that signs with HS256 or `none` (not conforming to the OIDC specification) | Sign-in fails. Switch the provider to an asymmetric signing algorithm (one of RS256 / PS256 / ES256) |
| The same browser submits the callback twice (a replayed state) | Refused, with a hint to start the sign-in again; go back to the sign-in page and click the button once more |

The auto-deployed production site and the live demo have no single sign-on configured and are not affected. The new variables and their defaults are in [Configuration · Single sign-on](/dev/configuration#oidc).

### Rolling back {#rollback}

1. Roll the code back to the previous tag and run `up -d --build` again.
2. **Migrations are not rolled back automatically**. If the new version has applied schema changes, you need to restore the database from the pre-upgrade backup before you roll back to the old code. This is also why you must back up before you upgrade.

A small release that only changes the patch number (`0.12.0` → `0.12.1`) usually contains no schema change, so you can roll back the code directly.

The schema changes of v2.32.0 (material libraries) are additive: the new table `material_libraries` (with the system library row), new columns on materials / parameters / aliases / import jobs / staging rows / BOMs / matching runs, and one more value in the permission enum. The only removal is the material unique index, which changes from `material_code` to `(library_id, material_code)`. The previous version starts, reads and converts BOMs against the new schema, but **the old fast material import must not run**: it writes with `on conflict (material_code)`, that index no longer exists, and the job fails. So do not import the material library after rolling back to a version before v2.32.0; to roll back and keep importing, first run `pnpm migrate -- migrate:down` in a maintenance window before starting the old image (it reverts the last batch, i.e. the three migrations of this release: all private libraries and their materials are deleted, the system library row and the added columns are removed), then start the old version.

### Upgrading through a pipeline {#upgrade-pipeline}

The official site ([https://autobom.cn](https://autobom.cn)) upgrades automatically: when a Release is published in the public repository, `.github/workflows/deploy-production.yml` builds the image for that version, then backs up, upgrades and health-checks the server over SSH with a deploy key that can do nothing but deploy, rolling back if anything fails. To connect your own server the same way, follow `deploy/production/README.md` at the repository root to set up the entry script and deploy key on the server and the Actions secrets in the repository; an overview is in [Commits and releases](/contribute/commits-releases#auto-deploy). The manual upgrade (the two sections above) still works.

## Backup {#backup}

Three things need to be backed up:

| Item | Contents | What happens if you lose it |
| --- | --- | --- |
| PostgreSQL | All business data, rules and audit records | **Not recoverable** |
| Object storage (RustFS) | Original BOM files and export results | The row data is still there, but the original files and the downloads are gone |
| `.env.production` | Secrets | Losing `PAYLOAD_SECRET` invalidates all sessions and voids the tokens that have already been issued |

### Built-in backup & restore CLI (recommended) {#backup-cli}

The repository ships a cross-platform CLI (`pnpm backup` / `pnpm restore`) that bundles a PostgreSQL logical dump, all object-storage files (S3/RustFS or the local fallback directory), and a `manifest.json` containing SHA-256 checksums and row-count snapshots across 16 core tables into one self-contained directory:

```bash
# 1. Create a full backup (defaults to ./backups/autobom-backup-<timestamp>)
pnpm backup -- --out ./backups/autobom-20261203

# Database only (skip object storage when you already sync S3 separately)
pnpm backup -- --out ./backups/db-only --skip-objects

# 2. Verify bundle integrity offline (manifest, database.sql.gz, and every object SHA-256)
pnpm restore -- --from ./backups/autobom-20261203 --verify-only

# 3. Dry-run restore (verifies bundle, psql, and target DB connectivity without modifying data)
pnpm restore -- --from ./backups/autobom-20261203 --dry-run

# 4. Execute restore (requires --yes; resets target public schema by default and verifies row counts + migrations afterwards)
pnpm restore -- --from ./backups/autobom-20261203 --yes

# 5. Reset to the moment of the backup (common for a demo environment): after restoring, delete the raw files in
#    object storage that are not part of the backup bundle. Dry-run first to see what would be deleted
pnpm restore -- --from ./backups/autobom-20261203 --dry-run --prune-objects
pnpm restore -- --from ./backups/autobom-20261203 --yes --prune-objects
```

Key flags and safeguards:

- **Prerequisites**: The host running the command needs PostgreSQL 16 client tools (`pg_dump` and `psql`) matching the server major version; pass `--pg-bin <dir>` or set `PG_BIN_DIR` if they are not on `PATH`. The application image does not contain these tools. To use this CLI with a container deployment, run it on a machine that has the PostgreSQL 16 client and can reach the database and object storage (this variant has not been rehearsed yet; `docker compose exec postgres pg_dump` from the manual steps below is unaffected).
- **Bundle layout**: `manifest.json` (app version, PostgreSQL version, migration count, 16 core table counts, per-object size and SHA-256; database passwords are never written), `database.sql.gz` (plain SQL streamed through gzip), and `objects/` (all objects under their original `storage_key`).
- **Safety guards**: Refuses to run without `--yes` (unless `--dry-run` or `--verify-only` is set); always verifies all SHA-256 checksums and rejects path-traversal keys before touching the target database; compares all 16 core table row counts and migration metadata after restore and exits non-zero on any mismatch.
- **Automation-friendly output**: Pass `--json` to emit machine-readable JSON for cron jobs or monitoring scripts.
- **Stop the application and the Worker while restoring**: The restore empties the target database and loads the backup, which is why the manual steps below stop `web worker` first. On a source-based deployment, stop the application and the Worker first and start them again afterwards.
- **A restore leaves objects outside the backup bundle alone**: Objects in object storage that are not part of the bundle (files visitors uploaded after the backup) stay where they are and become orphans with no row pointing at them. The orphan sweep in the data maintenance console has a 7-day grace period for new files, so it does not reclaim them right away. To reset the environment to the moment of the backup, add `--prune-objects`: once the restore and the table-by-table verification have passed, it lists the objects under `raw/` that are not part of the bundle and deletes them. Objects in the bundle and objects outside `raw/` (exports and the like) are left alone, and `--dry-run` only lists. Nothing is deleted when the backup skipped objects, when the verification fails, or when there are more than 200,000 objects than can be listed in one go; the output says so in each case. Failed deletions make the command exit non-zero.
- **Demo-database reset rehearsal (2026-12-08)**: `pnpm backup` of a database loaded with the demo data (73,780 materials, 1,385 BOM rows, 8 objects totalling 1.26 MB) took about 4 s (250 MB of SQL, 31 MB compressed). A copy of that database then went through a load test with 20 browsing and 20 uploading users and ended up with 40 extra objects; `pnpm restore -- --yes --prune-objects` on it took 10–13 s: the table-by-table verification and the migration records matched, the 40 objects (about 6.0 MB) were deleted, and the object directory was back to 8 objects. The rehearsal was done on a source-based deployment in production mode, not in containers.
- **Recorded rehearsal baseline (2026-12-03)**: Full backup of a database holding 73,890 materials, 10,744 BOM rows, 12,209 audit logs, 28 migrations, and 1,012 objects (53.90 MB) compressed 261.5 MB of plain SQL to 30.28 MB; full `pnpm restore -- --yes` into an empty database completed and verified in 12.97 s with zero row-count mismatches and zero schema drift.

If you prefer not to install the PostgreSQL 16 client on the host, you can still use the manual Docker Compose commands below.

### Database (manual Docker Compose steps) {#backup-db}

```bash
# Logical backup (recommended; it can be restored across versions)
docker compose -f docker-compose.prod.yml --env-file .env.production \
  exec -T postgres pg_dump -U autobom -d autobom -Fc -f /tmp/autobom-backup.dump

# Copy it out of the container before you archive it
docker compose -f docker-compose.prod.yml --env-file .env.production \
  cp postgres:/tmp/autobom-backup.dump ./backups/autobom-$(date +%F).dump
```

The values after `-U` and `-d` are `POSTGRES_USER` and `POSTGRES_DB` from `.env.production` (both default to `autobom`). We recommend backing up once a day, keeping 30 days of backups, and storing the backup files on **another machine or in object storage**.

### Object storage {#backup-storage}

RustFS stores objects as files in the `object_data` volume. The simplest approach, and the one that does not depend on any specific tool, is to back up this volume directly:

```bash
mkdir -p backups
# The full name of the volume carries the project prefix; confirm it with docker volume ls | grep object_data
docker run --rm -v autobom_object_data:/data:ro -v "$PWD/backups:/backup" alpine \
  tar czf /backup/objects-$(date +%F).tgz -C /data .
```

An online backup does not guarantee consistency for a file that is being written. The safe approach is to stop the two services that write to object storage first:

```bash
docker compose -f docker-compose.prod.yml --env-file .env.production stop web worker
# ...run the tar command above...
docker compose -f docker-compose.prod.yml --env-file .env.production start web worker
```

You can also sync the objects with any S3 client (for example `aws --endpoint-url http://<address>:9000 s3 sync s3://autobom ./backups/autobom` from the AWS CLI, or rclone). The advantage is that you can sync to another machine or to object storage in the cloud. The console port is bound to the loopback address of the host only, so run the command on the server itself.

### Restoring object storage {#restore-storage}

```bash
docker compose -f docker-compose.prod.yml --env-file .env.production stop web worker rustfs
docker run --rm -v autobom_object_data:/data -v "$PWD/backups:/backup:ro" alpine \
  sh -c 'find /data -mindepth 1 -delete && tar xzf /backup/objects-2026-11-25.tgz -C /data'
docker compose -f docker-compose.prod.yml --env-file .env.production up -d
```

## Restore {#restore}

```bash
# Stop the services that write to the database
docker compose -f docker-compose.prod.yml --env-file .env.production stop web worker

# Restore the database (this overwrites the existing data)
docker compose -f docker-compose.prod.yml --env-file .env.production \
  cp ./backups/autobom-2026-11-25.dump postgres:/tmp/restore.dump
docker compose -f docker-compose.prod.yml --env-file .env.production \
  exec -T postgres pg_restore -U autobom -d autobom --clean --if-exists /tmp/restore.dump

# Start again
docker compose -f docker-compose.prod.yml --env-file .env.production start web worker
```

The database and object storage must be restored to **the same point in time**: the object files that the row data points to must still be there. Otherwise the BOM detail page opens, but the original file and the export results cannot be downloaded.

:::tip Run restore drills regularly
A backup that has never been verified by a restore does not count as a backup. We recommend doing a complete restore in a test environment from the most recent backup file every quarter, and recording how long it takes.
:::
