'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'

import { AppIcon, type AppIconName } from '@/components/AppIcon'
import { useSidebar } from '@/components/ShellChrome'
import { useT } from '@/i18n/I18nProvider'
import { can } from '@/lib/access/policy'
import type { Permission } from '@/lib/access/permissions'
import { ADMIN_ROUTES } from '@/lib/adminRoutes'

// 导航分组与条目文案由词典键驱动（nav.*），新增入口时同步 i18n/dictionaries
// 每个入口标明需要哪些权限点（都要有才显示）：any 所有登录用户。权限点与集合访问控制、路由守卫是同一份（lib/access）。
// 后台页面的地址统一取自 lib/adminRoutes.ts：手写的后台页面已经删除，这些页面都在 Payload 后台里
type NavAccess = Permission[] | 'any'
type NavUser = { permissions?: readonly string[] | null }
type NavItem = [labelKey: string, href: string, access: NavAccess, icon: AppIconName]

const navGroups: Array<{ labelKey: string; items: NavItem[] }> = [
  {
    labelKey: 'nav.group.workbench',
    items: [
      ['nav.dashboard', '/dashboard', 'any', 'dashboard'],
      // 复核队列按数据范围列出匹配完成的 BOM；领取、分派、分诊的入口在页面里按各自的权限点显示
      ['nav.reviewQueue', '/review', ['bom.read'], 'check'],
      ['nav.bomImport', '/bom-import', 'any', 'upload'],
      // 类 Git Diff 的 BOM 对比（换版对比、转换对比、两个文件的对比）：清单第 190 节起是侧栏里的一级入口
      ['nav.bomCompare', '/bom/compare', ['bom.read'], 'compare'],
      // 对比记录（清单第 191 节）：三个对比页上做过取舍的对比都在这里，定稿的也能重新打开
      ['nav.bomCompareSessions', '/bom/compare/sessions', ['bom.read'], 'compare'],
      // BOM焊接（清单第 194 节）：上传贴装坐标/BOM 或 ibom 网页，对照板子视图勾焊接进度
      ['nav.solder', '/solder', ['solder.read'], 'target'],
      ['nav.materials', '/materials', ['materials.read'], 'database'],
      // 我的物料库（清单第 205 节）：建自己的物料库、导入自己的物料数据；系统库也在这里看
      ['nav.libraries', '/libraries', ['libraries.own'], 'database'],
      ['nav.matchingRuns', '/matching-runs', ['bom.read'], 'target'],
      // 客户列表（清单第 208 节）：客户主档的增删改查、导入与导出
      ['nav.customers', '/customers', ['customers.read'], 'users'],
      // 项目与客户偏好（阶段 5 N5-01）：按客户范围管理项目主线与默认偏好
      ['nav.projects', '/projects', ['customers.read'], 'layers'],
      // 报价单里有成本与毛利：有「报价单：查看」权限点才出入口（默认管理员、物料工程师、审计员）
      ['nav.quotations', '/quotations', ['quotes.read'], 'quote'],
      // 报表洞察与交付台账（阶段 7：N7-03 + N7-04）
      ['nav.reports', '/reports', ['bom.read'], 'table'],
    ],
  },
  {
    labelKey: 'nav.group.rules',
    items: [
      // 规则中心的三页在 Payload 后台里：能进后台、并且有查看权限的人才看得到入口
      ['nav.truthTables', ADMIN_ROUTES.truthRecords, ['admin.access', 'rules.read'], 'table'],
      ['nav.regexPatterns', ADMIN_ROUTES.regexPatterns, ['admin.access', 'rules.read'], 'regex'],
      // 个人规则对有「个人规则」权限的账号开放（按归属人与适用客户生效），所以不设在后台才能看的分组里
      ['nav.myRules', '/my-rules', 'any', 'rules'],
      ['nav.exportTemplates', '/export-templates', ['bom.read'], 'table'],
      // 导入配置：描述客户 BOM 怎么读成行，带上传前的实时解析预览
      ['nav.importProfiles', '/import-profiles', ['customers.read'], 'table'],
      // 匹配方案：每行推荐哪些候选料（策略、分值、物料过滤），带试跑对比
      ['nav.matchingProfiles', '/matching-profiles', ['bom.read'], 'target'],
      // 转化方案：把导入配置 + 匹配方案 + 导出模板组合成一套，上传时一键套用
      ['nav.conversionProfiles', '/conversion-profiles', ['customers.read'], 'layers'],
      ['nav.ruleVersions', ADMIN_ROUTES.ruleVersions, ['admin.access', 'rules.read'], 'layers'],
    ],
  },
  {
    labelKey: 'nav.group.pricing',
    items: [
      // 成本与报价的主数据在后台里维护；报价单本身在工作台
      ['nav.priceLists', ADMIN_ROUTES.priceLists, ['admin.access', 'prices.read'], 'table'],
      // 加工费规则库（清单第 197 节）：版本、基线、可制造性检查项与加工费用代码的映射
      ['nav.processingFees', '/processing-fees', ['fees.read'], 'table'],
      ['nav.exchangeRates', ADMIN_ROUTES.exchangeRates, ['admin.access', 'prices.read'], 'globe'],
    ],
  },
  {
    labelKey: 'nav.group.admin',
    items: [
      ['nav.importJobs', ADMIN_ROUTES.importJobs, ['admin.access', 'jobs.read'], 'import-jobs'],
      ['nav.users', ADMIN_ROUTES.users, ['admin.access', 'users.read'], 'users'],
      ['nav.roles', ADMIN_ROUTES.roles, ['admin.access', 'roles.read'], 'roles'],
      ['nav.auditLogs', ADMIN_ROUTES.auditLogs, ['admin.access', 'audit.read'], 'audit'],
      // Payload 后台首页（总览）
      ['nav.adminPanel', ADMIN_ROUTES.panel, ['admin.access'], 'console'],
    ],
  },
  {
    // 账号（资料这一轮）：三个页面都只放本人的数据；页头的账户菜单里有同样的三条
    labelKey: 'nav.group.account',
    items: [
      ['nav.profile', '/account/profile', 'any', 'users'],
      ['nav.myFavorites', '/account/favorites', 'any', 'check'],
      ['nav.myBoms', '/account/my-boms', 'any', 'file'],
    ],
  },
]

