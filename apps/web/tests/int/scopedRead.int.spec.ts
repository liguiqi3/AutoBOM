// @vitest-environment node
import { getPayload, type Payload } from 'payload'

import { roleId } from '../helpers/roles'
import config from '@/payload.config'
import { getDbPool } from '@/lib/db/pool'
import { loadBomDetail } from '@/modules/bom/services/detail'
import { loadImportJobDetail } from '@/modules/conversion/services/jobs/detail'
import { loadMatchingRunDetail } from '@/modules/matching/services/runs/detail'
import { ensureDefaultRuleVersion } from '@/modules/matching/services/simpleMatcher'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

// 按客户范围的读取权限（真实数据库）：普通用户要能在上传 BOM 这条链路上选到自己的客户、
// 看到这些客户的导入配置、跟进自己触发的转化任务，同时读不到范围之外的东西。
// 这几处读取在页面上统一走 overrideAccess: false，所以权限必须定义在集合的访问控制里
describe('按客户范围的读取权限', () => {
  let payload: Payload
  const marker = `int-scope-${Date.now().toString(36)}`
  const ids = { customerA: '', customerB: '', user: '', other: '', staff: '' }
  const created = { profiles: [] as string[], jobs: [] as string[], stored: [] as string[], bomFiles: [] as string[], runs: [] as string[] }

  const doc = async (id: string) => ({ ...(await payload.findByID({ collection: 'users', id, depth: 0, overrideAccess: true })), collection: 'users' as const })

  beforeAll(async () => {
    payload = await getPayload({ config })
    for (const [key, suffix] of [
      ['customerA', 'A'],
      ['customerB', 'B'],
    ] as const) {
      ids[key] = (
        await payload.create({ collection: 'customers', data: { name: `${marker}-${suffix}`, code: `${marker}-${suffix}`, status: 'active' } as never, overrideAccess: true })
      ).id
    }
    for (const [key, role, customers] of [
      ['user', 'user', [ids.customerA]],
      ['other', 'user', [ids.customerB]],
      ['staff', 'engineer', []],
    ] as const) {
      ids[key] = (
        await payload.create({
          collection: 'users',
          data: { email: `${marker}-${key}@autobom.test`, password: 'TestPassword123!', role: await roleId(payload, role), status: 'active', _verified: true, accessibleCustomers: [...customers] } as never,
          overrideAccess: true,
        })
      ).id
    }
    for (const customer of [ids.customerA, ids.customerB]) {
      created.profiles.push(
        (await payload.create({ collection: 'bom-import-profiles', data: { customer, profileName: `${marker}-${customer}` } as never, overrideAccess: true })).id,
      )
    }
    for (const [jobType, user] of [
      ['bom_import', ids.user],
      ['bom_import', ids.other],
      ['rule_import', ids.user],
    ] as const) {
      created.jobs.push((await payload.create({ collection: 'import-jobs', data: { jobType, status: 'completed', sourceHash: `${marker}-${jobType}-${user}`, triggeredBy: user }, overrideAccess: true })).id)
    }
  })

  afterAll(async () => {
    const pool = getDbPool()
    const targets = [...created.jobs, ...created.profiles, ...created.stored, ...created.bomFiles, ...created.runs, ids.user, ids.other, ids.staff, ids.customerA, ids.customerB]
    await pool.query('DELETE FROM audit_logs WHERE target_id = ANY($1::text[]) OR actor_id = ANY($2::uuid[])', [targets, [ids.user, ids.other, ids.staff]])
    await pool.query('DELETE FROM matching_runs WHERE id = ANY($1::uuid[])', [created.runs])
    await pool.query('DELETE FROM bom_files WHERE id = ANY($1::uuid[])', [created.bomFiles])
    await pool.query('DELETE FROM stored_files WHERE id = ANY($1::uuid[])', [created.stored])
    await pool.query('DELETE FROM import_jobs WHERE id = ANY($1::uuid[])', [created.jobs])
    await pool.query('DELETE FROM bom_import_profiles WHERE id = ANY($1::uuid[])', [created.profiles])
    await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [[ids.user, ids.other, ids.staff]])
    await pool.query('DELETE FROM customers WHERE id = ANY($1::uuid[])', [[ids.customerA, ids.customerB]])
  })

  it('普通用户只读到自己客户范围内的客户与导入配置；管理人员读全部', async () => {
    const user = await doc(ids.user)
    const staff = await doc(ids.staff)
    for (const collection of ['customers', 'bom-import-profiles'] as const) {
      const mine = await payload.find({ collection, user, overrideAccess: false, depth: 0, limit: 100, sort: 'id' })
      expect(mine.totalDocs, collection).toBe(1)
      expect(mine.docs.map((item) => String(item.id)), collection).toEqual([collection === 'customers' ? ids.customerA : created.profiles[0]])
      expect((await payload.find({ collection, user: staff, overrideAccess: false, depth: 0, limit: 100 })).totalDocs, collection).toBeGreaterThanOrEqual(2)
    }
  })

  it('普通用户只读到自己触发的 BOM 转化任务，读不到别人的任务与后台数据导入任务', async () => {
    const user = await doc(ids.user)
    const mine = await payload.find({ collection: 'import-jobs', user, overrideAccess: false, depth: 0, limit: 100, sort: 'id' })
    expect(mine.docs.map((item) => String(item.id))).toEqual([created.jobs[0]])
    await expect(payload.findByID({ collection: 'import-jobs', id: created.jobs[1], user, overrideAccess: false })).rejects.toThrow()
    await expect(payload.findByID({ collection: 'import-jobs', id: created.jobs[2], user, overrideAccess: false })).rejects.toThrow()
    // 管理人员与只读审计员读全部
    const staff = await doc(ids.staff)
    const all = await payload.find({ collection: 'import-jobs', user: staff, overrideAccess: false, depth: 0, limit: 100, where: { id: { in: created.jobs } } })
    expect(all.totalDocs).toBe(3)
  })

  // 详情页用的加载函数走服务端查询。Local API 默认绕过访问控制：v0.12.0 之前这些函数没有显式关掉它，
  // 普通用户凭 URL 就能打开别的客户的 BOM 详情、匹配详情和任何导入任务
  it('页面加载函数按客户范围授权：范围外的 BOM、匹配运行与任务读不到', async () => {
    // 造一份属于客户 B 的 BOM 文件与一次匹配运行。造出来就登记 ID：中途失败时收尾也能清干净
    const stored = await payload.create({
      collection: 'stored-files',
      data: { filename: `${marker}-b.xlsx`, originalFilename: `${marker}-b.xlsx`, size: 128, sha256: `${marker}-b`, storageKey: `int/${marker}-b.xlsx`, bucket: 'autobom', sourceType: 'bom' },
      overrideAccess: true,
    })
    created.stored.push(String(stored.id))
    const bomFile = await payload.create({
      collection: 'bom-files',
      data: { file: stored.id, customer: ids.customerB, versionLabel: `${marker}-bom`, hash: `${marker}-bom`, parseStatus: 'completed' },
      overrideAccess: true,
    })
    created.bomFiles.push(String(bomFile.id))
    // 匹配运行要引用已发布的规则版本：取系统当前已发布的版本，一个都没有时由系统自己的引导函数建初始版本
    // （直接创建「已发布」的版本会被发布门槛拦下：版本里还没有任何规则）。
    // 初始版本是系统自己的产物，首次导入时本来就会创建，这里不删
    const ruleVersion = await ensureDefaultRuleVersion(payload)
    const run = await payload.create({
      collection: 'matching-runs',
      data: { bomFile: bomFile.id, customer: ids.customerB, ruleVersion: ruleVersion.id, status: 'completed' },
      overrideAccess: true,
    })
    created.runs.push(String(run.id))

    const user = await doc(ids.user)
    const other = await doc(ids.other)
    const staff = await doc(ids.staff)

    await expect(loadBomDetail(String(bomFile.id), user)).rejects.toThrow()
    const mine = await loadBomDetail(String(bomFile.id), other)
    expect(mine.bomFile.id).toBe(String(bomFile.id))
    // 普通用户读不了审计日志：不查、不给，页面上也不出这个页签
    expect(mine.canReadAudit).toBe(false)
    expect(mine.auditLogs).toEqual([])
    expect((await loadBomDetail(String(bomFile.id), staff)).canReadAudit).toBe(true)

    expect(await loadMatchingRunDetail(String(run.id), user)).toBeNull()
    expect((await loadMatchingRunDetail(String(run.id), other))?.run.id).toBe(String(run.id))

    expect(await loadImportJobDetail(created.jobs[1], user)).toBeNull()
    expect(await loadImportJobDetail(created.jobs[2], user)).toBeNull()
    expect((await loadImportJobDetail(created.jobs[0], user))?.id).toBe(created.jobs[0])
  })
})
