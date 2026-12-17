// 官网「特色说明」的内容骨架：条目、分组、图标与章节。
// 文案全部走词典（feat.*）：标题 feat.<slug>.title、概要 feat.<slug>.summary、章节 feat.<slug>.s<n>.title / .text。
// 新增条目时同步在词典里补齐对应键（中、英两份，其余语言回退英文）

import { ADMIN_ROUTES } from '@/lib/adminRoutes'

export type FeatureIcon = 'upload' | 'match' | 'review' | 'download' | 'layers' | 'table' | 'regex' | 'shield' | 'globe'

export type FeatureCategory = 'workflow' | 'rules' | 'platform'

export type Feature = {
  slug: string
  icon: FeatureIcon
  category: FeatureCategory
  // 三个章节：是什么、解决什么、怎么用。数组顺序对应词典的 s1–s3，这里的名称只说明该章讲什么
  sections: readonly string[]
  // 详情页底部的入口：词典键 + 站内路径
  entry?: { labelKey: string; href: string }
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
]

export const findFeature = (slug: string) => features.find((feature) => feature.slug === slug)
