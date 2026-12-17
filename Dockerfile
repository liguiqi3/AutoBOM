# syntax=docker/dockerfile:1
# AutoBOM 生产镜像：pnpm monorepo 的多阶段构建。同一个镜像承担三个角色（启动命令在 docker-compose.prod.yml 里）：
#   web     Next.js 服务，端口 3000
#   worker  队列消费者，必须与 web 同时运行
#   migrate 执行数据库迁移，跑完即退出
# pnpm 只在构建期与一次性运维命令（docker compose exec … pnpm …）里使用。容器的启动命令直接用 node
# （Next 的入口、由 tsx 加载的 Worker 与迁移脚本，见 docker-compose.prod.yml），不经过 pnpm。
# 构建上下文必须是仓库根目录：docker build -t autobom .
# 应用以非 root 用户运行；镜像由 .github/workflows/ci.yml 的 docker 作业构建并冒烟验证
# 运行层只带应用的生产依赖：文档站的依赖只在自己的构建层里装，应用与导入器包的开发依赖在构建之后原地裁掉

FROM node:24-bookworm-slim AS base
ENV NEXT_TELEMETRY_DISABLED=1
# pnpm 版本与 package.json 的 packageManager 一致。装成全局包而不用 corepack：
# corepack 把下载好的 pnpm 缓存在调用者的家目录下，镜像换成另一个用户运行后就找不到缓存，会转而联网下载
RUN npm install --global pnpm@10.34.4
# 构建上下文里没有 .git，husky 的 prepare 脚本无事可做，直接跳过
ENV HUSKY=0
# 工作目录归运行用户所有
RUN mkdir -p /repo && chown node:node /repo
WORKDIR /repo

# 四个工作区包的清单与 lockfile：下面的依赖层各装各的，都只按 lockfile 安装，源码改动不会让它们失效
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY apps/web/package.json apps/web/.npmrc* apps/web/
COPY apps/docs/package.json apps/docs/package.json
COPY packages/core/package.json packages/core/package.json
COPY packages/importers/package.json packages/importers/package.json

# 文档站构建层：只装文档站的依赖。产物落在 apps/web/public/docs（Next.js 在运行时提供），由应用构建层带走；
# 文档站的源码与依赖都不进运行镜像
FROM base AS docs
RUN pnpm install --frozen-lockfile --filter "@autobom/docs..."
COPY apps/docs apps/docs
RUN mkdir -p apps/web/public && pnpm --dir apps/docs build

# 应用构建层：只装应用（连同它依赖的工作区包）的依赖，含构建要用的开发依赖。
# 配置在加载时就强制要求这两个变量（fail-fast）。构建期不会连接数据库，给占位值即可；
# 真正的值在运行时通过环境变量传入。hadolint 按变量名判断「像敏感信息」，这里只是占位值
FROM base AS build
# hadolint ignore=DL3064
ARG DATABASE_URL=postgres://build:build@127.0.0.1:5432/build
# hadolint ignore=DL3064
ARG PAYLOAD_SECRET=build-time-placeholder-secret
# hadolint ignore=DL3064
ENV DATABASE_URL=$DATABASE_URL PAYLOAD_SECRET=$PAYLOAD_SECRET PAYLOAD_DB_PUSH=false
RUN pnpm install --frozen-lockfile --filter "@autobom/web..."
COPY . .
COPY --from=docs /repo/apps/web/public/docs apps/web/public/docs
# 本地存储回退目录（未配置对象存储时使用）；构建缓存只在构建期有用，不带进镜像
RUN mkdir -p storage \
  && pnpm --dir apps/web build \
  && rm -rf apps/web/.next/cache
# 把开发依赖原地裁掉：运行层拷贝的就是这一层，裁剩下的只有应用与导入器包的生产依赖。
# 必须原地进行，不能另起一层只装生产依赖——Next（Turbopack）构建后在 apps/web/.next/node_modules 里放了一批
# 指向这份依赖仓的绝对链接（@aws-sdk/client-s3-<哈希> 这类外部模块的代理），两份依赖仓的目录名对不上，链接就断了。
# pnpm install --prod 也不是裁剪：它会先删掉整个依赖目录重装。pnpm prune --prod 只重建包目录下的 node_modules
# （只留生产依赖的链接），依赖仓里生产依赖的目录名不变；它只能在包目录里跑（在根目录跑会把各个包的依赖链接
# 都当成多余的删掉），重建前要确认，没有终端时得带 CI=true。文档站的源码运行时用不到
RUN CI=true pnpm --dir apps/web prune --prod \
  && CI=true pnpm --dir packages/core prune --prod \
  && CI=true pnpm --dir packages/importers prune --prod \
  && rm -rf apps/docs

# 运行层：保留构建产物与生产依赖（Next.js 未启用 standalone，运行时需要 node_modules）。
# 整棵目录归运行用户所有：Next 的缓存目录与应用的本地存储目录在运行期都要可写
FROM base AS runtime
COPY --from=build --chown=node:node /repo /repo
ENV NODE_ENV=production \
    PAYLOAD_DB_PUSH=false \
    PORT=3000 \
    HOSTNAME=0.0.0.0
# 与 package.json 的脚本保持一致：不打印依赖库的弃用警告
ENV NODE_OPTIONS=--no-deprecation
# node 官方镜像里 node 用户的 UID 与 GID 都是 1000。写数字而不是用户名：Kubernetes 的 runAsNonRoot 这类策略只认数字
USER 1000:1000
EXPOSE 3000
WORKDIR /repo/apps/web
# 与 package.json 的 start 脚本等价（cross-env NODE_OPTIONS=--no-deprecation next start）
CMD ["node", "node_modules/next/dist/bin/next", "start"]
