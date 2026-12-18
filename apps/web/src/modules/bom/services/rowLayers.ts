import { compareLayerOrder, layerNumbersOf } from '@autobom/core'

import { listSeparator } from '@/i18n/format'
import type { Translator } from '@/i18n/language'

// BOM 行的贴装层在读取时的用法（清单第 193 节）：层号不落库，按行上的层文字现算，认法只在核心包里（layerNumbersOf）。
// 这里只管三件事：筛选取值的解析、轻量读取之后在内存里筛 / 排 / 分组、整份文件各层的行数

// 层筛选的取值：层号（正整数），或 'none'（没有层的行）
export type BomLayerFilter = number | 'none'

// 地址栏里的 layer 参数 → 筛选取值；认不出（空、0、负数、小数、太长）按没给处理
export const parseBomLayerFilter = (value: unknown): BomLayerFilter | '' => {
  if (value === 'none') return 'none'
  const text = String(value ?? '').trim()
  return /^\d{1,4}$/.test(text) && Number(text) >= 1 ? Number(text) : ''
}

// 一行在层这一栏的信息：编号、行号、层的原文与归出来的层号
export type BomRowLayerEntry = { id: string; rowNo: number; layer: string; layerNos: number[] }

export const layerEntriesOf = (docs: ReadonlyArray<{ id: string; rowNo: number; layer?: string | null }>): BomRowLayerEntry[] =>
  docs.map((doc) => {
    const layer = doc.layer || ''
    return { id: String(doc.id), rowNo: doc.rowNo, layer, layerNos: layerNumbersOf(layer) }
  })

// 按层筛选：行写在几个层上就算在几个层里；'none' 是没有层的行（空的、写了不贴装的、认不出的）
export const matchesLayerFilter = (entry: Pick<BomRowLayerEntry, 'layerNos'>, filter: BomLayerFilter): boolean =>
  filter === 'none' ? entry.layerNos.length === 0 : entry.layerNos.includes(filter)

// 按层分组时的组：取行排在最前面的那个层号；没有层的行归为一组，排在最后
export const layerGroupOf = (layerNos: readonly number[]): number | null => layerNos[0] ?? null

// 按层先后的稳定排序：层号小的在前，没有层的在最后；先后相同的保持原来的次序（行号）
export const sortByLayer = (entries: readonly BomRowLayerEntry[]): BomRowLayerEntry[] =>
  [...entries].sort((a, b) => compareLayerOrder(a.layerNos, b.layerNos))

export type BomLayerGroup = { layerNo: number | null; count: number }

// 筛选之后各行所在的组各有多少行
export const layerGroupsOf = (entries: readonly BomRowLayerEntry[]): BomLayerGroup[] => {
  const counts = new Map<number | null, number>()
  for (const entry of entries) {
    const group = layerGroupOf(entry.layerNos)
    counts.set(group, (counts.get(group) ?? 0) + 1)
  }
  return [...counts].map(([layerNo, count]) => ({ layerNo, count }))
}

export type BomLayerCounts = { counts: Array<{ layerNo: number; count: number }>; labelled: number; unlabelled: number }

// 整份文件各层有多少行：按层的原文分组数出来（数据库里一条聚合查询）之后在这里归成层号。
// 一行写在几个层上就各算一次，所以各层之和可以比「有层的行数」多
export const layerCountsOf = (rows: ReadonlyArray<{ layer: string | null; n: number }>): BomLayerCounts => {
  const counts = new Map<number, number>()
  let labelled = 0
  let unlabelled = 0
  for (const row of rows) {
    const layerNos = layerNumbersOf(row.layer)
    if (layerNos.length === 0) unlabelled += row.n
    else labelled += row.n
    for (const layerNo of layerNos) counts.set(layerNo, (counts.get(layerNo) ?? 0) + row.n)
  }
  return {
    counts: [...counts].sort((a, b) => a[0] - b[0]).map(([layerNo, count]) => ({ layerNo, count })),
    labelled,
    unlabelled,
  }
}

// 层号的叫法：一层是「第 1 层」，一行写在几层是「第 1、2 层」，没有层是「未标层」。文字由调用方按语言取（词典 bom.layer.*），
// 页面（按界面语言）与导出（按导出语言）用的是同一种说法
export const layerLabel = (layerNos: readonly number[], locale: string, text: Translator): string => {
  if (layerNos.length === 0) return text('bom.layer.none')
  if (layerNos.length === 1) return text('bom.layer.n', { n: layerNos[0] })
  return text('bom.layer.list', { list: layerNos.join(listSeparator(locale)) })
}
