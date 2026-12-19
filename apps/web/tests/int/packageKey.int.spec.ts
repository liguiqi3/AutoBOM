// @vitest-environment node
import { mkdtemp, rm } from 'fs/promises'
import { tmpdir } from 'os'
import path from 'path'

import { packageKeyOf } from '@autobom/core'
import ExcelJS from 'exceljs'
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { lockTeardown } from '../helpers/teardownLock'
import { publishRuleVersionQuietly } from '../helpers/ruleVersions'
import config from '@/payload.config'
import { getDbPool } from '@/lib/db/pool'
import { runMatchingForBomFile } from '@/modules/matching'
import { importMaterialsFromCli } from '../../scripts/lib/materialsImport'

// 物料库的封装键（路线图第一组「物料库封装归一」）：真实数据库上核对四件事，都有对照——
// 1. 物料参数的封装键跟着封装走：新建与改封装时由集合的钩子写入，改别的字段不动它，请求里带来的键不被采信
// 2. 物料库整份导入直接写表，自己补上封装键（不经过钩子）
// 3. 匹配按键比封装：行上的 sod-323 连库里的 SOD-323、sod323 都查得到，SOT-23 不在其中；
//    行上的 0603_06 按尺寸码 0603 算；规则里的封装别名按键生效（行上的 sot-23 连库里的 TO-236AB 也查得到）
// 4. 这个库里每一条参数记录的键都与 @autobom/core 现行的算法一致（别的用例建的记录也一并在内）
describe('物料库的封装键：写入与按键匹配', () => {
  let payload: Payload
  const marker = `int-pkey-${Date.now().toString(36)}`
  const ids = { customer: '', stored: '', ruleVersion: '', bom: '', rowZener: '', rowResistor: '', rowTransistor: '', rowNoPackage: '' }
  const importJobs: string[] = []
  const materialIds: string[] = []
  const parameterIds: string[] = []
  let dir = ''

  const makeMaterial = async (data: Record<string, unknown>) => {
    const id = String((await payload.create({ collection: 'materials', data: { lifecycleStatus: 'active', isActive: true, ...data } as never, overrideAccess: true })).id)
    materialIds.push(id)
    return id
  }
  const makeParameter = async (data: Record<string, unknown>) => {
    const created = await payload.create({ collection: 'material-parameters', data: data as never, overrideAccess: true })
    parameterIds.push(String(created.id))
    return created
  }

  beforeAll(async () => {
    payload = await getPayload({ config })
    ids.customer = String((await payload.create({ collection: 'customers', data: { name: `${marker}-A`, code: `${marker}-A`, status: 'active' }, overrideAccess: true })).id)
    ids.stored = String(
      (
        await payload.create({
          collection: 'stored-files',
          data: { filename: `${marker}.xlsx`, originalFilename: `${marker}.xlsx`, size: 64, sha256: marker, storageKey: `int/${marker}.xlsx`, bucket: 'autobom', sourceType: 'bom' },
          overrideAccess: true,
        })
      ).id,
    )

    // 规则版本：本用例的匹配显式传它。封装规则把 TO-236AB 归成 SOT-23；发布要有分类规则，补一条用不上的
    ids.ruleVersion = String((await payload.create({ collection: 'rule-versions', data: { versionCode: `${marker}-v1`, status: 'draft', hash: `${marker}-rv` }, overrideAccess: true })).id)
    await payload.create({
      collection: 'classification-rules',
      data: { ruleVersion: ids.ruleVersion, name: `分立 ${marker}`, priority: 10, conditions: { keyword: '分立占位' }, outputs: { category: '分立' }, enabled: true },
      overrideAccess: true,
    })
    await payload.create({
      collection: 'package-rules',
      data: { ruleVersion: ids.ruleVersion, normalizedPackage: 'SOT-23', aliases: [{ value: 'TO-236AB' }], priority: 100, enabled: true },
      overrideAccess: true,
    })
    await payload.create({
      collection: 'regex-patterns',
      data: { ruleVersion: ids.ruleVersion, name: `res ${marker}`, targetField: '阻值标准化', pattern: '(\\d+R)', flags: 'i', extractType: 'regex', priority: 100, enabled: true },
      overrideAccess: true,
    })
    await publishRuleVersionQuietly(payload, ids.ruleVersion)

    // 参数取 6.3V / 0.27W、331R / 0.25W、40V / 0.25W：与别的用例文件用的组合都不同，并行时不会互相进对方的参数候选
    // 三只稳压管：封装分别是 SOD-323、sod323（同一个封装的两种写法）与 SOT-23（另一个封装）
    const zeners: Array<[string, string]> = [
      ['z1', 'SOD-323'],
      ['z2', 'sod323'],
      ['z3', 'SOT-23'],
    ]
    for (const [suffix, pack] of zeners) {
      const id = await makeMaterial({
        materialCode: `${marker}-M-${suffix}`,
        normalizedName: `稳压二极管 6.3V ${suffix}`,
        manufacturerPN: `${marker}-PN-${suffix}`,
        manufacturer: '示例电子',
        category: '稳压二极管',
        defaultPackage: pack,
      })
      await makeParameter({ material: id, category: '稳压二极管', package: pack, voltage: '6.3V', power: '0.27W' })
    }
    // 两只同阻值、不同尺寸码的电阻
    for (const [suffix, pack] of [['r1', '0603'], ['r2', '0805']] as const) {
      const id = await makeMaterial({ materialCode: `${marker}-M-${suffix}`, normalizedName: `贴片电阻 331Ω ${pack}`, manufacturerPN: `${marker}-PN-${suffix}`, manufacturer: '示例电子', category: '电阻', defaultPackage: pack })
      await makeParameter({ material: id, category: '电阻', package: pack, resistance: '331R', power: '0.25W' })
    }
    // 两只三极管：封装在规则里是同一个（SOT-23 与它的别名 TO-236AB）
    for (const [suffix, pack] of [['t1', 'SOT-23'], ['t2', 'TO-236AB']] as const) {
      const id = await makeMaterial({ materialCode: `${marker}-M-${suffix}`, normalizedName: `三极管 40V ${suffix}`, manufacturerPN: `${marker}-PN-${suffix}`, manufacturer: '示例电子', category: '三极管', defaultPackage: pack })
      await makeParameter({ material: id, category: '三极管', package: pack, voltage: '40V', power: '0.25W' })
    }

    // 一份四行的 BOM：封装只差连字符与大小写、尺寸码加厚度码、规则别名、封装格里是占位符
    const bom = await payload.create({
      collection: 'bom-files',
      data: { file: ids.stored, customer: ids.customer, versionLabel: `${marker}-bom.xlsx`, hash: marker, parseStatus: 'parsed', rowCount: 4 },
      overrideAccess: true,
    })
    ids.bom = String(bom.id)
    const makeRow = async (rowNo: number, data: Record<string, unknown>) =>
      String((await payload.create({ collection: 'bom-rows', data: { bomFile: ids.bom, customer: ids.customer, rowNo, rawData: data, currentStatus: 'parsed', ...data } as never, overrideAccess: true })).id)
    ids.rowZener = await makeRow(1, {
      refdes: 'D1',
      packageRaw: 'sod-323',
      description: '稳压二极管 6.3V',
      normalizedData: { parameterHints: { category: '稳压二极管', package: 'sod-323', voltage: '6.3V', power: '0.27W' } },
    })
    ids.rowResistor = await makeRow(2, {
      refdes: 'R1',
      packageRaw: '0603_06',
      description: '贴片电阻 331Ω',
      normalizedData: { parameterHints: { category: '电阻', package: '0603_06', resistance: '331R', power: '0.25W' } },
    })
    ids.rowTransistor = await makeRow(3, {
      refdes: 'Q1',
      packageRaw: 'sot-23',
      description: '三极管 40V',
      normalizedData: { parameterHints: { category: '三极管', package: 'sot-23', voltage: '40V', power: '0.25W' } },
    })
    // 封装格里是占位符：三只稳压管都按电压、功率查到，封装不算命中
    ids.rowNoPackage = await makeRow(4, {
      refdes: 'D2',
      packageRaw: '/',
      description: '稳压二极管 6.3V',
      normalizedData: { parameterHints: { category: '稳压二极管', package: '/', voltage: '6.3V', power: '0.27W' } },
    })
  }, 60_000)

  afterAll(async () => {
    const client = await getDbPool().connect()
    try {
      await client.query('BEGIN')
      // 与其它并行用例文件的收尾事务排队执行，不让两边互相等对方锁住的行（成因见 helpers/teardownLock.ts）
      await lockTeardown(client)
      // 只删本用例自建的记录，一律按查出来的 ID；准备阶段中途失败时可能还没建出来
      const bomId = [ids.bom].filter(Boolean)
      const rows = bomId.length > 0 ? (await client.query<{ id: string }>('SELECT id FROM bom_rows WHERE bom_file_id = ANY($1::uuid[])', [bomId])).rows.map((row) => row.id) : []
      const runs = bomId.length > 0 ? (await client.query<{ id: string }>('SELECT id FROM matching_runs WHERE bom_file_id = ANY($1::uuid[])', [bomId])).rows.map((row) => row.id) : []
      if (runs.length > 0) await client.query('DELETE FROM matching_candidates WHERE matching_run_id = ANY($1::uuid[])', [runs])
      if (rows.length > 0) {
        await client.query('DELETE FROM matching_candidates WHERE bom_row_id = ANY($1::uuid[])', [rows])
        await client.query('DELETE FROM bom_row_reviews WHERE bom_row_id = ANY($1::uuid[])', [rows])
        await client.query('DELETE FROM bom_rows WHERE id = ANY($1::uuid[])', [rows])
      }
      if (runs.length > 0) await client.query('DELETE FROM matching_runs WHERE id = ANY($1::uuid[])', [runs])
      // 物料按原编号查出 ID（导入的那一批是直接写表建的，没有留 ID；带字母的原编号换不出 AB 编号，
      // 导入时分配的是顺序号，所以要按 legacy_code 找——按原编号找 material_code 一条也找不到，这一批就清不掉）
      const imported = (await client.query<{ id: string }>('SELECT id FROM materials WHERE legacy_code = ANY($1::text[])', [[`${marker}-IM1`, `${marker}-IM2`, `${marker}-IM3`, `${marker}-IM4`]])).rows.map((row) => row.id)
      const materials = [...materialIds, ...imported]
      const targets = [ids.customer, ids.bom, ids.ruleVersion, ...importJobs, ...materialIds].filter(Boolean)
      await client.query('DELETE FROM audit_logs WHERE target_id = ANY($1::text[])', [targets])
      if (materials.length > 0) {
        await client.query('DELETE FROM material_aliases WHERE material_id = ANY($1::uuid[])', [materials])
        await client.query('DELETE FROM material_parameters WHERE material_id = ANY($1::uuid[])', [materials])
        await client.query('DELETE FROM materials WHERE id = ANY($1::uuid[])', [materials])
      }
      if (ids.ruleVersion) {
        await client.query('DELETE FROM classification_rules WHERE rule_version_id = $1::uuid', [ids.ruleVersion])
        await client.query('DELETE FROM package_rules WHERE rule_version_id = $1::uuid', [ids.ruleVersion])
        await client.query('DELETE FROM regex_patterns WHERE rule_version_id = $1::uuid', [ids.ruleVersion])
        await client.query('DELETE FROM rule_versions WHERE id = $1::uuid', [ids.ruleVersion])
      }
      if (importJobs.length > 0) {
        await client.query('DELETE FROM staging_material_records WHERE import_job_id = ANY($1::uuid[])', [importJobs])
        await client.query('DELETE FROM import_jobs WHERE id = ANY($1::uuid[])', [importJobs])
      }
      if (bomId.length > 0) await client.query('DELETE FROM bom_files WHERE id = ANY($1::uuid[])', [bomId])
      if (ids.stored) await client.query('DELETE FROM stored_files WHERE id = $1::uuid', [ids.stored])
      if (ids.customer) await client.query('DELETE FROM customers WHERE id = $1::uuid', [ids.customer])
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined)
      throw error
    } finally {
      client.release()
    }
    if (dir) await rm(dir, { recursive: true, force: true })
  })

  const keyOf = async (parameterId: string) => {
    const client = await getDbPool().connect()
    try {
      return String((await client.query<{ package_key: string | null }>('SELECT package_key FROM material_parameters WHERE id = $1::uuid', [parameterId])).rows[0]?.package_key)
    } finally {
      client.release()
    }
  }

  it('封装键跟着封装走：新建时由钩子写入；改封装时重算；改别的字段不动；请求里带来的键不被采信', async () => {
    const owner = materialIds[0]!
    const created = await makeParameter({ material: owner, category: '稳压二极管', package: ' sot-23-5 ', voltage: '6.3V', power: '0.27W' })
    // 首尾空白去掉、连字符去掉：五脚的 SOT-23-5 的键是 SOT235
    expect(created.packageKey).toBe('SOT235')
    expect(String(created.package).trim()).toBe('sot-23-5')
    expect(await keyOf(String(created.id))).toBe('SOT235')

    // 建的时候夹带一个键：按封装重算，不采信
    const forged = await makeParameter({ material: owner, category: '稳压二极管', package: 'SOD-123', packageKey: 'FORGED', voltage: '6.3V', power: '0.27W' })
    expect(forged.packageKey).toBe('SOD123')

    // 改封装：键重算
    const repackaged = await payload.update({ collection: 'material-parameters', id: forged.id, data: { package: 'SOT-89-3' }, overrideAccess: true })
    expect(repackaged.packageKey).toBe('SOT893')
    expect(await keyOf(String(forged.id))).toBe('SOT893')
    // 改别的字段：键不变
    const repowered = await payload.update({ collection: 'material-parameters', id: forged.id, data: { power: '0.5W' }, overrideAccess: true })
    expect(repowered.packageKey).toBe('SOT893')
    // 只提交一个键、不带封装：也不采信，仍是按封装算出来的那一个
    const forgedUpdate = await payload.update({ collection: 'material-parameters', id: forged.id, data: { packageKey: 'FORGED-AGAIN' }, overrideAccess: true })
    expect(forgedUpdate.packageKey).toBe('SOT893')
    expect(await keyOf(String(forged.id))).toBe('SOT893')

    // 没有封装的写法：键是空串
    const none = await makeParameter({ material: owner, category: '稳压二极管', package: 'no_package', voltage: '6.3V', power: '0.27W' })
    expect(none.packageKey).toBe('')
    expect(await keyOf(String(none.id))).toBe('')
  })

  it('物料库整份导入直接写表，自己补上封装键；封装原文照旧保留', async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'autobom-package-key-'))
    const file = path.join(dir, 'materials.xlsx')
    const workbook = new ExcelJS.Workbook()
    const sheet = workbook.addWorksheet('物料库')
    sheet.addRow(['物料编码', '物料名称', '制造商零件编号', '类别', '封装'])
    sheet.addRow([`${marker}-IM1`, '稳压二极管 6.3V', `${marker}-IPN-1`, '稳压二极管', 'SOT-23-5'])
    sheet.addRow([`${marker}-IM2`, '稳压二极管 6.3V', `${marker}-IPN-2`, '稳压二极管', 'sod-323'])
    sheet.addRow([`${marker}-IM3`, '贴片电阻 331Ω', `${marker}-IPN-3`, '电阻', '0603_06'])
    sheet.addRow([`${marker}-IM4`, '集成电路', `${marker}-IPN-4`, '集成电路', '/'])
    await workbook.xlsx.writeFile(file)

    const result = await importMaterialsFromCli(file, 'pg-upsert')
    importJobs.push(result.importJob)
    expect(result).toMatchObject({ committed: 4, total: 4 })

    const client = await getDbPool().connect()
    try {
      // 带字母的原编号换不出 AB 编号：导入时分配顺序号（AB9 开头的 11 位数字），原编号留在 legacy_code（清单第 194 节）
      const rows = await client.query<{ material_code: string; legacy_code: string | null; package: string | null; package_key: string | null }>(
        `SELECT m.material_code, m.legacy_code, p.package, p.package_key
           FROM materials m JOIN material_parameters p ON p.material_id = m.id
          WHERE m.legacy_code = ANY($1::text[]) ORDER BY m.legacy_code`,
        [[`${marker}-IM1`, `${marker}-IM2`, `${marker}-IM3`, `${marker}-IM4`]],
      )
      expect(rows.rows.map((row) => [row.legacy_code, row.material_code, row.package, row.package_key])).toEqual([
        [`${marker}-IM1`, expect.stringMatching(/^AB9[0-9]{10}$/), 'SOT-23-5', 'SOT235'],
        [`${marker}-IM2`, expect.stringMatching(/^AB9[0-9]{10}$/), 'sod-323', 'SOD323'],
        [`${marker}-IM3`, expect.stringMatching(/^AB9[0-9]{10}$/), '0603_06', '0603'],
        [`${marker}-IM4`, expect.stringMatching(/^AB9[0-9]{10}$/), '/', ''],
      ])
      // 四只是四只：顺序号各不相同
      expect(new Set(rows.rows.map((row) => row.material_code)).size).toBe(4)
      // 再导一遍：参数记录重建，键照样都在
      const second = await importMaterialsFromCli(file, 'pg-upsert')
      importJobs.push(second.importJob)
      const again = await client.query<{ n: string; keyed: string }>(
        `SELECT count(*)::text AS n, count(*) FILTER (WHERE p.package_key IS NOT NULL AND p.package_key <> '')::text AS keyed
           FROM materials m JOIN material_parameters p ON p.material_id = m.id
          WHERE m.legacy_code = ANY($1::text[]) AND p.package <> '/'`,
        [[`${marker}-IM1`, `${marker}-IM2`, `${marker}-IM3`]],
      )
      expect(again.rows[0]).toEqual({ n: '3', keyed: '3' })
    } finally {
      client.release()
    }
  }, 60_000)

  it('匹配按键比封装：只差写法的查得到，另一个封装的不在其中，尺寸码加厚度码按尺寸码算，规则别名按键生效', async () => {
    const result = await runMatchingForBomFile(payload, { bomFileId: ids.bom, customerId: ids.customer, ruleVersionId: ids.ruleVersion, matchingProfileId: 'default' })
    const candidatesOf = (rowId: string) => result.candidatesByRow.get(rowId) ?? []
    // 物料 ID → 建料时的后缀（z1、z2 …），断言里写后缀
    const codeById = new Map<string, string>()
    for (const suffix of ['z1', 'z2', 'z3', 'r1', 'r2', 't1', 't2']) {
      const found = await payload.find({ collection: 'materials', where: { materialCode: { equals: `${marker}-M-${suffix}` } }, limit: 1, depth: 0, overrideAccess: true })
      codeById.set(String(found.docs[0]!.id), suffix)
    }
    const suffixOf = (candidate: { material: unknown }) => codeById.get(String(candidate.material))
    const packageExactOf = (candidate: { scoreBreakdown?: Record<string, unknown> }) =>
      (candidate.scoreBreakdown?.tieBreak as { packageExact?: boolean } | undefined)?.packageExact
    const specPackageOf = (candidate: { scoreBreakdown?: Record<string, unknown> }) =>
      (candidate.scoreBreakdown?.spec as { package?: string } | undefined)?.package

    // 稳压管：行上的 sod-323 连库里的 SOD-323 与 sod323 两只都查到，SOT-23 的那一只不在其中。
    // 58 + 封装、电压、功率三个关参 × 9 + 类别 8 = 93，封装加分 4 = 97
    const zeners = candidatesOf(ids.rowZener)
    expect(zeners.map((candidate) => [suffixOf(candidate), candidate.score, candidate.matchSource])).toEqual([
      ['z1', 97, 'precise'],
      ['z2', 97, 'precise'],
    ])
    for (const candidate of zeners) {
      // 类别不是关参：封装、电压、功率三个提示全部命中
      expect(candidate.scoreBreakdown?.matchedParameters).toBe(3)
      expect(candidate.scoreBreakdown?.effectiveParameters).toBe(3)
      expect(candidate.reasonSummary).toContain('3/3')
      expect(packageExactOf(candidate)).toBe(true)
      expect(specPackageOf(candidate)).toBe('SOD323')
      expect(candidate.scoreBreakdown?.packageMatch).toMatchObject({ row: 'SOD-323', bonus: 4 })
    }
    // 电阻：行上的 0603_06 按尺寸码 0603 算，只有 0603 的那一只；0805 的不在其中
    expect(candidatesOf(ids.rowResistor).map((candidate) => [suffixOf(candidate), candidate.score])).toEqual([['r1', 97]])
    // 三极管：规则把 TO-236AB 归成 SOT-23，两只都是同一个封装，规格里的封装取规范键，不算并列
    const transistors = candidatesOf(ids.rowTransistor)
    expect(transistors.map((candidate) => [suffixOf(candidate), candidate.score])).toEqual([
      ['t1', 97],
      ['t2', 97],
    ])
    expect(transistors.map(specPackageOf)).toEqual(['SOT23', 'SOT23'])
    expect(transistors.every((candidate) => !candidate.evidence?.some((item) => item.kind === 'tied'))).toBe(true)
    // 封装格里是占位符：三只稳压管都按电压与功率查到，封装不算命中（58 + 2 × 9 + 8 = 84），没有封装加分
    const noPackage = candidatesOf(ids.rowNoPackage)
    expect(noPackage.map(suffixOf).sort()).toEqual(['z1', 'z2', 'z3'])
    expect(noPackage.every((candidate) => candidate.score === 84)).toBe(true)
    expect(noPackage.every((candidate) => packageExactOf(candidate) === false)).toBe(true)
    expect(noPackage.every((candidate) => candidate.scoreBreakdown?.packageMatch === undefined)).toBe(true)
  }, 60_000)

  it('这个库里每一条参数记录的封装键都与现行的算法一致', async () => {
    const client = await getDbPool().connect()
    try {
      const rows = await client.query<{ package: string | null; package_key: string | null }>('SELECT package, package_key FROM material_parameters')
      const wrong = rows.rows.filter((row) => row.package_key !== packageKeyOf(row.package))
      expect(wrong.map((row) => [row.package, row.package_key])).toEqual([])
      expect(rows.rowCount).toBeGreaterThan(0)
    } finally {
      client.release()
    }
  })
})
