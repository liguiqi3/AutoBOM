---
title: 持续集成
description: 推送与 PR 自动跑什么：质量检查、单元与集成测试、端到端，合入 main 的推送与 PR 另有镜像构建与冒烟、Odoo 互操作；代码扫描、覆盖率，以及首次启用需要的仓库设置
sidebar_position: 4
---

项目的 CI 建在 **GitHub Actions** 上，对公开仓库免费。全部通过是合并的前提。流水线定义在仓库的 `.github/workflows/` 下。

## 一张图 {#overview}

```mermaid
flowchart LR
  push[推送 / PR] --> quality[quality<br/>类型 · Lint · 夹具回归<br/>文档站构建 · 应用构建]
  quality -->|传递构建产物| test[test<br/>迁移 · 建桶 · 单元 + 集成 · 覆盖率<br/>端到端]
  push --> docker[docker<br/>构建生产镜像 · 两份 Compose 冒烟]
  push --> codeql[codeql<br/>静态安全扫描]
  quality --> odoo[odoo<br/>真实 Odoo 17 / 18 互操作<br/>暂不阻断发版]
  quality --> release{推送到 main？}
  test --> release
  docker --> release
  release -->|是| rel[release<br/>semantic-release]
  release -->|否| stop[不发版]
  test -.->|覆盖率| extras[codecov · sonar<br/>可选，不阻断]
```

## 各项检查 {#checks}

### quality {#quality}

不依赖数据库，最先出结果。

| 步骤 | 命令 | 查什么 |
| --- | --- | --- |
| 安装依赖 | `pnpm install --frozen-lockfile` | 锁文件与各工作区包的依赖声明对得上。对不上时全新克隆装不了依赖，后面每一步都跑不了（v2.23.0 出过一次）；改了依赖要把 `pnpm-lock.yaml` 一起提交，`verify:fixtures` 里的守护用例 `workspaceLockfile` 在本机也拦 |
| 类型检查 | `pnpm typecheck`、`pnpm --dir apps/docs typecheck` | TypeScript 严格模式下的类型错误（应用与文档站） |
| 提交信息规范 | `commitlint` | PR 标题符合 Conventional Commits。squash 合并时标题就是提交信息，而它决定版本号 |
| 代码规范 | `pnpm lint` | ESLint 错误（存量警告不计失败） |
| 密钥与敏感信息检查 | `pnpm secrets:check` | 全部跟踪文件里有没有密钥、登录凭据与不该入库的文件（环境文件、私钥、抓包、数据库转储）；本机放了说法词表时再查会进公开仓库的文件里不该有的说法（词表不进仓库，公开仓库的克隆里不查这一类）。规则在 `scripts/secrets-check.mjs`，与提交前的钩子是同一份；**不需要数据库** |
| 导入器夹具回归 | `pnpm verify:fixtures` | 导入器对历史 BOM 样本的解析结果没有变化，以及源码里的单元测试。**不需要数据库** |
| Odoo 插件离线检查 | `python3 -I integrations/odoo/tests/test_connector_payload.py`（连同 Python 编译与 XML 良构检查） | Odoo 插件发给 AutoBOM 的请求内容与幂等键。只用标准库、不启动 Odoo；真实 Odoo 里的安装与推送见下面的 `odoo` 作业 |
| 文档站构建 | `pnpm docs:build` | 文档里的链接、MDX、Mermaid 图是否正确；**死链会让构建失败** |
| 应用构建 | `pnpm build` | 生产构建能否通过。这一步不连数据库，证明构建不依赖数据库状态 |

构建产物（`.next` 与文档站）打包传给后面的测试复用，避免重复构建。

### test {#test}

在**真实的基础设施**上跑，流程与生产部署一致：

1. 起服务容器：PostgreSQL 16、Redis 7、对象存储 RustFS（与生产 Compose 用的是同一个镜像）。
2. **用迁移建表**（`pnpm migrate`，不是 push）——每条 PR 都会验证整条迁移链能在空库上跑通。
3. 建存储桶（`pnpm --dir apps/web storage:ensure-bucket`）。
4. 单元 + 集成测试，统计覆盖率（`pnpm --dir apps/web test:ci`）。因为配置了对象存储，集成测试里的存储用例走的是真实的 S3 服务，而不是本地目录回退。
5. 灌入端到端的最小数据集（`pnpm seed:e2e`）。
6. 以**生产模式**启动应用与 Worker，等健康检查通过。
7. Playwright 跑端到端用例。上传的文件写进对象存储、由 Worker 读回——这条链路在 CI 里是真实跑通的。

所以一条 PR 合并之前，迁移 → 构建 → 启动 → 上传 → 匹配 → 确认 → 导出，每一环都实际执行过一遍。

