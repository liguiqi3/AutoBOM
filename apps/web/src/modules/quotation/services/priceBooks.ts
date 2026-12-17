// 读价格与汇率（计价用的「账本」）：按报价日取每个币种的汇率，按物料与制造商 PN 取所有有效价格表的条目
import type { Payload, Where } from 'payload'

import { getDbPool } from '@/lib/db/pool'

import { dayStartIso } from './dates'
import { type Currency, FOREIGN_CURRENCIES, type PriceOffer, type RateSnapshot } from './pricing'

const CHUNK = 300

// 截止到报价日（含）每个外币最近的一条汇率。人民币不在表里（恒为 1）。缺的币种原样留在快照外，由调用方决定怎么报。
// 库里的日期都是 UTC 零点，报价日也写成同样的 ISO 串再比
export const loadRateSnapshot = async (payload: Payload, quoteDate: string): Promise<RateSnapshot> => {
  const snapshot: RateSnapshot = {}
  for (const currency of FOREIGN_CURRENCIES) {
    const found = await payload.find({
      collection: 'exchange-rates',
      where: { and: [{ currency: { equals: currency } }, { effectiveOn: { less_than_equal: dayStartIso(quoteDate) } }] },
      sort: '-effectiveOn',
      limit: 1,
      depth: 0,
      overrideAccess: true,
    })
    const rate = found.docs[0]
    if (rate && typeof rate.rate === 'number' && rate.rate > 0) {
      snapshot[currency] = { id: String(rate.id), rate: rate.rate, effectiveOn: String(rate.effectiveOn).slice(0, 10) }
    }
  }
  return snapshot
}

const day = (value: unknown) => (value ? String(value).slice(0, 10) : null)

type PriceListInfo = { id: string; code: string; name: string; kind: 'supplier' | 'customer'; currency: Currency; status: string; effectiveFrom: string | null; effectiveTo: string | null }

// 启用中的价格表（草稿与归档的不参与计价）
const loadPriceLists = async (payload: Payload, ids: string[]): Promise<Map<string, PriceListInfo>> => {
  const lists = new Map<string, PriceListInfo>()
  for (let offset = 0; offset < ids.length; offset += CHUNK) {
    const found = await payload.find({
      collection: 'price-lists',
      where: { id: { in: ids.slice(offset, offset + CHUNK) } },
      limit: CHUNK,
      depth: 0,
      overrideAccess: true,
    })
    for (const list of found.docs) {
      if (list.status !== 'active') continue
      lists.set(String(list.id), {
        id: String(list.id),
        code: list.code,
        name: list.name,
        kind: (list.kind === 'customer' ? 'customer' : 'supplier') as PriceListInfo['kind'],
        currency: list.currency as Currency,
        status: list.status,
        effectiveFrom: day(list.effectiveFrom),
        effectiveTo: day(list.effectiveTo),
      })
    }
  }
  return lists
}

export type PriceLookupKeys = { materialIds: string[]; manufacturerPNs: string[] }

type PriceItemRow = {
  id: string
  priceList: string | { id: string }
  material?: string | { id: string } | null
  materialCode?: string | null
  manufacturerPN?: string | null
  moq?: number | null
  leadTimeDays?: number | null
  effectiveFrom?: string | null
  effectiveTo?: string | null
  tiers?: Array<{ minQty?: number | null; unitPrice?: number | null }>
}

function* chunk<T>(values: T[]): Generator<T[]> {
  for (let offset = 0; offset < values.length; offset += CHUNK) yield values.slice(offset, offset + CHUNK)
}

// 一个物料（按 ID）或一个制造商 PN（大写）能查到的全部来源。只收启用中的价格表；生效期与阶梯留到选的时候再判断
export const loadOffers = async (payload: Payload, keys: PriceLookupKeys): Promise<{ byMaterial: Map<string, PriceOffer[]>; byManufacturerPN: Map<string, PriceOffer[]> }> => {
  const byMaterial = new Map<string, PriceOffer[]>()
  const byManufacturerPN = new Map<string, PriceOffer[]>()
  const materialIds = [...new Set(keys.materialIds.filter(Boolean))]
  const manufacturerPNs = [...new Set(keys.manufacturerPNs.filter(Boolean))]
  const add = (map: Map<string, PriceOffer[]>, key: string, offer: PriceOffer) => map.set(key, [...(map.get(key) || []), offer])

  // in 里一次最多放 CHUNK 个值，物料多时分几批查；每一批按页取完
  const queries: Where[] = []
  if (materialIds.length) for (const ids of chunk(materialIds)) queries.push({ material: { in: ids } })
  if (manufacturerPNs.length) for (const pns of chunk(manufacturerPNs)) queries.push({ manufacturerPN: { in: pns } })
  const items: PriceItemRow[] = []
  for (const where of queries) {
    for (let page = 1; ; page += 1) {
      const found = await payload.find({ collection: 'price-items', where, limit: 500, page, depth: 0, overrideAccess: true })
      items.push(...(found.docs as unknown as PriceItemRow[]))
      if (!found.hasNextPage) break
    }
  }

  const listIdOf = (item: PriceItemRow) => String(typeof item.priceList === 'object' ? item.priceList?.id : item.priceList)
  const lists = await loadPriceLists(payload, [...new Set(items.map(listIdOf))])
  const seen = new Set<string>()
  for (const item of items) {
    if (seen.has(String(item.id))) continue
    seen.add(String(item.id))
    const list = lists.get(listIdOf(item))
    if (!list) continue
    const offer: PriceOffer = {
      priceItemId: String(item.id),
      priceListId: list.id,
      priceListCode: list.code,
      priceListName: list.name,
      kind: list.kind,
      currency: list.currency,
      tiers: (item.tiers || []).map((tier) => ({ minQty: Number(tier.minQty ?? 0), unitPrice: Number(tier.unitPrice ?? 0) })),
      moq: typeof item.moq === 'number' ? item.moq : null,
      effectiveFrom: day(item.effectiveFrom),
      effectiveTo: day(item.effectiveTo),
      listEffectiveFrom: list.effectiveFrom,
      listEffectiveTo: list.effectiveTo,
      leadTimeDays: typeof item.leadTimeDays === 'number' ? item.leadTimeDays : null,
    }
    const materialId = typeof item.material === 'object' ? item.material?.id : item.material
    if (materialId) add(byMaterial, String(materialId), offer)
    if (item.manufacturerPN) add(byManufacturerPN, String(item.manufacturerPN).trim().toUpperCase(), offer)
  }
  return { byMaterial, byManufacturerPN }
}

// 报价单号：全局递增，前缀带年份。序列建在数据库里（迁移 20261130_090000_quotation），并发时不会重号
export const nextQuoteNumber = async (year: number): Promise<string> => {
  const { rows } = await getDbPool().query<{ value: number }>('SELECT nextval(\'quotation_number_seq\') AS value')
  return `QT-${year}-${String(rows[0].value).padStart(5, '0')}`
}
