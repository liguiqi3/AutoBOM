# 仓库规范

## 项目结构与模块组织
本仓库现在是 AutoBOM Web 系统。不要在本仓库里再建桌面客户端的文件。当前的应用是 `apps/web/`，用 Next.js App Router 与 Payload CMS 构建。共用的导入逻辑在 `packages/importers/`。产品与架构的要求以文档站「开发者」部分为准（源文件在 `apps/docs/docs/dev/`）。

面向使用者与贡献者的文档在 `apps/docs/`（Docusaurus）。中文源文件在 `apps/docs/docs/`，英文译文在 `apps/docs/i18n/en/`。`pnpm docs:build` 把站点构建到 `apps/web/public/docs`，应用在 `/docs` 提供访问。出现失效链接时构建会失败；新增、删除或调整页面时，英文页面必须与中文页面保持同步。

Web 的数据与迁移来源保持原位。规则库（`json/` 下六个通用的规则文件与说明）随仓库公开；给在线演示、上传页的示例与本地试用用的是一份**虚构的示例数据包**（`samples/`，随仓库公开，由代码生成）；其余几样是真实的业务数据（私有数据包），不随公开仓库提供：本地开发与回归测试自己把它们放回这些位置（`.gitignore` 里列着），代码、测试、文档与提交说明里只写虚构的客户、项目与人名。

- `json/`：旧规则库（分类、封装、算子、档位表，不含客户信息）；其中 `Client_Name_Lib.json` 是客户名单，属于私有数据包。
- `samples/`：虚构示例数据包（随仓库公开）：`materials.xlsx`、`truth-table.xlsx`、`bom/` 下的示例 BOM 与清单 `samples.json`（哪几份置顶、哪几份预置）。客户、制造商、物料编码与料号都是编的。全部由 `apps/web/src/lib/samples/samplePack/` 里的代码生成（`pnpm --dir apps/web samples:build`），不要手工改工作簿；改了生成器就重新生成并一起提交，用例会核对提交的文件与生成器的输出一致。
- `test_bom/`：历史 BOM 夹具与回归样本（私有数据包）；`fixture-batch.json` 是 `pnpm fixture:batch` 用的清单。
- `1_Material_Lib_performance_parameter_standlization.xlsx`：物料库。
- `BOM Truth Tabulate Lib.xlsx`：真值记录。
- `storage/`：本地对象存储的回退目录与演示输出。

私有数据包不在时代码要照常工作：全新的克隆走完快速开始（`pnpm seed:dev` 只建角色与管理员，`pnpm seed:demo` 载入规则库与虚构示例数据包），依赖真实样本的用例自己跳过，其余用例用运行时生成的工作簿或示例数据包。运行时代码不读私有数据包：应用自带的表（如匹配用的档位表）放在模块里，不从这里读；它读的数据目录只有示例数据包（上传页的示例目录，默认 `samples/bom`，环境变量可以指到自己的目录）。

## 架构要求
目标架构是一个生产级 Web 平台：Next.js + Payload CMS + PostgreSQL + Redis/BullMQ + S3 兼容的对象存储。应用只使用标准 S3 接口（`put`/`get`、`/api/health` 里的存储桶探测，以及数据维护台的存储对账与孤儿文件清理用到的列举与删除）；自带的 Compose 文件提供的是 RustFS。工作台的页面保持各自独立的 `page.tsx`。后台就是 Payload 的管理面板：用自定义组件、视图与集合配置去扩展它（六种语言的标签、分组），不要另建一套平行的后台页面，详见文档站的「后台定制」与「系统架构」两页（`apps/docs/docs/dev/admin.md`、`dev/architecture.md`）。耗时的导入、匹配、导出与通知工作放在 Worker 与队列代码里，不放在页面组件或 Payload 钩子里。

代码按业务域组织在 `apps/web/src/modules/<domain>/` 下：`collections/` 放该域的 Payload 集合配置，`services/` 放该域的业务逻辑，每个模块的 `index.ts` 是它对外的入口。`apps/web/src/lib/` 只放平台基础设施（数据库、队列、存储、环境、国际化、访问策略），不得引入业务模块。依赖规则由架构守护用例 `apps/web/src/lib/architecture.test.ts` 强制执行（`verify:fixtures` 与 CI 都会跑），没有例外：要用另一个模块，只能经过它的 `index.ts`（客户端组件用 `client.ts`）；入口缺什么导出，就在入口上补。服务端组件不把函数传给客户端组件（只传可序列化的数据；带数量的文案在服务端取好整句再传，函数传不过去，整页会打不开），由 `apps/web/src/lib/clientProps.test.ts` 守着。`platform` 是叶子模块（审计、媒体），不得引入业务模块。`payload.config` 由 `apps/web/src/lib/payload.ts` 懒加载；不要在模块或库文件的顶层引入它——配置会引入每一个模块，静态引入会形成初始化环。

