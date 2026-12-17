import type { Payload } from 'payload'

import type { NormalizedRecord, TruthNormalizedRow } from '@autobom/importers'

// 真值表「期望物料」一列的写法换成物料库里的物料（清单第 180 节）。后台导入、命令行导入与旧数据迁移共用这一处。
//
// 先按物料编码找：物料编码在库里唯一。找不到再按制造商 PN 找，PN 只对应一只物料时才算找到——
// 开发库里 73,894 只物料中有 2,695 个 PN 对应着不止一只物料，只写 PN 分不出是哪一只，要在这一格里写物料编码。
// 两种写法都区分大小写、去掉首尾空白，与物料库里的写法一致才算。
//
// 对不上物料库的行不算有效：真值是拿来核对匹配结果的，对不上的期望物料不能悄悄丢掉（丢了之后「首选不是期望物料」
// 就永远查不出来）。这一行进暂存，带着读得懂的原因，与其余校验不通过的行同一个去处。
export const resolveTruthExpectedMaterials = async (
  payload: Pick<Payload, 'find'>,
  records: NormalizedRecord<TruthNormalizedRow>[],
): Promise<NormalizedRecord<TruthNormalizedRow>[]> => {
  const texts = [
    ...new Set(
      records
        .filter((record) => record.validationErrors.length === 0)
        .map((record) => record.normalized.expectedMaterialText)
        .filter((text): text is string => Boolean(text)),
    ),
  ]
  const resolved = new Map<string, string | { ambiguous: number }>()
  for (let offset = 0; offset < texts.length; offset += 500) {
    const batch = texts.slice(offset, offset + 500)
    const byCode = await payload.find({
      collection: 'materials',
      where: { materialCode: { in: batch } },
      pagination: false,
      depth: 0,
      overrideAccess: true,
      select: { materialCode: true },
    })
    for (const doc of byCode.docs) resolved.set(String(doc.materialCode), String(doc.id))
    const rest = batch.filter((text) => !resolved.has(text))
    if (rest.length === 0) continue
    const byPartNumber = await payload.find({
      collection: 'materials',
      where: { manufacturerPN: { in: rest } },
      pagination: false,
      depth: 0,
      overrideAccess: true,
      select: { manufacturerPN: true },
    })
    const idsByPartNumber = new Map<string, string[]>()
    for (const doc of byPartNumber.docs) {
      const partNumber = String(doc.manufacturerPN)
      idsByPartNumber.set(partNumber, [...(idsByPartNumber.get(partNumber) ?? []), String(doc.id)])
    }
    for (const text of rest) {
      const ids = idsByPartNumber.get(text)
      if (ids?.length === 1) resolved.set(text, ids[0])
      else if (ids && ids.length > 1) resolved.set(text, { ambiguous: ids.length })
    }
  }

  return records.map((record) => {
    const text = record.normalized.expectedMaterialText
    if (!text || record.validationErrors.length > 0) return record
    const found = resolved.get(text)
    if (typeof found === 'string') return { ...record, normalized: { ...record.normalized, expectedMaterial: found } }
    const message =
      found === undefined
        ? `期望物料「${text}」在物料库里找不到：既不是物料编码，也不是物料库里有的制造商 PN`
        : `期望物料「${text}」是制造商 PN，在物料库里对应 ${found.ambiguous} 只物料，分不出是哪一只：请改写物料编码`
    return {
      ...record,
      validationErrors: [...record.validationErrors, { rowNo: record.rowNo, field: 'expectedMaterial', message }],
    }
  })
}
