import type { Payload } from 'payload'

import type { PriceItemRow, PriceSheet, PriceWorkbookRecords } from '@autobom/importers'
import type { NormalizedRecord } from '@autobom/importers'

import { mapInChunks } from '@/lib/db/boundedWrites'
import { getDbPool } from '@/lib/db/pool'

import { SYSTEM_MATERIAL_LIBRARY_ID } from '@/modules/materials'

import { isCurrency } from './pricing'

// 价格数据的写库部分（v0.44.0，平台蓝图 4.11 第二轮）。
// 导入只新增、不改动：编码已存在的价格表、同一张表里已有的物料、同一天已有的汇率都跳过，并在结果里列出来。
// 这样同一个文件导几遍结果都一样，也不会悄悄改掉别人手工维护的价格；要改价格在后台改，或者换一个编码导一份新的
// （两份同时有效时，报价取便宜的那个）。
// 物料编码、客户编码、价格表编码在不在库里也在这里核对——导入器（packages/importers）不碰数据库。
// 写的时候关掉逐行的审计钩子（context.skipAudit）：一次导入几千行，审计只记任务一条，由调用方写。
// 整个写库期间握着一把咨询锁：两个导入任务同时写同一张价格表时，后到的要等先到的写完再查「已有没有」，
// 否则两边都查不到、各建一条。

export type PriceRowOutcome = 'committed' | 'skipped' | 'invalid'
export type PriceCommitIssue = { sheet: PriceSheet; rowNo: number; message: string }
export type PriceCommitResult = {
  // 每一行记录的结果（「价格条目」里同一个物料占几行时，这几行结果相同）。
  // 没有记录的行一律按无效算：写库中途没走到它，或它所属的那一条没通过校验
  outcomes: Map<NormalizedRecord<unknown>, PriceRowOutcome>
  issues: PriceCommitIssue[]
  // 不影响写入、但值得让人知道的事
  warnings: PriceCommitIssue[]
}

const SHEETS: PriceSheet[] = ['priceLists', 'priceItems', 'exchangeRates']

// 咨询锁的键：任取一个固定的 64 位整数，只给价格数据导入用
const PRICE_IMPORT_LOCK = '723194406112'

const inChunks = <T>(items: T[], size: number): T[][] => {
  const chunks: T[][] = []
  for (let index = 0; index < items.length; index += size) chunks.push(items.slice(index, index + size))
  return chunks
}

// Payload 把 undefined 当成「没有这一项」，但显式去掉更稳妥
const compact = <T extends Record<string, unknown>>(data: T): T =>
  Object.fromEntries(Object.entries(data).filter(([, value]) => value !== undefined)) as T

const relationId = (value: unknown) => (typeof value === 'string' || typeof value === 'number' ? String(value) : '')

// 库里的文本列可能是 null；比对时 null 与空一样对待
const keyOfItem = (listId: string, row: { materialCode?: string | null; manufacturerPN?: string | null }) =>
  `${listId}|${row.materialCode ?? ''}|${row.manufacturerPN ?? ''}`

// 库里的生效日期经 Local API 读出来是 UTC 零点的 ISO 字符串（dayField 写入前归一），取日历日。
// 2026-12-05 实测 Payload 3.94：find、create 的返回与 findByID 里日期字段都是字符串（"2033-04-11T00:00:00.000Z"），不是 Date
const dayOf = (value: unknown): string | null => (typeof value === 'string' && value.length >= 10 ? value.slice(0, 10) : null)

const commitLists = async (payload: Payload, records: PriceWorkbookRecords, result: PriceCommitResult): Promise<Map<string, string>> => {
  const valid = records.priceLists.filter((record) => record.validationErrors.length === 0)
  // 文件里或库里已有的价格表：编码 → id。后面的条目按它挂到价格表上
  const listIds = new Map<string, string>()
  for (const batch of inChunks([...new Set(valid.map((record) => record.normalized.code))], 500)) {
    const found = await payload.find({
      collection: 'price-lists',
      where: { code: { in: batch } },
      pagination: false,
      depth: 0,
      overrideAccess: true,
      select: { code: true },
    })
    for (const doc of found.docs) listIds.set(doc.code, String(doc.id))
  }

  await mapInChunks(valid, 50, async (record) => {
    const row = record.normalized
    const issue = (message: string, outcome: PriceRowOutcome) => {
      result.issues.push({ sheet: 'priceLists', rowNo: record.rowNo, message })
      result.outcomes.set(record, outcome)
      return outcome
    }
    if (listIds.has(row.code)) return issue(`价格表 ${row.code} 已存在，未改动`, 'skipped')
    // 导入器已经按币种清单校验过；这里再收窄一次类型，免得把任意的字符串写进枚举列。
    // 名称、类型、状态在库里是必填：留空时导入器已经补了默认值，这里只是让类型收窄
    if (!isCurrency(row.currency)) return issue(`不认识的币种 ${row.currency ?? ''}`, 'invalid')
    if (!row.name || !row.kind || !row.status) return issue(`价格表 ${row.code} 缺少名称、类型或状态`, 'invalid')

    let customer: string | undefined
    if (row.customerCode) {
      const found = await payload.find({
        collection: 'customers',
        where: { code: { equals: row.customerCode } },
        pagination: false,
        depth: 0,
        overrideAccess: true,
        select: { code: true },
      })
      if (found.docs.length === 0) return issue(`客户编码 ${row.customerCode} 在客户管理里找不到`, 'invalid')
      customer = String(found.docs[0]!.id)
    }

    const created = await payload.create({
      collection: 'price-lists',
      data: compact({
        code: row.code,
        name: row.name,
        kind: row.kind,
        supplier: row.supplier,
        customer,
        currency: row.currency,
        effectiveFrom: row.effectiveFrom,
        effectiveTo: row.effectiveTo,
        status: row.status,
        notes: row.notes,
        source: 'import',
      }),
      overrideAccess: true,
      context: { skipAudit: true },
    })
    listIds.set(row.code, String(created.id))
    result.outcomes.set(record, 'committed')
    return 'committed' as const
  })
  return listIds
}