核心业务数据必须保持可追溯：原始文件、`stored-files`、`import-jobs`、暂存记录、正式记录、`rule-versions`、`matching-runs`、候选、复核结论与审计日志。不要覆盖历史候选或人工复核结论；新增记录。

## 构建、测试与开发命令
除明确针对 `apps/web` 的命令外，都在仓库根目录用 pnpm。

```bash
pnpm install
docker compose up -d          # 只起基础设施：PostgreSQL、Redis、RustFS；应用本身跑在宿主机上
pnpm migrate                  # 创建或升级表结构
pnpm seed:dev                 # 预置角色与初始管理员
pnpm seed:demo                # 可选：试用账号与虚构示例数据包（规则、物料库、真值表、示例 BOM），只用在试用库或专门的演示库上（它会发布规则版本）
pnpm dev
pnpm worker
pnpm typecheck
pnpm --dir apps/web verify:fixtures
pnpm --dir apps/web test:int
pnpm --dir apps/web test:e2e
pnpm --dir apps/web samples:build   # 改了示例数据包的生成器之后重新生成 samples/
pnpm docs                     # 文档站点，端口 3001
pnpm build
```

数据导入命令（规则库在仓库里；物料库、真值表与 BOM 样本是私有数据包，先把它们放回仓库）：

```bash
pnpm import:rules -- --file ../../json/base_class.json
pnpm import:materials:fast -- --file ../../1_Material_Lib_performance_parameter_standlization.xlsx
pnpm import:truth -- --file "../../BOM Truth Tabulate Lib.xlsx"
pnpm import:bom -- --file "../../test_bom/<样本>.xlsx" --customer <customer-id>
pnpm migrate:legacy
```

生产环境不要用 `PAYLOAD_DB_PUSH=true`。生产的表结构变更必须走 Payload 迁移。迁移用 `pnpm migrate` 跑，它在非交互终端里会自己加上 `--force`。

## 编码风格与命名约定
沿用 TypeScript 严格模式的写法与项目已有的风格。路由处理函数保持薄，可复用的业务逻辑放进对应业务模块的 `apps/web/src/modules/<domain>/services/`（平台层的辅助函数放 `apps/web/src/lib/`）。导入器逻辑留在 `packages/importers/`，分 `probe`、`parse`、`normalize`、`validate`、`summarize` 几个阶段。映射 Excel 与 JSON 数据时，旧的中文列名原样保留；匹配与迁移依赖这些名字。

路由的失败统一交给 `handleRouteError`（`apps/web/src/lib/utils/http.ts`），调用时把请求对象传进去——意外错误落库（接口错误记录）要知道是哪个接口，守护用例会逐个检查路由处理文件（自己写的每个路由都要调用它，例外只有 Payload 生成的转发）。路由里回给调用方看的拒绝原因用 `jsonError`，它会按请求的语言取词；要带响应头（限流头）或额外的顶层字段（两步验证的 `requires2FA`）时用它的第五个参数。不要自己拼 `NextResponse.json({ message })`：运行时取词的只有 `jsonError`，词典里收了译文也取不到，守护会把这种写法一律报出来（只有 `lib/utils/http.ts` 里统一出口的两个函数可以这样写）。不引 Next 与词典的小函数（认证限流、两步验证）把算好的失败交给路由（`lib/utils/errors.ts` 的 `FailurePlan`），由路由用 `jsonError(plan)` 渲染。写给调用方的原因在服务里用 `PublicError`：4xx 只回文案；5xx 必须给 `code` 才回文案（上游系统不可用这类）。没有状态码、或 5xx 没带 `code` 的按意外错误处理：不回原文，回通用文案与追踪号，服务端按追踪号记日志，这一条还会脱敏后落库，运维台凭追踪号查得到。不在路由里自己拼 5xx，也不另写一层 catch 把服务抛出的错误改成别的回出去。

面向贡献者的注释、文档、评审意见、Issue 与 PR 文字一律用中文（周围的代码是生成代码或第三方代码时除外）。项目的全部文档以中文为准，写法与分工见 `docs/文档规范.md`。命令、文件路径、包名、API 与代码标识符保持英文原样。

