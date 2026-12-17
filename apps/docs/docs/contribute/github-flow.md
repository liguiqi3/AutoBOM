---
title: 基于 GitHub 的协作流程
description: 从提 Issue、开分支、提交、通过 CI、评审到合并发布的完整流程
sidebar_position: 1
---

感谢你有兴趣参与 AutoBOM。项目基于 Git，主仓库托管在 GitHub，同时在 GitLab 与 Gitee 上有镜像（见 [GitLab 与 Gitee 协作](/contribute/gitlab-gitee)）。无论从哪个平台来，流程都遵循同一种 **GitHub Flow**：短生命周期的功能分支，通过 CI 与评审后合并进 `main`。

## 先看什么 {#start}

- 第一次提代码：读 [开发约定与测试](/dev/conventions)，里面有代码风格、分层原则与提交前的最小验证。
- 想找点事做：在 Issue 里筛 `good first issue` 与 `help wanted` 标签。
- 行为准则：[行为准则](/contribute/security#code-of-conduct)。
- 发现了安全漏洞：**不要**公开提 Issue，按 [安全问题](/contribute/security) 私下报告。

## 提 Issue {#issues}

| 类型 | 什么时候用 | 模板会要你填什么 |
| --- | --- | --- |
| 缺陷报告 | 行为不符合预期 | 复现步骤、期望结果、实际结果、版本、部署方式、相关日志或截图 |
| 功能建议 | 新需求或改进 | 要解决的问题、期望的效果、备选方案 |

几个让 Issue 更快被处理的要点：

- **报缺陷前先搜一下**是否已有人提过。
- 写清**版本号**（侧栏左下角或 `package.json`）与**部署方式**（Docker Compose / 本地 / 其它）。
- 涉及具体数据时给出可以定位的 ID（任务 ID、BOM ID、匹配运行 ID），**不要贴出客户 BOM 的真实内容**。
- 能复现的给最小复现步骤；不能复现的说明发生频率。

## 开分支 {#branch}

```bash
git clone https://github.com/liguiqi3/AutoBOM.git
cd AutoBOM
git checkout -b feat/short-description main     # 新功能
git checkout -b fix/short-description main     # 修复
```

分支名用 `feat/`、`fix/`、`docs/`、`refactor/` 这类前缀加简短说明，一个分支只做一件事。

## 开发与自测 {#develop}

1. 按开发约定完成代码与注释。
2. 跑**最相关的那一层测试**，再跑 `pnpm typecheck`。
3. 新增的行为要有测试跟着；修缺陷时先写一个能复现问题的用例，确认它在修复前会失败。
4. 改了界面就自己截图核对一遍深浅两种主题与窄屏。

## 提交 {#commit}

提交信息遵循 [Conventional Commits](https://www.conventionalcommits.org/zh-hans/)：`<类型>(<范围>): <简述>`，类型前缀用英文，简述与正文用中文。这条不是建议而是要求——**版本号是由提交信息自动算出来的**，详见 [提交与发布](/contribute/commits-releases)。

```text
feat: add import job health check
fix: align bom detail tabs
docs: explain how rerun carries manual reviews
```

仓库装了 `commitlint` 钩子（`pnpm install` 后自动启用），不合规范的提交信息会被拦下并提示原因。

## 发起 Pull Request {#pull-request}

推送分支后在 GitHub 上开 PR，目标是 `main`。PR 模板里的清单请逐项确认：

- [ ] 改了什么、为什么改
- [ ] 跑过哪些验证（命令与结果）
- [ ] 涉及界面变化的附截图
- [ ] 新行为有测试覆盖

PR 标题也要符合 Conventional Commits——它会成为合并后版本说明里的一行。

## 持续集成 {#ci}

PR 与向 `main` 的推送会触发自动化流水线，内容见 [持续集成](/contribute/ci)。全部通过是合并的前提；任何一项失败都会在 PR 的检查页里标出来。

## 评审与合并 {#review}

- 至少一位维护者评审通过。
- 评审意见提出来后，提交新的 commit 来回应，不要 force push 覆盖已经评审过的历史（除非评审者明确要求）。
- 合并方式用 **squash**（一条 PR 压成一个提交）或 **rebase**，保持 `main` 的历史是线性的；不要用产生合并提交的 merge commit。仓库的分支保护可以强制这一点。
- 合并后的改动随下一版发布：版本号由开发仓库里的提交算出来，公开仓库是发布镜像，每一版同步一次快照（见 [提交规范与自动发布](/contribute/commits-releases)）。

## 第一次贡献 {#first-contribution}

如果这是你第一次给开源项目提 PR，不用紧张：从小处着手（文档错字、缺失的翻译、一个小缺陷），不确定的地方在 Issue 里问。维护者会帮你把流程走通。
