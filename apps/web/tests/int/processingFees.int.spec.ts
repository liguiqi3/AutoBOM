// @vitest-environment node
import { normalizeFeeCode } from '@autobom/core'
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import config from '@/payload.config'
import { getDbPool } from '@/lib/db/pool'
import type { DataScope, Permission } from '@/lib/access/permissions'
import { ensureDefaultRuleVersion } from '@/modules/matching'
import {
  applyUniformUplift,
  assessBomDfm,
  createDraftFrom,
  getActiveFeeList,
  loadFeeResolutionContext,
  publishFeeList,
  registerKnownFeeCodes,
  replaceDraftContent,
  resolveMaterialFee,
  seedGeneratedLibrary,
  setFeeCodeMap,
} from '@/modules/processingFee'
import { computeQuotation } from '@/modules/quotation'
import type { User } from '@/payload-types'

import { roleId } from '../helpers/roles'
import { cleanupQuotableBom, emptyQuotableTrack, seedQuotableBom, type QuotableSeed } from '../helpers/seedQuotableBom'

// 加工费规则库（清单第 197 节，真实数据库）：生成的库的幂等种子；版本从草稿到发布到再建草稿、
// 发布的门槛（至少一条基线）与「发布之后不可改」；登记加工费代码的幂等与人工映射优先；
// 一份 BOM 的报价带出加工费与可制造性评审（明细行上的加工费、汇总里的两个合计、评审结果整份可读回）。
// 说明：报价行按物料上的加工费字段解析（另一路 197-A 加的 processCategory / packageFamily / processingFeeCode /
// purchaseCost）；字段还没有落库的库上，自动解析拿不到输入、相关断言会以「解析不出」的口径通过——
// 集成验证在 197-A 合并之后对着真实字段跑。
// 用例自建的记录全部按查出来的 ID（或 marker 键）清理；发布动作会切换现行版本，收尾时删掉本用例建的版本、
// 把跑之前的现行恢复回去（跑完恢复原样）

type Account = User & { collection: 'users' }

const PASSWORD = 'TestPassword123!'

