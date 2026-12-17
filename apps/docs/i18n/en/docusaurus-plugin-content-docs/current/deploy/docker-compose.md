---
title: Launching with Docker Compose
description: Bring up the infrastructure with the development Compose file shipped in the repository, and how it differs from a production deployment
sidebar_position: 1
---

The repository ships two Compose files with different purposes:

| File | Purpose | How the app runs |
| --- | --- | --- |
| `docker-compose.yml` | **Development**: infrastructure only (PostgreSQL, Redis, RustFS object storage) | `pnpm dev` + `pnpm worker` on the host |
| `docker-compose.prod.yml` | **Production**: builds an image with the Dockerfile, and the app, the worker and migrations all run in containers | See [Production environment](/deploy/production) |

Both files are verified by CI. Every push brings up the development infrastructure and waits until it is healthy, then runs the whole stack with the production Compose file (see [Continuous integration](/contribute/ci)).

## Development environment {#dev}

```bash
pnpm install
cp apps/web/.env.example apps/web/.env   # the defaults match the services below
docker compose up -d                     # PostgreSQL, Redis and RustFS; the bucket is created on first startup
pnpm migrate                             # create tables
pnpm seed:dev                            # initial administrator
pnpm dev                                 # the app
pnpm worker                              # in another terminal
```

The app runs on the host, so code changes take effect immediately and you do not need to install the dependencies again inside a container. `create-bucket` in the Compose file is a one-off service that creates the `autobom` bucket at startup (it is skipped if the bucket already exists). After that, you can manage each service on its own:

```bash
docker compose ps                       # show status
docker compose logs -f postgres         # show logs
docker compose stop                     # stop everything (data stays in the volumes)
docker compose down -v                  # stop and delete the data volumes (wipes the database and uploaded files; use with care)
```

| Service | Address | Default credentials |
| --- | --- | --- |
| PostgreSQL | `127.0.0.1:5432`, database `autobom` | `postgres` / `postgres` |
| Redis | `127.0.0.1:6379` | None |
| S3 interface (RustFS) | `127.0.0.1:9000` | `autobom-dev` / `autobom-dev-secret` |
| Object storage console (RustFS) | `http://localhost:9001` | Same as above |

:::info Ports are bound to the loopback address only
These development services listen on `127.0.0.1` only, so other machines on the same network cannot reach them. The credentials above are fixed development defaults. Do not expose these services directly to the outside.
:::

:::note You can also run without object storage
The `S3_*` variables in `apps/web/.env.example` are commented out by default. Without them, uploaded files are saved in the local `storage/objects/` directory, which makes no difference for single-machine use. To connect a real object storage service (for example, to verify that exported files are really written to S3), uncomment the `S3_*` block. Its defaults match the table above.
:::

## Switching to your own object storage {#other-storage}

The app uses only the standard S3 interface (writes, reads and health probes), so any S3-compatible service works: object storage from cloud providers (Alibaba Cloud OSS, Tencent Cloud COS, AWS S3, and so on), or self-hosted MinIO or Garage. Point `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY` to your service, and run this once if the bucket does not exist:

```bash
pnpm storage:ensure-bucket
```

For a service that supports only virtual-hosted-style addressing (the bucket name is part of the address, as in `<bucket-name>.oss-cn-hangzhou.aliyuncs.com`), set `S3_FORCE_PATH_STYLE` to `false`.

## Machines without Docker {#no-docker}

On environments such as Windows where installing Docker is inconvenient, you can build an isolated setup with portable PostgreSQL and Redis. See [`apps/web/README.local-dev.md`](https://github.com/liguiqi3/AutoBOM/blob/main/apps/web/README.local-dev.md) in the repository for the steps. The app itself still runs with `pnpm dev` + `pnpm worker`, and files are stored in the local directory by default.

## Next steps {#next}

- Serving the app to the outside: [Production environment](/deploy/production)
- Version upgrades, backup and restore: [Upgrade and backup](/deploy/upgrade)
