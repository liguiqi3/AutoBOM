import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import { ADMIN_ROUTES, adminDocumentRoute, adminListRoute, importJobRoute, MOVED_ADMIN_PATHS } from './adminRoutes'

// 后台页面的地址只有这一份来源：工作台里的链接与旧地址的永久重定向都从这里取（平台蓝图阶段 2-6）
describe('后台页面的地址', () => {
  it('都是 Payload 后台里的集合页', () => {
    for (const [name, route] of Object.entries(ADMIN_ROUTES)) {
      if (name === 'panel') expect(route).toBe('/admin')
      else expect(route).toMatch(/^\/admin\/collections\/[a-z-]+$/)
    }
  })

  it('筛选条件与单条记录的地址', () => {
    expect(adminListRoute(ADMIN_ROUTES.importJobs, { status: { equals: 'failed' } })).toBe(
      '/admin/collections/import-jobs?where%5Bstatus%5D%5Bequals%5D=failed',
    )
    expect(adminListRoute(ADMIN_ROUTES.ruleVersions, {})).toBe('/admin/collections/rule-versions')
    expect(adminDocumentRoute(ADMIN_ROUTES.importJobs, '42')).toBe('/admin/collections/import-jobs/42')
    expect(importJobRoute('42')).toBe('/import-jobs/42')
  })
})

// 旧地址的永久重定向：书签、文档与外链靠它继续可用
describe('旧的后台地址', () => {
  const sources = MOVED_ADMIN_PATHS.map(([from]) => from)

  it('每个旧地址只登记一条，去向都是现存的页面', () => {
    expect(new Set(sources).size).toBe(sources.length)
    expect(sources).toEqual([
      '/admin/users',
      '/admin/roles',
      '/admin/audit-logs',
      '/admin/import-jobs',
      '/admin/import-jobs/:id',
      '/truth-tables',
      '/regex-patterns',
      '/rule-versions',
    ])
    for (const [from, to] of MOVED_ADMIN_PATHS) {
      // 带路径参数的，去向要带着同一个参数
      if (from.includes(':id')) expect(to).toBe('/import-jobs/:id')
      else expect(Object.values(ADMIN_ROUTES)).toContain(to)
    }
  })

  it('重定向只在 next.config.ts 里登记这一份，不在别处另抄', () => {
    const config = readFileSync(path.resolve(process.cwd(), 'next.config.ts'), 'utf8')
    expect(config).toContain("from './src/lib/adminRoutes'")
    // 官网的旧地址（lib/site.ts 的 MOVED_SITE_PATHS）与后台的旧地址并排登记在同一个 redirects 里
    expect(config).toContain('...MOVED_ADMIN_PATHS, ...MOVED_SITE_PATHS].map')
    expect(config).toContain("from './src/lib/site'")
    expect(config).toContain('permanent: true')
  })

  it('旧地址下不再有页面文件，否则会与重定向抢同一个地址；/admin/ 下只剩 Payload 后台', () => {
    const app = path.resolve(process.cwd(), 'src/app')
    const walk = (dir: string, out: string[] = []): string[] => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) walk(full, out)
        else out.push(full)
      }
      return out
    }
    const pages = walk(app)
      .filter((file) => /[\\/]page\.tsx$/.test(file))
      .map((file) => path.relative(app, file).replace(/\\/g, '/'))
    expect(pages.some((page) => page.startsWith('(admin)/'))).toBe(false)
    expect(pages).toContain('(payload)/admin/[[...segments]]/page.tsx')
    // 除 Payload 的通配页面外，/admin/ 下没有别的页面（任务详情页在 /import-jobs/ 下）
    expect(pages.filter((page) => /(^|\/)admin\//.test(page))).toEqual(['(payload)/admin/[[...segments]]/page.tsx'])
    expect(pages).toContain('(workbench)/import-jobs/[id]/page.tsx')
  })
})
