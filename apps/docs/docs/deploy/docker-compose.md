---
title: Docker Compose 启动
description: 用仓库自带的开发用 Compose 拉起基础设施，以及它与生产部署的区别
sidebar_position: 1
---

仓库自带两套 Compose 文件，用途不同：

| 文件 | 用途 | 怎么跑应用 |
| --- | --- | --- |
| `docker-compose.yml` | **开发**：只负责基础设施（PostgreSQL、Redis、对象存储 RustFS） | 在宿主机上 `pnpm dev` + `pnpm worker` |
| `docker-compose.prod.yml` | **生产**：用 Dockerfile 构建镜像，应用、Worker 与迁移都在容器里跑 | 见 [生产环境](/deploy/production) |

两套文件由 CI 验证：每次推送都会把开发用的基础设施拉起来等到健康，并用生产 Compose 把整套服务跑通（见 [持续集成](/contribute/ci)）。

## 开发环境 {#dev}

```bash
pnpm install
cp apps/web/.env.example apps/web/.env   # 默认值对应下面这些服务
docker compose up -d                     # PostgreSQL、Redis、RustFS，首次启动会顺带建好存储桶
pnpm migrate                             # 建表
pnpm seed:dev                            # 初始管理员
pnpm dev                                 # 应用
pnpm worker                              # 另一个终端
```

应用跑在宿主机上，改代码即时生效，也不用在容器里再装一遍依赖。Compose 文件里的 `create-bucket` 是一次性服务，启动时建好 `autobom` 桶（已存在则跳过）。之后可以单独管理某个服务：

```bash
docker compose ps                       # 看状态
docker compose logs -f postgres         # 看日志
docker compose stop                     # 停止全部（数据保留在卷里）
docker compose down -v                  # 停止并删除数据卷（会清空数据库与已上传的文件，慎用）
```

| 服务 | 地址 | 默认凭证 |
| --- | --- | --- |
| PostgreSQL | `127.0.0.1:5432`，库 `autobom` | `postgres` / `postgres` |
| Redis | `127.0.0.1:6379` | 无 |
| S3 接口（RustFS） | `127.0.0.1:9000` | `autobom-dev` / `autobom-dev-secret` |
| 对象存储控制台（RustFS） | `http://localhost:9001` | 同上 |

:::info 端口只绑定在回环地址上
开发用的这几项服务只监听 `127.0.0.1`，同一网络里的其它机器访问不到。这些是开发用的固定口令，不要把服务直接对外暴露。
:::

:::note 不连对象存储也可以
`apps/web/.env.example` 里的 `S3_*` 默认是注释掉的：不配置时上传的文件保存在本地的 `storage/objects/` 目录，单机使用没有差别。想连真实的对象存储（例如验证导出文件确实写进了 S3），把 `S3_*` 那一段的注释去掉即可，默认值与上表一致。
:::

## 换成自己的对象存储 {#other-storage}

应用只使用标准的 S3 接口（写入、读取、健康探测），任何 S3 兼容服务都可以：云厂商的对象存储（阿里云 OSS、腾讯云 COS、AWS S3 等）、自建的 MinIO 或 Garage。把 `S3_ENDPOINT`、`S3_BUCKET`、`S3_ACCESS_KEY_ID`、`S3_SECRET_ACCESS_KEY` 指向你的服务，存储桶不存在时执行一次：

```bash
pnpm storage:ensure-bucket
```

只支持「虚拟主机风格」寻址（地址里带桶名，如 `桶名.oss-cn-hangzhou.aliyuncs.com`）的服务，把 `S3_FORCE_PATH_STYLE` 设为 `false`。

## 没有 Docker 的机器 {#no-docker}

Windows 等不方便装 Docker 的环境，可以用便携版 PostgreSQL 与 Redis 搭一套隔离环境，做法见仓库里的 [`apps/web/README.local-dev.md`](https://github.com/liguiqi3/AutoBOM/blob/main/apps/web/README.local-dev.md)。应用本身仍然用 `pnpm dev` + `pnpm worker`，文件默认存到本地目录。

## 下一步 {#next}

- 对外提供服务：[生产环境](/deploy/production)
- 版本升级、备份与恢复：[升级与备份](/deploy/upgrade)
