// 官网「特色说明」的内容骨架：条目、分组、图标与章节。
// 文案全部走词典（feat.*）：标题 feat.<slug>.title、概要 feat.<slug>.summary、章节 feat.<slug>.s<n>.title / .text。
// 新增条目时同步在词典里补齐对应键（六种语言，缺的由 features.test.ts 与 dictionaryKeys.test.ts 报出来）

import { ADMIN_ROUTES } from '@/lib/adminRoutes'
import { docsHref } from '@/lib/site'

export type FeatureIcon = 'upload' | 'match' | 'review' | 'download' | 'layers' | 'table' | 'regex' | 'shield' | 'globe' | 'compare' | 'api' | 'database'

export type FeatureCategory = 'workflow' | 'rules' | 'platform'

export type Feature = {
  slug: string
  icon: FeatureIcon
  category: FeatureCategory
  // 三个章节：是什么、解决什么、怎么用。数组顺序对应词典的 s1–s3，这里的名称只说明该章讲什么
  sections: readonly string[]
  // 详情页底部的入口：词典键 + 文档站里的路径（docs 为 true 时按界面语言换成英文站）或站内路径
  entry?: { labelKey: string; href: string; docs?: true }
}

export const featureCategories: readonly FeatureCategory[] = ['workflow', 'rules', 'platform']

// 后台页面的地址统一取自 lib/adminRoutes.ts（规则中心与审计日志都在 Payload 后台里）
export const features: readonly Feature[] = [
  {
    slug: 'bom-import',
    icon: 'upload',
    category: 'workflow',
    sections: ['formats', 'queue', 'errors'],
    entry: { labelKey: 'nav.bomImport', href: '/bom-import' },
  },
  {
    slug: 'matching',
    icon: 'match',
    category: 'workflow',
    sections: ['recall', 'score', 'version'],
    entry: { labelKey: 'nav.matchingRuns', href: '/matching-runs' },
  },
  {
    slug: 'review',
    icon: 'review',
    category: 'workflow',
    sections: ['actions', 'binding', 'rerun'],
    entry: { labelKey: 'nav.dashboard', href: '/dashboard' },
  },
  {
    slug: 'export',
    icon: 'download',
    category: 'workflow',
    sections: ['async', 'timeline', 'audit'],
    entry: { labelKey: 'nav.dashboard', href: '/dashboard' },
  },
  {
    slug: 'bom-compare',
    icon: 'compare',
    category: 'workflow',
    sections: ['versions', 'conversion', 'files'],
    entry: { labelKey: 'nav.bomCompare', href: '/bom/compare' },
  },
  {
    // BOM焊接（清单第 194 节）：焊接辅助视图，工作台自己的页面
    slug: 'solder',
    icon: 'table',
    category: 'workflow',
    sections: ['inputs', 'workbench', 'progress'],
    entry: { labelKey: 'page.solder.title', href: '/solder' },
  },
  {
    // 物料库（清单第 206 节）：每个账号或团队维护自己的物料库与客户列表
    slug: 'material-libraries',
    icon: 'database',
    category: 'workflow',
    sections: ['own', 'match', 'grow'],
    entry: { labelKey: 'page.libraries.title', href: '/libraries' },
  },
  {
    slug: 'rule-versions',
    icon: 'layers',
    category: 'rules',
    sections: ['lifecycle', 'gate', 'merge'],
    entry: { labelKey: 'nav.ruleVersions', href: ADMIN_ROUTES.ruleVersions },
  },
  {
    slug: 'truth-tables',
    icon: 'table',
    category: 'rules',
    sections: ['refdes', 'boost', 'material'],
    entry: { labelKey: 'nav.truthTables', href: ADMIN_ROUTES.truthRecords },
  },
  {
    slug: 'regex',
    icon: 'regex',
    category: 'rules',
    sections: ['operators', 'preview', 'personal'],
    entry: { labelKey: 'nav.regexPatterns', href: ADMIN_ROUTES.regexPatterns },
  },
  {
    slug: 'access',
    icon: 'shield',
    category: 'platform',
    sections: ['roles', 'scope', 'audit'],
    entry: { labelKey: 'page.auditLogs.title', href: ADMIN_ROUTES.auditLogs },
  },
  {
    slug: 'i18n',
    icon: 'globe',
    category: 'platform',
    sections: ['ui', 'guide', 'theme'],
    entry: { labelKey: 'page.help.title', href: '/help' },
  },
  {
    slug: 'open-api',
    icon: 'api',
    category: 'platform',
    sections: ['api', 'connectors', 'data'],
    entry: { labelKey: 'site.api.docs', href: docsHref('api/open-api'), docs: true },
  },
]

export const findFeature = (slug: string) => features.find((feature) => feature.slug === slug)