这个作业的运行器固定在 `ubuntu-24.04`，不用 `ubuntu-latest`：它要装 Playwright 的 Chromium，而 `ubuntu-latest` 已经是 26.04，Playwright 1.58 不支持（其余作业照旧用 `ubuntu-latest`）。RustFS 服务容器的凭据变量名是 `RUSTFS_ACCESS_KEY` / `RUSTFS_SECRET_KEY`——写成别的名字 RustFS 不报错，而是用自己的默认凭据启动，建桶那一步会得到 403（v0.10.0 到 v0.14.0 开发期间 CI 就是这样一直失败的）。

### odoo {#odoo}

把 AutoBOM 与 **真实的 Odoo** 对接一遍：用官方 `odoo` 镜像起一个 Odoo 实例（17 与 18 各一个作业），在空库上迁移后以生产模式启动应用，然后：

1. 把仓库里的插件 `integrations/odoo/autobom_plm_connector` 拷进 Odoo 容器并安装（连同 `mrp` 等依赖一起初始化一个新库），再对同一个版本执行一次升级（`odoo -u autobom_plm_connector`）。安装与升级走的是两段代码：清单里的值要到升级时才写回模块记录并校验，只有新建安装的检查发现不了写错的清单。
2. 跑 `apps/web/tests/e2e/odooInterop.e2e.spec.ts`：
   - **服务端推送**：AutoBOM 建一个指向这个 Odoo 的 live 连接（口令只以环境变量名记录），把已转化的 BOM 推过去——首次 `created`、重推 `updated`，Odoo 里始终只有一条 `mrp.bom`、行被整批替换而不是累加、未匹配的行不写入；
   - **插件回调**：在 Odoo 里触发「Convert with AutoBOM」，插件从容器里回调宿主机上的 AutoBOM，行的物料被换成标准物料、来源物料被记下、Chatter 里留下摘要；重复点击命中同一次转化，改了数量才触发新的转化。

对照官方源码核对视图、离线用例和测试替身都替代不了「真的装一次、真的推一次」——v0.32.0 的插件视图问题（Odoo 17 的部件清单是 `<tree>` 而不是 `<list>`）就是靠对照源码才发现的，这一步把它变成合入 `main` 的推送与 PR 上都会跑的检查。它目前**不阻塞发版**（`release` 不依赖它）；稳定运行一段时间后再并入发版的前提。本机没有配 `ODOO_INTEROP_URL` 时，这份用例整份跳过。

没有 Docker 的机器上也能跑同一份用例：从源码起 Odoo（17.0 或 18.0 分支），对空库执行 `odoo-bin -d <库名> -i autobom_plm_connector --stop-after-init --without-demo=ALL` 装好插件，起服务，再让 `ODOO_INTEROP_URL`、`ODOO_INTEROP_DB`、`ODOO_INTEROP_USER`、`ODOO_INTEROP_PASSWORD`、`ODOO_INTEROP_CALLBACK_URL` 指向它，以生产模式跑这份用例。v0.44.0 就是这样第一次把插件装到了真实的 Odoo 18 上，并且发现了读源码没发现的问题：定时任务的数据文件里还写着 `numbercall` 与 `doall`，而这两个字段在 Odoo 18 里已经删了，插件在 18 上根本装不上（`Invalid field 'numbercall'`）。两版共用的数据文件的口径：只写两版都有的东西，版本专有的取值放进安装钩子里、按有没有这个字段再写。

另一个问题只有升级才暴露：清单里的许可证写成了 Odoo 不认的取值（`MIT`），新建安装照样成功，升级（`odoo-bin -d <库名> -u autobom_plm_connector --stop-after-init`）却直接失败并回滚。所以本机验证插件时，除了新装，还要走一遍升级。

### docker {#docker}

构建生产镜像（根目录的 `Dockerfile`），然后用 `docker-compose.prod.yml` 把整套服务拉起来：迁移服务跑完整条迁移链、建桶服务建好存储桶、应用以非 root 用户启动，等到 web 容器的健康检查返回 200，确认 Worker 已经启动（启动日志里出现登记每小时复核提醒的那一行）而且没有重启过——Worker 是经 tsx 读源码运行的，运行镜像少了依赖时只有它会反复重启；再访问登录页与文档站，最后全部销毁。随后把开发用的 `docker-compose.yml` 也拉起来验证一次。这验证的是**部署路径本身**。

### codeql {#codeql}

GitHub 的 CodeQL 对 TypeScript 做静态安全扫描，结果出现在仓库的 Security 页。每次 PR、每次推送与每周定时各跑一次。私有仓库需要 GitHub Advanced Security 才能扫描；公开仓库上这一项自动运行。

