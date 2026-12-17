// @vitest-environment node
// 拿真值表核对匹配结果（清单第 140 节），真实数据库、空库自给自足：
//   1. 匹配模块：两边各核对一遍的汇总与对不上的行（三种对不上、核对不了、无从核对）；
//   2. 发布前仿真：对不上的行写进「仿真逐行差异」（差异类型是与真值表对不上），记下真值记录说了什么与两边各自对不上在哪；
//   3. 报表：按客户核对最近一次已完成的匹配，筛选、翻页、只核对一份 BOM、已归档的不核对、权限与客户范围；
//   4. BOM 详情：带 ?row= 时翻到那一行所在的页，状态与关键词筛选都不生效，别的 BOM 的行按没给处理。
// 候选与匹配运行是用例直接建的（不走匹配器）：报表读的是最近一次已完成的运行里排第一的候选
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { roleId } from '../helpers/roles'
import { publishRuleVersionQuietly } from '../helpers/ruleVersions'
import { lockTeardown } from '../helpers/teardownLock'
import type { User } from '@/payload-types'
import config from '@/payload.config'
import { getDbPool } from '@/lib/db/pool'
import { loadBomDetail } from '@/modules/bom'
import { compareRowsOnBothVersions, emptyRuleBundle, loadSimulationBomContexts, loadTruthCheckReport } from '@/modules/matching'
import { createRuleSimulation, runRuleSimulation } from '@/modules/rules'

type Account = User & { collection: 'users' }