## 文档
文档放在三处，必须保持同步：文档站（`apps/docs/`，中文源文件与英文译文）、`docs/releases/` 下的发布说明（每个版本一份，带提交表，另有新功能总览）、应用内的帮助中心 `apps/web/src/app/(workbench)/help/`（`helpContent.ts` 是中文用户指南与开发者指南，外加英文开发者指南；`userGuideEn.ts` 是英文用户指南；`userGuideJa.ts`、`userGuideFr.ts`、`userGuideDe.ts`、`userGuideKo.ts` 是日、法、德、韩的用户指南，块结构与英文版相同；章节与小节的 id 一一对应；英文的表头不能含汉字，因为语言的端到端检查读的是 `th` 元素）。用户可见的行为变了，就在同一个迭代里把三处都改掉。

- 写下去之前，把每个数字、路由、权限点名称与按钮名对着代码或一次真实运行核实。没有量过的兼容性结论不要写进发布说明；推断要标明是推断。
- 产品缺口照实写（存了但还没有读的设置、还没有入口的页面），不要写成设想中的行为。
- 工作台、后台、官网、接口报错、导出的文件与帮助中心的用户指南都是六种语言，工作台与后台共用同一个语言选择（Cookie `payload-lng` 优先）。仍然只有中文的是：导入器包生成的提示、命令行脚本的输出；文档站与开发者指南只有中英。通知类邮件与群机器人推送按接收人账号上的「通知语言」写（没有设置时是中文），不跟随界面的语言：调用方交给 `notifyRecipients` 的是「给定取词函数与语言之后返回邮件」的函数（`NotificationEmailRender`），不要传现成的文字；群机器人按这次事件涉及的语言各推一条。各种界面语言下显示中文的这些是数据或生成的文字，不是界面文字：导入配置预览里由导入器包生成的提示、自定义角色的名称（它是数据，只有中英两份：中文界面显示中文名，其余语言显示英文名）。英文文档对仍然显示中文的部分要照实说明，不要把译名当成界面上实际显示的文字。已经整体接好词典的文件列在 `apps/web/src/i18n/wiredText.test.ts` 里，清单里的文件在注释之外出现写死的中文就会失败；一个文件干净了就加进清单。新增文字时六种语言一起加：界面词典（`apps/web/src/i18n/dictionaries.ts`）、后台叫法（`L()` / `N()` / `entry()` 的英文在 `lib/payload/labelTranslations.ts` 里补四种语言）、接口报错（`i18n/apiMessages.ts` 与 `apiMessagesFour.ts`）、帮助中心的六份指南，守护会报出缺的，步骤见文档站的「国际化」一页。带数量的文字在数量为 1 时英、法、德要取单数：界面词典给一条「键.one」，经 `countText` 或取词函数的 `{ n }` 取；接口报错里带参数的句子在英文、法文、德文的译文里用单复数标记（`second{+s}`、`{have|has}`）；一个句子里有几个数量的写成「叫法在前、数量在后」，不改的在守护里登记理由。判断哪些还是中文，要在英文界面下打开页面看，或逐行读源码，不要按含汉字的行数算：那个数把注释与内联的双语文字也算了进去。
- 中文页面与英文页面都按 MDX 解析：裸写的 `<…>` 与 `{…}` 要放进反引号，代码段里不能再出现反引号（模板字符串的例子改写成文字），含冒号的 `description` 要加引号，站内页面链接不带 `/docs` 前缀，进应用的链接用 `<AppLink to="/path">`。链接或锚点失效时构建会失败。表格照常写成 Markdown 表格：主题会把每张表包进横向滚动的容器，宽表在自己的格子里滚，不会盖住右侧目录，不要自己用 HTML 表格或内联样式定宽。
- 脱敏：仓库会公开，任何文件、提交说明、发布说明、Issue 与 PR 文字里都不写密钥、登录凭据、真实的账号与服务器上的其它项目（在线演示的试用账号只写在 `README.md` 一处）；客户、制造商、物料编码、料号与人名只写虚构的示例数据包里的。环境文件、私钥、凭据文件、抓包、数据库转储与备份包不进仓库（`.gitignore` 挡住名字，`scripts/secrets-check.mjs` 在提交之前查暂存的改动、在持续集成里查全部跟踪文件）。它是绊线：写得不像密钥的密钥查不出来，提交之前自己再看一眼。发布说明与更新日志会原样进 GitHub Release，验证那一节只写在哪里跑的与数字。
- 永远不要让使用者去看 `.local-infra/`：它是维护者的本机工具，不进公开仓库。