依赖漏洞由 Dependabot 负责：它每周检查一次 npm 依赖、GitHub Actions 与基础镜像的版本，有更新时自动提 PR，由同一条 CI 验证。每次流水线还会审计生产依赖里的高危漏洞（`audit`，仅提醒，不阻断）。审计的基准是 **0 严重、0 高危**（v0.14.0 起重新做到，见 `docs/releases/`）：出现严重或高危项时，先升级带修复的那个直接依赖；父依赖迟迟不跟的传递依赖，钉在根 `package.json` 的 `pnpm.overrides` 里，并在升级父依赖之后逐条核对是否还需要。

评估后决定暂不升级的通告，在审计命令里用 `--ignore` 点名，并记在这里（目前一条）：

- **GHSA-2756-j7rr-9464**（`unzipper` 0.12.4 及更早版本的 Zip Slip；2026-12-12 发现；经 `exceljs` 带进来的传递依赖）。漏洞出在「解压到磁盘」时的路径校验上；`exceljs` 只用它的流式解析（读进内存，不落盘），应用也从不走 `exceljs` 的流式读取（导入、导出与模板都走普通的读取与写入，有守护用例守着这一条），所以没有被利用的路径。没有升级到 0.12.5：实测升上去之后 `exceljs` 的流式读取直接报错。什么时候去掉这一项：`exceljs` 换成别的库、或它自带的 `unzipper` 跟上修复版的时候。

### release {#release}

仅当 `main` 上有新提交、且 quality / test / docker 全部通过时运行 semantic-release。见 [提交与发布](/contribute/commits-releases)。自己建镜像仓库的时候，在它的 Settings → Secrets and variables → Actions → Variables 里加一个仓库变量 `RELEASES_FROM_HERE`、值填 `false`：版本号只在开发仓库里算，镜像仓库跟着走，这个作业就不运行。

## 覆盖率与代码质量 {#quality-gates}

两套都是开源项目可以免费使用的方案，**都只做信息展示，不作为合并门槛**：

