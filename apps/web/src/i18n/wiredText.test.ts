import { readFileSync } from 'node:fs'
import path from 'node:path'

import ts from 'typescript'
import { describe, expect, it } from 'vitest'

// 已经整体接进词典的界面文件：里面不该再出现写死的中文（注释里可以写）。
// 取词时查不到键不会报错，写死的中文在中文界面里也看不出来，只有把界面切成别的语言才露馅；
// 端到端的英文走查只看渲染出来的骨架，这里直接查源码——字符串、模板字符串与 JSX 文本里带汉字就算。
// 新接好一个文件就把它加进清单；清单外的文件不受这条约束（还有不少页面没接全，见 docs/rebuild_AI_TE 的记录）
const SOURCE_ROOT = path.resolve(process.cwd(), 'src')

const WIRED_FILES = [
  // 登录页与企业登录按钮（2026-12-19 起：按钮文案全部走词典）
  'app/(auth)/login/page.tsx',
  'app/(auth)/login/LoginForm.tsx',
  // 账号安全（含企业账号一块）
  'app/(workbench)/account/security/page.tsx',
  'app/(workbench)/account/security/SecurityClient.tsx',
  'app/(workbench)/account/security/SsoAccountsCard.tsx',
  // 我的 API 用量
  'app/(workbench)/account/api-usage/page.tsx',
  // 个人资料（资料这一轮）：页面与表单、头像上传与用户 ID 复制
  'app/(workbench)/account/profile/page.tsx',
  'app/(workbench)/account/profile/ProfileClient.tsx',
  // 我的收藏与我的 BOM
  'app/(workbench)/account/favorites/page.tsx',
  'app/(workbench)/account/my-boms/page.tsx',
  // 报表与交付台账
  'app/(workbench)/reports/page.tsx',
  'app/(workbench)/reports/ReportActions.tsx',
  // 物料数据治理：治理页、审批与合并的按钮、变更申请页签、新建申请的对话框；物料检索与物料详情（进治理页的入口按钮）
  'app/(workbench)/materials/governance/page.tsx',
  'app/(workbench)/materials/governance/GovernanceActions.tsx',
  'app/(workbench)/materials/governance/ChangeRequestTable.tsx',
  'app/(workbench)/materials/governance/ChangeRequestDialog.tsx',
  'app/(workbench)/materials/(list)/page.tsx',
  'app/(workbench)/materials/[id]/page.tsx',
  // BOM 详情页的外部系统同步条、任务详情页的自动联动重试
  'app/(workbench)/bom/[id]/BomExternalSyncBar.tsx',
  'app/(workbench)/import-jobs/[id]/AutoSyncRetryButton.tsx',
  // 后台「开放集成台」：视图是服务端组件，操作列与签发表单是客户端组件
  'components/admin/IntegrationsView.tsx',
  'components/admin/IntegrationsActions.tsx',
  // BOM 详情工作台（含「生成交付包」）、上传表单
  'app/(workbench)/bom/[id]/BomDetailWorkbench.tsx',
  'app/(workbench)/bom-import/BomImportForm.tsx',
  // 复核台、匹配运行详情（置信分级、未匹配原因、候选依据的叫法走词典 core.*）
  'app/(workbench)/review/[bomId]/ReviewWorkbench.tsx',
  'app/(workbench)/matching-runs/[id]/page.tsx',
  // 我的物料库（清单第 205 节）：页面与面板（新建、导入、改名、删除）
  'app/(workbench)/libraries/page.tsx',
  'app/(workbench)/libraries/LibrariesPanel.tsx',
  // 客户列表（清单第 208 节）：页面与面板（增删改查、导入、导出）
  'app/(workbench)/customers/page.tsx',
  'app/(workbench)/customers/CustomersPanel.tsx',
  // 四类方案（转化、匹配、导入配置、导出模板）：列表页、新建页、编辑页，以及列表、编辑器两个客户端组件
  'app/(workbench)/conversion-profiles/page.tsx',
  'app/(workbench)/conversion-profiles/ConversionProfileList.tsx',
  'app/(workbench)/conversion-profiles/ConversionProfileEditor.tsx',
  'app/(workbench)/conversion-profiles/new/page.tsx',
  'app/(workbench)/conversion-profiles/[id]/page.tsx',
  'app/(workbench)/matching-profiles/page.tsx',
  'app/(workbench)/matching-profiles/MatchingProfileList.tsx',
  'app/(workbench)/matching-profiles/MatchingProfileEditor.tsx',
  'app/(workbench)/matching-profiles/new/page.tsx',
  'app/(workbench)/matching-profiles/[id]/page.tsx',
  'app/(workbench)/import-profiles/page.tsx',
  'app/(workbench)/import-profiles/ImportProfileList.tsx',
  'app/(workbench)/import-profiles/ImportProfileEditor.tsx',
  'app/(workbench)/import-profiles/new/page.tsx',
  'app/(workbench)/import-profiles/[id]/page.tsx',
  'app/(workbench)/export-templates/page.tsx',
  'app/(workbench)/export-templates/ExportTemplateList.tsx',
  'app/(workbench)/export-templates/ExportTemplateEditor.tsx',
  'app/(workbench)/export-templates/new/page.tsx',
  'app/(workbench)/export-templates/[id]/page.tsx',
  // 换版对比、任务详情页（自动联动的结果列表）、项目与客户偏好；列表表格的列宽拖拽包装（不改动各页面的表格写法，没有界面文字）
  'app/(workbench)/bom/compare/BomCompareWorkbench.tsx',
  'app/(workbench)/import-jobs/[id]/page.tsx',
  'app/(workbench)/projects/ProjectsWorkbench.tsx',
  'components/ResizableTable.tsx',
  // 规则版本编辑页的生命周期条与它带的操作：发布前仿真的对话框、发布与归档的确认框（越过仿真门槛时带原因）、
  // 仿真逐行差异里「基线」「草稿」两列的单元格，以及行号（点回 BOM 的那一行）与「真值表」两格的单元格
  'components/admin/RuleVersionLifecycle.tsx',
  'components/admin/SimulateVersionButton.tsx',
  'components/admin/RuleVersionTransitionButton.tsx',
  'components/admin/ConfirmActionButton.tsx',
  'components/admin/SimulationSideCell.tsx',
  'components/admin/SimulationRowCell.tsx',
  'components/admin/SimulationTruthCell.tsx',
  // 运维台：按追踪号查接口错误的表单与结果（清单第 141 节）
  'components/admin/RequestErrorLookup.tsx',
  // 页头的语言切换器（第 195 节起自绘列表）：无障碍标签与提示文字走词典；选项上的语言名是数据（各语言写自己的名字）
  'components/LanguageSwitcher.tsx',
  // 主题的图标按钮与首屏内联脚本（清单第 195 节定口径、第 202 节改成图标按钮；脚本是复刻 lib/theme.ts 口径的字符串，同样无界面中文）
  'components/ThemeToggle.tsx',
  'components/ThemeScript.tsx',
  // 加工费规则库：版本、明细编辑与代码映射（清单第 197 节）
  'app/(workbench)/processing-fees/page.tsx',
  'app/(workbench)/processing-fees/ProcessingFeeWorkbench.tsx',
  // BOM焊接（清单第 194 节）：列表与上传、板子工作台（含删除按钮）
  'app/(workbench)/solder/page.tsx',
  'app/(workbench)/solder/SolderUploadForm.tsx',
  'app/(workbench)/solder/SolderBoardActions.tsx',
  'app/(workbench)/solder/[id]/page.tsx',
  'app/(workbench)/solder/[id]/SolderBoardWorkbench.tsx',
  // 官网首页（BOM 对比、BOM焊接、开放 API 三个专节）、在线演示页与焊接专节的示意图（清单第 200 节）
  'app/(site)/page.tsx',
  'app/(site)/demo/page.tsx',
  'components/site/SolderMock.tsx',
  // 注册（资料这一轮）：表单的条款勾选、邀请码与蜜罐、短信验证码路，与条款页
  'app/(auth)/register/page.tsx',
  'app/(auth)/register/RegisterForm.tsx',
  'app/(auth)/terms/page.tsx',
  // 页头账户菜单与头像胶囊、收藏星标、侧栏导航（资料这一轮接进词典的那几个组件）
  'components/UserMenu.tsx',
  'components/UserChip.tsx',
  'components/FavoriteStar.tsx',
  'components/SidebarNav.tsx',
  // 运维台（v2.39.0 起：容量与会话趋势面板也走词典）
  'components/admin/OpsView.tsx',
]