const canSee = (access: NavAccess, user?: NavUser) => access === 'any' || access.every((permission) => can(user, permission))

// visible 是当前角色能看到的全部入口。
// 侧边栏只出现在工作台页面里；后台页面（Payload 自己的布局）没有这侧边栏。所以后台地址（/admin/…）只作入口，不会是当前页
const JOB_DETAIL_PREFIX = '/import-jobs/'

function isActive(pathname: string, href: string, visible: ReadonlySet<string>): boolean {
  // 任务详情页：看得到「导入任务」入口的人算在导入任务下；普通用户是从 BOM 转化页的「最近任务」进来的，算在 BOM 转化下
  if (pathname.startsWith(JOB_DETAIL_PREFIX)) {
    return href === (visible.has(ADMIN_ROUTES.importJobs) ? ADMIN_ROUTES.importJobs : '/bom-import')
  }
  if (pathname === href) return true
  if (!pathname.startsWith(`${href}/`)) return false
  // 两个入口是前后缀（BOM 对比 /bom/compare 与对比记录 /bom/compare/sessions）：当前页归更长的那个
  return ![...visible].some((other) => other.length > href.length && (pathname === other || pathname.startsWith(`${other}/`)))
}

export const SidebarNav = ({ user }: { user?: NavUser }) => {
  const pathname = usePathname() || ''
  const t = useT()
  // 收起之后入口只留图标，名字放进悬停提示
  const { collapsed } = useSidebar()
  const groups = navGroups
    .map((group) => ({ ...group, items: group.items.filter((item) => canSee(item[2], user)) }))
    .filter((group) => group.items.length > 0)
  const visible = new Set(groups.flatMap((group) => group.items.map((item) => item[1])))
  return (
    <nav className="side-nav">
      {groups.map((group) => (
        <div key={group.labelKey}>
          <span className="nav-group-label">{t(group.labelKey)}</span>
          {group.items.map(([labelKey, href, , icon]) => (
            <Link className={isActive(pathname, href, visible) ? 'active' : ''} href={href} key={href} title={collapsed ? t(labelKey) : undefined}>
              <AppIcon className="nav-icon" name={icon} />
              <span className="nav-label">{t(labelKey)}</span>
            </Link>
          ))}
        </div>
      ))}
    </nav>
  )
}