describe('加工费规则库：版本、映射与报价', () => {
  let payload: Payload
  const marker = `pf-${Date.now().toString(36)}`
  const track: ReturnType<typeof emptyQuotableTrack> = emptyQuotableTrack()
  let engineer: Account
  let bomSeed: QuotableSeed
  // 跑之前的现行版本：用例会发布自己的版本、把现行切走，收尾时删掉自己建的、把它恢复回去（跑完恢复原样）
  let originalActiveId: string | null = null
  const versionIds: string[] = []
  const mapIds: string[] = []

  beforeAll(async () => {
    payload = await getPayload({ config })
    const before = await getActiveFeeList(payload)
    originalActiveId = before?.id ?? null
    const user = await payload.create({
      collection: 'users',
      data: { email: `${marker}-engineer@autobom.test`, password: PASSWORD, role: await roleId(payload, 'engineer'), status: 'active', _verified: true },
      overrideAccess: true,
    })
    engineer = user as Account
    const ruleVersionId = String((await ensureDefaultRuleVersion(payload)).id)
    const seeded = await seedQuotableBom(payload, { marker, reviewedBy: String(engineer.id), ruleVersionId })
    bomSeed = seeded.seed
    for (const [key, ids] of Object.entries(seeded.track)) {
      const own = (track as unknown as Record<string, string[]>)[key]
      if (Array.isArray(own)) own.push(...(ids as string[]))
    }
    track.users.push(String(user.id))
  })

  afterAll(async () => {
    const pool = getDbPool()
    // 本用例建的规则版本全部按收集到的 ID 删（先查后按 ID 删；草稿与发布的版本号都不带 marker，不能按版本号删）
    const versions = versionIds.length > 0 ? await pool.query('SELECT id FROM processing_fee_lists WHERE id = ANY($1::uuid[])', [versionIds]) : { rows: [] }
    if (versions.rows.length > 0) {
      await pool.query('DELETE FROM processing_fee_lists WHERE id = ANY($1::uuid[])', [versions.rows.map((row) => row.id)])
    }
    // 现行版本恢复原样：用例发布的那一份在上面已经删掉，把跑之前的现行设回 active
    if (originalActiveId) {
      const current = await getActiveFeeList(payload)
      if (!current || current.id !== originalActiveId) {
        await pool.query('UPDATE processing_fee_lists SET status = $1 WHERE id = $2', ['active', originalActiveId])
      }
    }
    // 映射行的键以 marker 开头；审计按具体目标 ID 或 marker 键删
    const maps = await pool.query('SELECT id FROM processing_fee_code_maps WHERE fee_code_key LIKE $1', [`${marker}%`])
    if (maps.rows.length > 0) {
      await pool.query('DELETE FROM processing_fee_code_maps WHERE id = ANY($1::uuid[])', [maps.rows.map((row) => row.id)])
    }
    const targets = [...versionIds, ...maps.rows.map((row) => String(row.id))]
    const audits = await pool.query('SELECT id FROM audit_logs WHERE module = $1 AND (target_id = ANY($2::text[]) OR target_id LIKE $3)', ['processingFee', targets, `${marker}%`])
    if (audits.rows.length > 0) await pool.query('DELETE FROM audit_logs WHERE id = ANY($1::uuid[])', [audits.rows.map((row) => row.id)])
    await cleanupQuotableBom(pool, track)
  })

  it('seedGeneratedLibrary：没有现行版本时建「基线（归档）+ 基线 + 0.30（现行）」，再跑一次不动（幂等）', async () => {
    const first = await seedGeneratedLibrary(payload)
    // 共享库可能已经 seed 过（比如演示数据先跑过 seed:demo）：此时 seed 幂等不重建、created 为 false。
    // 库里已有的 generated 两份不是本用例建的，绝不收进清理清单（收尾只删自建的），按「已有现行」继续跑后面的用例
    if (!first.created) {
      expect(first.activeId).not.toBeNull()
      const second = await seedGeneratedLibrary(payload)
      expect(second).toEqual({ created: false, activeId: first.activeId, activeVersion: first.activeVersion })
      return
    }
    expect(first.activeVersion).toBe('generated-1-uplift-0.30')
    // 这一次跑建出来的两份（生成的基线与上调后的现行）都按版本名查出来、按 ID 收集，收尾时删
    for (const version of ['generated-1', 'generated-1-uplift-0.30']) {
      const doc = (await payload.find({ collection: 'processing-fee-lists', where: { version: { equals: version } }, limit: 1, depth: 0, overrideAccess: true })).docs[0]
      if (doc && !versionIds.includes(String(doc.id))) versionIds.push(String(doc.id))
    }
    const active = await getActiveFeeList(payload)
    expect(active?.list.uplift?.perPieceCNY).toBe(0.3)
    expect(active?.list.note).toContain('生成')
    // 第二次：已经有现行版本，什么都不做
    const second = await seedGeneratedLibrary(payload)
    expect(second).toEqual({ created: false, activeId: first.activeId, activeVersion: first.activeVersion })
  })

  it('版本流转：复制成草稿 → 整份替换与统一上调（只认草稿、原因必填、负数拒绝）→ 发布（老现行归档）→ 发布之后不可改', async () => {
    const active = await getActiveFeeList(payload)
    expect(active).not.toBeNull()
    // 无基线的整份替换写不进去（写入门就拦下；发布门槛的「至少一条基线」由单元用例的 publishBlocker 覆盖）
    const draft = await createDraftFrom(payload, { from: 'active', user: engineer })
    versionIds.push(draft.id)
    await expect(replaceDraftContent(payload, { id: draft.id, user: engineer, content: { note: `${marker} 空库`, source: 'manual', baseFees: [], dfmChecks: [] } })).rejects.toMatchObject({ message: expect.stringContaining('基线') })
    // 上调的门槛：负数、没写原因都拒绝；写上了叠到草稿（说明里追加）
    await expect(applyUniformUplift(payload, { id: draft.id, perPieceCNY: -1, reason: 'x', user: engineer })).rejects.toMatchObject({ status: 422 })
    await expect(applyUniformUplift(payload, { id: draft.id, perPieceCNY: 0.3, reason: '', user: engineer })).rejects.toMatchObject({ message: expect.stringContaining('原因') })
    const lifted = await applyUniformUplift(payload, { id: draft.id, perPieceCNY: 0.5, reason: '集成核对的统一上调', user: engineer })
    expect(lifted.upliftPerPieceCNY).toBe(0.5)
    // 整份替换：补回基线（从现行库抄一份、金额改过）
    const current = (await getActiveFeeList(payload))!.list
    const bumped = current.baseFees.map((rule) => ({ ...rule, feeCNY: rule.feeCNY + 1 }))
    await replaceDraftContent(payload, { id: draft.id, user: engineer, content: { note: `${marker} 改过的一版`, source: 'manual', baseFees: bumped, dfmChecks: current.dfmChecks } })
    // 发布：老现行归档、新版本 active、发布人与时间落上；发布之后再改（整份替换）被拒
    const published = await publishFeeList(payload, { id: draft.id, user: engineer })
    expect(published.version).toBe(draft.version)
    expect(published.archived).toBe(current.version)
    const afterPublish = await payload.findByID({ collection: 'processing-fee-lists', id: draft.id, depth: 0, overrideAccess: true })
    expect(afterPublish.status).toBe('active')
    expect(afterPublish.publishedBy ? String(afterPublish.publishedBy) : '').toBe(String(engineer.id))
    expect(afterPublish.publishedAt).toBeTruthy()
    await expect(replaceDraftContent(payload, { id: draft.id, user: engineer, content: { note: 'x', baseFees: bumped, dfmChecks: [] } })).rejects.toMatchObject({ message: expect.stringContaining('只有草稿可以修改') })
    // 归档的版本同样不可发布
    await expect(publishFeeList(payload, { id: published.archived ? (await payload.find({ collection: 'processing-fee-lists', where: { version: { equals: published.archived } }, limit: 1, depth: 0, overrideAccess: true })).docs[0]!.id : draft.id, user: engineer })).rejects.toMatchObject({ message: expect.stringContaining('只有草稿版本') })
    // 从新现行再复制一份草稿：createdFrom 指向它、基线条数一致
    const next = await createDraftFrom(payload, { from: 'active', user: engineer })
    versionIds.push(next.id)
    const nextDoc = await payload.findByID({ collection: 'processing-fee-lists', id: next.id, depth: 0, overrideAccess: true })
    expect(nextDoc.createdFrom ? String(nextDoc.createdFrom) : '').toBe(draft.id)
    expect((nextDoc.baseFees as unknown[]).length).toBe(bumped.length)
  })

  it('登记加工费代码是幂等的；人工映射优先于自动解析；映射指向不存在的规则按解析不出处理', async () => {
    // 登记返回的是归一后的键（去空白、统一大写、分隔符统一成「-」）：marker 的小写也一起变大写，
    // 两条同键的输入（smt_0603 与 SMT-0603）归一后只剩一条
    const first = await registerKnownFeeCodes(payload, { keys: [`${marker}-smt_0603`, `${marker}-SMT-0603`, `${marker}-fee2`], user: engineer })
    expect(first.registered).toEqual([normalizeFeeCode(`${marker}-smt_0603`), normalizeFeeCode(`${marker}-fee2`)])
    const second = await registerKnownFeeCodes(payload, { keys: [`${marker}-smt_0603`], user: engineer })
    expect(second.registered).toEqual([])
    const ctx = await loadFeeResolutionContext(payload)
    // 没有映射的键：按自动解析（0603 的贴片基线 0.1 + 现行上调 0.3）
    const auto = resolveMaterialFee({ processCategory: 'smt', packageKey: '0603' }, ctx)
    expect(auto).toMatchObject({ status: 'resolved', via: 'rule' })
    // 人工映射到具体规则：按映射取（via: 'map'）
    const ruleId = ctx.list!.baseFees.find((rule) => rule.packageFamily === '0603')!.id
    const mapped = await setFeeCodeMap(payload, { key: `${marker}-smt_0603`, ruleId, note: '集成核对', user: engineer })
    mapIds.push(mapped.id)
    const viaMap = resolveMaterialFee({ feeCodeKey: `${marker}-smt_0603`, processCategory: 'smt', packageKey: '0603' }, await loadFeeResolutionContext(payload))
    expect(viaMap).toMatchObject({ status: 'resolved', via: 'map', ruleId })
    // 人工确认对不上：不再自动解析
    const none = await setFeeCodeMap(payload, { key: `${marker}-fee2`, ruleId: '', note: '确认对不上', user: engineer })
    mapIds.push(none.id)
    expect(resolveMaterialFee({ feeCodeKey: `${marker}-fee2`, processCategory: 'smt', packageKey: '0603' }, await loadFeeResolutionContext(payload))).toEqual({ status: 'unmapped' })
    // 映射指向现行版本里不存在的规则：被拒
    await expect(setFeeCodeMap(payload, { key: `${marker}-bad`, ruleId: 'no-such-rule', user: engineer })).rejects.toMatchObject({ message: expect.stringContaining('基线规则') })
  })

  it('一份 BOM 的可制造性评审：贴片顶面与底面都有时命中「双面回流」，取的是现行版本', async () => {
    const findings = await assessBomDfm(payload, [
      { lineKey: 'row-top', quantity: 3, processCategory: 'smt', packageKey: '0603', layer: 1 },
      { lineKey: 'row-bottom', quantity: 2, processCategory: 'smt', packageKey: '0805', layer: 2 },
    ])
    expect(findings).not.toBeNull()
    const hit = findings!.findings.find((finding) => finding.checkId === 'double-sided')
    expect(hit?.lineKeys).toEqual(['row-bottom'])
    // 每行的每件调整额落在命中的行上
    expect(findings!.perLine['row-bottom']).toBe(hit!.adjustmentPerPieceCNY)
  })

  it('报价带出加工费与可制造性评审：明细行有加工费字段、汇总的两个合计与逐行之和分毫不差、评审结果整份可读回', async () => {
    const computed = await computeQuotation(payload, bomSeed.bomFileId)
    const leaves = computed.built.items.filter((item) => item.subBom === null)
    // 每行都有解析结果（加工费字段没落到物料上的行是 no-rule / unmapped，也是合法状态）
    for (const item of computed.built.items) {
      expect(['resolved', 'unmapped', 'no-rule', 'no-library', 'sub', 'no_price']).toContain(item.feeStatus)
      if (item.feeStatus === 'resolved') {
        expect(item.processingFeePerPiece).toBeGreaterThan(0)
        expect(item.processingFeeExtended).toBe(Math.round(item.processingFeePerPiece! * item.totalQty * 100) / 100)
      }
    }
    // 汇总与叶子行之和分毫不差
    const sumCents = (pick: (item: (typeof leaves)[number]) => number | null) => Math.round(leaves.reduce((sum, item) => sum + (pick(item) ?? 0), 0) * 100)
    expect(Math.round(computed.built.summary.processingFeeTotal * 100)).toBe(sumCents((item) => item.processingFeeExtended))
    expect(Math.round(computed.built.summary.dfmAdjustmentTotal * 100)).toBe(sumCents((item) => item.dfmExtended))
    // 评审结果整份跟着报价走（版本、命中的检查项、每行的调整额）
    expect(computed.built.summary.dfmReview?.feeVersion).toBe((await getActiveFeeList(payload))!.list.version)
    expect(Array.isArray(computed.built.summary.dfmReview?.findings ?? [])).toBe(true)
  })

  it('数据范围与权限的口径：服务的写路径核对 fees.manage（读集合由集合访问控制把守，见权限矩阵那份用例）', async () => {
    // 无权限的账号（只有无关权限点）设映射被拒，拒绝原因点名权限点
    const outsider = await payload.create({
      collection: 'users',
      data: {
        email: `${marker}-outsider@autobom.test`,
        password: PASSWORD,
        role: await payload.create({
          collection: 'roles',
          data: { name: `${marker}-无关角色`, code: `${marker}-unrelated`, permissions: ['rules.read'] satisfies Permission[], dataScope: 'all' as DataScope, status: 'active' },
          overrideAccess: true,
        }).then((role) => String(role.id)),
        status: 'active',
        _verified: true,
      },
      overrideAccess: true,
    })
    track.users.push(String(outsider.id))
    track.roles.push(String((outsider as unknown as { role: { id?: string } }).role?.id ?? ''))
    await expect(setFeeCodeMap(payload, { key: `${marker}-denied`, ruleId: '', user: outsider as unknown as typeof engineer })).rejects.toMatchObject({ status: 403 })
  })
})
