// 发布前仿真的留档与发布门槛（清单第 139 节），真实数据库、空库自给自足。
// 门槛相关的断言都在一个数据库事务里做：改系统设置、试发布、核对，做完整体回滚——
// 系统设置是全局的，提交出去会让同时在跑的别的用例文件发布规则版本时被门槛拦住。
// 注意 Payload 的两条规矩：
//   1. 事务里的某次操作失败时，Payload 会把整个事务回滚掉；所以「期望被拒绝」的那一次发布
//      单独占一个事务，被拒绝之后不在同一个事务里接着做别的事（那样会脱离事务、真的写进库里）；
//   2. 事务里的读取与写入都要带上 req（见 lib/payload/transaction.ts）；req 上没有 payload，调用时用外面的 payload
import { getPayload, type Payload, type PayloadRequest } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import type { ComparisonSummary } from '@autobom/core'

import { roleId } from '../helpers/roles'
import { publishRuleVersionQuietly } from '../helpers/ruleVersions'
import { lockTeardown } from '../helpers/teardownLock'
import { translate } from '@/i18n/dictionaries'
import { localizeApiMessage } from '@/i18n/apiMessages'
import type { RuleSimulation, User } from '@/payload-types'
import config from '@/payload.config'
import { getDbPool } from '@/lib/db/pool'
import { runInTransaction } from '@/lib/payload/transaction'
import { readSystemSettings } from '@/lib/settings'
import { DEFAULT_MATCHING_POLICY, compareRowsOnBothVersions, emptyRuleBundle, loadRuleBundle, loadSimulationBomContexts } from '@/modules/matching'
import {
  RULE_SIMULATION_MAX_BOMS,
  activePublishedVersionId,
  createRuleSimulation,
  evaluatePublishGate,
  failUnfinishedRuleSimulation,
  ruleSetFingerprint,
  runRuleSimulation,
  transitionRuleVersion,
} from '@/modules/rules'
import { insertSimulationRows } from '@/modules/rules/services/simulations/rows'

type Account = User & { collection: 'users' }

class Rollback extends Error {}

