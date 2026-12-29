---
title: 提交规范与自动发布
description: Conventional Commits 怎么写、版本号怎么由提交信息算出来、semantic-release 做了什么、怎么写破坏性变更，以及正式发布之后怎么自动上线
sidebar_position: 3
---

项目用 **语义化版本**（SemVer）管理版本号，并用 [semantic-release](https://semantic-release.gitbook.io/) 把「定版本号、写更新日志、打标签、发 GitHub Release」全部自动化。没有人手工决定下一个版本是几——**它是由合并进 `main` 的提交信息算出来的**。

## 版本号的格式 {#semver}

```text
主版本.次版本.修订号
  0   . 13  .  0
```

| 位置 | 什么时候加 | 含义 |
| --- | --- | --- |
| 修订号 | 修复了一个缺陷，行为向后兼容 | 升级不会出问题 |
| 次版本 | 新增了功能，行为向后兼容 | 有新东西可用 |
| 主版本 | 有不兼容的变更 | 升级前要读说明 |

项目在 v1.0.0 之前处于 `0.x` 阶段：接口与数据结构仍可能调整，次版本之间也可能有不兼容的改动。**从 v1.0.0 起按上表的约定执行**：`/api/v1` 开放接口、Webhook 事件负载与数据结构的不兼容变更会升主版本号，并单独列在更新日志的「不兼容变更」一节（v1.0.0 及之前的更新日志里，这一节的标题是 BREAKING CHANGES）；新增能力升次版本号，修复升修订号。

## 提交信息的格式 {#conventional-commits}

```text
<类型>(<可选的作用域>): <简述>

<可选的正文>

<可选的脚注，如 BREAKING CHANGE: ...>
```

类型前缀、`BREAKING CHANGE:` 这个标记和作用域用英文——工具靠它们算版本号；**简述与正文用中文**。

| 类型 | 对版本的影响 | 例子 |
| --- | --- | --- |
| `fix` | 修订号 +1 | `fix: 导入任务完成后保留上传参数` |
| `feat` | 次版本 +1 | `feat: 我的正则规则` |
| 带 `BREAKING CHANGE:` 脚注，或类型后加 `!` | 主版本 +1 | `feat!: 匹配只能使用已发布的规则版本` |
| `perf` | 修订号 +1（性能改进） | `perf: 批量写入暂存记录` |
| `docs`、`test`、`ci`、`chore`、`refactor`、`build`、`style` | **不发布** | `docs: 更新部署指南` |

### 写好一条提交信息 {#how-to-write}

- 简述用动词开头，说清「做了什么」：`fix: 对齐 BOM 详情的页签`，不要只写「修好了」或「更新」。
- 一条提交只做一件事；一个 PR 压成一条提交。
- 简述保持简短；原因、背景、取舍写在正文里。
- 作用域可选，用来标明影响的范围：`feat(api): ...`、`fix(import): ...`。
- **语言**：类型前缀与 `BREAKING CHANGE:` 标记保持英文，其余用中文。更新日志与 GitHub Release 是按提交生成的，项目的文档一律用中文（规范在仓库根目录的 `docs/文档规范.md`）。

### 破坏性变更 {#breaking}

凡是会让使用者需要跟着改东西的变更——改接口的入参或返回、改环境变量的名字、改数据结构且迁移不可逆、去掉一个功能——都要**显式标出**：

```text
feat!: 去掉旧的 JSON 规则接口

BREAKING CHANGE: `/api/rules/legacy` 已移除。先用 `pnpm import:rules` 迁移规则并发布一个规则版本，再重新匹配。
```

更新日志里会单独列出这些变更，版本号也会跳主版本。

## 自动发布做了什么 {#semantic-release}

每次有新提交推送到开发仓库的 `main`，发布流水线执行 semantic-release（Actions 不可用时由维护人在本机执行同一套工具）；公开仓库是发布镜像，那边的发布作业关着（见 [持续集成](/contribute/ci#release)），每一版同步一次快照。流水线做的事：

```mermaid
flowchart LR
  A[推送到 main] --> B[分析自上个版本以来的提交]
  B -->|没有会触发发布的提交| X[结束<br/>不发版]
  B -->|有| C[算出下一个版本号]
  C --> D[生成更新日志<br/>写入 CHANGELOG.md]
  D --> E[同步 package.json 版本号]
  E --> F[提交并打标签 v版本号]
  F --> G[创建 GitHub Release]
```

| 步骤 | 产物 |
| --- | --- |
| 分析提交 | 决定要不要发版、发什么级别 |
| 更新日志 | `docs/releases/CHANGELOG.md` 顶部新增一节 |
| 版本号 | 根目录与 `apps/web` 的 `package.json` 同步；界面侧栏显示的版本号取自这里 |
| 标签 | `v<版本号>` |
| 发布说明 | GitHub Release，按提交类型分组（新功能、缺陷修复、性能改进、不兼容变更）列出，每条带提交正文 |

配置在仓库根目录的 `release.config.js`。**只对 `main` 分支生效**；在功能分支上不会发版。

### 流水线没有运行时在本机发布 {#local-release}

持续集成有时跑不起来（例如 Actions 的额度或账单问题）。这时维护人可以在本机执行**同一套** semantic-release，产物与流水线产生的完全一样。v1.0.0、v2.0.0、v2.1.0、v2.2.0、v2.3.0、v2.4.0、v2.4.1、v2.5.0、v2.6.0、v2.7.0、v2.8.0、v2.9.0、v2.10.0、v2.11.0、v2.12.0、v2.13.0、v2.14.0、v2.14.1、v2.15.0、v2.16.0、v2.17.0、v2.18.0、v2.19.0、v2.19.1、v2.20.0、v2.20.1、v2.21.0、v2.22.0、v2.22.1、v2.23.0、v2.23.1、v2.24.0、v2.24.1、v2.24.2、v2.25.0、v2.26.0、v2.27.0、v2.28.0、v2.29.0、v2.30.0、v2.30.1、v2.31.0、v2.31.1、v2.32.0、v2.33.0、v2.33.1、v2.34.0、v2.35.0、v2.36.0、v2.36.1、v2.37.0 与 v2.38.0 都是这样发布的。步骤：

1. 确认 `main` 上的提交都已经在本地验证过（按[持续集成](/contribute/ci)一页的本地检查清单跑完）。
2. 把 `main` 推送到远端。工具要求本地分支头与远端一致，否则会提示本地分支落后于远端，并且不发版。
3. 预演一次，确认版本号与生成的发布说明：

```bash
GH_TOKEN=$(gh auth token) pnpm exec semantic-release --no-ci --dry-run --repositoryUrl git@github.com:liguiqi3/AutoBOM.git
```

4. 正式执行（去掉 `--dry-run`）。执行前把凭据管理器关掉，否则工具会先用不带用户名的 HTTPS 地址做一次推送演练，在存了多个 GitHub 账号的机器上会反复弹出「选择账号」：

```bash
export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=credential.helper GIT_CONFIG_VALUE_0=
export GCM_INTERACTIVE=never GIT_TERMINAL_PROMPT=0
GH_TOKEN=$(gh auth token) pnpm exec semantic-release --no-ci --repositoryUrl git@github.com:liguiqi3/AutoBOM.git
```

5. 执行后 `git fetch origin` 同步跟踪分支，再用 `git ls-remote --tags origin` 与 `gh release view` 核对标签与 Release。

几点要知道：`GH_TOKEN` 只用于调用 GitHub 接口，git 推送走 SSH，所以 `--repositoryUrl` 要给 SSH 地址；发布提交的作者是 `semantic-release-bot`（流水线上是 `github-actions[bot]`）；更新日志标题里的日期按 UTC 记；流水线里的检查（质量、测试、镜像、Odoo）这一次没有在 GitHub 上运行，发布说明里要如实写明。

**SSH 时通时断的时候可以改走 HTTPS**（v2.20.0 与 v2.20.1 都是这样发布的：那天夜里到 GitHub 的 SSH 连接十次里有三四次卡在密钥交换那一步，连上之后的操作也会停住，而 HTTPS 一直是稳的）。`--repositoryUrl` 换成 HTTPS 地址，凭据交给 GitHub 命令行工具自带的助手在进程内提供（不落盘、不弹窗），其余不变：

```bash
export GIT_CONFIG_COUNT=2
export GIT_CONFIG_KEY_0=credential.helper GIT_CONFIG_VALUE_0=
export GIT_CONFIG_KEY_1=credential.helper GIT_CONFIG_VALUE_1='!gh auth git-credential'
export GCM_INTERACTIVE=never GIT_TERMINAL_PROMPT=0
GH_TOKEN=$(gh auth token) pnpm exec semantic-release --no-ci --repositoryUrl https://github.com/liguiqi3/AutoBOM.git
```

先连测再决定走哪条：SSH 的 22 与 443 两个端口各连六次都通，就走 SSH；时通时断的先等它恢复，等不到再走 HTTPS——走之前确认 `git ls-remote` 用 HTTPS 连几次都稳、`gh api` 也通。

## 正式发布之后自动上线 {#auto-deploy}

公开仓库的 Release 一发布，`.github/workflows/deploy-production.yml`（Actions 列表里叫「上线部署」）接着把这一版发到官方站点：

1. **构建并推送镜像**：按 Release 的标签检出代码，用仓库根目录的 `Dockerfile` 构建 `linux/amd64` 镜像，推到 `ghcr.io`。
2. **上线到服务器**：经一把只能上线的部署密钥 SSH 到服务器，命令只有一种写法（`deploy --tag <版本号>`）。服务器一侧依次做：核对公开仓库里确有这个版本的 Release → 取这一版的代码目录 → 拉镜像 → 备份（库与对象存储）→ 切换 → 健康核对与冒烟（健康检查、首页、试用账号登录、常驻容器）。
3. **没通过就回退**：新版跑过数据库迁移时，按升级之前的备份整份恢复；没有迁移时只把容器换回上一版。两种结果都发 Telegram 通知，并记在服务器的 `deploy/history.log` 里。

也可以在 Actions 页面手动指定一个版本号上线（回退到某个旧版本也这样做）。预发布只构建镜像、不上线；同一时间只跑一轮。

服务器的地址与凭据只放在仓库的 Actions 密钥里，工作流文件与仓库里都不写；拉镜像用的是这一次运行的临时凭据，服务器拉完即丢。接入自己的服务器、部署密钥怎么限定、日常怎么查看与操作，见仓库根目录的 `deploy/production/README.md`。

## 发版计划页 {#devplan}

官网的「发版计划」页（`/devplan`）按时间线列出后续计划（Web 下一迭代、Android APP、Windows 桌面客户端）与已发布的版本里程碑；每个已发布版本的版本号链接到公开仓库中 semantic-release 创建的对应 Release 标签。每次发版之后，在 `apps/web/src/lib/content/devplan.ts` 加一条已发布里程碑并补齐六种语言词典（`site.devplan.*`），守护用例会核对条目文案与标签链接。规划中的项目（包括两个客户端）只做规划，等维护人确认后再启动正式开发。

## 这意味着什么 {#implications}

- **忘记写类型前缀的提交不会触发发版。** 流水线会在这种情况下给出提醒。合并前检查一下 PR 标题（squash 合并时它就是提交信息）。
- **不需要手工打标签。** 仓库里早期版本的标签是手工打的，从自动化上线之后统一由流水线打。
- **发布记录仍可以手写。** `docs/releases/` 下每个版本的中文说明（改了什么、怎么发现的、遗留事项）由维护者手写，与自动生成的更新日志互为补充：前者讲清楚来龙去脉，后者保证完整不漏。

## 本地验证提交信息 {#lint}

```bash
pnpm commitlint -- --from HEAD~3        # 检查最近三条提交
echo "feat: something" | pnpm commitlint   # 检查一条信息
```

`pnpm install` 之后，Git 的 `commit-msg` 钩子（husky）会自动做这项检查。同时启用的 `pre-commit` 钩子会查暂存的改动里有没有密钥、登录凭据与不该入库的文件（规则见[持续集成](/contribute/ci)的「密钥与敏感信息检查」）；确有理由的例外用 `git commit --no-verify`。

## 相关页面 {#next}

- [持续集成](/contribute/ci)
- 升级与回滚：[升级与备份](/deploy/upgrade)
- 文档的语言、分工、写法与术语：仓库根目录的 `docs/文档规范.md`（中文）