describe('拿真值表核对匹配结果', () => {
  let payload: Payload
  const marker = `int-truthcheck-${Date.now().toString(36)}`
  const ids: Record<string, string> = {}
  const rows: Record<string, string> = {}
  const rowIds: string[] = []
  const userIds: string[] = []
  const accounts = {} as Record<'admin' | 'scoped' | 'noBom', Account>

  beforeAll(async () => {
    payload = await getPayload({ config })
    ids.customer = String((await payload.create({ collection: 'customers', data: { name: `${marker}-cust`, code: `${marker}-C`, status: 'active' }, overrideAccess: true })).id)
    ids.otherCustomer = String((await payload.create({ collection: 'customers', data: { name: `${marker}-other`, code: `${marker}-O`, status: 'active' }, overrideAccess: true })).id)

    // 两个自建的角色：范围只有本客户的一个能看 BOM，一个只有「规则：查看」
    ids.scopedRole = String(
      (
        await payload.create({
          collection: 'roles',
          data: { name: `真值核对只读 ${marker}`, code: `tc-ro-${marker}`, permissions: ['bom.read'], dataScope: 'customers', isSystem: false, status: 'active' },
          overrideAccess: true,
        })
      ).id,
    )
    ids.noBomRole = String(
      (
        await payload.create({
          collection: 'roles',
          data: { name: `真值核对不看 BOM ${marker}`, code: `tc-nb-${marker}`, permissions: ['rules.read'], dataScope: 'customers', isSystem: false, status: 'active' },
          overrideAccess: true,
        })
      ).id,
    )
    const makeUser = async (key: keyof typeof accounts, roleIdValue: string) => {
      const created = await payload.create({
        collection: 'users',
        data: { email: `${marker}-${key}@autobom.test`, username: `${marker}-${key}`, password: 'TestPassword123!', role: roleIdValue, status: 'active', _verified: true, accessibleCustomers: [ids.customer] },
        overrideAccess: true,
      })
      userIds.push(String(created.id))
      accounts[key] = { ...(await payload.findByID({ collection: 'users', id: created.id, depth: 0, overrideAccess: true })), collection: 'users' } as Account
    }
    await makeUser('admin', await roleId(payload, 'admin'))
    await makeUser('scoped', ids.scopedRole)
    await makeUser('noBom', ids.noBomRole)

    const makeMaterial = async (suffix: string, data: Record<string, unknown>) =>
      String(
        (
          await payload.create({
            collection: 'materials',
            data: { materialCode: `${marker}-${suffix}`, normalizedName: `物料 ${suffix}`, lifecycleStatus: 'active', isActive: true, ...data },
            overrideAccess: true,
          })
        ).id,
      )
    ids.materialA = await makeMaterial('A', { category: '电阻', manufacturer: '示例厂', manufacturerPN: `PN-${marker}-A`, defaultPackage: '0603' })
    ids.materialB = await makeMaterial('B', { category: '电阻', manufacturer: '示例厂', manufacturerPN: `PN-${marker}-B`, defaultPackage: '0603' })
    ids.materialC = await makeMaterial('C', { category: '电容', manufacturer: '示例厂', manufacturerPN: `PN-${marker}-C`, defaultPackage: '0603' })
    // 物料库里有类别、这只物料没有：拿它核对不了
    ids.materialNoCategory = await makeMaterial('N', { manufacturer: '示例厂', manufacturerPN: `PN-${marker}-N`, defaultPackage: '0603' })
    await getDbPool().query('update materials set category = null where id = $1::uuid', [ids.materialNoCategory])

    const makeBom = async (key: string, customerId: string, count: number, extra: Record<string, unknown> = {}) => {
      ids[`${key}Stored`] = String(
        (
          await payload.create({
            collection: 'stored-files',
            data: { filename: `${marker}-${key}.xlsx`, originalFilename: `${marker}-${key}.xlsx`, size: 64, sha256: `sha-${marker}-${key}`, storageKey: `int/${marker}-${key}.xlsx`, bucket: 'autobom', sourceType: 'bom' },
            overrideAccess: true,
          })
        ).id,
      )
      ids[key] = String(
        (
          await payload.create({
            collection: 'bom-files',
            data: { file: ids[`${key}Stored`], customer: customerId, versionLabel: `${marker}-${key}.xlsx`, hash: `hash-${marker}-${key}`, parseStatus: 'completed', rowCount: count, ...extra },
            overrideAccess: true,
          })
        ).id,
      )
    }
    await makeBom('bom', ids.customer, 7)
    await makeBom('archived', ids.customer, 1, { archivedAt: new Date().toISOString() })

    // 七行。类别提示一律不给：给了类别提示、与真值类别对不上的行不会命中真值
    const rowSpecs: Array<[string, string, string]> = [
      ['R1', `PN-${marker}-A`, '贴片电阻 10kΩ 0603'],
      ['R2', '', '客户专用件'],
      ['R3', `PN-${marker}-A`, '贴片电阻 12kΩ 0603'],
      ['R4', `PN-${marker}-A`, '贴片电阻 15kΩ 0603'],
      ['R5', `PN-${marker}-B`, '贴片电阻 18kΩ 0603'],
      ['R6', `PN-${marker}-N`, '贴片电阻 20kΩ 0603'],
      ['R7', `PN-${marker}-A`, '贴片电阻 22kΩ 0603'],
    ]
    for (const [index, spec] of rowSpecs.entries()) {
      const row = await payload.create({
        collection: 'bom-rows',
        data: { bomFile: ids.bom, customer: ids.customer, rowNo: index + 1, refdes: spec[0], manufacturerPN: spec[1], description: spec[2], packageRaw: '0603', qty: 1, currentStatus: 'unprocessed', rawData: {}, normalizedData: { parameterHints: { package: '0603' } } },
        overrideAccess: true,
      })
      rows[spec[0]] = String(row.id)
      rowIds.push(String(row.id))
    }
    const archivedRow = await payload.create({
      collection: 'bom-rows',
      data: { bomFile: ids.archived, customer: ids.customer, rowNo: 1, refdes: 'R1', description: '已归档的 BOM 里的电阻', packageRaw: '0603', qty: 1, currentStatus: 'unprocessed', rawData: {}, normalizedData: { parameterHints: { package: '0603' } } },
      overrideAccess: true,
    })
    rowIds.push(String(archivedRow.id))
    rows.archivedR1 = String(archivedRow.id)

    // 真值记录：签名按「客户名|位号模式|类别|封装」直接写（导入器的写法）
    const makeTruth = async (key: string, signature: string, data: Record<string, unknown> = {}) => {
      ids[key] = String(
        (await payload.create({ collection: 'truth-records', data: { customer: ids.customer, inputSignature: `${marker}-cust|${signature}`, ...data }, overrideAccess: true })).id,
      )
    }
    await makeTruth('truthConflict', '^R1$|电容|0603', { category: '电容', package: '0603' })
    await makeTruth('truthNoCandidate', '^R2$|电阻|0603', { category: '电阻', package: '0603' })
    await makeTruth('truthExpected', '^R3$|电阻|0603', { category: '电阻', package: '0603', expectedMaterial: ids.materialB })
    await makeTruth('truthConsistent', '^R4$|电阻|0603', { category: '电阻', package: '0603' })
    await makeTruth('truthUncertain', '^R6$|电阻|0603', { category: '电阻', package: '0603' })
    // 只有位号：命中了也无从核对
    await makeTruth('truthBare', '^R7$')
    // 另一个客户名下一条带类别的真值记录：这个客户出现在报表的可选项里，但没有 BOM
    ids.otherTruth = String(
      (await payload.create({ collection: 'truth-records', data: { customer: ids.otherCustomer, inputSignature: `${marker}-other|^X1$|电阻|0603`, category: '电阻', package: '0603' }, overrideAccess: true })).id,
    )

    // 两个规则版本（三类规则齐全——发布的前提），基线发布出去但不成为运行采用的版本
    const makeRules = async (versionId: string, suffix: string) => {
      await payload.create({ collection: 'package-rules', data: { ruleVersion: versionId, normalizedPackage: '0603', aliases: [{ value: 'P06' }], priority: 100, enabled: true }, overrideAccess: true })
      await payload.create({ collection: 'regex-patterns', data: { ruleVersion: versionId, name: `阻值标准化 ${suffix}`, pattern: '\\d+[kK]\\d?', flags: 'i', targetField: '阻值标准化', extractType: 'regex', priority: 100, enabled: true }, overrideAccess: true })
      await payload.create({ collection: 'classification-rules', data: { ruleVersion: versionId, name: `电阻分类 ${suffix}`, priority: 10, conditions: { keyword: '电阻' }, outputs: { category: '电阻' }, enabled: true }, overrideAccess: true })
    }
    for (const key of ['baseline', 'draft']) {
      ids[key] = String((await payload.create({ collection: 'rule-versions', data: { versionCode: `${marker}-${key}`, status: 'draft', hash: `${marker}-${key}` }, overrideAccess: true })).id)
      await makeRules(ids[key], `${marker}-${key}`)
    }
    await publishRuleVersionQuietly(payload, ids.baseline)

    // 两次已完成的匹配（运行必须挂在某个规则版本上）。早的那一次 R1 的首选是电容（与真值类别一致），
    // 晚的那一次换成了电阻：报表只看最近一次
    const makeRun = async (key: string) => {
      ids[key] = String(
        (await payload.create({ collection: 'matching-runs', data: { bomFile: ids.bom, customer: ids.customer, ruleVersion: ids.draft, status: 'completed', finishedAt: new Date().toISOString(), stats: {} }, overrideAccess: true })).id,
      )
    }
    const makeTop = async (runId: string, rowId: string, materialId: string, score: number) =>
      payload.create({
        collection: 'matching-candidates',
        data: { matchingRun: runId, bomRow: rowId, customer: ids.customer, material: materialId, rank: 1, score, matchSource: 'pn', reviewStatus: 'pending', isSelected: false },
        overrideAccess: true,
      })
    await makeRun('runOld')
    await makeTop(ids.runOld, rows.R1, ids.materialC, 100)
    // 已归档的 BOM 也有一次数值上对不上的匹配（它的 R1 首选是电阻，真值类别是电容）：报表不核对它
    ids.runArchived = String(
      (await payload.create({ collection: 'matching-runs', data: { bomFile: ids.archived, customer: ids.customer, ruleVersion: ids.draft, status: 'completed', finishedAt: new Date().toISOString(), stats: {} }, overrideAccess: true })).id,
    )
    await payload.create({
      collection: 'matching-candidates',
      data: { matchingRun: ids.runArchived, bomRow: rows.archivedR1, customer: ids.customer, material: ids.materialA, rank: 1, score: 100, matchSource: 'pn', reviewStatus: 'pending', isSelected: false },
      overrideAccess: true,
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    await makeRun('runNew')
    for (const [rowId, materialId] of [
      [rows.R1, ids.materialA],
      [rows.R3, ids.materialA],
      [rows.R4, ids.materialA],
      [rows.R5, ids.materialB],
      [rows.R6, ids.materialNoCategory],
      [rows.R7, ids.materialA],
    ] as const) {
      await makeTop(ids.runNew, rowId, materialId, 100)
    }
  })

  afterAll(async () => {
    // 只删本用例创建的数据，全部按记下来的 ID
    const client = await getDbPool().connect()
    const versions = [ids.baseline, ids.draft]
    const bomIds = [ids.bom, ids.archived]
    const others = Object.values(ids).filter((id) => !versions.includes(id) && !bomIds.includes(id) && !rowIds.includes(id))
    try {
      await client.query('BEGIN')
      await lockTeardown(client)
      await client.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($2::text[])', [userIds, [...Object.values(ids), ...rowIds]])
      await client.query('DELETE FROM rule_simulation_rows WHERE simulation_id IN (SELECT id FROM rule_simulations WHERE draft_version_id = ANY($1::uuid[]))', [versions])
      await client.query('DELETE FROM rule_simulations WHERE draft_version_id = ANY($1::uuid[])', [versions])
      await client.query('DELETE FROM matching_candidates WHERE bom_row_id = ANY($1::uuid[])', [rowIds])
      await client.query('DELETE FROM matching_runs WHERE bom_file_id = ANY($1::uuid[])', [bomIds])
      await client.query('DELETE FROM bom_rows WHERE id = ANY($1::uuid[])', [rowIds])
      await client.query('DELETE FROM bom_files WHERE id = ANY($1::uuid[])', [bomIds])
      for (const table of ['stored_files', 'truth_records', 'materials', 'roles', 'customers']) {
        await client.query(`DELETE FROM "${table}" WHERE id = ANY($1::uuid[])`, [others])
      }
      for (const table of ['classification_rules', 'package_rules', 'regex_patterns']) {
        await client.query(`DELETE FROM "${table}" WHERE rule_version_id = ANY($1::uuid[])`, [versions])
      }
      await client.query('DELETE FROM rule_versions WHERE id = ANY($1::uuid[])', [versions])
      await client.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [userIds])
      await client.query('COMMIT')
    } catch {
      await client.query('ROLLBACK')
    } finally {
      client.release()
    }
  })

  it('匹配模块：真值表对得上位号的行里，三种对不上各列一行，核对不了与无从核对各计一行，对得上的不列', async () => {
    const [context] = await loadSimulationBomContexts(payload, [ids.bom])
    const found = await payload.find({ collection: 'bom-rows', where: { bomFile: { equals: ids.bom } }, sort: 'rowNo', limit: 50, depth: 0, overrideAccess: true })
    const report = await compareRowsOnBothVersions(payload, {
      rows: found.docs.map((row) => ({ row, context: context! })),
      draftBundle: emptyRuleBundle(),
      baselineBundle: emptyRuleBundle(),
      maxRateDrop: 0,
    })
    // 七行里真值命中六行（R5 不在真值里）：五行的真值记录有类别可以核对，R7 的真值记录只有位号
    expect(report.truthCheck).toMatchObject({
      expected: 5,
      withCategory: 5,
      withExpectedMaterial: 1,
      uncheckable: 1,
      consistent: { baseline: 1, candidate: 1 },
      uncertain: { baseline: 1, candidate: 1 },
      counts: {
        baseline: { expected_mismatch: 1, category_conflict: 1, no_candidate: 1 },
        candidate: { expected_mismatch: 1, category_conflict: 1, no_candidate: 1 },
      },
    })
    // 先按最该看的排：首选不是期望物料、类别冲突、没有候选
    expect(report.truthCheck.rows.map((row) => [row.rowNo, row.truthCategory, row.sides.baseline.kind])).toEqual([
      [3, '电阻', 'expected_mismatch'],
      [1, '电容', 'category_conflict'],
      [2, '电阻', 'no_candidate'],
    ])
    expect(report.truthCheck.rows[0]).toMatchObject({ expectedMaterialId: ids.materialB, expectedMaterialCode: `${marker}-B`, expectedMaterialName: '物料 B' })
    // 核对不了（首选物料没有类别）与对得上的行都不列，R7 不计入可以核对的行
    expect(report.truthCheck.rows.some((row) => [4, 6, 7].includes(row.rowNo))).toBe(false)
  })

  it('发布前仿真：对不上的行与差异行写在同一张表里，记下真值记录说了什么与两边各自对不上在哪；汇总里只有计数', async () => {
    const created = await createRuleSimulation(payload, { draftVersionId: ids.draft, baselineVersionId: ids.baseline, bomFileIds: [ids.bom], user: accounts.admin })
    expect(await runRuleSimulation(payload, created.id)).toBe('completed')
    const record = (await payload.findByID({ collection: 'rule-simulations', id: created.id, depth: 0, overrideAccess: true })) as { summary: Record<string, unknown> }
    const truthSummary = record.summary.truthCheck as Record<string, unknown>
    expect(truthSummary).toMatchObject({
      expected: 5,
      withCategory: 5,
      withExpectedMaterial: 1,
      uncheckable: 1,
      total: 3,
      storedRows: 3,
      consistent: { baseline: 1, candidate: 1 },
      uncertain: { baseline: 1, candidate: 1 },
      counts: { baseline: { expected_mismatch: 1, category_conflict: 1, no_candidate: 1 }, candidate: { expected_mismatch: 1, category_conflict: 1, no_candidate: 1 } },
    })
    // 逐行的明细在表里，不重复写进汇总
    expect(truthSummary).not.toHaveProperty('rows')

    const stored = await payload.find({
      collection: 'rule-simulation-rows',
      where: { and: [{ simulation: { equals: created.id } }, { kind: { equals: 'truth_mismatch' } }] },
      sort: 'rowNo',
      limit: 20,
      depth: 0,
      overrideAccess: true,
    })
    expect(stored.totalDocs).toBe(3)
    expect(stored.docs.map((doc) => doc.rowNo)).toEqual([1, 2, 3])
    // 类别冲突：真值记录给了类别，两边的首选都是电阻
    expect(stored.docs[0]).toMatchObject({
      bomRowId: rows.R1,
      refdes: 'R1',
      truth: { category: '电容', expectedMaterial: null },
      baseline: { topMaterialId: ids.materialA, truthKind: 'category_conflict', truthUncertain: false },
      candidate: { topMaterialId: ids.materialA, truthKind: 'category_conflict', truthUncertain: false },
    })
    expect(String(stored.docs[0].bomFile)).toBe(ids.bom)
    // 没有候选
    expect(stored.docs[1]).toMatchObject({ rowNo: 2, truth: { category: '电阻', expectedMaterial: null }, baseline: { topMaterialId: null, truthKind: 'no_candidate' }, candidate: { topMaterialId: null, truthKind: 'no_candidate' } })
    // 首选不是期望物料：真值记录绑的期望物料连编码与名称一起记下
    expect(stored.docs[2]).toMatchObject({
      rowNo: 3,
      truth: { category: '电阻', expectedMaterial: { id: ids.materialB, code: `${marker}-B`, name: '物料 B' } },
      baseline: { topMaterialId: ids.materialA, truthKind: 'expected_mismatch' },
      candidate: { topMaterialId: ids.materialA, truthKind: 'expected_mismatch' },
    })
    // 两个版本的规则一样：没有差异行，这份仿真只有三行真值行
    expect((await payload.count({ collection: 'rule-simulation-rows', where: { simulation: { equals: created.id } }, overrideAccess: true })).totalDocs).toBe(3)
  })

  it('报表：按客户核对最近一次已完成的匹配；先按最该看的排；已归档的 BOM 不核对', async () => {
    const report = await loadTruthCheckReport(payload, { user: accounts.admin, customerId: ids.customer, limit: 10 })
    expect(report).toMatchObject({
      customerId: ids.customer,
      bomFileId: null,
      kind: '',
      bomsChecked: 1,
      limitReached: false,
      truthTruncated: false,
      hits: 6,
      expected: 5,
      withCategory: 5,
      withExpectedMaterial: 1,
      uncheckable: 1,
      consistent: 1,
      uncertain: 1,
      counts: { expected_mismatch: 1, category_conflict: 1, no_candidate: 1 },
      totalRows: 3,
      page: 1,
      limit: 10,
      totalPages: 1,
    })
    expect(report.rows.map((row) => [row.rowNo, row.kind])).toEqual([
      [3, 'expected_mismatch'],
      [1, 'category_conflict'],
      [2, 'no_candidate'],
    ])
    // 首选不是期望物料：真值记录绑的物料与首选的物料都显示得出来
    expect(report.rows[0]).toMatchObject({
      bomFileId: ids.bom,
      bomRowId: rows.R3,
      versionLabel: `${marker}-bom.xlsx`,
      refdes: 'R3',
      truthCategory: '电阻',
      expectedMaterial: { id: ids.materialB, code: `${marker}-B`, name: '物料 B' },
      top: { materialId: ids.materialA, code: `${marker}-A`, category: '电阻', source: 'pn', score: 100 },
    })
    // 类别冲突来自最近的一次匹配（早的那一次首选是电容，与真值一致）
    expect(report.rows[1].top?.materialId).toBe(ids.materialA)
    // 没有候选的行没有首选
    expect(report.rows[2].top).toBeNull()
    // 可选项里带着这个客户与它可以核对的真值记录数（六条真值记录里只有位号的那条不算）
    expect(report.customers.find((customer) => customer.id === ids.customer)?.truthRecords).toBe(5)
    expect(report.boms.map((bom) => bom.id)).toEqual([ids.bom])
  })

  it('报表：按类型筛、翻页、只核对一份 BOM；不属于这个客户的 BOM 按「全部 BOM」核对', async () => {
    const input = { user: accounts.admin, customerId: ids.customer }
    const conflicts = await loadTruthCheckReport(payload, { ...input, kind: 'category_conflict' })
    expect(conflicts.kind).toBe('category_conflict')
    expect(conflicts.rows.map((row) => row.rowNo)).toEqual([1])
    expect(conflicts.totalRows).toBe(1)
    // 汇总不跟着筛选变
    expect(conflicts.counts).toEqual({ expected_mismatch: 1, category_conflict: 1, no_candidate: 1 })

    const second = await loadTruthCheckReport(payload, { ...input, kind: 'bogus', limit: 2, page: 2 })
    expect(second.kind).toBe('')
    expect(second.rows.map((row) => row.rowNo)).toEqual([2])
    expect(second).toMatchObject({ totalRows: 3, totalPages: 2, page: 2, limit: 2 })
    // 超出上限的页码回到最后一页；每页行数有上限
    expect((await loadTruthCheckReport(payload, { ...input, limit: 9999, page: 99 })).page).toBe(1)
    expect((await loadTruthCheckReport(payload, { ...input, limit: 9999 })).limit).toBe(200)

    const single = await loadTruthCheckReport(payload, { ...input, bomFileId: ids.bom })
    expect(single).toMatchObject({ bomFileId: ids.bom, versionLabel: `${marker}-bom.xlsx`, bomsChecked: 1, limitReached: false })
    const unknownBom = await loadTruthCheckReport(payload, { ...input, bomFileId: '00000000-0000-4000-8000-000000000000' })
    expect(unknownBom.bomFileId).toBeNull()
    expect(unknownBom.totalRows).toBe(3)
  })

  it('报表：一次只核对一个客户；没有 BOM 的客户是空的；权限与客户范围', async () => {
    const empty = await loadTruthCheckReport(payload, { user: accounts.admin, customerId: ids.otherCustomer })
    expect(empty).toMatchObject({ customerId: ids.otherCustomer, bomsChecked: 0, hits: 0, expected: 0, totalRows: 0, rows: [], boms: [] })

    // 范围只有本客户的账号：可选项里只有本客户，默认就核对它；别的客户 403
    const scoped = await loadTruthCheckReport(payload, { user: accounts.scoped })
    expect(scoped.customers.map((customer) => customer.id)).toEqual([ids.customer])
    expect(scoped.customerId).toBe(ids.customer)
    expect(scoped.totalRows).toBe(3)
    await expect(loadTruthCheckReport(payload, { user: accounts.scoped, customerId: ids.otherCustomer })).rejects.toMatchObject({ status: 403 })

    // 没有「BOM：查看」权限点的 403；没登录 401
    await expect(loadTruthCheckReport(payload, { user: accounts.noBom })).rejects.toMatchObject({ status: 403 })
    await expect(loadTruthCheckReport(payload, { user: null })).rejects.toMatchObject({ status: 401 })
  })

  it('BOM 详情：带 ?row= 时翻到那一行所在的页，状态与关键词筛选都不生效；别的 BOM 的行与不存在的行按没给处理', async () => {
    const focused = await loadBomDetail(ids.bom, accounts.admin, { focusRowId: rows.R3, limit: 2, q: 'R5', status: 'matched' })
    expect(focused.focusRowId).toBe(rows.R3)
    expect(focused.pagination).toMatchObject({ page: 2, limit: 2, status: '', q: '' })
    expect(focused.rows.map((row) => row.refdes)).toEqual(['R3', 'R4'])

    const last = await loadBomDetail(ids.bom, accounts.admin, { focusRowId: rows.R7, limit: 2 })
    expect(last.pagination.page).toBe(4)
    expect(last.rows.map((row) => row.refdes)).toEqual(['R7'])

    const foreign = await loadBomDetail(ids.bom, accounts.admin, { focusRowId: rows.archivedR1, limit: 2 })
    expect(foreign.focusRowId).toBeNull()
    expect(foreign.pagination).toMatchObject({ page: 1, limit: 2 })
    expect(foreign.rows.map((row) => row.refdes)).toEqual(['R1', 'R2'])

    const missing = await loadBomDetail(ids.bom, accounts.admin, { focusRowId: '00000000-0000-4000-8000-000000000000' })
    expect(missing.focusRowId).toBeNull()
    expect(missing.pagination.page).toBe(1)
  })
})
