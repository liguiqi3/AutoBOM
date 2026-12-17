// @vitest-environment node
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import type { User } from '@/payload-types'
import config from '@/payload.config'
import { getDbPool } from '@/lib/db/pool'
import { loadConversionDiff } from '@/modules/bom'
import type { RowStatus } from '@/modules/review'
import { ensureDefaultRuleVersion } from '@/modules/matching/services/simpleMatcher'

type Account = User & { collection: 'users' }

// 转换对比（清单第 188 节）的取数，真实数据库、空库自给自足：一份 BOM 的原始行与转换后的物料左右并排，
// 每一行按核心包的口径判成待定 / 未匹配 / 已替代 / 保留原厂 / 已忽略 / 等待；计数不受分页影响；筛选、搜索、分页都对；
// 只有查看权限的账号看得到行、没有操作；客户范围之外的账号与未登录取不到。不跑真实导入与匹配，按匹配完成后的样子直接造记录
describe('转换对比的取数（第 188 节）', () => {
  let payload: Payload
  const marker = `int-cvd-${Date.now().toString(36)}`
  const ids = { customer: '', otherCustomer: '', reviewerRole: '', readerRole: '', stored: '', bom: '', noRunBom: '', run: '', materialA: '', materialB: '' }
  const userIds: string[] = []
  const bomIds: string[] = []
  const runIds: string[] = []
  const rowsById: Record<string, string> = {}
  const accounts = {} as Record<'reviewer' | 'otherReviewer' | 'reader', Account>

  beforeAll(async () => {
    payload = await getPayload({ config })
    ids.customer = String((await payload.create({ collection: 'customers', data: { name: `${marker}-A`, code: `${marker}-A`, status: 'active', substitutePolicy: 'require_approval' }, overrideAccess: true })).id)
    ids.otherCustomer = String((await payload.create({ collection: 'customers', data: { name: `${marker}-B`, code: `${marker}-B`, status: 'active' }, overrideAccess: true })).id)
    ids.reviewerRole = String(
      (
        await payload.create({
          collection: 'roles',
          data: { name: `转换对比 ${marker}`, code: `cvd-rv-${marker}`, permissions: ['bom.read', 'bom.review'], dataScope: 'customers', isSystem: false, status: 'active' },
          overrideAccess: true,
        })
      ).id,
    )
    const makeAccount = async (key: 'reviewer' | 'otherReviewer' | 'reader', customers: string[], role = ids.reviewerRole) => {
      const created = await payload.create({
        collection: 'users',
        data: { email: `${marker}-${key}@autobom.test`, username: `${marker}-${key}`, password: 'TestPassword123!', role, status: 'active', _verified: true, accessibleCustomers: customers },
        overrideAccess: true,
      })
      userIds.push(String(created.id))
      accounts[key] = { ...(await payload.findByID({ collection: 'users', id: created.id, depth: 0, overrideAccess: true })), collection: 'users' } as Account
    }
    await makeAccount('reviewer', [ids.customer])
    await makeAccount('otherReviewer', [ids.otherCustomer])
    // 只能看的账号：有「BOM：查看」、没有「BOM：人工确认」——看得到行，页面上不该有操作
    ids.readerRole = String(
      (
        await payload.create({
          collection: 'roles',
          data: { name: `转换对比只读 ${marker}`, code: `cvd-ro-${marker}`, permissions: ['bom.read'], dataScope: 'customers', isSystem: false, status: 'active' },
          overrideAccess: true,
        })
      ).id,
    )
    await makeAccount('reader', [ids.customer], ids.readerRole)
    ids.stored = String(
      (
        await payload.create({
          collection: 'stored-files',
          data: { storageKey: `bom/${marker}.xlsx`, filename: `${marker}.xlsx`, originalFilename: `${marker}.xlsx`, mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', size: 128, sha256: `${marker}-sha`.padEnd(64, '0'), bucket: 'autobom', sourceType: 'bom' },
          overrideAccess: true,
        })
      ).id,
    )
    const material = async (suffix: string, pkg: string) =>
      String(
        (
          await payload.create({
            collection: 'materials',
            data: { materialCode: `${marker}-${suffix}`, normalizedName: `贴片电阻 ${suffix} ${marker}`, manufacturer: 'YAGEO', manufacturerPN: `${marker}-PN-${suffix}`, category: '电阻', defaultPackage: pkg, lifecycleStatus: 'active', isActive: true },
            overrideAccess: true,
          })
        ).id,
      )
    ids.materialA = await material('A', '0603')
    ids.materialB = await material('B', '0805')
    const ruleVersionId = String((await ensureDefaultRuleVersion(payload)).id)

    const bom = await payload.create({
      collection: 'bom-files',
      data: { file: ids.stored, customer: ids.customer, versionLabel: `${marker}.xlsx`, hash: `${marker}-bom`, parseStatus: 'completed', rowCount: 6 },
      overrideAccess: true,
    })
    ids.bom = String(bom.id)
    bomIds.push(ids.bom)
    const run = await payload.create({ collection: 'matching-runs', data: { bomFile: bom.id, customer: ids.customer, ruleVersion: ruleVersionId, status: 'completed', stats: { rowCount: 6 } }, overrideAccess: true })
    ids.run = String(run.id)
    runIds.push(ids.run)

    // 一行的候选；不给 material 就是不建候选（未匹配）
    const makeRow = async (refdes: string, status: RowStatus, candidateMaterial: string | null, normalizedData: Record<string, unknown> = {}) => {
      const row = await payload.create({
        collection: 'bom-rows',
        data: { bomFile: bom.id, customer: ids.customer, rowNo: Object.keys(rowsById).length + 1, refdes, manufacturerPN: `${marker}-PN-A`, customerPartNumber: `CPN-${refdes}`, description: `电阻 ${refdes}`, packageRaw: '0603', qty: 2, layer: 'Top', rawData: { refdes }, normalizedData, currentStatus: status },
        overrideAccess: true,
      })
      rowsById[refdes] = String(row.id)
      if (!candidateMaterial) return null
      const candidate = await payload.create({
        collection: 'matching-candidates',
        data: { bomRow: row.id, matchingRun: run.id, customer: ids.customer, material: candidateMaterial, rank: 1, score: 90, matchSource: 'pn', reviewStatus: 'pending', isSelected: true },
        overrideAccess: true,
      })
      return String(candidate.id)
    }
    const decide = async (refdes: string, action: 'confirm_candidate' | 'reject_all', selectedCandidate?: string | null) => {
      await payload.create({
        collection: 'bom-row-reviews',
        data: { bomRow: rowsById[refdes], matchingRun: ids.run, customer: ids.customer, selectedCandidate: selectedCandidate ?? undefined, selectedMaterial: action === 'confirm_candidate' ? ids.materialB : undefined, action, comment: '', reviewedBy: accounts.reviewer.id, reviewedAt: new Date().toISOString() },
        overrideAccess: true,
      })
    }

    // R1 待定，建议采用的物料就是原始的那只料；R2 待定，建议采用另一只料；R3 未匹配；R4 已替代；R5 保留原厂；R6 已忽略
    await makeRow('R1', 'matched', ids.materialA)
    await makeRow('R2', 'matched', ids.materialB, { matchingDiagnostics: { substituteSource: 'pn_fuzzy', topTied: true } })
    await makeRow('R3', 'needs_review', null, { matchingDiagnostics: { unmatchedReason: 'no_candidate' } })
    await decide('R4', 'confirm_candidate', await makeRow('R4', 'confirmed', ids.materialB))
    await decide('R5', 'reject_all', await makeRow('R5', 'rejected', ids.materialB))
    await makeRow('R6', 'ignored', null)

    // 另一份没有跑过匹配的 BOM：行都还在等待
    const noRun = await payload.create({
      collection: 'bom-files',
      data: { file: ids.stored, customer: ids.customer, versionLabel: `${marker}-norun.xlsx`, hash: `${marker}-norun`, parseStatus: 'matching', rowCount: 1 },
      overrideAccess: true,
    })
    ids.noRunBom = String(noRun.id)
    bomIds.push(ids.noRunBom)
    await payload.create({ collection: 'bom-rows', data: { bomFile: noRun.id, customer: ids.customer, rowNo: 1, refdes: 'C1', rawData: { refdes: 'C1' }, manufacturerPN: `${marker}-PN-A`, currentStatus: 'parsed' }, overrideAccess: true })
  })

  afterAll(async () => {
    // 只按记下来的 ID 删
    const pool = getDbPool()
    if (runIds.length > 0) {
      await pool.query('DELETE FROM matching_candidates WHERE matching_run_id = ANY($1::uuid[])', [runIds])
      await pool.query('DELETE FROM bom_row_reviews WHERE matching_run_id = ANY($1::uuid[])', [runIds])
      await pool.query('DELETE FROM matching_runs WHERE id = ANY($1::uuid[])', [runIds])
    }
    if (bomIds.length > 0) {
      await pool.query('DELETE FROM bom_rows WHERE bom_file_id = ANY($1::uuid[])', [bomIds])
      await pool.query('DELETE FROM bom_files WHERE id = ANY($1::uuid[])', [bomIds])
    }
    for (const id of [ids.materialA, ids.materialB].filter(Boolean)) await pool.query('DELETE FROM materials WHERE id = $1', [id])
    if (ids.stored) await pool.query('DELETE FROM stored_files WHERE id = $1', [ids.stored])
    if (userIds.length > 0) {
      await pool.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[])', [userIds])
      await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [userIds])
    }
    for (const id of [ids.reviewerRole, ids.readerRole].filter(Boolean)) await pool.query('DELETE FROM roles WHERE id = $1', [id])
    for (const id of [ids.customer, ids.otherCustomer].filter(Boolean)) await pool.query('DELETE FROM customers WHERE id = $1', [id])
  })

  const user = () => accounts.reviewer
  const byRefdes = async (query: Parameters<typeof loadConversionDiff>[2] = {}) => {
    const data = await loadConversionDiff(ids.bom, user(), query)
    return { data, rows: Object.fromEntries(data.rows.map((row) => [row.refdes, row])) as Record<string, (typeof data.rows)[number]> }
  }

  it('每一行按口径判状态：待定的两种、未匹配、已替代、保留原厂、已忽略；建议采用与结论选的物料分开', async () => {
    const { data, rows } = await byRefdes({ onlyDiff: false })
    expect(Object.keys(rows)).toEqual(['R1', 'R2', 'R3', 'R4', 'R5', 'R6'])
    expect(rows.R1.state).toBe('pending')
    expect(rows.R1.samePart).toBe(true)
    expect(rows.R1.converted).toMatchObject({ source: 'auto', materialCode: `${marker}-A`, manufacturerPN: `${marker}-PN-A`, manufacturer: 'YAGEO', defaultPackage: '0603' })
    expect(rows.R1).toMatchObject({ refdes: 'R1', customerPartNumber: 'CPN-R1', manufacturerPN: `${marker}-PN-A`, description: '电阻 R1', packageRaw: '0603', qty: 2, layer: 'Top', candidateCount: 1 })
    expect(rows.R1.candidates[0]).toMatchObject({ candidateId: expect.any(String), rank: 1, score: 90, isSelected: true, materialCode: `${marker}-A`, substituteSource: null })
    expect(rows.R2.state).toBe('pending')
    expect(rows.R2.samePart).toBe(false)
    expect(rows.R2.converted).toMatchObject({ source: 'auto', materialCode: `${marker}-B`, defaultPackage: '0805' })
    expect(rows.R2.substituteSource).toBe('pn_fuzzy')
    expect(rows.R2.topTied).toBe(true)
    expect(rows.R3).toMatchObject({ state: 'unmatched', converted: null, candidateCount: 0, unmatchedReason: 'no_candidate', samePart: false })
    expect(rows.R4.state).toBe('substituted')
    expect(rows.R4.converted).toMatchObject({ source: 'review', materialCode: `${marker}-B`, manufacturerPN: `${marker}-PN-B` })
    expect(rows.R4.decision).toMatchObject({ action: 'confirm_candidate', reviewedBy: `${marker}-reviewer` })
    // 驳回了全部候选：保留原厂，不再把被驳回的候选当成建议采用的物料
    expect(rows.R5).toMatchObject({ state: 'kept', converted: null, samePart: false })
    expect(rows.R5.decision).toMatchObject({ action: 'reject_all' })
    expect(rows.R6).toMatchObject({ state: 'ignored', converted: null, decision: null })
    expect(data.substitutePolicy).toBe('require_approval')
    expect(data.canReview).toBe(true)
    expect(data.hasRun).toBe(true)
    expect(data.bomFile).toMatchObject({ id: ids.bom, versionLabel: `${marker}.xlsx`, customerId: ids.customer, parseStatus: 'completed' })
  })

  it('整份 BOM 的计数不受分页与筛选影响；默认只列换了料的行', async () => {
    const { data } = await byRefdes()
    expect(data.stats).toEqual({ total: 6, pending: 2, unmatched: 1, substituted: 1, kept: 1, ignored: 1, waiting: 0, open: 3, different: 5 })
    // R1 的建议物料就是原始的那只料，不算换了料
    expect(data.rows.map((row) => row.refdes)).toEqual(['R2', 'R3', 'R4', 'R5', 'R6'])
    expect(data.pagination).toMatchObject({ page: 1, limit: 100, totalDocs: 5, totalPages: 1, state: '', onlyDiff: true })
    const all = await byRefdes({ onlyDiff: false })
    expect(all.data.pagination.totalDocs).toBe(6)
    expect(all.data.stats.total).toBe(6)
  })

  it('按状态筛、按关键字搜、翻页越界时落到最后一页', async () => {
    const unmatched = await byRefdes({ state: 'unmatched' })
    expect(Object.keys(unmatched.rows)).toEqual(['R3'])
    expect(unmatched.data.pagination.state).toBe('unmatched')
    // 换了料的行数是整份 BOM 的计数，不跟着筛选变
    expect(unmatched.data.stats).toMatchObject({ total: 6, different: 5 })
    // 不认识的状态按全部处理
    expect((await byRefdes({ state: 'nonsense', onlyDiff: false })).data.rows).toHaveLength(6)
    expect(Object.keys((await byRefdes({ q: 'r4', onlyDiff: false })).rows)).toEqual(['R4'])
    expect(Object.keys((await byRefdes({ q: 'CPN-R2', onlyDiff: false })).rows)).toEqual(['R2'])
    // 不用纯数字当关键字：夹具的标记里可能带数字（料号跟着命中）
    expect(Object.keys((await byRefdes({ q: 'R3', onlyDiff: false })).rows)).toEqual(['R3'])
    expect(unmatched.data.substitutePolicy).toBe('require_approval')
    const paged = await loadConversionDiff(ids.bom, user(), { limit: 2 })
    expect(paged.pagination).toMatchObject({ page: 1, limit: 2, totalDocs: 5, totalPages: 3 })
    expect(paged.rows).toHaveLength(2)
    const third = await loadConversionDiff(ids.bom, user(), { limit: 2, page: 99 })
    expect(third.pagination.page).toBe(3)
    expect(third.rows).toHaveLength(1)
    // 每页最多 200 行
    expect((await loadConversionDiff(ids.bom, user(), { limit: 5000 })).pagination.limit).toBe(200)
  })

  it('没有跑过匹配的 BOM：行都在等待，计数如实', async () => {
    const data = await loadConversionDiff(ids.noRunBom, user(), { onlyDiff: false })
    expect(data.hasRun).toBe(false)
    expect(data.rows.map((row) => row.state)).toEqual(['waiting'])
    expect(data.stats).toMatchObject({ total: 1, waiting: 1, open: 0, pending: 0, unmatched: 0 })
  })

  it('只有查看权限的账号看得到行，但没有操作', async () => {
    const data = await loadConversionDiff(ids.bom, accounts.reader, { onlyDiff: false })
    expect(data.rows).toHaveLength(6)
    expect(data.stats.total).toBe(6)
    expect(data.canReview).toBe(false)
    // 有「BOM：人工确认」权限点的账号才有操作
    expect((await loadConversionDiff(ids.bom, user(), { onlyDiff: false })).canReview).toBe(true)
  })

  it('客户范围之外的账号与未登录都取不到', async () => {
    await expect(loadConversionDiff(ids.bom, accounts.otherReviewer, {})).rejects.toThrow()
    await expect(loadConversionDiff(ids.bom, null, {})).rejects.toThrow()
    await expect(loadConversionDiff('00000000-0000-4000-8000-000000000000', user(), {})).rejects.toThrow()
  })
})