## 数据与迁移规则
所有导入都必须幂等。同一个文件哈希不应产生脏的重复业务数据。不可信的解析行必须先经过暂存，再进正式记录。原始载荷与归一化后的载荷一起保留，校验错误要能读懂。

旧的 JSON 规则必须变成带版本的数据。`matching-runs` 必须引用实际使用的那一个 `rule-version`。已发布的规则版本不应原地修改；改为新建草稿或新版本。

回归用 `test_bom/` 里的样本（私有数据包，见上文）。完整验收至少做 10 个历史夹具的新旧对比，结果记在维护者的内部文档里（夹具对比报告，不随公开仓库提供）。

## 界面与工作流要求
这个应用是干活的工作台，不是只做展示的官网。优先做信息密集、便于扫读的页面，清晰的状态标记，有用的空状态，读得懂的报错，分页、筛选，以及通向相关记录的直接链接。重要的工作流包括：上传 BOM、导入任务状态、BOM 详情复核、物料检索、匹配运行复核、用户与角色管理、审计日志查看。

破坏性或昂贵的操作要给出明确的确认或状态反馈。上传失败、解析失败、不支持的文件类型、重复文件、权限不足，都必须给出使用者读得懂的提示。

## 测试要求
交付较大的改动之前，跑最窄的相关检查，外加 `pnpm typecheck`。改了导入器，跑 `pnpm --dir apps/web verify:fixtures` 并补有针对性的 Vitest 用例。改了路由或页面，在可行时更新或补 Playwright / Vitest 覆盖。现有的端到端用例可能落后于应用，应当对齐 AutoBOM 的页面，而不是 Payload 模板的默认页。

## 提交与合并请求规范
提交说明遵循 Conventional Commits：类型前缀保持英文（工具靠它识别），标题与正文用中文，例如 `fix: 对齐 BOM 详情的页签` 或 `feat: 导入任务加健康检查`；`BREAKING CHANGE:` 这个标记也保持英文。`feat`、`fix`、`perf` 之外的类型不触发发布，所以要交付给使用者的改动必须用这三个之一。发布是自动的：`main` 有变化且 CI 通过后，semantic-release 按提交算出版本号，更新 `docs/releases/CHANGELOG.md` 与两个 `package.json`，打 `v<版本号>` 标签，并发布 GitHub Release。不要手工打标签或改版本号。GitHub Actions 跑不了的时候，维护人可以在本机执行同一套 semantic-release（`--no-ci`，走 SSH 并关掉凭据管理器；步骤在文档站的「提交规范与自动发布」一页）：产物相同，发布说明里必须写明流水线检查没有在 GitHub 上运行。提交或 PR 的正文用中文；面向使用者的细节写进 PR 描述与 `docs/releases/`。

PR 要概述受影响的工作流，列出验证命令，说明夹具覆盖情况；界面布局有变化时附截图。

## 持续集成
`.github/workflows/ci.yml` 在推送（只改文档的除外）与 PR 时运行，也可以在 Actions 页面手动触发；`docker` 与 `odoo` 两个作业只在合入 `main` 的推送、PR 与手动触发时跑，功能分支的推送与 Dependabot 的 PR 只跑 `quality` 与 `test`。作业的步骤数为 0、注释是「The job was not started because recent account payments have failed or your spending limit needs to be increased」的失败，是账号的 Actions 额度或付款方式的问题，不是代码问题。交付之前，改动要在本机以同样的方式通过：`pnpm typecheck`、`pnpm --dir apps/docs typecheck`、`pnpm lint`、`pnpm secrets:check`、`pnpm verify:fixtures`、`pnpm docs:build`、`pnpm build`（不需要数据库），然后在空库上 `pnpm migrate` 与 `pnpm --dir apps/web test:ci`。`test` 作业还会启动 RustFS 并设置 `S3_*`，所以集成与端到端套件是对着真实的对象存储跑的；`docker` 作业构建生产镜像并启动两份 Compose 文件。`odoo` 作业在官方的 17 与 18 镜像上安装 Odoo 插件，对着它们跑互操作端到端测试，并在同一版本上再升级一次；它不阻塞发布——发布只等 `quality`、`test` 与 `docker`。用 `gh run list` 与 `gh run view --log`，或在 Actions 页签查看结果。


