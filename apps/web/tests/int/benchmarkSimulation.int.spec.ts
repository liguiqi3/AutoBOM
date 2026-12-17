// @vitest-environment node
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { roleId } from '../helpers/roles'
import type { User } from '@/payload-types'
import config from '@/payload.config'
import { getDbPool } from '@/lib/db/pool'
import { findCandidatesWithDiagnostics, loadBenchmarkDashboard, loadRuleBundle, runGoldenBenchmark } from '@/modules/matching'
import { loadRuleEffectiveness } from '@/modules/rules'
import { publishRuleVersionQuietly } from '../helpers/ruleVersions'
import { lockTeardown } from '../helpers/teardownLock'

type Account = User & { collection: 'users' }

// 蓝图阶段 4 第二轮（N4-04 规则有效性 / N4-05 基准闸门），真实数据库、空库自给自足：
// 规则有效性按每行最新人工结论区分「确认」与「推翻」；黄金基准与后台视图同源；没有权限的账号 403。
// 发布前仿真（N4-03）在清单第 139 节改成留档、入队、带发布门槛之后，用例挪到 ruleSimulation.int.spec.ts
describe('规则有效性与基准闸门', () => {
  let payload: Payload
  const marker = `int-sim-${Date.now().toString(36)}`
  const ids = { customer: '', otherCustomer: '', otherStored: '', otherBom: '', engineer: '', plain: '', auditor: '', scopedRole: '', material: '', stored: '', bom: '', live: '', draft: '', rule: '', run: '', truth: '', otherTruth: '', otherMaterial: '' }
  const rows: Record<string, string> = {}
  const candidates: Record<string, string> = {}
  const userIds: string[] = []
  const accounts = {} as Record<'engineer' | 'plain' | 'auditor' | 'scoped', Account>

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
    ids.customer = String((await payload.create({ collection: 'customers', data: { name: `${marker}-cust`, code: `${marker}-C`, status: 'active' }, overrideAccess: true })).id)
    const makeUser = async (key: 'engineer' | 'plain' | 'auditor', role: 'engineer' | 'user' | 'auditor') => {
      const created = await payload.create({
        collection: 'users',
        data: { email: `${marker}-${key}@autobom.test`, username: `${marker}-${key}`, password: 'TestPassword123!', role: await roleId(payload, role), status: 'active', _verified: true, accessibleCustomers: [ids.customer] },
        overrideAccess: true,
      })
      userIds.push(String(created.id))
      accounts[key] = { ...(await payload.findByID({ collection: 'users', id: created.id, depth: 0, overrideAccess: true })), collection: 'users' } as Account
      return String(created.id)
    }
    ids.engineer = await makeUser('engineer', 'engineer')
    ids.plain = await makeUser('plain', 'user')
    ids.auditor = await makeUser('auditor', 'auditor')
    // 有规则读权限、但数据范围只有本客户的账号：内置 engineer 的范围是 all，验证不了「范围外」
    ids.scopedRole = String(
      (
        await payload.create({
          collection: 'roles',
          data: { name: `仿真范围验证 ${marker}`, code: `sim-scoped-${marker}`, permissions: ['rules.read', 'bom.read'], dataScope: 'customers', isSystem: false, status: 'active' },
          overrideAccess: true,
        })
      ).id,
    )
    {
      const created = await payload.create({
        collection: 'users',
        data: { email: `${marker}-scoped@autobom.test`, username: `${marker}-scoped`, password: 'TestPassword123!', role: ids.scopedRole, status: 'active', _verified: true, accessibleCustomers: [ids.customer] },
        overrideAccess: true,
      })
      userIds.push(String(created.id))
      accounts.scoped = { ...(await payload.findByID({ collection: 'users', id: created.id, depth: 0, overrideAccess: true })), collection: 'users' } as Account
    }

    ids.material = String(
      (
        await payload.create({
          collection: 'materials',
          data: { materialCode: `${marker}-M`, normalizedName: '贴片电阻 10kΩ 0603', manufacturer: 'YAGEO', manufacturerPN: `SIM-${marker}`, category: '电阻', defaultPackage: '0603', lifecycleStatus: 'active', isActive: true },
          overrideAccess: true,
        })
      ).id,
    )
    ids.stored = String(
      (
        await payload.create({
          collection: 'stored-files',
          data: { filename: `${marker}.xlsx`, originalFilename: `${marker}.xlsx`, size: 64, sha256: `sha-${marker}`, storageKey: `int/${marker}.xlsx`, bucket: 'autobom', sourceType: 'bom' },
          overrideAccess: true,
        })
      ).id,
    )
    ids.bom = String(
      (
        await payload.create({
          collection: 'bom-files',
          data: { file: ids.stored, customer: ids.customer, versionLabel: `${marker}.xlsx`, hash: `hash-${marker}`, parseStatus: 'completed', rowCount: 3 },
          overrideAccess: true,
        })
      ).id,
    )
    // 另一个客户名下的 BOM：存在、解析完成，但不在上面三个账号的客户范围内
    ids.otherCustomer = String((await payload.create({ collection: 'customers', data: { name: `${marker}-cust-other`, code: `${marker}-O`, status: 'active' }, overrideAccess: true })).id)
    ids.otherStored = String(
      (
        await payload.create({
          collection: 'stored-files',
          data: { filename: `${marker}-other.xlsx`, originalFilename: `${marker}-other.xlsx`, size: 64, sha256: `sha-${marker}-other`, storageKey: `int/${marker}-other.xlsx`, bucket: 'autobom', sourceType: 'bom' },
          overrideAccess: true,
        })
      ).id,
    )
    ids.otherBom = String(
      (await payload.create({ collection: 'bom-files', data: { file: ids.otherStored, customer: ids.otherCustomer, versionLabel: `${marker}-other.xlsx`, hash: `hash-${marker}-other`, parseStatus: 'completed', rowCount: 1 }, overrideAccess: true })).id,
    )

    // 线上版本：三类规则齐全才能过发布门槛；它的分类规则类别设成「电容」，对电阻行不起作用。
    // 草稿版本：一条「电阻」分类规则 → 同一份 BOM 上应多出规则命中
    ids.live = String(
      (await payload.create({ collection: 'rule-versions', data: { versionCode: `${marker}-live`, status: 'draft', hash: `${marker}-live` }, overrideAccess: true })).id,
    )
    ids.draft = String(
      (await payload.create({ collection: 'rule-versions', data: { versionCode: `${marker}-draft`, status: 'draft', hash: `${marker}-draft` }, overrideAccess: true })).id,
    )
    for (const versionId of [ids.live, ids.draft]) {
      await payload.create({ collection: 'package-rules', data: { ruleVersion: versionId, normalizedPackage: '0603', aliases: [{ value: '0603-2' }], priority: 100, enabled: true }, overrideAccess: true })
      await payload.create({ collection: 'regex-patterns', data: { ruleVersion: versionId, name: `阻值标准化 ${marker}`, pattern: '\\d+[kK]\\d?', flags: 'i', targetField: '阻值标准化', extractType: 'regex', priority: 100, enabled: true }, overrideAccess: true })
    }
    await payload.create({ collection: 'classification-rules', data: { ruleVersion: ids.live, name: `电容分类 ${marker}`, priority: 10, conditions: { keyword: '电容' }, outputs: { category: '电容' }, enabled: true }, overrideAccess: true })
    ids.rule = String(
      (
        await payload.create({
          collection: 'classification-rules',
          data: { ruleVersion: ids.draft, name: `电阻分类 ${marker}`, priority: 10, conditions: { keyword: '电阻' }, outputs: { category: '电阻' }, enabled: true },
          overrideAccess: true,
        })
      ).id,
    )
    // 发布但不让它成为运行采用的版本：它只作模拟的显式基线，收尾要按 ID 删掉
    ids.live = String((await publishRuleVersionQuietly(payload, ids.live)).id)

    // 一条真值记录：签名按「客户名|位号模式|类别|封装」，只命中 R1，期望物料就是上面那个
    ids.truth = String(
      (
        await payload.create({
          collection: 'truth-records',
          data: { customer: ids.customer, refdesPattern: '^R[14]$', inputSignature: `${marker}-cust|^R[14]$|电阻|0603`, category: '电阻', package: '0603', expectedMaterial: ids.material },
          overrideAccess: true,
        })
      ).id,
    )

    // 另一个客户名下、同样命中 R1 的真值记录：客户名 `${marker}-cust-other` 包含本客户名 `${marker}-cust`，
    // 所以真值查询必须按「客户名|」前缀收紧，不能用模糊包含——否则会读到别人的真值
    ids.otherMaterial = String((await payload.create({ collection: 'materials', data: { materialCode: `${marker}-OTHER`, normalizedName: '别人的料', category: '电阻' }, overrideAccess: true })).id)
    ids.otherTruth = String(
      (
        await payload.create({
          collection: 'truth-records',
          data: { customer: ids.otherCustomer, refdesPattern: '^R[14]$', inputSignature: `${marker}-cust-other|^R[14]$|电阻|0603`, category: '电阻', package: '0603', expectedMaterial: ids.otherMaterial },
          overrideAccess: true,
        })
      ).id,
    )

    // 三行：R1 精确 PN 命中（高置信）；R2、R3 无 PN 只靠描述
    for (const [index, spec] of [
      ['r1', 'R1', `SIM-${marker}`, '贴片电阻 10kΩ 0603'],
      ['r2', 'R2', '', '贴片电阻 100kΩ 0603'],
      ['r3', 'R3', '', '定制专用芯片'],
      ['r4', 'R4', '', '客户专用件'],
    ].entries()) {
      const row = await payload.create({
        collection: 'bom-rows',
        data: { bomFile: ids.bom, customer: ids.customer, rowNo: index + 1, refdes: spec[1], manufacturerPN: spec[2], description: spec[3], packageRaw: '0603', qty: 1, currentStatus: 'unprocessed', rawData: {}, normalizedData: { parameterHints: { category: spec[3].includes('芯片') ? 'IC' : '电阻', package: '0603' } } },
        overrideAccess: true,
      })
      rows[spec[0]] = String(row.id)
    }

    // 一次已完成的匹配运行供规则有效性统计：运行绑定草稿版本，候选的 ruleHit 指向草稿版本的规则
    // （统计按 matching_runs.rule_version_id 过滤，运行与规则必须同属一个版本）
    ids.run = String(
      (
        await payload.create({
          collection: 'matching-runs',
          data: { bomFile: ids.bom, customer: ids.customer, ruleVersion: ids.draft, status: 'completed', finishedAt: new Date().toISOString(), stats: { rowCount: 3, matchedRows: 1, pendingRows: 2, successRate: 1 / 3 } },
          overrideAccess: true,
        })
      ).id,
    )
    candidates.r1 = String(
      (
        await payload.create({
          collection: 'matching-candidates',
          data: {
            matchingRun: ids.run,
            bomRow: rows.r1,
            customer: ids.customer,
            material: ids.material,
            rank: 1,
            score: 93,
            matchSource: 'precise',
            reasonSummary: '规则命中',
            scoreBreakdown: { ruleHit: { ruleId: ids.rule, rule: `电阻分类 ${marker}`, category: '电阻', bonus: 6 } },
            reviewStatus: 'pending',
            isSelected: false,
          },
          overrideAccess: true,
        })
      ).id,
    )
    // R2 也挂一条同样命中规则的候选，稍后被人工驳回 → 计入「推翻」
    candidates.r2 = String(
      (
        await payload.create({
          collection: 'matching-candidates',
          data: {
            matchingRun: ids.run,
            bomRow: rows.r2,
            customer: ids.customer,
            material: ids.material,
            rank: 1,
            score: 70,
            matchSource: 'precise',
            reasonSummary: '规则命中',
            scoreBreakdown: { ruleHit: { ruleId: ids.rule, rule: `电阻分类 ${marker}`, category: '电阻', bonus: 6 } },
            reviewStatus: 'pending',
            isSelected: false,
          },
          overrideAccess: true,
        })
      ).id,
    )
  })

  afterAll(async () => {
    // 只删本用例创建的数据，全部按记下来的 ID
    const pool = getDbPool()
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      // 与其它并行用例文件的收尾事务排队执行，不让两边互相等对方锁住的通知行（成因见 helpers/teardownLock.ts）
      await lockTeardown(client)
      await client.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($2::text[])', [userIds, [...Object.values(rows), ...Object.values(candidates), ids.run, ids.bom]])
      await client.query('DELETE FROM bom_row_reviews WHERE bom_row_id = ANY($1::uuid[])', [Object.values(rows)])
      await client.query('DELETE FROM matching_candidates WHERE id = ANY($1::uuid[])', [Object.values(candidates)])
      await client.query('DELETE FROM matching_runs WHERE id = $1::uuid', [ids.run])
      await client.query('DELETE FROM bom_rows WHERE id = ANY($1::uuid[])', [Object.values(rows)])
      await client.query('DELETE FROM bom_files WHERE id = ANY($1::uuid[])', [[ids.bom, ids.otherBom]])
      await client.query('DELETE FROM stored_files WHERE id = ANY($1::uuid[])', [[ids.stored, ids.otherStored]])
      await client.query('DELETE FROM truth_records WHERE id = ANY($1::uuid[])', [[ids.truth, ids.otherTruth]])
      await client.query('DELETE FROM materials WHERE id = ANY($1::uuid[])', [[ids.material, ids.otherMaterial]])
      // 规则按版本整批删（只删本用例建的两个版本下的规则）
      for (const table of ['classification_rules', 'package_rules', 'regex_patterns']) {
        await client.query(`DELETE FROM "${table}" WHERE rule_version_id = ANY($1::uuid[])`, [[ids.live, ids.draft]])
      }
      await client.query('DELETE FROM rule_versions WHERE id = ANY($1::uuid[])', [[ids.live, ids.draft]])
      await client.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [userIds])
      await client.query('DELETE FROM roles WHERE id = $1::uuid', [ids.scopedRole])
      await client.query('DELETE FROM customers WHERE id = ANY($1::uuid[])', [[ids.customer, ids.otherCustomer]])
      await client.query('COMMIT')
    } catch {
      await client.query('ROLLBACK')
    } finally {
      client.release()
    }
  })

  it('黄金基准闸门：12 条锁定样本全部通过，与后台视图同源', async () => {
    const golden = await runGoldenBenchmark()
    expect(golden.gate.passed).toBe(true)
    expect(golden.cases.filter((item) => !item.passed)).toEqual([])

    const dashboard = await loadBenchmarkDashboard(payload, accounts.engineer)
    expect(dashboard.golden.totalCases).toBe(12)
    expect(dashboard.recentRuns.find((run) => run.id === ids.run)?.ruleVersionCode).toBe(`${marker}-draft`)
  })

  it('匹配器真实运行时，规则命中把 ruleId 写进候选的得分明细（规则有效性统计的数据基础）', async () => {
    // 直接调用匹配器，把草稿版本（带「电阻」分类规则）的规则包喂进去。用 R1：精确 PN 命中本用例建的电阻物料，
    // 行类别（电阻）与物料类别一致 → 规则命中加分并把 ruleId 写进得分明细
    const rules = await loadRuleBundle(payload, ids.draft)
    const row = (await payload.findByID({ collection: 'bom-rows', id: rows.r1, depth: 0, overrideAccess: true })) as { manufacturerPN?: string; packageRaw?: string; refdes?: string; description?: string; normalizedData?: unknown }
    const outcome = await findCandidatesWithDiagnostics(payload, row, { customerName: `${marker}-cust`, rules, needGearQuery: true })
    const hits = outcome.candidates
      .map((candidate) => candidate.scoreBreakdown?.ruleHit as Record<string, unknown> | undefined)
      .filter((hit): hit is Record<string, unknown> => Boolean(hit))
    // 先确认确实有规则命中（否则这条用例没有验证价值），再核对每一条都带 ruleId 且指向本版本的规则
    expect(hits.length).toBeGreaterThan(0)
    expect(hits.every((hit) => hit.ruleId === ids.rule)).toBe(true)
  })

  it('规则有效性：命中次数、首选命中、人工确认与人工推翻按每行最新结论区分', async () => {
    // R1 人工确认这条候选；R2 先确认再被「全部驳回」推翻（最新结论为准）
    await payload.create({ collection: 'bom-row-reviews', data: { bomRow: rows.r1, matchingRun: ids.run, customer: ids.customer, action: 'confirm_candidate', selectedCandidate: candidates.r1, selectedMaterial: ids.material, reviewedBy: ids.engineer, reviewedAt: new Date(Date.now() - 60_000).toISOString() }, overrideAccess: true })
    await payload.create({ collection: 'bom-row-reviews', data: { bomRow: rows.r2, matchingRun: ids.run, customer: ids.customer, action: 'confirm_candidate', selectedCandidate: candidates.r2, selectedMaterial: ids.material, reviewedBy: ids.engineer, reviewedAt: new Date(Date.now() - 50_000).toISOString() }, overrideAccess: true })
    await payload.create({ collection: 'bom-row-reviews', data: { bomRow: rows.r2, matchingRun: ids.run, customer: ids.customer, action: 'reject_all', reviewedBy: ids.engineer, reviewedAt: new Date(Date.now() - 40_000).toISOString() }, overrideAccess: true })

    const report = await loadRuleEffectiveness(payload, { ruleVersionId: ids.draft, user: accounts.auditor })
    const rule = report.classificationRules.find((item) => item.ruleId === ids.rule)
    expect(rule).toBeDefined()
    expect(rule?.hitCount).toBe(2)
    expect(rule?.top1HitCount).toBe(2)
    expect(rule?.confirmedCount).toBe(1)
    expect(rule?.overriddenCount).toBe(1)
    expect(rule?.overrideRate).toBeCloseTo(0.5, 10)
    // 按来源汇总：两条候选都是 precise
    expect(report.strategyBreakdown.find((row) => row.source === 'precise')?.overriddenCount).toBe(1)

    // 历史数据只有规则名、没有 ruleId 时按名字兼容；反过来，只有 ruleId、名字写错时也必须命中——证明 ruleId 真的被用上了
    await getDbPool().query("UPDATE matching_candidates SET score_breakdown = jsonb_set(score_breakdown, '{ruleHit,rule}', to_jsonb('名字已被改掉'::text)) WHERE id = $1::uuid", [candidates.r1])
    const byIdOnly = await loadRuleEffectiveness(payload, { ruleVersionId: ids.draft, user: accounts.auditor })
    // R1 靠 ruleId 计入、R2 靠规则名计入：两条都应命中这条规则
    expect(byIdOnly.classificationRules.find((item) => item.ruleId === ids.rule)?.hitCount).toBe(2)
    await getDbPool().query("UPDATE matching_candidates SET score_breakdown = jsonb_set(score_breakdown, '{ruleHit,rule}', to_jsonb($1::text)) WHERE id = $2::uuid", [`电阻分类 ${marker}`, candidates.r1])

    // 不带版本过滤时，同一条规则也查得到
    const all = await loadRuleEffectiveness(payload, { user: accounts.auditor })
    expect(all.classificationRules.find((item) => item.ruleId === ids.rule)?.hitCount).toBe(2)
  })

  it('规则有效性：同一版本内两条同名规则合并成一行，只凭名字的命中归到这一组、不摊到每一条', async () => {
    // 开发库里「电容」跨版本有 6 条同名规则：第一版实现把同名命中总数加到了每一条上（每条都显示全部 3670 次）
    // 这里在草稿版本里再建一条同名规则（关键词不同），然后只按规则名记一条命中（不带 ruleId）
    await payload.create({
      collection: 'classification-rules',
      data: { ruleVersion: ids.draft, name: `同名分类 ${marker}`, priority: 20, conditions: { keyword: '甲' }, outputs: { category: '电阻' }, enabled: true },
      overrideAccess: true,
    })
    await payload.create({
      collection: 'classification-rules',
      data: { ruleVersion: ids.draft, name: `同名分类 ${marker}`, priority: 30, conditions: { keyword: '乙' }, outputs: { category: '电阻' }, enabled: true },
      overrideAccess: true,
    })
    try {
      // R3 挂一条只带规则名、不带 ruleId 的候选
      const byNameOnly = await payload.create({
        collection: 'matching-candidates',
        data: { matchingRun: ids.run, bomRow: rows.r3, customer: ids.customer, material: ids.material, rank: 1, score: 70, matchSource: 'precise', scoreBreakdown: { ruleHit: { rule: `同名分类 ${marker}`, category: '电阻', bonus: 6 } }, reviewStatus: 'pending', isSelected: false },
        overrideAccess: true,
      })
      candidates.r3 = String(byNameOnly.id)
      const report = await loadRuleEffectiveness(payload, { ruleVersionId: ids.draft, user: accounts.auditor })
      // 两条同名规则在表里合并成一行，命中归到这一组、恰好 1 次（不是每条 1 次、也不是 0）
      const twins = report.classificationRules.filter((item) => item.ruleName === `同名分类 ${marker}`)
      expect(twins).toHaveLength(1)
      expect(twins[0].groupSize).toBe(2)
      expect(twins[0].ruleId).toBeNull()
      expect(twins[0].hitCount).toBe(1)
      expect(twins[0].ruleVersionId).toBe(ids.draft)
      // 对照：带 ruleId 的那条（电阻分类）不受影响，仍是 2 次命中
      expect(report.classificationRules.find((item) => item.ruleId === ids.rule)?.hitCount).toBe(2)
    } finally {
      await getDbPool().query('DELETE FROM matching_candidates WHERE id = $1::uuid', [candidates.r3])
      await getDbPool().query('DELETE FROM classification_rules WHERE rule_version_id = $1::uuid AND name = $2', [ids.draft, `同名分类 ${marker}`])
    }
  })

  it('规则有效性与后台视图：没有权限的账号 403，未登录 401', async () => {
    expect(await status(() => loadRuleEffectiveness(payload, { user: accounts.plain }))).toBe(403)
    expect(await status(() => loadRuleEffectiveness(payload, {}))).toBe(401)
    expect(await status(() => loadBenchmarkDashboard(payload, accounts.plain))).toBe(403)
    expect(await status(() => loadBenchmarkDashboard(payload, null))).toBe(401)
  })
})
