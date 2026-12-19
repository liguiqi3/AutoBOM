// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import ExcelJS from 'exceljs'

import config from '@/payload.config'
import { getDbPool } from '@/lib/db/pool'
import { realignSampleMaterialCodes } from '../../scripts/lib/sampleCodeRealign'
import { lockTeardown } from '../helpers/teardownLock'

// seed:demo 的示例物料换号（清单第 194 节）：库里的行按制造商料号对上示例包、编号不同就换成示例包现在的编号；
// 库里同一个料号有多行的不换；编号已经一样的不动；再跑一次什么都不改。自建三组物料，收尾按 ID 删。

describe('示例物料换号（seed:demo）', () => {
  const stamp = String(Date.now() % 100_000_000).padStart(8, '0')
  // 示例包里的编号与库里迁移换出来的编号：都是 AB + 11 位数字（2 + 1 + 8 + 2 位），靠一位前缀分开
  const codes = {
    packA: `AB1${stamp}00`,
    packB: `AB2${stamp}00`,
    packC: `AB3${stamp}00`,
    oldA: `AB9${stamp}00`,
    oldB1: `AB8${stamp}00`,
    oldB2: `AB8${stamp}01`,
  }
  const partNumbers = { a: `RC-${stamp}-A`, b: `RC-${stamp}-B`, c: `RC-${stamp}-C` }
  let payload: Payload
  let dir = ''
  let file = ''
  const ids: string[] = []
  let idA = ''
  const codeOf = async (id: string) =>
    (await getDbPool().query<{ material_code: string }>('SELECT material_code FROM materials WHERE id = $1', [id])).rows[0].material_code

  beforeAll(async () => {
    payload = await getPayload({ config })
    const create = async (materialCode: string, normalizedName: string, manufacturerPN: string) => {
      const created = await payload.create({
        collection: 'materials',
        data: { materialCode, normalizedName, manufacturerPN },
        overrideAccess: true,
      })
      ids.push(String(created.id))
      return String(created.id)
    }
    idA = await create(codes.oldA, '贴片电阻', partNumbers.a)
    await create(codes.oldB1, '贴片电容', partNumbers.b)
    await create(codes.oldB2, '贴片电容（另一行）', partNumbers.b)
    await create(codes.packC, '贴片电感', partNumbers.c)

    dir = mkdtempSync(path.join(tmpdir(), 'autobom-sample-realign-'))
    file = path.join(dir, 'materials.xlsx')
    const workbook = new ExcelJS.Workbook()
    const sheet = workbook.addWorksheet('物料库')
    sheet.addRow(['物料编号', '物料名称(第二页)', '制造商零件编号'])
    sheet.addRow([codes.packA, '贴片电阻', partNumbers.a])
    sheet.addRow([codes.packB, '贴片电容', partNumbers.b])
    sheet.addRow([codes.packC, '贴片电感', partNumbers.c])
    writeFileSync(file, Buffer.from(await workbook.xlsx.writeBuffer()))
  })

  afterAll(async () => {
    if (dir) rmSync(dir, { recursive: true, force: true })
    const client = await getDbPool().connect()
    try {
      await client.query('BEGIN')
      await lockTeardown(client)
      await client.query('DELETE FROM audit_logs WHERE target_id = ANY($1::text[])', [ids])
      await client.query('DELETE FROM materials WHERE id = ANY($1::uuid[])', [ids])
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
  })

  it('料号两边都唯一、编号不同的行换成示例包的编号；库里同料号多行的不换；编号已经一样的不动', async () => {
    const result = await realignSampleMaterialCodes(file)
    expect(result.renamed).toBe(1)
    expect(result.skipped).toHaveLength(2)
    expect(new Set(result.skipped.map((item) => item.reason))).toEqual(new Set(['db-ambiguous']))
    await expect(codeOf(idA)).resolves.toBe(codes.packA)
  })

  it('再跑一次什么都不改', async () => {
    const result = await realignSampleMaterialCodes(file)
    expect(result.renamed).toBe(0)
    expect(result.skipped).toHaveLength(2)
    await expect(codeOf(idA)).resolves.toBe(codes.packA)
  })
})