- **Codecov**：每次 PR 给出覆盖率的变化，并标出哪些行没被测到。配置在 `codecov.yml`。上传需要令牌：到 [codecov.io](https://codecov.io) 导入仓库，把令牌加进仓库密钥 `CODECOV_TOKEN`；没有令牌时这一步自动跳过。
- **SonarCloud**：综合的代码质量管理——缺陷、漏洞、复杂度、重复率、可维护性，并导入上面的覆盖率。只对公开仓库免费：到 [sonarcloud.io](https://sonarcloud.io) 导入仓库，把 `SONAR_TOKEN` 加进仓库密钥，并按页面给出的值修改 `sonar-project.properties` 里的组织与项目密钥。没有令牌或仓库是私有时，这一项自动跳过。

覆盖率只统计业务逻辑（`apps/web/src/lib` 与导入器包）。页面与组件由端到端用例覆盖，不计入。

## 文档站发布 {#docs}

另一个工作流负责文档站（`apps/docs`）：

| 事件 | 做什么 |
| --- | --- |
| PR、向 `main` 推送（文档有变化） | 只构建，确认没有死链 |
| `main` 上文档有变化、手动触发 | 构建成可独立部署的版本并发布到 **GitHub Pages**：`https://<账号>.github.io/<仓库名>/` |

发布新版本不单独触发：发布提交会更新 `docs/releases/` 下的更新日志与 `package.json`，属于「文档有变化」。

私有仓库在免费计划上没有 Pages，发布步骤会跳过。应用内的 `/docs` 不走这个工作流，它随应用一起构建。

## 正式发布之后自动上线 {#deploy}

第三个工作流 `.github/workflows/deploy-production.yml`（Actions 列表里叫「上线部署」）只做一件事：公开仓库的 Release 一发布，就把这一版发到官方站点——构建并推送镜像，再经一把只能上线的部署密钥到服务器做备份、切换、健康核对，没通过就回退。它独立于上面这条流水线（预发布只构建镜像、不上线；同一时间只跑一轮）。概述见[提交与发布](/contribute/commits-releases#auto-deploy)，接入自己的服务器见仓库根目录的 `deploy/production/README.md`。

## 触发条件 {#triggers}

| 事件 | 触发 |
| --- | --- |
| 向 `main` 推送 | 全部检查 + 发布 + 文档发布 |
| 只改文档的推送（`docs/**`、`**/*.md`、`LICENSE`） | 不触发这一条流水线：文档站有自己的工作流，只改文档不会影响应用 |
| 向 `feature/**` 推送 | 质量检查 + 测试（不构建镜像、不跑 Odoo、不发布） |
| 针对 `main` 的 PR | 全部检查（不发布） |
| Dependabot 的 PR | 质量检查 + 测试（依赖升级合入 `main` 的那一轮推送会把镜像与 Odoo 跑一遍） |
| 每周定时 | CodeQL |
| 手动（Actions 页面的 Run workflow） | 在选中的分支上跑全部检查；只有 `main` 会发布 |

同一分支上的新推送会取消还没跑完的旧流水线，避免浪费额度；`main` 上的流水线总是跑完。

### 运行时长与「作业没有启动」 {#minutes}

公开仓库的 Actions 不占额度；私有仓库按账号的运行时长额度计费，所以镜像与 Odoo 这两个最花时间的作业只在合入 `main` 的推送、PR 与手动触发时跑。2026-12-03 之前是每次推送都跑全套：那五天里成功跑了 52 轮（当时每轮各作业合计 32–35 分钟），此后作业就因为账号的 Actions 计费被拒而不再启动。各作业的时长（2026-12-03 在 GitHub 上实测）：质量检查 8–9 分钟，测试 16 分钟，镜像与部署冒烟 7–9 分钟，依赖审计 1 分钟以内；Odoo 作业（两个版本各一轮）是那之后才加的，2026-12-15 起在公开仓库上跑（v2.14.1 的快照上那一轮通过）。按这个算法，向功能分支推送一轮约 25 分钟，PR 与向 `main` 推送再加镜像与 Odoo。

作业**没有启动**与「跑失败了」在 Actions 列表里都是红叉，分清楚的办法是看作业的步骤：

```bash
gh run list --branch main --limit 5      # 最近几轮的结论
gh run view <运行编号> --json jobs       # 每个作业的结论与步骤数
```

步骤数是 0、注释写着「The job was not started because recent account payments have failed or your spending limit needs to be increased」的，是账号的 Actions 额度或付款方式的问题（GitHub 的 Settings → Billing and plans）：代码一行都没有运行，改代码没有用。额度恢复之后，到 Actions 页面手动 Run workflow 补跑一轮。

## 首次启用需要的仓库设置 {#setup}

流水线文件随仓库走，但有几项需要在 GitHub 的仓库设置里打开一次（仅维护者）：

| 设置 | 位置 | 作用 |
| --- | --- | --- |
| Actions 权限 | Settings → Actions → General → Workflow permissions，选 **Read and write permissions** | 发布任务需要写权限来打标签与发 Release |
| 允许 Actions 推送到 `main` | Settings → Branches，若给 `main` 开了分支保护，需要把 `github-actions[bot]` 加入「允许绕过」 | 自动发布的版本提交要能推进 `main` |
| 必过检查 | Settings → Branches，给 `main` 的保护规则勾选 CI 的各作业 | 「全部通过才能合并」由分支保护来保证 |
| GitHub Pages | Settings → Pages，Source 选 **GitHub Actions** | 文档站自动发布。私有仓库需要 Pro / Team 及以上的计划 |
| `CODECOV_TOKEN`（可选） | Settings → Secrets and variables → Actions | 覆盖率上传，见上 |
| `SONAR_TOKEN`（可选） | 同上 | SonarCloud 扫描，见上 |
| 自动上线的密钥（可选） | Settings → Secrets and variables → Actions，以及 Settings → Environments | 工作流「上线部署」用的五个仓库密钥与 `production` 环境；不接服务器就不用配，见仓库根目录的 `deploy/production/README.md` |

:::note 必过检查只设 CI 工作流
文档站工作流只在文档有变化时触发，CodeQL 在私有仓库上不运行，把它们设为必过检查会让不相关 PR 的检查一直等不到。
:::

## 在本地复现 CI {#local}

```bash
pnpm typecheck && pnpm --dir apps/docs typecheck && pnpm lint
pnpm secrets:check                        # 密钥与敏感信息，不需要数据库
pnpm verify:fixtures                        # 不需要数据库
pnpm docs:build && pnpm build               # 不需要数据库
pnpm migrate                                # 需要数据库
pnpm --dir apps/web storage:ensure-bucket   # 需要对象存储
pnpm --dir apps/web test:ci                 # 单元 + 集成 + 覆盖率
pnpm seed:e2e
# 另开两个终端：pnpm start 与 pnpm worker（生产模式）
pnpm test:e2e
```

镜像构建与两份 Compose 的冒烟需要有 Docker 的机器，照 CI 的 `docker` 作业一步步执行即可。

## 在 GitLab 上 {#gitlab}

仓库同时带了 `.gitlab-ci.yml`，内容与 GitHub 侧对应：质量检查、空库迁移后的单元与集成测试，端到端为手动触发。它需要 Runner 上有 Docker。见 [GitLab 与 Gitee 协作](/contribute/gitlab-gitee)。`odoo` 作业与质量检查里的「Odoo 插件离线检查」目前只在 GitHub 的 `ci.yml` 里。