const commitItems = async (
  payload: Payload,
  records: PriceWorkbookRecords,
  listIds: Map<string, string>,
  // 文件的价格表里出现过、但没有导入成功的编码：条目挂在它上面时要指回那一行
  failedListCodes: Map<string, number>,
  result: PriceCommitResult,
) => {
  // 同一个物料占几行时只有第一行代表这一条：写一次，几行结果相同。
  // 这一条算不算通过校验要看它的每一行：校验错误可能挂在后面的行上（比如最低数量与上一行重复），
  // 只看第一行会把这种条目当成有效写进去（2026-12-05 集成用例第一轮抓到）
  const itemRecords = records.priceItems
  const groups = new Map<string, NormalizedRecord<PriceItemRow>>()
  const broken = new Set<string>()
  for (const record of itemRecords) {
    if (!groups.has(record.dedupeKey)) groups.set(record.dedupeKey, record)
    if (record.validationErrors.length > 0) broken.add(record.dedupeKey)
  }
  const valid = [...groups.values()].filter((record) => !broken.has(record.dedupeKey))

  // 这些价格表里已有的条目
  const existing = new Set<string>()
  const involved = [...new Set(valid.map((record) => listIds.get(record.normalized.priceListCode)).filter((id): id is string => Boolean(id)))]
  for (const batch of inChunks(involved, 50)) {
    const found = await payload.find({
      collection: 'price-items',
      where: { priceList: { in: batch } },
      pagination: false,
      depth: 0,
      overrideAccess: true,
      select: { priceList: true, materialCode: true, manufacturerPN: true },
    })
    for (const doc of found.docs) existing.add(keyOfItem(relationId(doc.priceList), doc))
  }

  // 编号写法 → 物料 id。工作簿里写的两种写法都认：新的 AB 编号（materialCode）与换编号之前的原编号
  // （legacyCode，清单第 194 节）。找不到的不算错：只按制造商 PN 也能计价，记一句提醒
  const materialIds = new Map<string, string>()
  const abCodeById = new Map<string, string>()
  const materialCodes = [...new Set(valid.map((record) => record.normalized.materialCode).filter((code): code is string => Boolean(code)))]
  for (const batch of inChunks(materialCodes, 500)) {
    const found = await payload.find({
      collection: 'materials',
      // 只在系统库里找：价格数据是平台维护的，对着系统库的物料；账号私有库里同一个编号是别的物料（清单第 205 节）
      where: { and: [{ or: [{ materialCode: { in: batch } }, { legacyCode: { in: batch } }] }, { library: { equals: SYSTEM_MATERIAL_LIBRARY_ID } }] },
      pagination: false,
      depth: 0,
      overrideAccess: true,
      select: { materialCode: true, legacyCode: true },
    })
    for (const doc of found.docs) {
      materialIds.set(doc.materialCode, String(doc.id))
      if (doc.legacyCode) materialIds.set(doc.legacyCode, String(doc.id))
      abCodeById.set(String(doc.id), doc.materialCode)
    }
  }

  await mapInChunks(valid, 50, async (record) => {
    const row = record.normalized
    const firstRowNo = row.rowNos[0] ?? record.rowNo
    const note = (bucket: PriceCommitIssue[], message: string) => bucket.push({ sheet: 'priceItems', rowNo: firstRowNo, message })
    const settleGroup = (group: NormalizedRecord<PriceItemRow>, outcome: PriceRowOutcome) => {
      for (const rowOfGroup of itemRecords) if (rowOfGroup.dedupeKey === group.dedupeKey) result.outcomes.set(rowOfGroup, outcome)
      return outcome
    }
    const issue = (message: string, outcome: PriceRowOutcome) => {
      note(result.issues, message)
      return settleGroup(record, outcome)
    }

    const listId = listIds.get(row.priceListCode)
    if (!listId) {
      const failedRow = failedListCodes.get(row.priceListCode)
      return issue(
        failedRow === undefined
          ? `价格表 ${row.priceListCode} 不存在：既不在文件的价格表里，库里也没有`
          : `价格表 ${row.priceListCode} 没有导入成功（见价格表第 ${failedRow} 行）`,
        'invalid',
      )
    }
    const materialId = row.materialCode ? materialIds.get(row.materialCode) : undefined
    if (row.materialCode && !materialId) {
      note(result.warnings, `物料编码 ${row.materialCode} 在物料库里找不到，按制造商 PN ${row.manufacturerPN ?? ''} 计价`)
    }
    if (existing.has(keyOfItem(listId, row))) {
      return issue(`价格表 ${row.priceListCode} 里已经有 ${row.materialCode || row.manufacturerPN}，未改动`, 'skipped')
    }
    await payload.create({
      collection: 'price-items',
      data: compact({
        priceList: listId,
        material: materialId,
        // 条目上记新的 AB 编号（物料库的对外编码）；物料没对上时保留工作簿原文，等下一次导入或人工修正
        materialCode: materialId ? abCodeById.get(materialId) : row.materialCode,
        manufacturerPN: row.manufacturerPN,
        unit: row.unit,
        moq: row.moq,
        leadTimeDays: row.leadTimeDays,
        effectiveFrom: row.effectiveFrom,
        effectiveTo: row.effectiveTo,
        tiers: row.tiers,
        notes: row.notes,
      }),
      overrideAccess: true,
      context: { skipAudit: true },
    })
    existing.add(keyOfItem(listId, row))
    return settleGroup(record, 'committed')
  })
}

