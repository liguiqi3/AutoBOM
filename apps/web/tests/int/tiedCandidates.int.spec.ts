// @vitest-environment node
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { lockTeardown } from '../helpers/teardownLock'
import { roleId } from '../helpers/roles'
import { publishRuleVersionQuietly } from '../helpers/ruleVersions'
import type { User } from '@/payload-types'
import config from '@/payload.config'
import { getDbPool } from '@/lib/db/pool'
import { loadMatchingRunDetail, runMatchingForBomFile } from '@/modules/matching'
import { decideRow, decideRows, loadReviewWorkbench } from '@/modules/review'

type Account = User & { collection: 'users' }

// 并列候选（路线图第一组「并列候选时降置信」）：真实数据库上跑一遍匹配，核对四件事，都有对照——
// 1. 同分的候选规格不同时，这一组候选的置信降一级、依据里写明并列、得分明细里记下同分的其它候选；
//    同规格的（不同厂家的同规格料）与单候选的行不变
// 2. 匹配运行给并列的行做标记：行上记「首选并列」，运行摘要计数
// 3. 复核台能按「并列」筛出这些行
// 4. 「确认首选」（一键与勾选后批量同一个服务）跳过并列的行并如实回报；逐行确认一只候选是人的选择，照常可以
// 另有一份一行的 BOM（第二份）：行上写了两只料号、各自都精确命中，客户在表里列的可以互换的两只料不算并列
describe('并列候选：降置信、做标记、批量确认时跳过', () => {
  let payload: Payload
  const marker = `int-tied-${Date.now().toString(36)}`
  const ids = { customer: '', stored: '', stored2: '', ruleVersion: '', bom: '', bom2: '', rowTied: '', rowSameSpec: '', rowSingle: '', rowAlias: '', rowMultiPN: '' }
  const materialIds: string[] = []
  const userIds: string[] = []
  const runIds: string[] = []
  const accounts = {} as Record<'engineer', Account>

  beforeAll(async () => {
    payload = await getPayload({ config })
    ids.customer = String((await payload.create({ collection: 'customers', data: { name: `${marker}-A`, code: `${marker}-A`, status: 'active' }, overrideAccess: true })).id)
    const createdUser = await payload.create({
      collection: 'users',
      data: { email: `${marker}-eng@autobom.test`, username: `${marker}-eng`, password: 'TestPassword123!', role: await roleId(payload, 'engineer'), status: 'active', _verified: true },
      overrideAccess: true,
    })
    userIds.push(String(createdUser.id))
    accounts.engineer = { ...(await payload.findByID({ collection: 'users', id: createdUser.id, depth: 0, overrideAccess: true })), collection: 'users' } as Account

    ids.stored = String(
      (
        await payload.create({
          collection: 'stored-files',
          data: { filename: `${marker}.xlsx`, originalFilename: `${marker}.xlsx`, size: 64, sha256: marker, storageKey: `int/${marker}.xlsx`, bucket: 'autobom', sourceType: 'bom' },
          overrideAccess: true,
        })
      ).id,
    )

    // 规则版本：本用例的匹配显式传它。发布要有分类规则，补一条用不上的
    ids.ruleVersion = String((await payload.create({ collection: 'rule-versions', data: { versionCode: `${marker}-v1`, status: 'draft', hash: `${marker}-rv` }, overrideAccess: true })).id)
    await payload.create({
      collection: 'classification-rules',
      data: { ruleVersion: ids.ruleVersion, name: `分立 ${marker}`, priority: 10, conditions: { keyword: '分立占位' }, outputs: { category: '分立' }, enabled: true },
      overrideAccess: true,
    })
    await payload.create({ collection: 'package-rules', data: { ruleVersion: ids.ruleVersion, normalizedPackage: '0603', aliases: [], priority: 100, enabled: true }, overrideAccess: true })
    await payload.create({
      collection: 'regex-patterns',
      data: { ruleVersion: ids.ruleVersion, name: `res ${marker}`, targetField: '阻值标准化', pattern: '(\\d+R)', flags: 'i', extractType: 'regex', priority: 100, enabled: true },
      overrideAccess: true,
    })
    await publishRuleVersionQuietly(payload, ids.ruleVersion)

    const makeMaterial = async (data: Record<string, unknown>) => {
      const id = String((await payload.create({ collection: 'materials', data: { lifecycleStatus: 'active', isActive: true, ...data } as never, overrideAccess: true })).id)
      materialIds.push(id)
      return id
    }
    // 参数取 271R / 0.125W 与 287nF / 57V：与别的用例文件用的组合都不同，并行时不会互相进对方的参数候选
    // 两只公差不同的电阻（同分、规格不同）；两只不同厂家的同规格电容（同分、规格一样）
    for (const [suffix, tolerance, order] of [['F', 'F', 1], ['J', 'J', 2]] as const) {
      const id = await makeMaterial({ materialCode: `${marker}-M-R${suffix}`, normalizedName: `贴片电阻 271Ω ${suffix}`, manufacturerPN: `${marker}-PN-R${suffix}`, manufacturer: '示例电子', category: '电阻', defaultPackage: '0603', libraryOrder: order })
      await payload.create({ collection: 'material-parameters', data: { material: id, category: '电阻', package: '0603', resistance: '271R', tolerance, power: '0.125W' }, overrideAccess: true })
    }
    for (const [suffix, brand] of [['1', '甲'], ['2', '乙']] as const) {
      const id = await makeMaterial({ materialCode: `${marker}-M-C${suffix}`, normalizedName: `贴片电容 287nF 57V 0603 ${suffix}`, manufacturerPN: `${marker}-PN-C${suffix}`, manufacturer: brand, category: '电容', defaultPackage: '0603' })
      await payload.create({ collection: 'material-parameters', data: { material: id, category: '电容', package: '0603', capacitance: '287nF', voltage: '57V' }, overrideAccess: true })
    }
    // 一只只有料号的集成电路（单候选的行）
    await makeMaterial({ materialCode: `${marker}-M-U`, normalizedName: '运算放大器', manufacturerPN: `${marker}-PN-U`, category: '集成电路', defaultPackage: 'SOP-8' })
    // 本体的料号，与别名库里记着同一个料号的另一只料
    await makeMaterial({ materialCode: `${marker}-M-OWN`, normalizedName: '贴片电阻 0Ω', manufacturerPN: `${marker}-PN-OWN`, category: '电阻', defaultPackage: '0603', libraryOrder: 1 })
    const alternate = await makeMaterial({ materialCode: `${marker}-M-ALT`, normalizedName: '贴片电阻 0Ω（替代）', manufacturerPN: `${marker}-PN-ALT`, category: '电阻', defaultPackage: '0603' })
    await payload.create({ collection: 'material-aliases', data: { material: alternate, aliasType: 'customerPN', aliasValue: `${marker}-PN-OWN` }, overrideAccess: true })
    // 行上写了两只料号时各自精确命中的两只料（两个厂家的同一种连接器）
    for (const [suffix, order] of [['1', 1], ['2', 2]] as const) {
      await makeMaterial({ materialCode: `${marker}-M-AV${suffix}`, normalizedName: `贴片连接器 ${suffix}`, manufacturerPN: `${marker}-PN-AV${suffix}`, manufacturer: `连接器厂 ${suffix}`, category: '连接器', defaultPackage: 'SMD', libraryOrder: order })
    }

    // 一份四行的 BOM：并列（公差不同的电阻）、同规格（两个厂家的电容）、单候选（料号精确命中）、并列（本体与别名）
    const bom = await payload.create({
      collection: 'bom-files',
      data: { file: ids.stored, customer: ids.customer, versionLabel: `${marker}-bom.xlsx`, hash: marker, parseStatus: 'parsed', rowCount: 4 },
      overrideAccess: true,
    })
    ids.bom = String(bom.id)
    const makeRow = async (rowNo: number, data: Record<string, unknown>) =>
      String((await payload.create({ collection: 'bom-rows', data: { bomFile: ids.bom, customer: ids.customer, rowNo, rawData: data, currentStatus: 'parsed', ...data } as never, overrideAccess: true })).id)
    ids.rowTied = await makeRow(1, {
      refdes: 'R1',
      packageRaw: '0603',
      description: '贴片电阻 271Ω 0603',
      normalizedData: { parameterHints: { category: '电阻', package: '0603', resistance: '271R', power: '0.125W' } },
    })
    ids.rowSameSpec = await makeRow(2, {
      refdes: 'C1',
      packageRaw: '0603',
      description: '贴片电容 287nF 57V 0603',
      normalizedData: { parameterHints: { category: '电容', package: '0603', capacitance: '287nF', voltage: '57V' } },
    })
    ids.rowSingle = await makeRow(3, { refdes: 'U1', manufacturerPN: `${marker}-PN-U`, description: '运算放大器' })
    ids.rowAlias = await makeRow(4, { refdes: 'R2', manufacturerPN: `${marker}-PN-OWN`, description: '贴片电阻 0Ω' })

    // 第二份 BOM：一行写着两只料号（客户表里的两列），库里各有一只料精确命中
    ids.stored2 = String(
      (
        await payload.create({
          collection: 'stored-files',
          data: { filename: `${marker}-2.xlsx`, originalFilename: `${marker}-2.xlsx`, size: 64, sha256: `${marker}-2`, storageKey: `int/${marker}-2.xlsx`, bucket: 'autobom', sourceType: 'bom' },
          overrideAccess: true,
        })
      ).id,
    )
    const bom2 = await payload.create({
      collection: 'bom-files',
      data: { file: ids.stored2, customer: ids.customer, versionLabel: `${marker}-bom-2.xlsx`, hash: `${marker}-2`, parseStatus: 'parsed', rowCount: 1 },
      overrideAccess: true,
    })
    ids.bom2 = String(bom2.id)
    const multiPNs = [`${marker}-PN-AV1`, `${marker}-PN-AV2`]
    ids.rowMultiPN = String(
      (
        await payload.create({
          collection: 'bom-rows',
          data: { bomFile: ids.bom2, customer: ids.customer, rowNo: 1, refdes: 'J1', manufacturerPN: multiPNs[0], description: '贴片连接器', rawData: { refdes: 'J1', manufacturerPN: multiPNs[0] }, currentStatus: 'parsed', normalizedData: { manufacturerPNs: multiPNs } } as never,
          overrideAccess: true,
        })
      ).id,
    )
  }, 60_000)

  afterAll(async () => {
    const client = await getDbPool().connect()
    try {
      await client.query('BEGIN')
      // 与其它并行用例文件的收尾事务排队执行，不让两边互相等对方锁住的行（成因见 helpers/teardownLock.ts）
      await lockTeardown(client)
      // 只删本用例自建的记录，一律按查出来的 ID；准备阶段中途失败时可能还没建出来
      const bomId = [ids.bom, ids.bom2].filter(Boolean)
      const rows = bomId.length > 0 ? (await client.query<{ id: string }>('SELECT id FROM bom_rows WHERE bom_file_id = ANY($1::uuid[])', [bomId])).rows.map((row) => row.id) : []
      const runs = bomId.length > 0 ? (await client.query<{ id: string }>('SELECT id FROM matching_runs WHERE bom_file_id = ANY($1::uuid[])', [bomId])).rows.map((row) => row.id) : []
      const allRuns = [...new Set([...runs, ...runIds])]
      if (allRuns.length > 0) await client.query('DELETE FROM matching_candidates WHERE matching_run_id = ANY($1::uuid[])', [allRuns])
      if (rows.length > 0) {
        await client.query('DELETE FROM matching_candidates WHERE bom_row_id = ANY($1::uuid[])', [rows])
        await client.query('DELETE FROM bom_row_reviews WHERE bom_row_id = ANY($1::uuid[])', [rows])
        await client.query('DELETE FROM bom_rows WHERE id = ANY($1::uuid[])', [rows])
      }
      if (allRuns.length > 0) await client.query('DELETE FROM matching_runs WHERE id = ANY($1::uuid[])', [allRuns])
      const targets = [...userIds, ids.customer, ids.bom, ids.bom2, ...materialIds, ids.ruleVersion].filter(Boolean)
      await client.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($2::text[])', [userIds, targets])
      await client.query('DELETE FROM notifications WHERE recipient_id = ANY($1::uuid[])', [userIds])
      await client.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [userIds])
      if (materialIds.length > 0) {
        await client.query('DELETE FROM material_aliases WHERE material_id = ANY($1::uuid[])', [materialIds])
        await client.query('DELETE FROM material_parameters WHERE material_id = ANY($1::uuid[])', [materialIds])
        await client.query('DELETE FROM materials WHERE id = ANY($1::uuid[])', [materialIds])
      }
      if (ids.ruleVersion) {
        await client.query('DELETE FROM classification_rules WHERE rule_version_id = $1::uuid', [ids.ruleVersion])
        await client.query('DELETE FROM package_rules WHERE rule_version_id = $1::uuid', [ids.ruleVersion])
        await client.query('DELETE FROM regex_patterns WHERE rule_version_id = $1::uuid', [ids.ruleVersion])
        await client.query('DELETE FROM rule_versions WHERE id = $1::uuid', [ids.ruleVersion])
      }
      const stored = [ids.stored, ids.stored2].filter(Boolean)
      const customers = [ids.customer].filter(Boolean)
      // 先删被引用的 BOM，再删它引用的原始文件（外键不带级联，顺序反了会整笔回滚）
      if (bomId.length > 0) await client.query('DELETE FROM bom_files WHERE id = ANY($1::uuid[])', [bomId])
      if (stored.length > 0) await client.query('DELETE FROM stored_files WHERE id = ANY($1::uuid[])', [stored])
      if (customers.length > 0) await client.query('DELETE FROM customers WHERE id = ANY($1::uuid[])', [customers])
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined)
      throw error
    } finally {
      client.release()
    }
  })

  const topOf = (result: Awaited<ReturnType<typeof runMatchingForBomFile>>, rowId: string) => result.candidatesByRow.get(rowId) ?? []
  const rowStatus = async (rowId: string) =>
    String((await payload.findByID({ collection: 'bom-rows', id: rowId, depth: 0, overrideAccess: true })).currentStatus)

  // 每条用例都跑真实的匹配（一次要几秒）；默认的 5 秒在缓存冷或机器负载高时会超时，统一给 60 秒
  it('匹配运行：并列的一组置信降一级、依据与得分明细记下并列；同规格的与单候选的行不变；行上做标记、运行摘要计数', async () => {
    const result = await runMatchingForBomFile(payload, { bomFileId: ids.bom, customerId: ids.customer, ruleVersionId: ids.ruleVersion, matchingProfileId: 'default' })
    runIds.push(result.matchingRunId)
    // Worker 在匹配完成后把 BOM 置回 completed；这里直接调的匹配入口，自己补上
    await payload.update({ collection: 'bom-files', id: ids.bom, data: { parseStatus: 'completed' }, overrideAccess: true })

    // 公差不同的两只电阻：都是中置信，都带并列的依据与同分的另一只（同分时库序靠前的排在前面）
    const tied = topOf(result, ids.rowTied)
    expect(tied.map((candidate) => [(candidate.scoreBreakdown.tieBreak as { materialCode?: string } | undefined)?.materialCode, candidate.confidence])).toEqual([
      [`${marker}-M-RF`, 'medium'],
      [`${marker}-M-RJ`, 'medium'],
    ])
    expect(tied[0]?.score).toBe(tied[1]?.score)
    expect(tied.map((candidate) => candidate.evidence?.at(-1))).toEqual([
      { kind: 'tied', label: '并列', detail: `${marker}-M-RJ` },
      { kind: 'tied', label: '并列', detail: `${marker}-M-RF` },
    ])
    expect(tied[0]?.scoreBreakdown).toMatchObject({
      spec: { package: '0603', resistance: '271R', tolerance: 'F', power: '0.125W', category: '电阻' },
      candidatePN: `${marker}-PN-RF`,
      confidence: 'medium',
      tiedWith: [{ material: tied[1]?.material, rank: 2, sameSpec: false }],
    })

    // 不同厂家的同规格电容：规格一样，可以互换，不算并列
    const same = topOf(result, ids.rowSameSpec)
    expect(same.map((candidate) => candidate.confidence)).toEqual(['high', 'high'])
    expect(same.every((candidate) => candidate.scoreBreakdown.tiedWith === undefined && !candidate.evidence?.some((item) => item.kind === 'tied'))).toBe(true)

    // 单候选：不变
    const single = topOf(result, ids.rowSingle)
    expect(single).toHaveLength(1)
    expect(single[0]?.confidence).toBe('high')

    // 本体的料号与别名指向的另一只料同分：并列
    const alias = topOf(result, ids.rowAlias)
    expect(alias.map((candidate) => candidate.confidence)).toEqual(['medium', 'medium'])
    expect(alias[0]?.evidence?.at(-1)).toEqual({ kind: 'tied', label: '并列', detail: `${marker}-M-ALT` })

    // 行上的标记与运行摘要
    const flagged = (await getDbPool().query<{ id: string; tied: string | null }>(
      `SELECT id, normalized_data->'matchingDiagnostics'->>'topTied' AS tied FROM bom_rows WHERE bom_file_id = $1::uuid ORDER BY row_no`,
      [ids.bom],
    )).rows.map((row) => row.tied)
    expect(flagged).toEqual(['true', 'false', 'false', 'true'])
    const stats = ((await payload.findByID({ collection: 'matching-runs', id: result.matchingRunId, depth: 0, overrideAccess: true })).stats ?? null) as Record<string, unknown> | null
    expect(stats).toMatchObject({ tiedRows: 2, confidenceCounts: { high: 2, medium: 2, low: 0 } })

    // 运行详情页：摘要里有并列的行数，首选表里并列的行带标记
    const detail = await loadMatchingRunDetail(result.matchingRunId, accounts.engineer)
    expect(detail?.stats.tiedRows).toBe(2)
    expect(detail?.top1.filter((candidate) => candidate.tied).map((candidate) => candidate.refdes).sort()).toEqual(['R1', 'R2'])
  }, 60_000)

  it('复核台：页头给出并列的行数，「并列」视图只列这些行，行上带标记', async () => {
    const all = await loadReviewWorkbench(ids.bom, accounts.engineer, {})
    expect(all.stats.tiedOpen).toBe(2)
    expect(all.rows.map((row) => [row.refdes, row.topTied])).toEqual([
      ['R1', true],
      ['C1', false],
      ['U1', false],
      ['R2', true],
    ])
    const tied = await loadReviewWorkbench(ids.bom, accounts.engineer, { view: 'tied' })
    expect(tied.pagination.view).toBe('tied')
    expect(tied.rows.map((row) => row.refdes)).toEqual(['R1', 'R2'])
    // 并列视图里的行：候选带着得分明细里的同分其它候选与规格记录（页面据此列出差异）
    expect(tied.rows[0]?.candidates[0]?.scoreBreakdown.tiedWith).toHaveLength(1)
    expect(tied.rows[0]?.candidates[0]?.scoreBreakdown.spec).toMatchObject({ tolerance: 'F' })
    expect(tied.rows[0]?.candidates[1]?.scoreBreakdown.spec).toMatchObject({ tolerance: 'J' })
    // 别的视图不受影响
    expect((await loadReviewWorkbench(ids.bom, accounts.engineer, { view: 'substitutes' })).rows.map((row) => row.refdes)).toEqual(['R1', 'C1'])
  }, 60_000)

  it('确认首选跳过并列的行并如实回报；逐行确认一只候选是人的选择，照常可以', async () => {
    const batch = await decideRows(payload, { bomFileId: ids.bom, user: accounts.engineer, action: 'confirm_top', rowIds: [ids.rowTied, ids.rowSameSpec, ids.rowSingle, ids.rowAlias] })
    expect(batch.changed).toEqual([ids.rowSameSpec, ids.rowSingle])
    expect(batch.needsChoice).toEqual([ids.rowTied, ids.rowAlias])
    expect(batch.needsReason).toEqual([])
    expect(await rowStatus(ids.rowSameSpec)).toBe('confirmed')
    expect(await rowStatus(ids.rowSingle)).toBe('confirmed')
    // 并列的两行还在「已匹配」
    expect(await rowStatus(ids.rowTied)).toBe('matched')
    expect(await rowStatus(ids.rowAlias)).toBe('matched')
    // 批量动作的审计里记下留给人工的行数
    const audit = await payload.find({
      collection: 'audit-logs',
      where: { and: [{ action: { equals: 'review_batch_confirm_top' } }, { targetId: { equals: ids.bom } }] },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    })
    expect(audit.docs[0]?.afterData).toMatchObject({ changed: 2, needsChoice: 2, needsReason: 0 })

    // 勾选后批量确认首选：并列的行同样跳过（同一个服务）
    const again = await decideRows(payload, { bomFileId: ids.bom, user: accounts.engineer, action: 'confirm_top', rowIds: [ids.rowTied] })
    expect(again.changed).toEqual([])
    expect(again.needsChoice).toEqual([ids.rowTied])

    // 逐行确认：人看过了，确认排在第一的那一只，照常写入
    const runId = (await payload.find({ collection: 'matching-runs', where: { bomFile: { equals: ids.bom } }, sort: '-createdAt', limit: 1, depth: 0, overrideAccess: true })).docs[0]?.id ?? ''
    const top = (await payload.find({ collection: 'matching-candidates', where: { and: [{ matchingRun: { equals: runId } }, { bomRow: { equals: ids.rowTied } }, { rank: { equals: 1 } }] }, limit: 1, depth: 0, overrideAccess: true })).docs[0]
    await decideRow(payload, { rowId: ids.rowTied, user: accounts.engineer, decision: { action: 'confirm_candidate', candidateId: String(top?.id) } })
    expect(await rowStatus(ids.rowTied)).toBe('confirmed')
    // 处理完之后「并列」视图里只剩另一行
    const left = await loadReviewWorkbench(ids.bom, accounts.engineer, { view: 'tied' })
    expect(left.rows.map((row) => row.refdes)).toEqual(['R2'])
    expect(left.stats.tiedOpen).toBe(1)
  }, 60_000)

  it('升级前完成的匹配运行：候选上没有并列的记录，「确认首选」照旧确认（如实说明的限制，不替旧数据猜）', async () => {
    const runId = (await payload.find({ collection: 'matching-runs', where: { bomFile: { equals: ids.bom } }, sort: '-createdAt', limit: 1, depth: 0, overrideAccess: true })).docs[0]?.id ?? ''
    // 把这一行的并列记录拿掉，模拟升级前写下的候选
    await getDbPool().query(`UPDATE matching_candidates SET score_breakdown = score_breakdown - 'tiedWith' WHERE matching_run_id = $1::uuid AND bom_row_id = $2::uuid`, [runId, ids.rowAlias])
    const result = await decideRows(payload, { bomFileId: ids.bom, user: accounts.engineer, action: 'confirm_top', rowIds: [ids.rowAlias] })
    expect(result.changed).toEqual([ids.rowAlias])
    expect(result.needsChoice).toEqual([])
  }, 60_000)

  it('行上写了两只料号、各自都精确命中：不算并列，置信不降、行上不做标记，「确认首选」照常确认', async () => {
    const result = await runMatchingForBomFile(payload, { bomFileId: ids.bom2, customerId: ids.customer, ruleVersionId: ids.ruleVersion, matchingProfileId: 'default' })
    runIds.push(result.matchingRunId)
    // 与上一条一样：直接调的匹配入口，自己把 BOM 置回 completed
    await payload.update({ collection: 'bom-files', id: ids.bom2, data: { parseStatus: 'completed' }, overrideAccess: true })
    const candidates = topOf(result, ids.rowMultiPN)
    expect(candidates.map((candidate) => [candidate.scoreBreakdown.materialCode, candidate.score, candidate.confidence])).toEqual([
      [`${marker}-M-AV1`, 100, 'high'],
      [`${marker}-M-AV2`, 100, 'high'],
    ])
    expect(candidates.every((candidate) => candidate.scoreBreakdown.tiedWith === undefined && !candidate.evidence?.some((item) => item.kind === 'tied'))).toBe(true)
    // 得分明细里记着各是行上哪一只料号的命中
    expect(candidates.map((candidate) => candidate.scoreBreakdown.matchedPN)).toEqual([`${marker}-PN-AV1`, `${marker}-PN-AV2`])
    const flagged = await getDbPool().query<{ tied: string | null }>(`SELECT normalized_data->'matchingDiagnostics'->>'topTied' AS tied FROM bom_rows WHERE id = $1::uuid`, [ids.rowMultiPN])
    expect(flagged.rows[0]?.tied).toBe('false')
    const stats = ((await payload.findByID({ collection: 'matching-runs', id: result.matchingRunId, depth: 0, overrideAccess: true })).stats ?? null) as Record<string, unknown> | null
    expect(stats).toMatchObject({ tiedRows: 0, confidenceCounts: { high: 1, medium: 0, low: 0 } })
    const batch = await decideRows(payload, { bomFileId: ids.bom2, user: accounts.engineer, action: 'confirm_top', rowIds: [ids.rowMultiPN] })
    expect(batch.changed).toEqual([ids.rowMultiPN])
    expect(batch.needsChoice).toEqual([])
    expect(await rowStatus(ids.rowMultiPN)).toBe('confirmed')
  }, 60_000)
})