describe('发布前仿真的留档与发布门槛', () => {
  let payload: Payload
  const marker = `int-simrec-${Date.now().toString(36)}`
  // 样本物料的阻值：库里没有的零头值。R5 靠「封装 + 阻值」命中这只物料，库里别的电阻也是这个阻值的话，排在前面的是它们
  const resistance = '10.123457R'
  const ids = {
    customer: '', otherCustomer: '', otherStored: '', otherBom: '', stored: '', bom: '', stored2: '', bom2: '', stored3: '', bom3: '',
    admin: '', engineer: '', plain: '', scoped: '', scopedPublisher: '', scopedRole: '', publisherRole: '',
    material: '', parameter: '', profile: '', live: '', active: '', draft: '', draftLost: '', throwaway: '', truth: '', otherTruth: '', otherMaterial: '', rule: '',
  }
  const rows: Record<string, string> = {}
  const rowIds: string[] = []
  const userIds: string[] = []
  const accounts = {} as Record<'admin' | 'engineer' | 'plain' | 'scoped' | 'scopedPublisher', Account>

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
    // 本客户的默认匹配方案：把策略钉在系统默认值上。开发库里可能有改过参数的全局默认方案，
    // 不钉住的话下面按分数与命中数写的断言会随环境变。
    // 例外是「真值期望物料分」：系统默认是不采用（0），这里显式给 96——R4 没有料号、只靠真值的期望物料命中，
    // 下面按匹配率写的断言（基线 60%）都建立在这上面
    ids.profile = String(
      (
        await payload.create({
          collection: 'matching-profiles',
          data: { name: `仿真默认方案 ${marker}`, code: `sim-${marker}`, customer: ids.customer, isDefault: true, status: 'active', policy: { ...DEFAULT_MATCHING_POLICY, truthExpectedScore: 96 } },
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
      return String(created.id)
    }
    // 两个自建的角色：数据范围都只有本客户的账号——一个只读，一个能发布规则。
    // 内置 engineer 的范围是 all，验证不了「范围外」
    ids.scopedRole = String(
      (
        await payload.create({
          collection: 'roles',
          data: { name: `仿真只读 ${marker}`, code: `sim-ro-${marker}`, permissions: ['rules.read', 'bom.read'], dataScope: 'customers', isSystem: false, status: 'active' },
          overrideAccess: true,
        })
      ).id,
    )
    ids.publisherRole = String(
      (
        await payload.create({
          collection: 'roles',
          data: { name: `仿真发布 ${marker}`, code: `sim-pub-${marker}`, permissions: ['rules.publish', 'bom.read'], dataScope: 'customers', isSystem: false, status: 'active' },
          overrideAccess: true,
        })
      ).id,
    )
    ids.admin = await makeUser('admin', await roleId(payload, 'admin'))
    ids.engineer = await makeUser('engineer', await roleId(payload, 'engineer'))
    ids.plain = await makeUser('plain', await roleId(payload, 'user'))
    ids.scoped = await makeUser('scoped', ids.scopedRole)
    ids.scopedPublisher = await makeUser('scopedPublisher', ids.publisherRole)

    ids.material = String(
      (
        await payload.create({
          collection: 'materials',
          data: { materialCode: `${marker}-M`, normalizedName: '贴片电阻 10kΩ 0603', manufacturer: 'YAGEO', manufacturerPN: `SIM-${marker}`, category: '电阻', defaultPackage: '0603', lifecycleStatus: 'active', isActive: true },
          overrideAccess: true,
        })
      ).id,
    )
    // 这条参数记录带封装与阻值：R5 靠它命中——封装对得上（要规则里的别名认得客户的代号）再加阻值，才够两个提示；
    // 阻值是数值参数，参数候选至少要对上一项数值参数（只对上封装与公差的不算）
    ids.parameter = String(
      (
        await payload.create({
          collection: 'material-parameters',
          data: { material: ids.material, category: '电阻', package: '0603', packageKey: '0603', resistance },
          overrideAccess: true,
        })
      ).id,
    )
    expect((await payload.count({ collection: 'material-parameters', where: { resistance: { equals: resistance } }, overrideAccess: true })).totalDocs).toBe(1)
    const makeBom = async (suffix: string, customerId: string, count: number) => {
      const stored = String(
        (
          await payload.create({
            collection: 'stored-files',
            data: { filename: `${marker}${suffix}.xlsx`, originalFilename: `${marker}${suffix}.xlsx`, size: 64, sha256: `sha-${marker}${suffix}`, storageKey: `int/${marker}${suffix}.xlsx`, bucket: 'autobom', sourceType: 'bom' },
            overrideAccess: true,
          })
        ).id,
      )
      const bom = String(
        (
          await payload.create({
            collection: 'bom-files',
            data: { file: stored, customer: customerId, versionLabel: `${marker}${suffix}.xlsx`, hash: `hash-${marker}${suffix}`, parseStatus: 'completed', rowCount: count },
            overrideAccess: true,
          })
        ).id,
      )
      return { stored, bom }
    }
    ;({ stored: ids.stored, bom: ids.bom } = await makeBom('', ids.customer, 5))
    ;({ stored: ids.stored2, bom: ids.bom2 } = await makeBom('-2', ids.customer, 1))
    ;({ stored: ids.stored3, bom: ids.bom3 } = await makeBom('-3', ids.customer, 1))
    ids.otherCustomer = String((await payload.create({ collection: 'customers', data: { name: `${marker}-cust-other`, code: `${marker}-O`, status: 'active' }, overrideAccess: true })).id)
    ;({ stored: ids.otherStored, bom: ids.otherBom } = await makeBom('-other', ids.otherCustomer, 1))

    // 五个规则版本，三类规则都齐全（齐全是发布门槛的前提）。
    // 封装别名 P06 → 0603 决定 R5 认不认得出封装（P06 是客户自己的代号）：
    //   基线版本、主草稿带着这条别名，R5 命中参数记录；
    //   「丢命中的草稿」的封装规则是另一只封装（没有 P06 这条别名），R5 的封装对不上，去掉封装只按阻值查得到、
    //   命中的提示不够两个——这一行丢掉命中。
    // 分类规则的类别：基线版本是「电容」，两份草稿是「电阻」（主草稿因此给物料加一次规则分，R5 的分值变化）。
    // 规则只会加别名、加分，不会让原本命中的行丢掉：所以「丢失命中」只能来自草稿比基线少了东西
    const makeRules = async (versionId: string, options: { normalizedPackage: string; alias: string; category: string; suffix: string }) => {
      await payload.create({
        collection: 'package-rules',
        data: { ruleVersion: versionId, normalizedPackage: options.normalizedPackage, aliases: [{ value: options.alias }], priority: 100, enabled: true },
        overrideAccess: true,
      })
      await payload.create({
        collection: 'regex-patterns',
        data: { ruleVersion: versionId, name: `阻值标准化 ${options.suffix}`, pattern: '\\d+[kK]\\d?', flags: 'i', targetField: '阻值标准化', extractType: 'regex', priority: 100, enabled: true },
        overrideAccess: true,
      })
      return String(
        (
          await payload.create({
            collection: 'classification-rules',
            data: { ruleVersion: versionId, name: `${options.category}分类 ${options.suffix}`, priority: 10, conditions: { keyword: options.category }, outputs: { category: options.category }, enabled: true },
            overrideAccess: true,
          })
        ).id,
      )
    }
    const makeVersion = async (key: string) =>
      String((await payload.create({ collection: 'rule-versions', data: { versionCode: `${marker}-${key}`, status: 'draft', hash: `${marker}-${key}` }, overrideAccess: true })).id)
    ids.live = await makeVersion('live')
    ids.active = await makeVersion('active')
    ids.draft = await makeVersion('draft')
    ids.draftLost = await makeVersion('draftLost')
    ids.throwaway = await makeVersion('throwaway')
    await makeRules(ids.live, { normalizedPackage: '0603', alias: 'P06', category: '电容', suffix: `${marker}-live` })
    await makeRules(ids.active, { normalizedPackage: '0603', alias: 'P06', category: '电容', suffix: `${marker}-active` })
    ids.rule = await makeRules(ids.draft, { normalizedPackage: '0603', alias: 'P06', category: '电阻', suffix: `${marker}-draft` })
    await makeRules(ids.draftLost, { normalizedPackage: '0805', alias: 'P08', category: '电阻', suffix: `${marker}-lost` })
    await makeRules(ids.throwaway, { normalizedPackage: '0603', alias: 'P06', category: '电容', suffix: `${marker}-throwaway` })
    // 这一份只是用来核对「已发布的版本不能仿真」；发布时间极早，不成为运行采用的版本
    await publishRuleVersionQuietly(payload, ids.live)

    // 真值记录：签名按「客户名|位号模式|类别|封装」，只命中 R1 与 R4，期望物料就是上面那个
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

    // 五行：R1 精确 PN 命中；R2、R3 两个版本都查不到候选；R4 没有料号、靠真值命中；
    // R5 的封装是客户自己的代号 P06，只靠「别名 + 阻值」命中参数记录（描述里不带任何能匹配的文字）
    const rowSpecs: Array<[string, string, string, string, Record<string, string>]> = [
      ['R1', `SIM-${marker}`, '贴片电阻 10kΩ 0603', '0603', { category: '电阻', package: '0603' }],
      ['R2', '', '贴片电阻 100kΩ 0603', '0603', { category: '电阻', package: '0603' }],
      ['R3', '', '定制专用芯片', '0603', { category: 'IC', package: '0603' }],
      ['R4', '', '客户专用件', '0603', { category: '电阻', package: '0603' }],
      ['R5', '', '客户专用五号', 'P06', { category: '电阻', package: 'P06', resistance }],
    ]
    for (const [index, spec] of rowSpecs.entries()) {
      const row = await payload.create({
        collection: 'bom-rows',
        data: { bomFile: ids.bom, customer: ids.customer, rowNo: index + 1, refdes: spec[0], manufacturerPN: spec[1], description: spec[2], packageRaw: spec[3], qty: 1, currentStatus: 'unprocessed', rawData: {}, normalizedData: { parameterHints: spec[4] } },
        overrideAccess: true,
      })
      rows[spec[0]] = String(row.id)
      rowIds.push(String(row.id))
    }
    for (const [bomId, refdes] of [
      [ids.bom2, 'C9'],
      [ids.bom3, 'C8'],
      [ids.otherBom, 'X1'],
    ] as const) {
      const row = await payload.create({
        collection: 'bom-rows',
        data: { bomFile: bomId, customer: bomId === ids.otherBom ? ids.otherCustomer : ids.customer, rowNo: 1, refdes, description: '贴片电阻 10kΩ 0603', packageRaw: '0603', qty: 1, currentStatus: 'unprocessed', rawData: {}, normalizedData: { parameterHints: { category: '电阻', package: '0603' } } },
        overrideAccess: true,
      })
      rowIds.push(String(row.id))
    }
  })

  afterAll(async () => {
    // 只删本用例创建的数据，全部按记下来的 ID
    const pool = getDbPool()
    const client = await pool.connect()
    const versions = [ids.live, ids.active, ids.draft, ids.draftLost, ids.throwaway]
    const bomIds = [ids.bom, ids.bom2, ids.bom3, ids.otherBom]
    try {
      await client.query('BEGIN')
      // 与其它并行用例文件的收尾事务排队执行，不让两边互相等对方锁住的通知行（成因见 helpers/teardownLock.ts）
      await lockTeardown(client)
      // 固定样本清单是提交出去的全局设置：按值把那几条审计认出来
      await client.query(
        `DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[])
           OR target_id = ANY($2::text[])
           OR (target_id = 'system-settings' AND after_data::text LIKE '%' || $3::text || '%')`,
        [
          userIds,
          [...rowIds, ...versions, ...bomIds, ids.stored, ids.stored2, ids.stored3, ids.otherStored, ids.truth, ids.otherTruth, ids.parameter, ids.profile, ids.material, ids.otherMaterial, ids.scopedRole, ids.publisherRole, ids.customer, ids.otherCustomer],
          ids.bom2,
        ],
      )
      await client.query('DELETE FROM rule_simulation_rows WHERE simulation_id IN (SELECT id FROM rule_simulations WHERE draft_version_id = ANY($1::uuid[]))', [versions])
      await client.query('DELETE FROM rule_simulations WHERE draft_version_id = ANY($1::uuid[])', [versions])
      await client.query('DELETE FROM bom_row_reviews WHERE bom_row_id = ANY($1::uuid[])', [rowIds])
      await client.query('DELETE FROM matching_candidates WHERE bom_row_id = ANY($1::uuid[])', [rowIds])
      await client.query('DELETE FROM matching_runs WHERE bom_file_id = ANY($1::uuid[])', [bomIds])
      await client.query('DELETE FROM bom_rows WHERE id = ANY($1::uuid[])', [rowIds])
      await client.query('DELETE FROM bom_files WHERE id = ANY($1::uuid[])', [bomIds])
      await client.query('DELETE FROM stored_files WHERE id = ANY($1::uuid[])', [[ids.stored, ids.stored2, ids.stored3, ids.otherStored]])
      await client.query('DELETE FROM truth_records WHERE id = ANY($1::uuid[])', [[ids.truth, ids.otherTruth]])
      await client.query('DELETE FROM material_parameters WHERE id = ANY($1::uuid[])', [[ids.parameter]])
      await client.query('DELETE FROM matching_profiles WHERE id = ANY($1::uuid[])', [[ids.profile]])
      await client.query('DELETE FROM materials WHERE id = ANY($1::uuid[])', [[ids.material, ids.otherMaterial]])
      for (const table of ['classification_rules', 'package_rules', 'regex_patterns']) {
        await client.query(`DELETE FROM "${table}" WHERE rule_version_id = ANY($1::uuid[])`, [versions])
      }
      await client.query('DELETE FROM rule_versions WHERE id = ANY($1::uuid[])', [versions])
      await client.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [userIds])
      await client.query('DELETE FROM roles WHERE id = ANY($1::uuid[])', [[ids.scopedRole, ids.publisherRole]])
      await client.query('DELETE FROM customers WHERE id = ANY($1::uuid[])', [[ids.customer, ids.otherCustomer]])
      await client.query('COMMIT')
    } catch {
      await client.query('ROLLBACK')
    } finally {
      client.release()
    }
  })

  // 在一个事务里做事，做完整体回滚。work 里只能放「会成功」的操作：失败的那一次会让 Payload 把事务回滚掉，
  // 之后的操作就脱离事务了
  const rolledBack = async (work: (req: PayloadRequest) => Promise<void>) => {
    await expect(
      runInTransaction(payload, async (req) => {
        await work(req)
        throw new Rollback()
      }),
    ).rejects.toBeInstanceOf(Rollback)
  }
  const setSettings = (req: PayloadRequest, data: Record<string, unknown>) =>
    payload.updateGlobal({ slug: 'system-settings', data, overrideAccess: true, req })
  // 发布走后台与应用自己的接口同一条路（transitionRuleVersion）：权限核对在它那里，带原因越过也经它带给集合钩子。默认发布主草稿
  const publish = (req: PayloadRequest, overrideReason: string | undefined, versionId: string = ids.draft) =>
    transitionRuleVersion(payload, { id: versionId, status: 'published', user: accounts.admin, overrideReason, req })
  const versionIn = async (req: PayloadRequest, versionId: string) =>
    (await payload.findByID({ collection: 'rule-versions', id: versionId, depth: 0, overrideAccess: true, req })) as {
      status: string
      publishSimulation: string | null
      publishGateOverridden: boolean
      publishGateReason: string | null
    }
  const overrideAudits = async (req: PayloadRequest, versionId: string) =>
    payload.find({ collection: 'audit-logs', where: { and: [{ action: { equals: 'publish_gate_overridden' } }, { targetId: { equals: versionId } }] }, depth: 0, overrideAccess: true, req })
  const recordOf = async (id: string) => (await payload.findByID({ collection: 'rule-simulations', id, depth: 0, overrideAccess: true })) as RuleSimulation
  const storedRowsOf = async (simulationId: string) =>
    payload.find({ collection: 'rule-simulation-rows', where: { simulation: { equals: simulationId } }, limit: 100, depth: 1, overrideAccess: true })
  // 发布门槛只认「基线是此刻运行采用的版本」的仿真。本用例的基线版本不能真的发布出去：那会改变全库运行采用的版本，
  // 并行跑的别的用例文件里没指定版本的匹配就采到它了。做法：在发布事务里把它按正常的发布时间发布，判定就认得它；
  // 事务回滚之后什么都不留。要先发布它、再打开门槛——门槛打开之后，它自己没有仿真也发布不了
  const activateBaseline = (req: PayloadRequest) => payload.update({ collection: 'rule-versions', id: ids.active, data: { status: 'published' }, overrideAccess: true, req })
  // 紧接着做一次自选样本的仿真：基线显式指定为本用例的基线版本，样本只有主 BOM 的五行，几秒内跑完
  const freshSimulation = async (versionId: string = ids.draft) => {
    const created = await createRuleSimulation(payload, { draftVersionId: versionId, baselineVersionId: ids.active, bomFileIds: [ids.bom], user: accounts.admin })
    expect(await runRuleSimulation(payload, created.id)).toBe('completed')
    return recordOf(created.id)
  }
  // 仿真不该留下任何写入：匹配运行、候选、人工结论与行状态前后一致
  const snapshotOfWrites = async () => ({
    runs: (await payload.count({ collection: 'matching-runs', where: { bomFile: { equals: ids.bom } } })).totalDocs,
    candidates: (await payload.count({ collection: 'matching-candidates', where: { bomRow: { in: rowIds } } })).totalDocs,
    reviews: (await payload.count({ collection: 'bom-row-reviews', where: { bomRow: { in: rowIds } } })).totalDocs,
    statuses: (await payload.find({ collection: 'bom-rows', where: { bomFile: { equals: ids.bom } }, sort: 'rowNo', limit: 10, depth: 0, overrideAccess: true })).docs
      .map((row) => row.currentStatus)
      .join(','),
  })

  it('发起仿真：建一条排队中的记录并入队；处理函数跑完回填结果，逐行差异整批写入，全程只读', async () => {
    const before = await snapshotOfWrites()
    const created = await createRuleSimulation(payload, { draftVersionId: ids.draft, baselineVersionId: ids.active, bomFileIds: [ids.bom], user: accounts.admin })
    expect(created.status).toBe('queued')
    expect(created.sampleSource).toBe('custom')
    expect(created.baselineVersionId).toBe(ids.active)
    expect(created.samples.map((sample) => sample.bomFileId)).toEqual([ids.bom])
    expect((await recordOf(created.id)).status).toBe('queued')
    // 入队与建记录在同一个事务里：外箱里有这条任务
    const outbox = await getDbPool().query<{ attempts: number | null }>('select job_options from job_outbox where job_id = $1', [`rule-simulation-${created.id}`])
    expect(outbox.rowCount).toBe(1)

    expect(await runRuleSimulation(payload, created.id)).toBe('completed')
    // 重复派发（即时派发与中继撞上）：已经跑完的记录不再跑第二遍
    expect(await runRuleSimulation(payload, created.id)).toBe('skipped')

    const record = await recordOf(created.id)
    const summary = record.summary as unknown as ComparisonSummary & { diffRows: number; storedRows: number }
    expect(record.status).toBe('completed')
    expect(record.rowCount).toBe(5)
    expect(record.rulesFingerprint).toBe(await ruleSetFingerprint(payload, ids.draft))
    expect(record.requestedBy).toBe(ids.admin)
    expect(record.startedAt).toBeTruthy()
    expect(record.finishedAt).toBeTruthy()
    // 五行里基线版本命中三行（PN、真值、参数），主草稿一样命中三行：匹配率都是 60%。
    // 唯一的差异是 R5——主草稿的「电阻」分类规则给这只物料加了 4 分：一行分值变化，没有丢失命中、没有首选变化
    expect(summary).toMatchObject({ totalRows: 5, baselineMatched: 3, candidateMatched: 3, lost: 0, gained: 0, changed: 0, scoreChanged: 1, unchanged: 4 })
    expect(summary.diffRows).toBe(1)
    expect(summary.storedRows).toBe(1)
    expect(record.lostCount).toBe(0)
    expect(record.changedCount).toBe(0)
    expect(record.baselineRate).toBeCloseTo(60, 4)
    expect(record.candidateRate).toBeCloseTo(60, 4)
    expect(record.rateDelta).toBeCloseTo(0, 4)
    expect(record.gatePassed).toBe(true)
    expect(record.maxRateDrop).toBe((await readSystemSettings(payload, { fresh: true })).ruleSimulationMaxRateDrop)

    // 逐行差异：只有 R5，两边首选是同一只物料，草稿一侧高 4 分；这一行指得回它的 BOM 与 BOM 行
    const stored = await storedRowsOf(created.id)
    expect(stored.totalDocs).toBe(1)
    const only = stored.docs[0]
    expect(only.kind).toBe('score_changed')
    expect(only.rowNo).toBe(5)
    expect(only.refdes).toBe('R5')
    expect(only.description).toBe('客户专用五号')
    expect(String(only.bomRowId)).toBe(rows.R5)
    expect(String((only.bomFile as { id: string }).id)).toBe(ids.bom)
    expect(only.scoreDelta).toBe(4)
    const baseline = only.baseline as { topMaterialId: string; topMaterialCode: string; topScore: number; topSource: string }
    const candidate = only.candidate as { topMaterialId: string; topMaterialCode: string; topScore: number; topSource: string }
    expect(baseline).toMatchObject({ topMaterialId: ids.material, topMaterialCode: `${marker}-M`, topScore: 88, topSource: 'precise' })
    expect(candidate).toMatchObject({ topMaterialId: ids.material, topMaterialCode: `${marker}-M`, topScore: 92, topSource: 'precise' })

    expect(await snapshotOfWrites()).toEqual(before)
  })

  it('草稿比基线少一条封装别名：靠它命中的那一行丢掉命中，匹配率从 60% 掉到 40%，逐行差异标为丢失命中', async () => {
    const record = await freshSimulation(ids.draftLost)
    expect(record.summary).toMatchObject({ totalRows: 5, baselineMatched: 3, candidateMatched: 2, lost: 1, gained: 0, changed: 0, scoreChanged: 0, unchanged: 4 })
    expect(record.lostCount).toBe(1)
    expect(record.baselineRate).toBeCloseTo(60, 4)
    expect(record.candidateRate).toBeCloseTo(40, 4)
    expect(record.rateDelta).toBeCloseTo(-20, 4)
    // 系统设置里允许的下降默认是 0：这份仿真过不了门槛
    expect(record.gatePassed).toBe(false)

    const stored = await storedRowsOf(record.id)
    expect(stored.totalDocs).toBe(1)
    const only = stored.docs[0]
    expect(only.kind).toBe('lost')
    expect(only.refdes).toBe('R5')
    expect((only.baseline as { topMaterialCode: string }).topMaterialCode).toBe(`${marker}-M`)
    // 草稿一侧没有候选：留下未匹配原因，供界面显示
    expect((only.candidate as { topMaterialId: string | null }).topMaterialId).toBeNull()
  })

  it('真值按「客户名|」签名前缀读到，不会串到名字包含本客户名的另一个客户；期望物料默认只用于核对', async () => {
    // 真值表没有客户名字段，只能按 inputSignature 前缀查；这条用例守住这个口径——
    // 查错字段服务会抛 400；查不到时 R4 就没有真值候选
    const [context] = await loadSimulationBomContexts(payload, [ids.bom])
    expect(context?.rowCount).toBe(5)
    const found = await payload.find({ collection: 'bom-rows', where: { bomFile: { equals: ids.bom } }, sort: 'rowNo', limit: 50, depth: 0, overrideAccess: true })
    const draftBundle = await loadRuleBundle(payload, ids.draft)
    // 系统默认的策略不采用期望物料（分数 0）：R4 没有 PN，真值对得上也没有候选，真值表只用来核对
    const byDefault = await compareRowsOnBothVersions(payload, {
      rows: found.docs.map((row) => ({ row, context: { ...context!, policy: { version: 1 } } })),
      draftBundle,
      baselineBundle: emptyRuleBundle(),
      maxRateDrop: 0,
    })
    expect(byDefault.rows.find((snap) => snap.rowNo === 4)?.topMaterialId).toBeNull()
    expect(byDefault.truthCheck.counts.candidate.expected_mismatch).toBe(1)
    // 方案里显式给了分数才采用（本客户的默认方案就是这么设的）
    const report = await compareRowsOnBothVersions(payload, {
      rows: found.docs.map((row) => ({ row, context: { ...context!, policy: { version: 1 as const, truthExpectedScore: 96 } } })),
      draftBundle,
      baselineBundle: emptyRuleBundle(),
      maxRateDrop: 0,
    })
    expect(report.rowCount).toBe(5)
    // R1 有精确 PN 命中，真值只做类别确认，依据里没有签名；R2、R3 不在真值里
    const kindsOf = (rowNo: number) => (report.rows.find((snap) => snap.rowNo === rowNo)?.evidence ?? []).map((item) => item.kind)
    expect(kindsOf(1)).toContain('truth')
    expect(kindsOf(2)).not.toContain('truth')
    expect(kindsOf(3)).not.toContain('truth')
    // R4 没有 PN、只能靠真值命中：首选是真值候选，依据里带命中的签名——必须是本客户的签名。
    // 查询若按模糊包含（而非「客户名|」前缀），另一个客户（名字包含本客户名）的真值也会被读进来
    const r4 = report.rows.find((snap) => snap.rowNo === 4)
    expect(r4?.topMaterialId).toBe(ids.material)
    expect(r4?.topSource).toBe('truth')
    const r4Signature = (r4?.evidence ?? []).find((item) => item.kind === 'truth' && item.detail)?.detail ?? ''
    expect(r4Signature).toContain(`${marker}-cust|`)
    expect(r4Signature).not.toContain(`${marker}-cust-other|`)
  })

  it('默认样本与基线：没有自选时取当前用户够得着的最近三份，基线取此刻运行采用的版本；超过份数上限 422', async () => {
    // 范围只有本客户的账号：最近三份就是本客户的三份 BOM（此刻最新的三份），别的客户的不在其中
    const created = await createRuleSimulation(payload, { draftVersionId: ids.draft, user: accounts.scopedPublisher })
    expect(created.sampleSource).toBe('latest')
    expect([...created.samples.map((sample) => sample.bomFileId)].sort()).toEqual([ids.bom, ids.bom2, ids.bom3].sort())
    expect(created.baselineVersionId).toBe(await activePublishedVersionId(payload))
    expect(await runRuleSimulation(payload, created.id)).toBe('completed')
    const record = await recordOf(created.id)
    expect(record.rowCount).toBe(7)
    expect((record.samples as unknown as Array<{ comparedRows: number }>).reduce((sum, sample) => sum + sample.comparedRows, 0)).toBe(7)

    const tooMany = Array.from({ length: RULE_SIMULATION_MAX_BOMS + 1 }, (_, index) => `0000000${index}-0000-4000-8000-000000000000`.slice(-36))
    expect(await status(() => createRuleSimulation(payload, { draftVersionId: ids.draft, bomFileIds: tooMany, user: accounts.admin }))).toBe(422)
  })

  it('发起仿真的权限与范围：范围外的 BOM 与不存在的同样 404；没有「规则版本：复制合并、发布、归档」权限点的 403；未登录 401；已发布的版本 422', async () => {
    // 存在、但在账号客户范围之外的 BOM：与不存在同样返回 404，不泄露它的存在；
    // 同时确认同一账号用自己范围内的 BOM 是通的，证明 404 来自范围而不是别的失败
    expect(await status(() => createRuleSimulation(payload, { draftVersionId: ids.draft, bomFileIds: ['00000000-0000-4000-8000-000000000000'], user: accounts.scopedPublisher }))).toBe(404)
    expect(await status(() => createRuleSimulation(payload, { draftVersionId: ids.draft, bomFileIds: [ids.otherBom], user: accounts.scopedPublisher }))).toBe(404)
    expect(await status(() => createRuleSimulation(payload, { draftVersionId: ids.draft, bomFileIds: [ids.bom], user: accounts.scopedPublisher }))).toBe('ok')
    // 仿真记录与差异里有样本 BOM 的内容：只有「规则：查看」的账号发起不了，也读不到记录
    expect(await status(() => createRuleSimulation(payload, { draftVersionId: ids.draft, user: accounts.engineer }))).toBe(403)
    expect(await status(() => createRuleSimulation(payload, { draftVersionId: ids.draft, user: accounts.scoped }))).toBe(403)
    expect(await status(() => payload.count({ collection: 'rule-simulations', where: { draftVersion: { equals: ids.draft } }, user: accounts.engineer, overrideAccess: false }))).toBe(403)
    expect(await status(() => payload.count({ collection: 'rule-simulations', where: { draftVersion: { equals: ids.draft } }, user: accounts.scoped, overrideAccess: false }))).toBe(403)
    expect((await payload.count({ collection: 'rule-simulations', where: { draftVersion: { equals: ids.draft } }, user: accounts.admin, overrideAccess: false })).totalDocs).toBeGreaterThan(0)
    // 能发布规则、范围只有本客户的账号：读得到本用例的仿真（样本都属于这个客户）
    expect((await payload.count({ collection: 'rule-simulations', where: { draftVersion: { equals: ids.draft } }, user: accounts.scopedPublisher, overrideAccess: false })).totalDocs).toBeGreaterThan(0)
    expect(await status(() => createRuleSimulation(payload, { draftVersionId: ids.draft, user: accounts.plain }))).toBe(403)
    expect(await status(() => createRuleSimulation(payload, { draftVersionId: ids.draft }))).toBe(401)
    expect(await status(() => createRuleSimulation(payload, { draftVersionId: '00000000-0000-4000-8000-000000000000', user: accounts.admin }))).toBe(404)
    expect(await status(() => createRuleSimulation(payload, { draftVersionId: ids.draft, baselineVersionId: '00000000-0000-4000-8000-000000000000', user: accounts.admin }))).toBe(404)
    expect(await status(() => createRuleSimulation(payload, { draftVersionId: ids.live, user: accounts.admin }))).toBe(422)
  })

  it('发布门槛没开（默认）：没有仿真也能发布，发布不留下仿真相关的字段', async () => {
    const gate = await evaluatePublishGate(payload, ids.throwaway)
    expect(gate.settings.enabled).toBe(false)
    expect(gate.verdict).toEqual({ ok: true, simulationId: null })
    await rolledBack(async (req) => {
      await publish(req, undefined, ids.throwaway)
      const version = await versionIn(req, ids.throwaway)
      expect(version.status).toBe('published')
      expect(version.publishSimulation).toBeNull()
      expect(version.publishGateOverridden).toBe(false)
      expect(version.publishGateReason).toBeNull()
    })
    expect((await payload.findByID({ collection: 'rule-versions', id: ids.throwaway, depth: 0, overrideAccess: true })).status).toBe('draft')
  })

  it('门槛开了、没有任何仿真：拒绝发布，原因说要先做仿真；判定看得到发布事务里刚改的设置', async () => {
    await rolledBack(async (req) => {
      await activateBaseline(req)
      await setSettings(req, { ruleSimulationGateEnabled: true })
      expect((await evaluatePublishGate(payload, ids.throwaway, req)).settings.enabled).toBe(true)
      await expect(publish(req, undefined, ids.throwaway)).rejects.toMatchObject({ status: 422, message: translate('zh', 'adm.ver.gate.missing') })
    })
    // 设置随事务回滚：门槛在库里还是关着的
    expect((await evaluatePublishGate(payload, ids.throwaway)).settings.enabled).toBe(false)
  })

  it('仿真之后规则改过：那份仿真不算数；重新仿真之后能发布，发布依据的仿真记在版本上', async () => {
    await freshSimulation()
    await payload.update({ collection: 'classification-rules', id: ids.rule, data: { priority: 20 }, overrideAccess: true })
    await rolledBack(async (req) => {
      await activateBaseline(req)
      await setSettings(req, { ruleSimulationGateEnabled: true })
      expect(await evaluatePublishGate(payload, ids.draft, req)).toMatchObject({ verdict: { ok: false, code: 'missing' } })
      await expect(publish(req, undefined)).rejects.toMatchObject({ status: 422, message: translate('zh', 'adm.ver.gate.missing') })
    })

    const fresh = await freshSimulation()
    await rolledBack(async (req) => {
      await activateBaseline(req)
      await setSettings(req, { ruleSimulationGateEnabled: true })
      expect(await evaluatePublishGate(payload, ids.draft, req)).toMatchObject({ verdict: { ok: true, simulationId: fresh.id } })
      await publish(req, undefined)
      const version = await versionIn(req, ids.draft)
      expect(version.status).toBe('published')
      expect(version.publishSimulation).toBe(fresh.id)
      expect(version.publishGateOverridden).toBe(false)
      expect(version.publishGateReason).toBeNull()
      // 正常发布不写「越过门槛」的审计
      expect((await overrideAudits(req, ids.draft)).totalDocs).toBe(0)
    })
  })

  it('仿真比的基线不是此刻运行采用的版本（发起时自选了别的基线）：那份仿真不算数，要重新仿真', async () => {
    const created = await createRuleSimulation(payload, { draftVersionId: ids.draftLost, baselineVersionId: ids.throwaway, bomFileIds: [ids.bom], user: accounts.admin })
    expect(created.baselineVersionId).toBe(ids.throwaway)
    expect(await runRuleSimulation(payload, created.id)).toBe('completed')
    await rolledBack(async (req) => {
      await activateBaseline(req)
      await setSettings(req, { ruleSimulationGateEnabled: true })
      const gate = await evaluatePublishGate(payload, ids.draftLost, req)
      expect(gate.simulation?.id).toBe(created.id)
      expect(gate.verdict).toMatchObject({ ok: false, code: 'baseline_changed' })
      await expect(publish(req, undefined, ids.draftLost)).rejects.toMatchObject({ status: 422, message: translate('zh', 'adm.ver.gate.baselineChanged') })
    })
  })

  it('仿真记录上的门槛结论按当时系统设置里允许的下降算：允许 20 个百分点时，下降正好 20 个百分点的仿真算通过', async () => {
    const previous = await readSystemSettings(payload, { fresh: true })
    // 允许的下降是全局设置，仿真在跑的时候才读它：这里要真的提交出去，做完改回来。这期间门槛是关着的，不影响别的用例
    await payload.updateGlobal({ slug: 'system-settings', data: { ruleSimulationMaxRateDrop: 20 }, overrideAccess: true })
    try {
      const lenient = await freshSimulation(ids.draftLost)
      expect(lenient.rateDelta).toBeCloseTo(-20, 4)
      expect(lenient.maxRateDrop).toBe(20)
      expect(lenient.gatePassed).toBe(true)
    } finally {
      await payload.updateGlobal({ slug: 'system-settings', data: { ruleSimulationMaxRateDrop: previous.ruleSimulationMaxRateDrop }, overrideAccess: true })
    }
    // 改回默认的 0 之后，同一份草稿同样的下降：未通过
    const strict = await freshSimulation(ids.draftLost)
    expect(strict.maxRateDrop).toBe(previous.ruleSimulationMaxRateDrop)
    expect(strict.gatePassed).toBe(false)
  })

  it('匹配率下降超过允许的幅度：拒绝并说出下降多少、丢了多少行；正好等于允许的幅度不拦；要越过必须写够字的原因，越过的动作写审计', async () => {
    const sim = await freshSimulation(ids.draftLost)
    expect(sim.lostCount).toBe(1)
    expect(sim.baselineRate).toBeCloseTo(60, 4)
    expect(sim.candidateRate).toBeCloseTo(40, 4)
    const expected = '仿真显示匹配率下降：基线 60.00% → 草稿 40.00%（下降 20.00 个百分点，超过允许的 0 个百分点）；丢失命中 1 行、首选变化 0 行，详见仿真记录。'

    await rolledBack(async (req) => {
      await activateBaseline(req)
      await setSettings(req, { ruleSimulationGateEnabled: true, ruleSimulationMaxRateDrop: 0 })
      const gate = await evaluatePublishGate(payload, ids.draftLost, req)
      expect(gate.verdict).toMatchObject({ ok: false, code: 'rate_drop' })
      expect(gate.simulation?.id).toBe(sim.id)
      await expect(publish(req, undefined, ids.draftLost)).rejects.toMatchObject({ status: 422, message: expected })
    })
    // 接口层按这段中文原文能查出英文与别的语言
    const english = localizeApiMessage(expected, 'en')
    expect(english.localized).toBe(true)
    expect(english.text).toContain('baseline 60.00% → draft 40.00%')
    expect(localizeApiMessage(expected, 'ja').localized).toBe(true)

    // 允许的下降放宽到 20 个百分点：下降正好 20 个百分点，不超过允许的幅度，不拦
    await rolledBack(async (req) => {
      await activateBaseline(req)
      await setSettings(req, { ruleSimulationGateEnabled: true, ruleSimulationMaxRateDrop: 20 })
      expect(await evaluatePublishGate(payload, ids.draftLost, req)).toMatchObject({ verdict: { ok: true, simulationId: sim.id } })
      await publish(req, undefined, ids.draftLost)
    })
    await rolledBack(async (req) => {
      await activateBaseline(req)
      await setSettings(req, { ruleSimulationGateEnabled: true, ruleSimulationMaxRateDrop: 19 })
      expect(await evaluatePublishGate(payload, ids.draftLost, req)).toMatchObject({ verdict: { ok: false, code: 'rate_drop' } })
    })

    // 越过：没写原因不行，写了太短的不行
    await rolledBack(async (req) => {
      await activateBaseline(req)
      await setSettings(req, { ruleSimulationGateEnabled: true })
      await expect(publish(req, '', ids.draftLost)).rejects.toMatchObject({ status: 422, message: expected })
    })
    await rolledBack(async (req) => {
      await activateBaseline(req)
      await setSettings(req, { ruleSimulationGateEnabled: true })
      await expect(publish(req, '好的', ids.draftLost)).rejects.toMatchObject({ status: 422, message: translate('zh', 'adm.ver.gate.overrideReasonRequired') })
    })
    // 写得太长也不行：上限在接口的入参校验里核一次，钩子里再核一次（这里直接调服务，不经接口）
    await rolledBack(async (req) => {
      await activateBaseline(req)
      await setSettings(req, { ruleSimulationGateEnabled: true })
      await expect(publish(req, '长'.repeat(501), ids.draftLost)).rejects.toMatchObject({ status: 422, message: translate('zh', 'adm.ver.gate.overrideReasonRequired') })
    })

    // 写够了原因：发布成功。原因、依据的仿真与「越过」记在版本上，另有一条审计记下原因与当时的数
    const reason = '客户已书面确认这批规则可以上线，丢掉的那一行是旧版本按别名误配出来的。'
    await rolledBack(async (req) => {
      await activateBaseline(req)
      await setSettings(req, { ruleSimulationGateEnabled: true })
      await publish(req, reason, ids.draftLost)
      const version = await versionIn(req, ids.draftLost)
      expect(version.status).toBe('published')
      expect(version.publishGateOverridden).toBe(true)
      expect(version.publishGateReason).toBe(reason)
      expect(version.publishSimulation).toBe(sim.id)
      const audits = await overrideAudits(req, ids.draftLost)
      expect(audits.totalDocs).toBe(1)
      expect(String(audits.docs[0].actor)).toBe(ids.admin)
      expect(audits.docs[0].meta).toMatchObject({ reason })
      expect(audits.docs[0].afterData).toMatchObject({
        versionCode: `${marker}-draftLost`,
        problem: 'rate_drop',
        simulationId: sim.id,
        baselineRate: 60,
        candidateRate: 40,
        lostCount: 1,
        changedCount: 0,
        maxRateDrop: 0,
      })
    })
    // 事务回滚之后：草稿还是草稿，没有越过门槛的审计
    expect((await payload.findByID({ collection: 'rule-versions', id: ids.draftLost, depth: 0, overrideAccess: true })).status).toBe('draft')
    expect((await payload.count({ collection: 'audit-logs', where: { action: { equals: 'publish_gate_overridden' } } })).totalDocs).toBe(0)
  })

  it('固定样本清单：仿真默认用清单里的 BOM；门槛只认用清单做的仿真，别的来源的更新、更差也不算', async () => {
    const previous = await readSystemSettings(payload, { fresh: true })
    // 固定样本清单是全局设置：发起仿真在它自己的事务里读设置，所以这里要真的提交出去，做完改回来。
    // 这期间门槛是关着的，别的用例文件发布规则版本不受影响
    await payload.updateGlobal({ slug: 'system-settings', data: { ruleSimulationSampleBomFiles: [ids.bom2] }, overrideAccess: true })
    try {
      expect((await readSystemSettings(payload, { fresh: true })).ruleSimulationSampleBomIds).toEqual([ids.bom2])
      // 只有自选的仿真（前面为这份草稿做的那一份）：等于没有算数的仿真，原因点明要用清单做
      await rolledBack(async (req) => {
        await activateBaseline(req)
        await setSettings(req, { ruleSimulationGateEnabled: true })
        expect((await evaluatePublishGate(payload, ids.draftLost, req)).settings.presetBomIds).toEqual([ids.bom2])
        await expect(publish(req, undefined, ids.draftLost)).rejects.toMatchObject({ status: 422, message: translate('zh', 'adm.ver.gate.missingPreset') })
      })

      const created = await createRuleSimulation(payload, { draftVersionId: ids.draftLost, baselineVersionId: ids.active, user: accounts.admin })
      expect(created.sampleSource).toBe('preset')
      expect(created.samples.map((sample) => sample.bomFileId)).toEqual([ids.bom2])
      // 记录还在排队：清单做的仿真还没跑完，门槛不放行
      await rolledBack(async (req) => {
        await activateBaseline(req)
        await setSettings(req, { ruleSimulationGateEnabled: true })
        await expect(publish(req, undefined, ids.draftLost)).rejects.toMatchObject({ status: 422, message: translate('zh', 'adm.ver.gate.missingPreset') })
      })
      expect(await runRuleSimulation(payload, created.id)).toBe('completed')
      const presetRecord = await recordOf(created.id)
      expect(presetRecord.rowCount).toBe(1)
      expect(presetRecord.gatePassed).toBe(true)

      // 之后再做一次自选的仿真（更新，而且显示匹配率下降）：门槛只认清单做的那一份，照常放行
      const newerCustom = await freshSimulation(ids.draftLost)
      expect(newerCustom.gatePassed).toBe(false)
      expect(new Date(newerCustom.createdAt ?? 0).getTime()).toBeGreaterThanOrEqual(new Date(presetRecord.createdAt ?? 0).getTime())
      await rolledBack(async (req) => {
        await activateBaseline(req)
        await setSettings(req, { ruleSimulationGateEnabled: true })
        const gate = await evaluatePublishGate(payload, ids.draftLost, req)
        expect(gate.simulation?.id).toBe(created.id)
        expect(gate.verdict).toEqual({ ok: true, simulationId: created.id })
        await publish(req, undefined, ids.draftLost)
        expect((await versionIn(req, ids.draftLost)).publishSimulation).toBe(created.id)
      })
    } finally {
      await payload.updateGlobal({ slug: 'system-settings', data: { ruleSimulationSampleBomFiles: previous.ruleSimulationSampleBomIds }, overrideAccess: true })
    }
    expect((await readSystemSettings(payload, { fresh: true })).ruleSimulationSampleBomIds).toEqual(previous.ruleSimulationSampleBomIds)
  })

  it('样本 BOM 没了、草稿不再是草稿：仿真记为失败，原因记成代码；再跑一次不会把失败改成别的', async () => {
    const gone = await createRuleSimulation(payload, { draftVersionId: ids.throwaway, baselineVersionId: ids.active, bomFileIds: [ids.bom3], user: accounts.admin })
    await payload.delete({ collection: 'bom-rows', where: { bomFile: { equals: ids.bom3 } }, overrideAccess: true })
    await payload.delete({ collection: 'bom-files', id: ids.bom3, overrideAccess: true })
    await expect(runRuleSimulation(payload, gone.id)).rejects.toMatchObject({ code: 'samples_gone' })
    const record = await recordOf(gone.id)
    expect(record.status).toBe('failed')
    expect(record.failureCode).toBe('samples_gone')
    expect(record.errorMessage).toBe('samples_gone')
    expect(await runRuleSimulation(payload, gone.id)).toBe('skipped')
    expect((await recordOf(gone.id)).status).toBe('failed')
  })

  it('任务没能跑完时，记录不会一直停在排队中或运行中：兜底把还没结束的记录置为失败，已经结束的不动', async () => {
    // 不经发起服务建记录：那样会往队列里放一个真的任务，同时在跑的 Worker 会让状态在断言之前就变掉
    const stuck = await payload.create({
      collection: 'rule-simulations',
      data: { draftVersion: ids.draft, baselineVersion: ids.active, status: 'queued', sampleSource: 'custom', samples: [], rulesFingerprint: 'fp', requestedBy: ids.admin },
      overrideAccess: true,
    })
    expect(await failUnfinishedRuleSimulation(payload, String(stuck.id), new Error('worker 崩溃了'))).toBe(true)
    expect(await recordOf(String(stuck.id))).toMatchObject({ status: 'failed', errorMessage: 'worker 崩溃了', failureCode: null })

    // 运行中的也一样，已知的原因照旧记成代码；已经失败的不再改，原因还是原来那一个
    await payload.update({ collection: 'rule-simulations', id: stuck.id, data: { status: 'running' }, overrideAccess: true })
    expect(await failUnfinishedRuleSimulation(payload, String(stuck.id), Object.assign(new Error('samples_gone'), { code: 'samples_gone' }))).toBe(true)
    expect(await recordOf(String(stuck.id))).toMatchObject({ status: 'failed', errorMessage: 'samples_gone', failureCode: 'samples_gone' })
    expect(await failUnfinishedRuleSimulation(payload, String(stuck.id), new Error('迟到的失败事件'))).toBe(false)
    expect(await recordOf(String(stuck.id))).toMatchObject({ status: 'failed', errorMessage: 'samples_gone' })

    // 已经完成的、已经删掉的：什么都不动
    const done = await freshSimulation()
    expect(await failUnfinishedRuleSimulation(payload, done.id, new Error('迟到的失败事件'))).toBe(false)
    expect((await recordOf(done.id)).status).toBe('completed')
    await payload.delete({ collection: 'rule-simulations', id: done.id, overrideAccess: true })
    expect(await failUnfinishedRuleSimulation(payload, done.id, new Error('迟到的失败事件'))).toBe(false)
  })

  it('逐行差异整批写入：一批超过五百行时分几条语句写；删掉仿真记录时差异一并删掉；删掉草稿时它的仿真一并删掉', async () => {
    const owner = await createRuleSimulation(payload, { draftVersionId: ids.throwaway, baselineVersionId: ids.active, bomFileIds: [ids.bom2], user: accounts.admin })
    const side = { topMaterialId: ids.material, topMaterialCode: `${marker}-M`, topScore: 100, topSource: 'precise' as const, topConfidence: 'high' as const, unmatchedReason: null, candidateCount: 1 }
    const total = 1001
    expect(
      await insertSimulationRows(owner.id, Array.from({ length: total }, (_, index) => ({
        bomFileId: ids.bom2,
        bomRowId: '00000000-0000-4000-8000-000000000000',
        rowNo: index + 1,
        refdes: `R${index + 1}`,
        description: '整批写入的核对行',
        kind: 'lost' as const,
        scoreDelta: -100,
        baseline: side,
        candidate: { ...side, topMaterialId: null, topMaterialCode: undefined, topScore: null, topConfidence: null, unmatchedReason: 'no_match_found' as const },
      }))),
    ).toBe(total)
    expect((await payload.count({ collection: 'rule-simulation-rows', where: { simulation: { equals: owner.id } } })).totalDocs).toBe(total)

    // 删掉仿真记录：它的逐行差异一并删掉
    await payload.delete({ collection: 'rule-simulations', id: owner.id, overrideAccess: true })
    expect((await payload.count({ collection: 'rule-simulation-rows', where: { simulation: { equals: owner.id } } })).totalDocs).toBe(0)

    // 删掉草稿：它名下的仿真记录（上一条用例里那份失败的）一并删掉
    expect((await payload.count({ collection: 'rule-simulations', where: { draftVersion: { equals: ids.throwaway } } })).totalDocs).toBe(1)
    await payload.delete({ collection: 'rule-versions', id: ids.throwaway, overrideAccess: true })
    expect((await payload.count({ collection: 'rule-simulations', where: { draftVersion: { equals: ids.throwaway } } })).totalDocs).toBe(0)
  })
})
