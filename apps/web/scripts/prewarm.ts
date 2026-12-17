import 'dotenv/config'

// dev 模式预热：逐页访问触发 webpack 编译（首次 3-12s → 后续 <0.3s）
// 用法：pnpm prewarm
const routes = [
  '/',
  '/login',
  '/register',
  '/forgot-password',
  '/dashboard',
  '/bom-import',
  '/materials',
  '/matching-runs',
  '/admin/users',
  '/admin/roles',
  '/admin/import-jobs',
  '/admin/audit-logs',
]

const base = process.env.PREWARM_URL || 'http://localhost:3000'

async function main() {
  console.log(`预热 ${routes.length} 个路由...`)
  for (const route of routes) {
    const start = Date.now()
    try {
      const res = await fetch(`${base}${route}`, { redirect: 'manual' })
      const ms = Date.now() - start
      console.log(`  ${route.padEnd(25)} ${res.status} ${ms}ms`)
    } catch (e) {
      console.log(`  ${route.padEnd(25)} FAIL ${(e as Error).message}`)
    }
  }
  console.log('预热完成')
}

main().catch(console.error)
