import { Client } from 'pg'

import { readMaterialSource } from '../../src/modules/conversion'
import { planSampleCodeRealign } from '../../src/lib/samples/sampleCodeRealign'

// seed:demo 导入示例包之前，先给库里已经载入的示例物料换号（口径与限制见 lib/samples/sampleCodeRealign.ts 的注释）：
// 按制造商料号对上的行，把编号换成示例包现在的编号。全部在一个事务里，逐行带着「编号还是读到的那个」的条件去改，
// 中途有对不上就整份回滚——换号只认两边料号都唯一的行，不动真实物料库里同料号的多行。
export const realignSampleMaterialCodes = async (file: string) => {
  const { records } = await readMaterialSource(file)
  const partNumbers = [...new Set(records.map((record) => record.manufacturerPN).filter((value): value is string => Boolean(value)))]
  const client = new Client({ connectionString: process.env.DATABASE_URL })
  await client.connect()
  try {
    await client.query('begin')
    // 字段 manufacturerPN 的列名是 manufacturer_p_n（Payload 把连续的大写各拆一段）
    const { rows } = await client.query<{ id: string | number; material_code: string; manufacturer_p_n: string | null }>(
      'select id, material_code, manufacturer_p_n from materials where manufacturer_p_n = any($1::text[])',
      [partNumbers],
    )
    const plan = planSampleCodeRealign(
      records,
      rows.map((row) => ({ id: String(row.id), materialCode: row.material_code, manufacturerPn: row.manufacturer_p_n })),
    )
    for (const item of plan.renames) {
      const result = await client.query('update materials set material_code = $1 where id = $2 and material_code = $3', [item.to, item.id, item.from])
      if (result.rowCount !== 1) throw new Error(`示例物料换号没有改成：${item.id} 的编号在换的过程中变了`)
    }
    await client.query('commit')
    return { matched: rows.length, renamed: plan.renames.length, skipped: plan.skipped }
  } catch (error) {
    await client.query('rollback').catch(() => undefined)
    throw error
  } finally {
    await client.end().catch(() => undefined)
  }
}
