// @vitest-environment node
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import type { User } from '@/payload-types'
import config from '@/payload.config'
import { getDbPool } from '@/lib/db/pool'
import { compareBomVersions, listComparableBoms } from '@/modules/bom'
import { carryOverReviews, carryOverReviewsForImport } from '@/modules/review'
import { publishRuleVersionQuietly } from '../helpers/ruleVersions'

type Account = User & { collection: 'users' }

// 蓝图阶段 5 第二轮（N5-02 换版对比与结论沿用），真实数据库、空库自给自足：
// 同一客户的旧版与新版 BOM，识别五类差异；旧版的人工结论沿用到新版未变化行；
// 权限点与客户范围守住；新版候选里没有旧版确认的物料时降级为手工绑定；reopen 与已决行不沿用；正在匹配时拒绝
describe('BOM 换版对比与结论沿用（N5-02）', () => {
  let payload: Payload
  const marker = `int-diff-${Date.now().toString(36)}`
  const ids = {
    customer: '',
    otherCustomer: '',
    reviewerRole: '',
    stored: '',
    baseBom: '',
    targetBom: '',
    foreignBom: '',
    baseRun: '',
    targetRun: '',
    materialA: '',
    materialB: '',
    materialC: '',
    ruleVersion: '',
  }
  const baseRows: Record<string, string> = {}
  const targetRows: Record<string, string> = {}
  const userIds: string[] = []
  const runIds: string[] = []
  const bomIds: string[] = []
  const accounts = {} as Record<'reviewer' | 'otherCustomerReviewer' | 'wideReviewer', Account>

  const status = async (work: () => Promise<unknown>) => {
    try {
      await work()
      return 'ok'
    } catch (error) {
      return (error as { status?: number }).status ?? String(error)
    }
  }

  beforeAll(async () => {
    payload = await getPayload({ config })
    ids.customer = String((await payload.create({ collection: 'customers', data: { name: `${marker}-A`, code: `${marker}-A`, status: 'active' }, overrideAccess: true })).id)
    ids.otherCustomer = String((await payload.create({ collection: 'customers', data: { name: `${marker}-B`, code: `${marker}-B`, status: 'active' }, overrideAccess: true })).id)
    ids.reviewerRole = String(
      (
        await payload.create({
          collection: 'roles',
          data: {
            name: `换版复核 ${marker}`,
            code: `diff-rv-${marker}`,
            permissions: ['bom.read', 'bom.review'],
            dataScope: 'customers',
            isSystem: false,
            status: 'active',
          },
          overrideAccess: true,
        })
      ).id,
    )
    const makeAccount = async (key: 'reviewer' | 'otherCustomerReviewer', customers: string[]) => {
      const created = await payload.create({
        collection: 'users',
        data: {
          email: `${marker}-${key}@autobom.test`,
          username: `${marker}-${key}`,
          password: 'TestPassword123!',
          role: ids.reviewerRole,
          status: 'active',
          _verified: true,
          accessibleCustomers: customers,
        },
        overrideAccess: true,
      })
      userIds.push(String(created.id))
      accounts[key] = { ...(await payload.findByID({ collection: 'users', id: created.id, depth: 0, overrideAccess: true })), collection: 'users' } as Account
    }
    await makeAccount('reviewer', [ids.customer])
    await makeAccount('otherCustomerReviewer', [ids.otherCustomer])
    ids.stored = String(
      (
        await payload.create({
          collection: 'stored-files',
          data: {
            storageKey: `bom/${marker}.xlsx`,
            filename: `${marker}.xlsx`,
            originalFilename: `${marker}.xlsx`,
            mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            size: 128,
            sha256: `${marker}-sha`.padEnd(64, '0'),
            bucket: 'autobom',
            sourceType: 'bom',
          },
          overrideAccess: true,
        })
      ).id,
    )
    const material = async (suffix: string) =>
      String(
        (
          await payload.create({
            collection: 'materials',
            data: {
              materialCode: `${marker}-${suffix}`,
              normalizedName: `贴片电阻 10kΩ 0603 ${marker} ${suffix}`,
              manufacturer: 'YAGEO',
              manufacturerPN: `${marker}-PN-${suffix}`,
              category: '电阻',
              defaultPackage: '0603',
              lifecycleStatus: 'active',
              isActive: true,
            },
            overrideAccess: true,
          })
        ).id,
      )
    ids.materialA = await material('A')
    ids.materialB = await material('B')
    ids.materialC = await material('C')
    ids.ruleVersion = String((await payload.create({ collection: 'rule-versions', data: { versionCode: `${marker}-v1`, status: 'draft', hash: `${marker}-rv` }, overrideAccess: true })).id)
    // 发布门禁要求三类规则齐全：分类规则、封装规则、正则各一条
    await payload.create({
      collection: 'classification-rules',
      data: { ruleVersion: ids.ruleVersion, name: `电阻 ${marker}`, priority: 10, conditions: { keyword: '电阻' }, outputs: { category: '电阻' }, enabled: true },
      overrideAccess: true,
    })
    await payload.create({ collection: 'package-rules', data: { ruleVersion: ids.ruleVersion, normalizedPackage: '0603', aliases: [{ value: 'R0603' }], priority: 100, enabled: true }, overrideAccess: true })
    await payload.create({
      collection: 'regex-patterns',
      data: { ruleVersion: ids.ruleVersion, name: `阻值 ${marker}`, targetField: '阻值标准化', pattern: '\\d+[kK]\\d?', flags: 'i', extractType: 'regex', priority: 100, enabled: true },
      overrideAccess: true,
    })
    // 发布但不让它成为运行采用的版本：别的用例文件里没指定版本的匹配会采样「最新的已发布版本」
    await publishRuleVersionQuietly(payload, ids.ruleVersion)
  })

  afterAll(async () => {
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
    for (const matId of [ids.materialA, ids.materialB, ids.materialC].filter(Boolean)) await pool.query('DELETE FROM materials WHERE id = $1', [matId])
    if (ids.ruleVersion) {
      await pool.query('DELETE FROM classification_rules WHERE rule_version_id = $1', [ids.ruleVersion])
      await pool.query('DELETE FROM package_rules WHERE rule_version_id = $1', [ids.ruleVersion])
      await pool.query('DELETE FROM regex_patterns WHERE rule_version_id = $1', [ids.ruleVersion])
      await pool.query('DELETE FROM rule_versions WHERE id = $1', [ids.ruleVersion])
    }
    if (ids.stored) await pool.query('DELETE FROM stored_files WHERE id = $1', [ids.stored])
    if (userIds.length > 0) {
      await pool.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[])', [userIds])
      await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [userIds])
    }
    if (ids.reviewerRole) await pool.query('DELETE FROM roles WHERE id = $1', [ids.reviewerRole])
    for (const id of [ids.customer, ids.otherCustomer].filter(Boolean)) await pool.query('DELETE FROM customers WHERE id = $1', [id])
  })

  // 建一份 BOM + 一次已完成匹配运行 + 每行一个候选（A），返回行 ID
  const makeBom = async (
    key: 'base' | 'target',
    label: string,
    lines: Array<{ refdes: string; mpn: string; desc: string; qty: number; candidateMaterial?: string | null }>,
    customer = ids.customer,
  ) => {
    const bom = await payload.create({
      collection: 'bom-files',
      data: { file: ids.stored, customer, versionLabel: label, hash: `${marker}-${key}-${Math.random().toString(36).slice(2, 8)}`, parseStatus: 'completed', rowCount: lines.length },
      overrideAccess: true,
    })
    bomIds.push(String(bom.id))
    const run = await payload.create({
      collection: 'matching-runs',
      data: { bomFile: bom.id, customer, ruleVersion: ids.ruleVersion, status: 'completed', stats: { rowCount: lines.length } },
      overrideAccess: true,
    })
    runIds.push(String(run.id))
    const rowIdMap: Record<string, string> = {}
    for (const [index, line] of lines.entries()) {
      const row = await payload.create({
        collection: 'bom-rows',
        data: {
          bomFile: bom.id,
          customer,
          rowNo: index + 1,
          refdes: line.refdes,
          manufacturerPN: line.mpn,
          description: line.desc,
          qty: line.qty,
          packageRaw: 'R0603',
          rawData: { refdes: line.refdes },
          currentStatus: 'matched',
        },
        overrideAccess: true,
      })
      rowIdMap[line.refdes] = String(row.id)
      const material = line.candidateMaterial === undefined ? ids.materialA : line.candidateMaterial
      if (material) {
        await payload.create({
          collection: 'matching-candidates',
          data: { bomRow: row.id, matchingRun: run.id, customer, material, rank: 1, score: 90, matchSource: 'pn', reviewStatus: 'pending', isSelected: false },
          overrideAccess: true,
        })
      }
    }
    return { bomId: String(bom.id), runId: String(run.id), rowIdMap }
  }

  const decide = async (
    runId: string,
    rowId: string,
    action: 'confirm_candidate' | 'manual_bind' | 'reject_all' | 'ignore_row' | 'reopen',
    extra: Record<string, unknown> = {},
    customer = ids.customer,
  ) => {
    const cand = await payload.find({ collection: 'matching-candidates', where: { bomRow: { equals: rowId } }, limit: 1, depth: 0, overrideAccess: true })
    const candidateId = cand.docs[0]?.id ? String(cand.docs[0].id) : undefined
    const selectedCandidateId = extra.selectedCandidateId === null ? undefined : candidateId
    const selectedMaterial = extra.selectedMaterial as string | undefined
    await payload.create({
      collection: 'bom-row-reviews',
      data: {
        bomRow: rowId,
        matchingRun: runId,
        customer,
        selectedCandidate: action === 'confirm_candidate' ? selectedCandidateId : undefined,
        selectedMaterial: action === 'confirm_candidate' || action === 'manual_bind' ? (selectedMaterial ?? ids.materialA) : undefined,
        action,
        reviewedBy: accounts.reviewer.id,
        reviewedAt: new Date().toISOString(),
      },
      overrideAccess: true,
    })
  }

  it('对比：五类差异与可沿用行；新版已决行不可沿用；范围外 404；跨客户 422；同一份 422', async () => {
    const base = await makeBom('base', `${marker}-old.xlsx`, [
      { refdes: 'R1', mpn: 'PN-A', desc: '电阻 10k', qty: 1 },
      // R2：两版一致，但新版这一行已经有人工结论（忽略行）→ 不可沿用
      { refdes: 'R2', mpn: 'PN-A', desc: '电阻 10k', qty: 1 },
      { refdes: 'C1,C2', mpn: 'PN-B', desc: '电容 100n', qty: 2 },
      { refdes: 'U1', mpn: 'PN-U', desc: 'MCU', qty: 1 },
      { refdes: 'D9', mpn: 'PN-D', desc: '二极管', qty: 1 },
    ])
    ids.baseBom = base.bomId
    ids.baseRun = base.runId
    Object.assign(baseRows, base.rowIdMap)

    const target = await makeBom('target', `${marker}-new.xlsx`, [
      { refdes: 'R1', mpn: 'PN-A', desc: '电阻 10k', qty: 1 },
      { refdes: 'R2', mpn: 'PN-A', desc: '电阻 10k', qty: 1 },
      { refdes: 'C1,C5', mpn: 'PN-B', desc: '电容 100n', qty: 2 },
      { refdes: 'U1', mpn: 'PN-U2', desc: 'MCU 128K', qty: 1 },
      { refdes: 'L1', mpn: 'PN-L', desc: '电感', qty: 1 },
    ])
    ids.targetBom = target.bomId
    ids.targetRun = target.runId
    Object.assign(targetRows, target.rowIdMap)

    // 旧版上的人工结论：R1 / R2 确认候选 A、C 行（位号移动）驳回、U1（变更）手工绑定 B、D9（已删除）忽略
    await decide(base.runId, base.rowIdMap.R1, 'confirm_candidate')
    await decide(base.runId, base.rowIdMap.R2, 'confirm_candidate')
    await decide(base.runId, base.rowIdMap['C1,C2'], 'reject_all')
    await decide(base.runId, base.rowIdMap.U1, 'manual_bind', { selectedMaterial: ids.materialB })
    await decide(base.runId, base.rowIdMap.D9, 'ignore_row')
    // 新版 R2 已经有人工结论：忽略行
    await decide(target.runId, target.rowIdMap.R2, 'ignore_row')
    await payload.update({ collection: 'bom-rows', id: target.rowIdMap.R2, data: { currentStatus: 'ignored' }, overrideAccess: true })

    // 另一个客户的 BOM，以及能同时触达两个客户的账号：跨客户与范围外各走一条路径
    const foreign = await makeBom('base', `${marker}-foreign.xlsx`, [{ refdes: 'X1', mpn: 'PN-A', desc: '电阻 10k', qty: 1 }], ids.otherCustomer)
    ids.foreignBom = foreign.bomId
    const wideCreated = await payload.create({
      collection: 'users',
      data: {
        email: `${marker}-wide@autobom.test`,
        username: `${marker}-wide`,
        password: 'TestPassword123!',
        role: ids.reviewerRole,
        status: 'active',
        _verified: true,
        accessibleCustomers: [ids.customer, ids.otherCustomer],
      },
      overrideAccess: true,
    })
    userIds.push(String(wideCreated.id))
    accounts.wideReviewer = { ...(await payload.findByID({ collection: 'users', id: wideCreated.id, depth: 0, overrideAccess: true })), collection: 'users' } as Account

    expect(await status(() => compareBomVersions(payload, { baseBomId: base.bomId, targetBomId: target.bomId, user: null }))).toBe(401)
    // 基准在范围外、目标在范围内 → 404；基准在范围内、目标在范围外 → 404
    expect(await status(() => compareBomVersions(payload, { baseBomId: foreign.bomId, targetBomId: target.bomId, user: accounts.reviewer }))).toBe(404)
    expect(await status(() => compareBomVersions(payload, { baseBomId: base.bomId, targetBomId: foreign.bomId, user: accounts.reviewer }))).toBe(404)
    // 两份都触达得到，但分属两个客户 → 422
    expect(await status(() => compareBomVersions(payload, { baseBomId: base.bomId, targetBomId: foreign.bomId, user: accounts.wideReviewer }))).toBe(422)
    expect(await status(() => compareBomVersions(payload, { baseBomId: base.bomId, targetBomId: base.bomId, user: accounts.reviewer }))).toBe(422)

    const report = await compareBomVersions(payload, { baseBomId: base.bomId, targetBomId: target.bomId, user: accounts.reviewer })
    expect(report.summary).toMatchObject({ baseRowCount: 5, targetRowCount: 5, unchanged: 2, refdesMoved: 1, changed: 1, added: 1, removed: 1 })
    // 可沿用：R1（未变化）+ C 行（位号移动）；R2 虽然未变化但新版已有结论，不计入
    expect(report.summary.carryEligibleUnchanged).toBe(1)
    expect(report.summary.carryEligibleMoved).toBe(1)

    const unchangedRows = report.rows.filter((row) => row.kind === 'unchanged')
    expect(unchangedRows).toHaveLength(2)
    const r1Row = unchangedRows.find((row) => row.target?.refdes === 'R1')
    const r2Row = unchangedRows.find((row) => row.target?.refdes === 'R2')
    expect(r1Row?.base?.review?.action).toBe('confirm_candidate')
    expect(r1Row?.canCarryOver).toBe(true)
    expect(r2Row?.target?.currentStatus).toBe('ignored')
    expect(r2Row?.canCarryOver).toBe(false)

    const byKind = new Map(report.rows.filter((row) => row.kind !== 'unchanged').map((row) => [row.kind, row]))
    expect(byKind.get('refdes_moved')?.canCarryOverIfMoved).toBe(true)
    expect(byKind.get('refdes_moved')?.addedRefdes).toEqual(['C5'])
    expect(byKind.get('refdes_moved')?.removedRefdes).toEqual(['C2'])
    // 变更行即使旧版有结论也不可沿用（料号变了）
    expect(byKind.get('changed')?.canCarryOver).toBe(false)
    expect(byKind.get('changed')?.changes.map((change) => change.field)).toEqual(['manufacturerPN', 'description'])
    expect(byKind.get('added')?.target?.rowNo).toBe(5)
    expect(byKind.get('removed')?.base?.review?.action).toBe('ignore_row')

    // 可对比列表：以新版为锚时只列同客户 BOM，不含另一客户的
    const options = await listComparableBoms(payload, accounts.reviewer, { anchorBomId: target.bomId })
    expect(options.map((item) => item.id)).toEqual(expect.arrayContaining([base.bomId, target.bomId]))
    expect(options.every((item) => item.customerId === ids.customer)).toBe(true)
    expect(options.some((item) => item.id === foreign.bomId)).toBe(false)
  })

  it('沿用：未变化行写入结论并同步状态；位号移动行默认不沿用、勾选后沿用；已决行不覆盖', async () => {
    // 先只沿用未变化行（R1）
    const first = await carryOverReviews(payload, { baseBomId: ids.baseBom, targetBomId: ids.targetBom, user: accounts.reviewer })
    expect(first.carriedCount).toBe(1)
    expect(first.carriedRowIds).toEqual([targetRows.R1])
    const r1 = await payload.findByID({ collection: 'bom-rows', id: targetRows.R1, depth: 0, overrideAccess: true })
    expect(r1.currentStatus).toBe('confirmed')
    const r1Reviews = await payload.find({ collection: 'bom-row-reviews', where: { bomRow: { equals: targetRows.R1 } }, sort: '-reviewedAt', depth: 0, overrideAccess: true })
    expect(r1Reviews.totalDocs).toBe(1)
    expect(r1Reviews.docs[0].action).toBe('confirm_candidate')
    expect(String(r1Reviews.docs[0].comment)).toContain(`沿用自 ${marker}-old.xlsx`)
    // 新版 R1 的候选被标记为已确认
    const r1Cand = await payload.find({ collection: 'matching-candidates', where: { bomRow: { equals: targetRows.R1 } }, limit: 1, depth: 0, overrideAccess: true })
    expect(r1Cand.docs[0].isSelected).toBe(true)

    // 再沿用一次：R1 已有人工结论 → 跳过，不覆盖
    const again = await carryOverReviews(payload, { baseBomId: ids.baseBom, targetBomId: ids.targetBom, user: accounts.reviewer })
    expect(again.carriedCount).toBe(0)
    expect(again.skippedCount).toBeGreaterThanOrEqual(1)
    const r1ReviewsAfter = await payload.find({ collection: 'bom-row-reviews', where: { bomRow: { equals: targetRows.R1 } }, depth: 0, overrideAccess: true })
    expect(r1ReviewsAfter.totalDocs).toBe(1)

    // 勾选包含位号移动：C1,C5 沿用旧版 C 行的「全部驳回」
    const withMoved = await carryOverReviews(payload, { baseBomId: ids.baseBom, targetBomId: ids.targetBom, user: accounts.reviewer, includeRefdesMoved: true })
    expect(withMoved.carriedCount).toBe(1)
    expect(withMoved.carriedRowIds).toEqual([targetRows['C1,C5']])
    const cRow = await payload.findByID({ collection: 'bom-rows', id: targetRows['C1,C5'], depth: 0, overrideAccess: true })
    expect(cRow.currentStatus).toBe('rejected')
    const cReviews = await payload.find({ collection: 'bom-row-reviews', where: { bomRow: { equals: targetRows['C1,C5'] } }, depth: 0, overrideAccess: true })
    expect(String(cReviews.docs[0].comment)).toContain('位号移动')

    // 审计里记了 review_carry_over
    const audits = await payload.find({ collection: 'audit-logs', where: { and: [{ action: { equals: 'review_carry_over' } }, { targetId: { equals: ids.targetBom } }] }, depth: 0, overrideAccess: true })
    expect(audits.totalDocs).toBeGreaterThanOrEqual(2)
  })

  it('守卫：匿名 401；无权限点 403；范围外 403；跨客户 422；正在匹配中 422；reopen 不沿用', async () => {
    expect(await status(() => carryOverReviews(payload, { baseBomId: ids.baseBom, targetBomId: ids.targetBom, user: null }))).toBe(401)
    const readOnly = { ...(accounts.reviewer as unknown as Record<string, unknown>), permissions: ['bom.read'] } as unknown as Account
    expect(await status(() => carryOverReviews(payload, { baseBomId: ids.baseBom, targetBomId: ids.targetBom, user: readOnly }))).toBe(403)
    expect(await status(() => carryOverReviews(payload, { baseBomId: ids.baseBom, targetBomId: ids.targetBom, user: accounts.otherCustomerReviewer }))).toBe(403)
    expect(await status(() => carryOverReviews(payload, { baseBomId: ids.baseBom, targetBomId: ids.baseBom, user: accounts.reviewer }))).toBe(422)

    // 正在匹配中的目标 BOM 拒绝沿用
    await payload.update({ collection: 'bom-files', id: ids.targetBom, data: { parseStatus: 'matching' }, overrideAccess: true })
    expect(await status(() => carryOverReviews(payload, { baseBomId: ids.baseBom, targetBomId: ids.targetBom, user: accounts.reviewer }))).toBe(422)
    await payload.update({ collection: 'bom-files', id: ids.targetBom, data: { parseStatus: 'completed' }, overrideAccess: true })

    // reopen 是「重新打开」，不是结论：不沿用
    const reopened = await makeBom('base', `${marker}-reopen-old.xlsx`, [{ refdes: 'R7', mpn: 'PN-A', desc: '电阻 10k', qty: 1 }])
    const reopenTarget = await makeBom('target', `${marker}-reopen-new.xlsx`, [{ refdes: 'R7', mpn: 'PN-A', desc: '电阻 10k', qty: 1 }])
    await decide(reopened.runId, reopened.rowIdMap.R7, 'reopen')
    const result = await carryOverReviews(payload, { baseBomId: reopened.bomId, targetBomId: reopenTarget.bomId, user: accounts.reviewer })
    expect(result.carriedCount).toBe(0)
    expect(result.skippedCount).toBe(1)
  })

  it('新版候选里没有旧版确认的物料时降级为手工绑定，结论不丢', async () => {
    // 旧版 R8 的候选是 A 并被确认；新版 R8 的候选只有 C
    const oldBom = await makeBom('base', `${marker}-fallback-old.xlsx`, [
      { refdes: 'R8', mpn: 'PN-A', desc: '电阻 10k', qty: 1, candidateMaterial: ids.materialA },
    ])
    const newBom = await makeBom('target', `${marker}-fallback-new.xlsx`, [
      { refdes: 'R8', mpn: 'PN-A', desc: '电阻 10k', qty: 1, candidateMaterial: ids.materialC },
    ])
    await decide(oldBom.runId, oldBom.rowIdMap.R8, 'confirm_candidate')
    const result = await carryOverReviewsForImport(payload, { baseBomId: oldBom.bomId, targetBomId: newBom.bomId, actorId: accounts.reviewer.id })
    expect(result.carriedCount).toBe(1)
    const reviews = await payload.find({ collection: 'bom-row-reviews', where: { bomRow: { equals: newBom.rowIdMap.R8 } }, depth: 0, overrideAccess: true })
    expect(reviews.docs[0].action).toBe('manual_bind')
    expect(String((reviews.docs[0].selectedMaterial as { id?: string }).id ?? reviews.docs[0].selectedMaterial)).toBe(ids.materialA)
    const row = await payload.findByID({ collection: 'bom-rows', id: newBom.rowIdMap.R8, depth: 0, overrideAccess: true })
    expect(row.currentStatus).toBe('confirmed')
  })
})
