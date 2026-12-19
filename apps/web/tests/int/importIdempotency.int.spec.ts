// @vitest-environment node
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import ExcelJS from 'exceljs'
import { getPayload } from 'payload'

import config from '@/payload.config'
import { getDbPool } from '@/lib/db/pool'
import { importMaterialsFromCli } from '../../scripts/lib/materialsImport'
import { importRulesFromCli } from '../../scripts/lib/rulesImport'
import { importTruthFromCli } from '../../scripts/lib/truthImport'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

// 导入命令的幂等性（真实数据库，小样本）：真值表、规则、物料三条命令行导入，同一份文件导入两次都不能让数据变多。
// v0.13.0 之前这三条命令都有问题——真值表每导入一次多出 568 条重复记录、规则重复导入抛校验错误、
// 物料导入（非 fast）在第一条已存在的编码上报错。样本在测试里现场生成，全部带唯一前缀，结束后清理。
// 「导入两次」的几条用例各自放宽到 30 秒：单独跑只要一秒多，但整套集成用例并行、带覆盖率一起跑的时候，
// 真值表那条曾经超过默认的 5 秒（2026-11-28 本地模拟 CI 时超时过一次）
describe('导入命令的幂等性', () => {
  const marker = `INTIDEM-${Date.now().toString(36)}`
  const customer = `${marker}-CUSTOMER`
  // 物料编号用纯数字：导入把工作簿原编号换成 AB 编号（material_code），原文留在 legacy_code，
  // 断言与清理都按 legacy_code 找本用例的物料
  const codePrefix = `${Date.now()}${Math.floor(Math.random() * 9)}`.slice(-10)
  const pool = getDbPool()
  let dir = ''
  let truthFile = ''
  let badFile = ''
  let rulesFile = ''
  let materialsFile = ''
  const hashes: string[] = []

  const scalar = async (sql: string, params: unknown[] = []) => Number((await pool.query<{ n: number }>(sql, params)).rows[0].n)
  const track = async (file: string) => {
    hashes.push(createHash('sha256').update(await readFile(file)).digest('hex'))
    return file
  }
  const truthCount = () => scalar('SELECT count(*)::int AS n FROM truth_records WHERE input_signature LIKE $1', [`${customer}|%`])
  const materialCount = (table: 'materials' | 'material_parameters' | 'material_aliases') =>
    scalar(
      table === 'materials'
        ? 'SELECT count(*)::int AS n FROM materials WHERE legacy_code LIKE $1'
        : `SELECT count(*)::int AS n FROM ${table} WHERE material_id IN (SELECT id FROM materials WHERE legacy_code LIKE $1)`,
      [`${codePrefix}%`],
    )

  const writeMaterials = async (firstName: string) => {
    const workbook = new ExcelJS.Workbook()
    const sheet = workbook.addWorksheet('物料库')
    sheet.addRow(['物料编码', '物料名称', '制造商零件编号', '类别', '制造厂名称', '封装', '生命周期阶段'])
    sheet.addRow([`${codePrefix}1`, firstName, 'INTIDEM-PN-1', '电阻', '示例厂商', '0603', '批量'])
    sheet.addRow([`${codePrefix}2`, '贴片电容 100nF 50V 0603', 'INTIDEM-PN-2', '电容', '示例厂商', '0603', '批量'])
    sheet.addRow([`${codePrefix}3`, '', 'INTIDEM-PN-3', '电容', '示例厂商', '0805', '批量'])
    await workbook.xlsx.writeFile(materialsFile)
  }

  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'autobom-import-idempotency-'))

    // 真值表：4 行里有一行没有签名（校验不通过，只进暂存），另有两行签名相同、备注不同——真实样本里就是这样
    truthFile = path.join(dir, 'truth.xlsx')
    const truth = new ExcelJS.Workbook()
    const truthSheet = truth.addWorksheet('真值表')
    truthSheet.addRow(['客户名', '位号RE', '类别确认', '封装', '备注'])
    truthSheet.addRow([customer, 'R\\d+', '电阻', '0603', 'first'])
    truthSheet.addRow([customer, 'R\\d+', '电阻', '0603', 'same signature, different note'])
    truthSheet.addRow([customer, 'C\\d+', '电容', '0805', ''])
    truthSheet.addRow(['', '', '', '', '没有签名：只进暂存'])
    await truth.xlsx.writeFile(truthFile)
    await track(truthFile)

    // 内容不是表格的文件：用来验证「任务创建之后才失败」的路径
    badFile = path.join(dir, 'broken.xlsx')
    await writeFile(badFile, 'this is not a spreadsheet\n')
    await track(badFile)

    // 文件名里不含 pattern 与 Package：按分类规则导入
    rulesFile = path.join(dir, `intidem-rules-${marker}.json`)
    await writeFile(
      rulesFile,
      JSON.stringify({
        [`${marker}-R1`]: { description: 'contains INTIDEM' },
        [`${marker}-R2`]: { description: 'contains SAMPLE' },
      }),
    )

    materialsFile = path.join(dir, 'materials.xlsx')
    await writeMaterials('贴片电阻 10kΩ 1% 0603')
    await track(materialsFile)
  })

  afterAll(async () => {
    // 只清理本用例造出来的数据：按唯一前缀与文件哈希定位，按依赖顺序删除，审计记录按目标 ID 一并清掉
    const client = await pool.connect()
    try {
      await client.query('begin')
      const { rows: jobs } = await client.query<{ id: string }>('SELECT id FROM import_jobs WHERE source_hash = ANY($1::text[])', [hashes])
      const jobIds = jobs.map((job) => job.id)
      const targets = (
        await client.query<{ id: string }>(
          `SELECT id FROM truth_records WHERE input_signature LIKE $1
           UNION SELECT m.id FROM materials m WHERE m.legacy_code LIKE $2
           UNION SELECT c.id FROM classification_rules c WHERE c.name LIKE $3
           UNION SELECT v.id FROM rule_versions v WHERE v.version_code LIKE $4
           UNION SELECT unnest($5::uuid[])`,
          [`${customer}|%`, `${codePrefix}%`, `${marker}-%`, `legacy-intidem-rules-${marker}.json-%`, jobIds],
        )
      ).rows.map((row) => row.id)

      // 审计记录两条路一起清：按现存目标 ID，以及按快照内容——第二次导入会按签名清掉第一次写入的真值记录，
      // 这些记录的审计行所指的目标已经不存在了，只能靠快照里的唯一客户名与版本号认出来
      await client.query(
        `DELETE FROM audit_logs
         WHERE target_id = ANY($1::text[])
            OR (target_type = 'truth-records' AND (after_data::text LIKE $2 OR before_data::text LIKE $2))
            OR (target_type = 'rule-versions' AND (after_data::text LIKE $3 OR before_data::text LIKE $3))`,
        [targets, `%${customer}|%`, `%${marker}%`],
      )
      await client.query('DELETE FROM staging_truth_records WHERE import_job_id = ANY($1::uuid[])', [jobIds])
      await client.query('DELETE FROM staging_material_records WHERE import_job_id = ANY($1::uuid[])', [jobIds])
      await client.query('DELETE FROM truth_records WHERE input_signature LIKE $1', [`${customer}|%`])
      await client.query('DELETE FROM material_aliases WHERE material_id IN (SELECT id FROM materials WHERE legacy_code LIKE $1)', [`${codePrefix}%`])
      await client.query('DELETE FROM material_parameters WHERE material_id IN (SELECT id FROM materials WHERE legacy_code LIKE $1)', [`${codePrefix}%`])
      await client.query('DELETE FROM materials WHERE legacy_code LIKE $1', [`${codePrefix}%`])
      await client.query('DELETE FROM classification_rules WHERE name LIKE $1', [`${marker}-%`])
      await client.query('DELETE FROM rule_versions WHERE version_code LIKE $1', [`legacy-intidem-rules-${marker}.json-%`])
      await client.query('DELETE FROM import_jobs WHERE id = ANY($1::uuid[])', [jobIds])
      await client.query('commit')
    } catch (error) {
      await client.query('rollback')
      throw error
    } finally {
      client.release()
    }
    await rm(dir, { recursive: true, force: true })
  })

  it('真值表：重复导入不增加记录，并清掉此前留下的重复', async () => {
    const first = await importTruthFromCli(truthFile)
    expect(first).toMatchObject({ committed: 3, total: 4 })
    expect(await truthCount()).toBe(3)

    // 模拟旧版脚本留下的重复：同签名多出两条
    const payload = await getPayload({ config })
    for (let index = 0; index < 2; index += 1) {
      await payload.create({
        collection: 'truth-records',
        data: { inputSignature: `${customer}|R\\d+|电阻|0603`, category: '电阻', package: '0603', notes: `legacy duplicate ${index}` } as never,
        overrideAccess: true,
      })
    }
    expect(await truthCount()).toBe(5)

    const second = await importTruthFromCli(truthFile)
    expect(second).toMatchObject({ committed: 3, total: 4 })
    expect(await truthCount()).toBe(3)

    // 两次导入的任务都正常结束
    const statuses = await pool.query<{ status: string }>('SELECT status::text AS status FROM import_jobs WHERE id = ANY($1::uuid[]) ORDER BY created_at', [
      [first.importJob, second.importJob],
    ])
    expect(statuses.rows.map((row) => row.status)).toEqual(['completed', 'completed'])
  }, 30_000)

  it('真值表：文件无法解析时任务置为失败并记录原因', async () => {
    await expect(importTruthFromCli(badFile)).rejects.toThrow()

    const job = await pool.query<{ status: string; errors: unknown[] }>(
      'SELECT status::text AS status, error_details AS errors FROM import_jobs WHERE source_hash = $1',
      [hashes[1]],
    )
    expect(job.rows).toHaveLength(1)
    expect(job.rows[0].status).toBe('failed')
    expect(job.rows[0].errors.length).toBeGreaterThan(0)
  })

  it('规则：重复导入只有一个版本，规则条数不变', async () => {
    const first = await importRulesFromCli(rulesFile)
    expect(first).toMatchObject({ imported: 2, valid: 2, reusedExistingVersion: false })

    const second = await importRulesFromCli(rulesFile)
    expect(second).toMatchObject({ imported: 0, valid: 0, reusedExistingVersion: true, ruleVersion: first.ruleVersion })

    expect(await scalar('SELECT count(*)::int AS n FROM rule_versions WHERE version_code = $1', [first.versionCode])).toBe(1)
    expect(await scalar('SELECT count(*)::int AS n FROM classification_rules WHERE rule_version_id = $1', [first.ruleVersion])).toBe(2)
  }, 30_000)

  it('物料：重复导入不增加记录，内容变化时原地更新', async () => {
    // 第三行缺名称：只进暂存
    await importMaterialsFromCli(materialsFile, 'pg-upsert')
    expect(await materialCount('materials')).toBe(2)
    const parameters = await materialCount('material_parameters')
    const aliases = await materialCount('material_aliases')
    expect(parameters).toBeGreaterThan(0)

    // 同一批编码换了一份内容再导入：条数不变，名称被更新，参数与别名不被重复堆叠
    await writeMaterials('改名后的贴片电阻')
    hashes.push(createHash('sha256').update(await readFile(materialsFile)).digest('hex'))
    await importMaterialsFromCli(materialsFile, 'pg-fast-upsert')

    expect(await materialCount('materials')).toBe(2)
    expect(await materialCount('material_parameters')).toBe(parameters)
    expect(await materialCount('material_aliases')).toBe(aliases)
    const renamed = await pool.query<{ name: string; code: string }>('SELECT normalized_name AS name, material_code AS code FROM materials WHERE legacy_code = $1', [`${codePrefix}1`])
    expect(renamed.rows[0]?.name).toBe('改名后的贴片电阻')
    // 工作簿的纯数字原编号换出 AB 编号；重复导入编号不变
    expect(renamed.rows[0]?.code).toBe(`AB${`${codePrefix}1`.padStart(11, '0')}`)
  }, 30_000)
})