// 清单里的文件中，这几句中文字面量是数据、不是界面文字：导入任务上存的取值（排列方式、匹配模式）、
// 用来认表头的关键字模式，界面按它们换成当前语言的叫法或拿去匹配。只放这样的取值，不放界面文字
const DATA_LITERALS: Record<string, readonly string[]> = {
  'app/(workbench)/bom-import/BomImportForm.tsx': ['列', '行', '列，有合并', '性能优先', 'MPN优先'],
  'app/(workbench)/bom/[id]/BomDetailWorkbench.tsx': ['MPN优先'],
  'app/(workbench)/import-profiles/ImportProfileEditor.tsx': ['合计|小计|总计|total|subtotal'],
}

const CJK = /[\u3400-\u9fff]/

const isUserText = (node: ts.Node): node is ts.JsxText | ts.StringLiteral | ts.NoSubstitutionTemplateLiteral | ts.TemplateHead | ts.TemplateMiddle | ts.TemplateTail =>
  ts.isJsxText(node) ||
  ts.isStringLiteral(node) ||
  ts.isNoSubstitutionTemplateLiteral(node) ||
  ts.isTemplateHead(node) ||
  ts.isTemplateMiddle(node) ||
  ts.isTemplateTail(node)

// 用语法树找带汉字的文本：注释不是语法节点，天然不算；JSX 文本、字符串与模板字符串的各段字面量都算（数据取值除外）
const hardcodedChinese = (relativeFile: string): string[] => {
  const file = path.join(SOURCE_ROOT, relativeFile)
  const source = readFileSync(file, 'utf8')
  const dataValues = DATA_LITERALS[relativeFile] ?? []
  const sourceFile = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const hits: string[] = []
  const visit = (node: ts.Node): void => {
    if (isUserText(node)) {
      if (CJK.test(node.text) && !dataValues.includes(node.text)) {
        const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile))
        hits.push(`${relativeFile}:${line + 1} ${node.text.trim().slice(0, 40)}`)
      }
      return
    }
    ts.forEachChild(node, visit)
  }
  visit(sourceFile)
  return hits
}

describe('已接进词典的界面文件里没有写死的中文', () => {
  it.each(WIRED_FILES)('%s', (relativeFile) => {
    expect(hardcodedChinese(relativeFile)).toEqual([])
  })
})