// 路径 → 词典键（详情页文案）
// 前缀长的排在前面：先匹配到的算。对比记录的路径以对比页的路径开头，要排在它前面
const detailTitles: Array<[prefix: string, key: string]> = [
  ['/bom/compare/sessions', 'nav.bomCompareSessions'],
  // 焊接板详情 /solder/<id>：归在「BOM焊接」下
  ['/solder/', 'nav.solder'],
  ['/bom/compare', 'page.bomCompare.title'],
  ['/bom/merge', 'page.bomMerge.title'],
  ['/bom/', 'breadcrumb.bomDetail'],
  ['/materials/', 'breadcrumb.materialDetail'],
  ['/matching-runs/', 'breadcrumb.runDetail'],
  ['/import-jobs/', 'breadcrumb.jobDetail'],
  // 复核台 /review/<bomId>：一份 BOM 一个地址
  ['/review/', 'rw.title'],
  // 报价单 /quotations/<id>
  ['/quotations/', 'nav.quotations'],
  // 导出模板 /export-templates/<id>
  ['/export-templates/', 'nav.exportTemplates'],
  // 导入配置 /import-profiles/<id>
  ['/import-profiles/', 'nav.importProfiles'],
  // 匹配方案 /matching-profiles/<id>
  ['/matching-profiles/', 'nav.matchingProfiles'],
  // 转化方案 /conversion-profiles/<id>
  ['/conversion-profiles/', 'nav.conversionProfiles'],
  // 项目详情 /projects/<id>
  ['/projects/', 'page.projectDetail.title'],
]

const rootTitles: Record<string, string> = {
  '/dashboard': 'nav.dashboard',
  '/review': 'nav.reviewQueue',
  '/customers': 'nav.customers',
  '/projects': 'nav.projects',
  '/quotations': 'nav.quotations',
  '/processing-fees': 'nav.processingFees',
  '/reports': 'nav.reports',
  '/export-templates': 'nav.exportTemplates',
  '/import-profiles': 'nav.importProfiles',
  '/matching-profiles': 'nav.matchingProfiles',
  '/conversion-profiles': 'nav.conversionProfiles',
  '/bom-import': 'nav.bomImport',
  '/bom/compare': 'nav.bomCompare',
  '/solder': 'nav.solder',
  '/materials': 'nav.materials',
  '/matching-runs': 'nav.matchingRuns',
  '/help': 'page.help.title',
  '/my-rules': 'nav.myRules',
  // 通知页没有侧边栏入口，从页头的铃铛进来
  '/notifications': 'notif.title',
  // 账号安全中心从页头账号胶囊进来；我的 API 用量从账号安全页与额度提醒的通知进来
  '/account/security': 'nav.accountSecurity',
  '/account/api-usage': 'nav.apiUsage',
  // 账号组的三个页面（资料这一轮）：个人资料、我的收藏、我的 BOM
  '/account/profile': 'nav.profile',
  '/account/favorites': 'nav.myFavorites',
  '/account/my-boms': 'nav.myBoms',
}

export const Breadcrumb = ({ siteName = 'AutoBOM' }: { siteName?: string }) => {
  const pathname = usePathname() || ''
  const t = useT()
  // 转换对比 /bom/<id>/diff：按前缀会落到「BOM 明细」，先认出来
  const diffPage = /^\/bom\/[^/]+\/diff(\/|$)/.test(pathname)
  const detail = diffPage ? (['/bom/', 'page.bomConversionDiff.title'] as [string, string]) : detailTitles.find(([prefix]) => pathname.startsWith(prefix))
  const current = detail
    ? t(detail[1])
    : t(rootTitles[pathname] || 'breadcrumb.root')

  return (
    <div className="breadcrumb">
      <span>{siteName}</span>
      <span>/</span>
      <span className="current">{current}</span>
    </div>
  )
}
