---
title: GitLab 与 Gitee 协作
description: 在 GitLab、Gitee 上如何使用镜像仓库协作：差异、同步方式，以及如何让贡献最终进入主干
sidebar_position: 2
---

GitHub 是项目的主仓库，Issue 与 Pull Request 以那边为准。考虑到访问速度与内网需求，你可以在 Gitee 或 GitLab（包括私有化部署的实例）上使用或建立镜像。这一页说明三个平台的差异，以及贡献怎么回到主干。

## 三个平台的差异 {#differences}

| | GitHub | GitLab | Gitee |
| --- | --- | --- | --- |
| 合并请求叫 | Pull Request（PR） | Merge Request（MR） | Pull Request（PR） |
| 流水线 | GitHub Actions（`.github/workflows/`） | GitLab CI（`.gitlab-ci.yml`） | Gitee Go（需单独配置） |
| 自动发布 | semantic-release + GitHub Release | 不自动 | 不自动 |
| 官方镜像 | **主仓库** | 镜像或社区 fork | 镜像或社区 fork |

仓库同时带了 GitHub Actions 与 GitLab CI 两套流水线定义，内容一致；Gitee 的流水线需要在仓库设置里启用后才能使用。

## 仓库地址 {#urls}

| 平台 | 地址 |
| --- | --- |
| GitHub | `https://github.com/liguiqi3/AutoBOM` |
| Gitee | 以仓库 README「代码托管」一节列出的地址为准 |
| GitLab | 自建镜像按需 |

**以 GitHub 上的版本为权威**。如果某个镜像上的代码落后，请以 GitHub 为准。

## 我在镜像上发现了问题 {#report}

请到 **GitHub** 提 Issue。三个平台的编号体系互不相通，分散提交会让重复报告变多。

## 我想提交代码 {#contribute}

### 方式一：直接在 GitHub 上提 PR（推荐） {#via-github}

流程与 [基于 GitHub 的协作流程](/contribute/github-flow) 完全一致。

### 方式二：从 GitLab 或 Gitee 发起 {#via-mirror}

镜像平台上的 MR / PR **不会被自动同步到主干**。要让贡献进入主干，有两种做法：

**在 GitLab 上工作、到 GitHub 上提交**

```bash
# 你的 GitLab fork 作为日常开发远端
git remote add gitlab git@gitlab.com:<你的账号>/AutoBOM.git
git remote add github https://github.com/<你的 GitHub 账号>/AutoBOM.git

git checkout -b feat/short-description main
# …开发、提交…
git push github feat/short-description      # 推到你在 GitHub 上的 fork
# 然后在 GitHub 上向主仓库发 PR
```

**从 Gitee 提交**

Gitee 支持「平台间 PR」的仓库有限。稳妥的做法同样是在 GitHub 上 fork 一份再提 PR；两个账号绑定同一个邮箱可以让提交归属到同一个人。

### 内网 GitLab、不能连外网 {#air-gapped}

在企业内网的 GitLab 上维护一份内部 fork 完全没问题：

- 流水线用仓库自带的 `.gitlab-ci.yml`（需要 Runner 上有 Docker：PostgreSQL 与 Redis 以服务容器启动，检查内容与 GitHub 侧的质量检查和测试作业一致，端到端为手动触发）。
- 内部修改保留在自己的分支上，方便日后与上游合并。
- 想把通用改进回馈上游时，导出成 patch 再贴到 GitHub 的 PR 里：

  ```bash
  git format-patch main..feat/short-description   # 生成 .patch 文件
  ```

## 在 GitLab 上使用自动版本号 {#gitlab-release}

semantic-release 只在 `main` 上由 GitHub Actions 执行。GitLab 的 `main` 是镜像，不重复发布，避免两个平台各自打标签。内部 fork 想自己打版本号，可以在 `.gitlab-ci.yml` 里加一个手动触发的任务，用同一个 `release.config.js`——但请使用**不同的标签前缀**（例如 `internal-v1.2.0`），避免与上游的 `v` 标签混淆。

## 保持同步 {#sync}

自己的 fork 定期跟上上游：

```bash
git remote add upstream https://github.com/liguiqi3/AutoBOM.git
git fetch upstream
git checkout main
git merge --ff-only upstream/main
git push origin main
```

提交历史是线性的，所以 `main` 总能快进。
