import type { Payload } from 'payload'

import type { NormalizedRecord, TruthNormalizedRow } from '@autobom/importers'
import { SYSTEM_MATERIAL_LIBRARY_ID } from '@/modules/materials'

// 真值表「期望物料」一列的写法换成物料库里的物料（清单第 180 节）。后台导入、命令行导入与旧数据迁移共用这一处。
//
// 先按物料编码找：物料编码在库里唯一。物料库换用 AB 编号之后（清单第 194 节），这一列写的原编号也认——
// 找不到再按原物料编码（legacyCode）找，两种编码写法都指到同一只物料。还找不到才按制造商 PN 找，
// PN 只对应一只物料时才算找到——开发库里 73,894 只物料中有 2,695 个 PN 对应着不止一只物料，只写 PN 分不出
// 是哪一只，要在这一格里写物料编码（新的 AB 编号或原编号）。
// 几种写法都区分大小写、去掉首尾空白，与物料库里的写法一致才算。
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
  const resolved = new Map<string, string | { ambiguous: number; ambiguousReason?: 'legacy' }>()
  for (let offset = 0; offset < texts.length; offset += 500) {
    const batch = texts.slice(offset, offset + 500)
    const byCode = await payload.find({
      collection: 'materials',
      // 只在系统库里找：真值表是平台一份，它指的料是系统库的料；账号私有库里同一个编号是别的物料（清单第 205 节）
      where: { and: [{ materialCode: { in: batch } }, { library: { equals: SYSTEM_MATERIAL_LIBRARY_ID } }] },
      pagination: false,
      depth: 0,
      overrideAccess: true,
      select: { materialCode: true },
    })
    for (const doc of byCode.docs) resolved.set(String(doc.materialCode), String(doc.id))
    // 原编号写法：换出 AB 编号之前的物料编码，导入与迁移把它留在 legacyCode 里。
    // legacyCode 不设唯一（它不是键），一条原编号对上不止一只物料时与 PN 一样按歧义处理
    const restByCode = batch.filter((text) => !resolved.has(text))
    if (restByCode.length > 0) {
      const byLegacy = await payload.find({
        collection: 'materials',
        where: { and: [{ legacyCode: { in: restByCode } }, { library: { equals: SYSTEM_MATERIAL_LIBRARY_ID } }] },
        pagination: false,
        depth: 0,
        overrideAccess: true,
        select: { materialCode: true, legacyCode: true },
      })
      const idsByLegacy = new Map<string, string[]>()
      for (const doc of byLegacy.docs) {
        if (!doc.legacyCode) continue
        const legacy = String(doc.legacyCode)
        idsByLegacy.set(legacy, [...(idsByLegacy.get(legacy) ?? []), String(doc.id)])
      }
      for (const text of restByCode) {
        const ids = idsByLegacy.get(text)
        if (ids?.length === 1) resolved.set(text, ids[0])
        else if (ids && ids.length > 1) resolved.set(text, { ambiguous: ids.length, ambiguousReason: 'legacy' as const })
      }
    }
    const rest = batch.filter((text) => !resolved.has(text))
    if (rest.length === 0) continue
    const byPartNumber = await payload.find({
      collection: 'materials',
      where: { and: [{ manufacturerPN: { in: rest } }, { library: { equals: SYSTEM_MATERIAL_LIBRARY_ID } }] },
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
        : found.ambiguousReason === 'legacy'
          ? `期望物料「${text}」是原物料编码，在物料库里对应 ${found.ambiguous} 只物料，分不出是哪一只：请改写它的物料编码（AB 编号）`
          : `期望物料「${text}」是制造商 PN，在物料库里对应 ${found.ambiguous} 只物料，分不出是哪一只：请改写物料编码`
    return {
      ...record,
      validationErrors: [...record.validationErrors, { rowNo: record.rowNo, field: 'expectedMaterial', message }],
    }
  })
}
