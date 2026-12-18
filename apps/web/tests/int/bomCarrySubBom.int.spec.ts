// @vitest-environment node
import { diffEntryKey } from '@autobom/core'
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import type { User } from '@/payload-types'
import config from '@/payload.config'
import { getDbPool } from '@/lib/db/pool'
import { carryOverVersionReviews, decideCompareRow, hasCarryReferences, openVersionSession, type compareBomVersions } from '@/modules/bom'
import { seedComparePair, type CompareSeed } from '../helpers/seedComparePair'

type Account = User & { collection: 'users' }
type Report = Awaited<ReturnType<typeof compareBomVersions>>

// 清单第 192 节（换版沿用带上子 BOM 的引用），真实数据库、空库自给自足。夹具与换版对比的用例同一份：
// 旧版 R1 未变化、R2 换了料号、R3 在新版被删除，新版另有新增行 L1。
// 结论由复核模块的沿用服务写；被沿用那一行在旧版上引用的子 BOM 一起带到新版的同一行，带之前逐行重新核对
// （同一个客户、不成环、层数有上限、新版这一行上已经设了别的引用时不覆盖）；带不过去的记下原因，不算沿用失败
describe('换版沿用带上子 BOM 的引用（清单第 192 节）', () => {
  let payload: Payload
  const marker = `int-carryref-${Date.now().toString(36)}`
  const roleIds: string[] = []
  const userIds: string[] = []
  const sessionIds: string[] = []
  const cleanups: Array<() => Promise<void>> = []
  const extra = { stored: [] as string[], bomFiles: [] as string[], customers: [] as string[] }
  const reviewerOf = {} as Record<'plain' | 'blocked' | 'none', Account>
  const seedOf = {} as Record<'plain' | 'blocked' | 'none', CompareSeed>
  const subOf = {} as Record<'plain' | 'blocked', { sub1: string; sub2: string; foreign: string }>

  // 一份可以当子 BOM 的 BOM：同一个客户、没有行。foreign 那一份是别的客户的
  const makeSub = async (customerId: string, label: string, storedId: string) => {
    const bom = await payload.create({
      collection: 'bom-files',
      data: { file: storedId, customer: customerId, versionLabel: `${marker}-${label}.xlsx`, hash: `${marker}-${label}`, parseStatus: 'completed', rowCount: 0 },
      overrideAccess: true,
    })
    extra.bomFiles.push(String(bom.id))
    return String(bom.id)
  }

  const latestRunId = async (bomId: string) =>
    String((await payload.find({ collection: 'matching-runs', where: { bomFile: { equals: bomId } }, sort: '-createdAt', limit: 1, depth: 0, overrideAccess: true })).docs[0].id)

  const rowOf = async (bomId: string, refdes: string) =>
    String((await payload.find({ collection: 'bom-rows', where: { and: [{ bomFile: { equals: bomId } }, { refdes: { equals: refdes } }] }, limit: 1, depth: 0, overrideAccess: true })).docs[0].id)

  const subBomOf = async (rowId: string) => {
    const row = (await payload.findByID({ collection: 'bom-rows', id: rowId, depth: 0, overrideAccess: true })) as { subBom?: unknown }
    const value = row.subBom
    if (!value) return ''
    return typeof value === 'object' ? String((value as { id: unknown }).id) : String(value)
  }

  // 经集合的钩子设置引用（保存时的核对照常做）
  const setRef = (rowId: string, subBomId: string) => payload.update({ collection: 'bom-rows', id: rowId, data: { subBom: subBomId }, overrideAccess: true })
  // 绕过钩子直接改引用：引用别的客户的子 BOM 保存时会被拦下，只有这样才能造出来
  // （「子 BOM 已不存在」那一种原因造不出来：引用上有外键约束，它只是在代码里留着防守）
  const linkSql = (rowId: string, subBomId: string) => getDbPool().query('UPDATE bom_rows SET sub_bom_id = $2::uuid WHERE id = $1::uuid', [rowId, subBomId])

  // 给旧版与新版各加一行一模一样的（差异引擎认成未变化），旧版这一行有人工结论（确认候选），新版有同一只料的候选
  const addUnchangedRow = async (seed: CompareSeed, refdes: string, rowNo: number, reviewerId: string) => {
    const make = async (bomId: string, runId: string) => {
      const row = await payload.create({
        collection: 'bom-rows',
        data: { bomFile: bomId, customer: seed.customerId, rowNo, refdes, manufacturerPN: `${marker}-PN-A`, description: '电阻 A', qty: 1, rawData: { refdes }, currentStatus: 'matched' },
        overrideAccess: true,
      })
      const candidate = await payload.create({
        collection: 'matching-candidates',
        data: { bomRow: row.id, matchingRun: runId, customer: seed.customerId, material: seed.materialA, rank: 1, score: 90, matchSource: 'pn', reviewStatus: 'pending', isSelected: false },
        overrideAccess: true,
      })
      return { rowId: String(row.id), candidateId: String(candidate.id) }
    }
    const base = await make(seed.baseBomId, await latestRunId(seed.baseBomId))
    await make(seed.targetBomId, await latestRunId(seed.targetBomId))
    await payload.create({
      collection: 'bom-row-reviews',
      data: { bomRow: base.rowId, matchingRun: await latestRunId(seed.baseBomId), customer: seed.customerId, selectedCandidate: base.candidateId, selectedMaterial: seed.materialA, action: 'confirm_candidate', reviewedBy: reviewerId, reviewedAt: new Date().toISOString() },
      overrideAccess: true,
    })
    await payload.update({ collection: 'bom-rows', id: base.rowId, data: { currentStatus: 'confirmed' }, overrideAccess: true })
    return { base: base.rowId, target: await rowOf(seed.targetBomId, refdes) }
  }

  // 报告里的行按「差异类型:位号」找，回差异的键
  const keyOf = (report: Report, label: string) => {
    const row = report.rows.find((item) => `${item.kind}:${(item.target ?? item.base)?.refdes}` === label)
    return row ? diffEntryKey(row) : ''
  }

  beforeAll(async () => {
    payload = await getPayload({ config })
    const role = await payload.create({
      collection: 'roles',
      data: { name: `换版沿用带引用 ${marker}`, code: `carryref-${Date.now().toString(36)}`, permissions: ['bom.read', 'bom.review'], dataScope: 'customers', isSystem: false, status: 'active' },
      overrideAccess: true,
    })
    roleIds.push(String(role.id))

    for (const key of ['plain', 'blocked', 'none'] as const) {
      // 夹具里旧版的人工结论要挂在一个人工复核的账号上：先建账号，夹具建好客户后再给它客户的范围
      const reviewer = await payload.create({
        collection: 'users',
        data: { email: `${marker}-${key}@autobom.test`, username: `${marker}-${key}`, password: 'CarryRef@123456', role: role.id, status: 'active', _verified: true },
        overrideAccess: true,
      })
      userIds.push(String(reviewer.id))
      const seeded = await seedComparePair(`${marker}-${key}`, String(reviewer.id))
      seedOf[key] = seeded.seed
      cleanups.push(seeded.cleanup)
      await payload.update({ collection: 'users', id: reviewer.id, data: { accessibleCustomers: [seeded.seed.customerId] }, overrideAccess: true })
      reviewerOf[key] = { ...(await payload.findByID({ collection: 'users', id: reviewer.id, depth: 0, overrideAccess: true })), collection: 'users' } as Account
    }

    for (const key of ['plain', 'blocked'] as const) {
      const seed = seedOf[key]
      const stored = await payload.create({
        collection: 'stored-files',
        data: { filename: `${marker}-${key}-sub.xlsx`, originalFilename: `${marker}-${key}-sub.xlsx`, size: 128, sha256: `${marker}-${key}-sub`, storageKey: `int/${marker}-${key}-sub.xlsx`, bucket: 'autobom', sourceType: 'bom' },
        overrideAccess: true,
      })
      extra.stored.push(String(stored.id))
      const other = await payload.create({ collection: 'customers', data: { name: `${marker}-${key}-other`, code: `${marker}-${key}-o`, status: 'active' }, overrideAccess: true })
      extra.customers.push(String(other.id))
      subOf[key] = {
        sub1: await makeSub(seed.customerId, `${key}-sub1`, stored.id),
        sub2: await makeSub(seed.customerId, `${key}-sub2`, stored.id),
        foreign: await makeSub(String(other.id), `${key}-foreign`, stored.id),
      }
    }
  })

  afterAll(async () => {
    const pool = getDbPool()
    if (sessionIds.length > 0) {
      await pool.query('DELETE FROM compare_decisions WHERE session_id = ANY($1::uuid[])', [sessionIds])
      await pool.query('DELETE FROM compare_sessions WHERE id = ANY($1::uuid[])', [sessionIds])
      await pool.query('DELETE FROM audit_logs WHERE target_id = ANY($1::text[])', [sessionIds])
    }
    // 只按记下来的 ID 删。子 BOM 要先删（它们挂在夹具的客户下，夹具的收尾删客户时会撞上 BOM 的客户不能为空）：
    // 子 BOM 的行、子 BOM 自己、它们的审计
    if (extra.bomFiles.length > 0) {
      await pool.query('DELETE FROM bom_rows WHERE bom_file_id = ANY($1::uuid[])', [extra.bomFiles])
      await pool.query('DELETE FROM audit_logs WHERE target_id = ANY($1::text[])', [extra.bomFiles])
      await pool.query('DELETE FROM bom_files WHERE id = ANY($1::uuid[])', [extra.bomFiles])
    }
    for (const cleanup of cleanups) await cleanup()
    if (extra.stored.length > 0) await pool.query('DELETE FROM stored_files WHERE id = ANY($1::uuid[])', [extra.stored])
    if (extra.customers.length > 0) {
      await pool.query('DELETE FROM audit_logs WHERE target_id = ANY($1::text[])', [extra.customers])
      await pool.query('DELETE FROM customers WHERE id = ANY($1::uuid[])', [extra.customers])
    }
    if (userIds.length > 0) {
      await pool.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[])', [userIds])
      await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [userIds])
    }
    for (const id of roleIds) await pool.query('DELETE FROM roles WHERE id = $1', [id])
  })

  it('整批沿用：未变化行引用的子 BOM 一起带到新版，审计记的是换版沿用', async () => {
    const seed = seedOf.plain
    const baseR1 = await rowOf(seed.baseBomId, 'R1')
    const targetR1 = await rowOf(seed.targetBomId, 'R1')
    await setRef(baseR1, subOf.plain.sub2)

    const result = await carryOverVersionReviews(payload, { baseBomId: seed.baseBomId, targetBomId: seed.targetBomId, user: reviewerOf.plain })

    // 结论：只沿用未变化的 R1（R2 变更、R3 在新版没有，默认都不沿用）
    expect(result.carriedCount).toBe(1)
    expect(result.carriedRowIds).toEqual([targetR1])
    expect(result.carriedPairs).toEqual([{ baseRowId: baseR1, targetRowId: targetR1 }])
    // 引用：R1 在旧版上引用的子 BOM 到了新版的 R1 上
    expect(result.subBomReferences).toEqual({ carried: [{ rowId: targetR1, rowNo: 1, sheet: '', subBomId: subOf.plain.sub2 }], notCarried: [], failed: false })
    expect(hasCarryReferences(result.subBomReferences)).toBe(true)
    expect(await subBomOf(targetR1)).toBe(subOf.plain.sub2)
    expect(await subBomOf(baseR1)).toBe(subOf.plain.sub2)

    const audits = await payload.find({
      collection: 'audit-logs',
      where: { and: [{ targetId: { equals: seed.targetBomId } }, { action: { equals: 'bom_sub_bom_carry_over' } }] },
      limit: 5,
      depth: 0,
      overrideAccess: true,
    })
    expect(audits.totalDocs).toBe(1)
    expect(audits.docs[0]).toMatchObject({
      beforeData: { baseBomId: seed.baseBomId },
      afterData: { source: 'compare', carriedCount: 1, notCarriedCount: 0, carried: [{ rowId: targetR1, rowNo: 1, subBomId: subOf.plain.sub2 }], notCarried: [] },
    })
  })

  it('逐行的「保留原始」：变更行引用的子 BOM 也带过来，带得怎么样跟着取舍回来', async () => {
    const seed = seedOf.plain
    const user = reviewerOf.plain
    await setRef(await rowOf(seed.baseBomId, 'R2'), subOf.plain.sub1)

    const { session, report } = await openVersionSession(payload, { baseBomId: seed.baseBomId, targetBomId: seed.targetBomId, user, create: true })
    if (!session) throw new Error('记录没有建成')
    sessionIds.push(String(session.id))
    const rowKey = keyOf(report, 'changed:R2')
    expect(rowKey).not.toBe('')

    const view = await decideCompareRow(payload, { sessionId: String(session.id), rowKey, choice: 'keep', user })

    const targetR2 = await rowOf(seed.targetBomId, 'R2')
    expect(view.subBomReferences).toEqual({ carried: [{ rowId: targetR2, rowNo: 2, sheet: '', subBomId: subOf.plain.sub1 }], notCarried: [], failed: false })
    expect(await subBomOf(targetR2)).toBe(subOf.plain.sub1)
    // 这一处取舍记在记录里（保留原始、带着结论的批次号）
    expect(view.decisions[rowKey]).toMatchObject({ choice: 'keep' })
    expect(String(view.decisions[rowKey]?.reviewBatchId ?? '')).not.toBe('')
  })

  it('带不过去的逐行列出原因：结论照常沿用，新版这一行上原有的引用不动', async () => {
    const seed = seedOf.blocked
    const user = reviewerOf.blocked
    const { sub1, sub2, foreign } = subOf.blocked
    const reviewerId = String(user.id)

    // R1：引用的是别的客户的子 BOM（保存时拦得下，只有绕过钩子才造得出来）
    await linkSql(await rowOf(seed.baseBomId, 'R1'), foreign)
    // 子 BOM sub1 里有一行引用着新版（先建它：之后新版里就没有一行能引用 sub1 了，保存时的核对会拦）
    await payload.create({
      collection: 'bom-rows',
      data: { bomFile: sub1, customer: seed.customerId, rowNo: 1, refdes: 'X1', description: '子 BOM 里的一行', qty: 1, rawData: { rowNo: 1 }, currentStatus: 'confirmed', subBom: seed.targetBomId },
      overrideAccess: true,
    })
    // U1：新版这一行上已经设了别的引用（sub2）
    const u1 = await addUnchangedRow(seed, 'U1', 10, reviewerId)
    await setRef(u1.base, sub1)
    await setRef(u1.target, sub2)
    // U2：带过去会成环——sub1 里有一行引用着新版
    const u2 = await addUnchangedRow(seed, 'U2', 11, reviewerId)
    await setRef(u2.base, sub1)

    const result = await carryOverVersionReviews(payload, { baseBomId: seed.baseBomId, targetBomId: seed.targetBomId, user })

    // 结论：三行都沿用了（R2 变更、R3 在新版没有，不沿用）
    expect(result.carriedCount).toBe(3)
    expect(result.carriedRowIds).toHaveLength(3)
    // 引用：一行都没带过去，逐行列着原因；按旧版的行号排
    const refs = result.subBomReferences
    expect(refs.failed).toBe(false)
    expect(refs.carried).toEqual([])
    expect(refs.notCarried.map((item) => [item.rowNo, item.reason])).toEqual([
      [1, 'customer'],
      [10, 'alreadySet'],
      [11, 'cycle'],
    ])
    expect(refs.notCarried.map((item) => item.subBomId)).toEqual([foreign, sub1, sub1])
    expect(hasCarryReferences(refs)).toBe(true)
    // 新版上：R1、U2 没有被写上引用；U1 原有的引用还在
    expect(await subBomOf(await rowOf(seed.targetBomId, 'R1'))).toBe('')
    expect(await subBomOf(u1.target)).toBe(sub2)
    expect(await subBomOf(u2.target)).toBe('')
    // 旧版上的引用原样留着
    expect(await subBomOf(u1.base)).toBe(sub1)
    // 一行都没写：不记带引用的那一笔审计
    const audits = await payload.count({
      collection: 'audit-logs',
      where: { and: [{ targetId: { equals: seed.targetBomId } }, { action: { equals: 'bom_sub_bom_carry_over' } }] },
      overrideAccess: true,
    })
    expect(audits.totalDocs).toBe(0)
  })

  it('旧版这些行都没有引用时：结果里是空的，不算值得提的事，也不记审计', async () => {
    const seed = seedOf.none
    const result = await carryOverVersionReviews(payload, { baseBomId: seed.baseBomId, targetBomId: seed.targetBomId, user: reviewerOf.none })

    expect(result.carriedCount).toBe(1)
    expect(result.subBomReferences).toEqual({ carried: [], notCarried: [], failed: false })
    expect(hasCarryReferences(result.subBomReferences)).toBe(false)
    const audits = await payload.count({
      collection: 'audit-logs',
      where: { and: [{ targetId: { equals: seed.targetBomId } }, { action: { equals: 'bom_sub_bom_carry_over' } }] },
      overrideAccess: true,
    })
    expect(audits.totalDocs).toBe(0)
  })
})