const commitRates = async (payload: Payload, records: PriceWorkbookRecords, result: PriceCommitResult) => {
  const valid = records.exchangeRates.filter((record) => record.validationErrors.length === 0)
  const existing = new Set<string>()
  for (const batch of inChunks([...new Set(valid.map((record) => record.normalized.currency))], 50)) {
    const found = await payload.find({
      collection: 'exchange-rates',
      where: { currency: { in: batch } },
      pagination: false,
      depth: 0,
      overrideAccess: true,
      select: { currency: true, effectiveOn: true },
    })
    for (const doc of found.docs) existing.add(`${doc.currency}|${dayOf(doc.effectiveOn) ?? ''}`)
  }

  await mapInChunks(valid, 50, async (record) => {
    const row = record.normalized
    const issue = (message: string, outcome: PriceRowOutcome) => {
      result.issues.push({ sheet: 'exchangeRates', rowNo: record.rowNo, message })
      result.outcomes.set(record, outcome)
      return outcome
    }
    if (existing.has(`${row.currency}|${row.effectiveOn}`)) return issue(`${row.currency} 在 ${row.effectiveOn} 已经有汇率，未改动`, 'skipped')
    // 同上：收窄类型。汇率与生效日期在导入器里是必填，基准币种不在汇率的可选项里
    if (!isCurrency(row.currency) || row.currency === 'CNY' || row.rate === undefined || !row.effectiveOn) return issue('汇率或生效日期缺失', 'invalid')
    const created = await payload.create({
      collection: 'exchange-rates',
      data: compact({ currency: row.currency, rate: row.rate, effectiveOn: row.effectiveOn, notes: row.notes, source: 'import' }),
      overrideAccess: true,
      context: { skipAudit: true },
    })
    existing.add(`${row.currency}|${dayOf(created.effectiveOn) ?? row.effectiveOn ?? ''}`)
    result.outcomes.set(record, 'committed')
    return 'committed' as const
  })
}

export const commitPriceWorkbook = async (payload: Payload, records: PriceWorkbookRecords): Promise<PriceCommitResult> => {
  const result: PriceCommitResult = { outcomes: new Map(), issues: [], warnings: [] }
  // 没通过校验的行不写库，结果直接记「无效」。价格条目里后面的行有错的那一条整条不写（见 commitItems），
  // 它的前面几行不在这里另记：没有结果记录的行，任务结果与暂存一律按无效算
  for (const sheet of SHEETS) {
    for (const record of records[sheet] as NormalizedRecord<unknown>[]) {
      if (record.validationErrors.length > 0) result.outcomes.set(record, 'invalid')
    }
  }

  const client = await getDbPool().connect()
  try {
    await client.query('SELECT pg_advisory_lock($1)', [PRICE_IMPORT_LOCK])
    try {
      const listIds = await commitLists(payload, records, result)
      // 没导入成功的价格表：文件里没通过校验的，加上写库时才失败的（客户编码找不到），条目挂在它上面时要指回那一行。
      // 只看校验错误会漏掉后一种，条目那边就只能报「价格表不存在」
      const failedListCodes = new Map<string, number>()
      for (const record of records.priceLists) {
        if (record.normalized.code && result.outcomes.get(record) === 'invalid') failedListCodes.set(record.normalized.code, record.rowNo)
      }
      await commitItems(payload, records, listIds, failedListCodes, result)
      await commitRates(payload, records, result)
    } finally {
      await client.query('SELECT pg_advisory_unlock($1)', [PRICE_IMPORT_LOCK])
    }
  } finally {
    client.release()
  }
  return result
}
