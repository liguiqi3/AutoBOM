# 参与贡献

AutoBOM 是基于 Apache-2.0 许可证的开源项目，欢迎各种形式的贡献：修复缺陷、新增功能、改进文档、反馈使用体验。

详细的说明在文档站的「参与贡献」部分（`apps/docs/docs/contribute/`）：

- [基于 GitHub 的协作流程](https://liguiqi3.github.io/AutoBOM/contribute/github-flow)
- [提交规范与自动发布](https://liguiqi3.github.io/AutoBOM/contribute/commits-releases)
- [持续集成](https://liguiqi3.github.io/AutoBOM/contribute/ci)
- [安全问题反馈](https://liguiqi3.github.io/AutoBOM/contribute/security)
- [GitLab 与 Gitee 协作](https://liguiqi3.github.io/AutoBOM/contribute/gitlab-gitee)

项目的文档一律用中文。写文档时遵循仓库里的 [文档规范](docs/文档规范.md)：各类文档的分工、写法、术语与交付前的检查。

> 文档站地址在仓库的 GitHub Pages 启用后生效（Settings → Pages → Source 选 GitHub Actions）。在那之前可以直接阅读 `apps/docs/docs/` 下的源文件。

## 开始之前

- **先搜索已有的 Issue。** 要报告的问题可能已经有人提过，已有的 Issue 上补充信息比新开一条更有用。
- **较大的改动先开 Issue 讨论。** 新功能、接口变更、数据结构调整，先说明动机和方案，确认方向后再动手，避免白做。
- **一个 Pull Request 只做一件事。**

## 搭建开发环境

需要 Node.js 24.22.3 或以上（22.x 要 22.23.5 以上、26.x 要 26.13.1 以上）、pnpm 10（由 corepack 自动安装）、PostgreSQL 16 与 Redis 7。

```bash
git clone https://github.com/<你的账号>/AutoBOM.git
cd AutoBOM
pnpm install
docker compose up -d                 # PostgreSQL、Redis 与对象存储（也可以用自己已有的服务）
cp apps/web/.env.example apps/web/.env
pnpm migrate                         # 建表
pnpm seed:dev                        # 初始管理员
pnpm dev                             # 应用，http://localhost:3000
pnpm worker                          # 另开一个终端：导入与匹配的队列消费者
```

完整的步骤与常见问题见[快速开始](https://liguiqi3.github.io/AutoBOM/quickstart)。

## 提交 Pull Request

1. 从 `main` 拉出分支，建议命名为 `feat/…`、`fix/…`、`docs/…`。
2. 提交信息遵循 [Conventional Commits](https://www.conventionalcommits.org/zh-hans/)：`feat: …`、`fix(import): …`、`docs: …`，类型前缀用英文，标题与正文用中文。**提交信息决定版本号**，`feat` 升次版本、`fix` 升修订号，没有类型前缀的提交不会触发发布。本地 `git commit` 时 husky 钩子会自动检查：`commit-msg` 查提交信息，`pre-commit` 查暂存的改动里有没有密钥、登录凭据与不该入库的文件。
3. 提交前自检：

   ```bash
   pnpm typecheck && pnpm lint
   pnpm secrets:check               # 密钥与敏感信息（不依赖数据库）
   pnpm verify:fixtures              # 改了导入器时必须跑
   pnpm --dir apps/web test:int      # 单元与集成测试
   ```

4. 按 Pull Request 模板填写：改了什么、为什么改、怎么验证的。界面改动请附截图（浅色与深色、宽屏与窄屏）。

合并之前，CI 会完整跑一遍：类型检查、Lint、夹具回归、文档站与应用构建、在空库上迁移后的单元与集成测试、生产模式下的端到端测试、生产镜像构建与冒烟。全部通过才可以合并。

## 数据与隐私

- 不要把客户的真实 BOM、物料价格、联系人等信息提交进仓库，测试数据请使用脱敏或虚构的内容。
- 导入器与规则依赖历史数据里的中文列名，修改字段映射时必须保持一致，并运行 `pnpm verify:fixtures` 做回归。

## 行为准则

参与本项目即表示你同意遵守[行为准则](CODE_OF_CONDUCT.md)。

## 许可

你提交的贡献默认按 [Apache-2.0](LICENSE) 许可证授权，与项目其余部分一致。
