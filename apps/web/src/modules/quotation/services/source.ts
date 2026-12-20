// 读一份 BOM 作为报价的来源：每一行用什么物料（最近一次匹配运行里人工确认的物料，没有确认记录的已匹配行取第一候选）、
// 哪些行还没有结论、哪些行不进报价（驳回、忽略）。与转化导出取「确认结果」的口径一致。
// 多级 BOM（清单第 164 节）：行上引用的子 BOM 一层层读出来（loadQuotationSources），同一份子 BOM 被引用几次只读一次。
// 加工费（清单第 197 节）：物料上的工序、封装族与加工费用代码由并行的物料改版加上——这里的读取一律「有就用、没有就当没有」
// （扩展类型 MaterialFeeFields，没有这些字段的老库照常报价）；封装键优先取物料参数里的 package_key，
// 没有参数记录时按行上的原始封装现算（packageKeyOf，与匹配同一个归一）
import { SUB_BOM_MAX_LEVELS, layerNumbersOf } from '@autobom/core'
import type { Payload } from 'payload'

import { PublicError } from '@/lib/utils/errors'

const CHUNK = 500

// 物料上加工费要用到的字段（另一路并行加的，还没落到本工作树时全是 undefined）
type MaterialFeeFields = {
  processCategory?: unknown
  packageFamily?: unknown
  purchaseCost?: unknown
  costBasis?: unknown
  processingFeeCode?: { raw?: unknown; key?: unknown } | null
}

const materialFeeFieldsOf = (material: Record<string, unknown>): MaterialFeeFields => ({
  processCategory: material.processCategory,
  packageFamily: material.packageFamily,
  purchaseCost: material.purchaseCost,
  costBasis: material.costBasis,
  processingFeeCode: typeof material.processingFeeCode === 'object' && material.processingFeeCode !== null ? (material.processingFeeCode as MaterialFeeFields['processingFeeCode']) : null,
})

// 物料参数里的封装键（material-parameters.package_key）：一个物料取第一条有键的记录
const paramPackageKeyOf = (rows: Array<Record<string, unknown>>): string => {
  for (const row of rows) {
    const key = typeof row.packageKey === 'string' ? row.packageKey : ''
    if (key) return key
  }
  return ''
}

const relationId = (value: unknown): string => {
  if (!value) return ''
  if (typeof value === 'object' && 'id' in (value as object)) return String((value as { id: unknown }).id)
  return String(value)
}

export type SourceLine = {
  rowId: string
  rowNo: number
  refdes: string
  description: string
  customerPartNumber: string
  manufacturerPN: string
  qty: number
  layer: string
  // 行的贴装层号（顶面 1、底面 2，core 的 layerNumbersOf 现算，不落库）；可制造性评审的双面检查用。两面都贴的行取第一层
  layerNo?: number | null
  // 行上的原始封装（没有物料或物料没有封装参数时，按它现算封装键）
  packageRaw?: string | null
  rowStatus: string
  // 驳回、忽略的行不进报价
  excluded: boolean
  // 已匹配待确认、待确认：还没有最终的物料
  open: boolean
  materialId: string | null
  materialCode: string
  materialManufacturerPN: string
  manufacturer: string
  category: string
  // ── 加工费要用的物料字段（清单第 197 节；另一路并行加的，老库上全是空——读取处「有就用、没有就当没有」）──
  // 物料的工序类别（smt/mi/…，物料库「安装方式」一列）
  processCategory?: string
  // 物料的封装族（packageFamilyOf 的结果）
  packageFamily?: string
  // 物料参数里记的封装键；没有参数记录时空串
  paramPackageKey?: string
  // 工作簿「加工费用代码」的归一键（processingFeeCode.key）
  feeCodeKey?: string
  // 物料上的采购成本（总成本拆分的结果）：行没有价格时报价退回它
  purchaseCost?: number | null
  // 其它候选（按排名），给降本建议用
  substitutes: Array<{ materialId: string; materialCode: string; materialManufacturerPN: string }>
  // 这一行引用的子 BOM：报价时按它的行把成本滚上来，这一行自己的物料不单独取价
  subBomId: string | null
}

export type QuotationSource = {
  bomFile: { id: string; versionLabel: string; customerId: string; projectName: string; parseStatus: string }
  lines: SourceLine[]
  openRows: number
  latestRunId: string | null
}

const EXCLUDED_STATUSES = new Set(['rejected', 'ignored'])
const OPEN_STATUSES = new Set(['matched', 'needs_review'])

export const loadQuotationSource = async (payload: Payload, bomFileId: string): Promise<QuotationSource | null> => {
  const bomFile = await payload
    .findByID({ collection: 'bom-files', id: bomFileId, depth: 0, overrideAccess: true })
    .catch(() => null)
  if (!bomFile) return null

  const rows: Array<{ id: string; rowNo: number; refdes?: string | null; description?: string | null; customerPartNumber?: string | null; manufacturerPN?: string | null; qty?: number | null; layer?: string | null; packageRaw?: string | null; subBom?: unknown; currentStatus?: string | null }> = []
  for (let page = 1; ; page += 1) {
    const found = await payload.find({ collection: 'bom-rows', where: { bomFile: { equals: bomFileId } }, sort: 'rowNo', limit: CHUNK, page, depth: 0, overrideAccess: true })
    rows.push(...(found.docs as unknown as (typeof rows)[number][]))
    if (!found.hasNextPage) break
  }

  const latestRun = await payload.find({ collection: 'matching-runs', where: { bomFile: { equals: bomFileId } }, sort: '-createdAt', limit: 1, depth: 0, overrideAccess: true })
  const latestRunId = relationId(latestRun.docs[0]?.id) || null

  // 每一行的候选（按排名）与最近一次结论
  const candidatesByRow = new Map<string, string[]>()
  const reviewedMaterialByRow = new Map<string, string>()
  if (latestRunId) {
    for (let page = 1; ; page += 1) {
      const found = await payload.find({ collection: 'matching-candidates', where: { matchingRun: { equals: latestRunId } }, sort: 'rank', limit: CHUNK, page, depth: 0, overrideAccess: true })
      for (const candidate of found.docs) {
        const materialId = relationId(candidate.material)
        if (!materialId) continue
        const rowId = relationId(candidate.bomRow)
        candidatesByRow.set(rowId, [...(candidatesByRow.get(rowId) || []), materialId])
      }
      if (!found.hasNextPage) break
    }
    const latestReviewByRow = new Map<string, { at: string; materialId: string }>()
    for (let page = 1; ; page += 1) {
      const found = await payload.find({ collection: 'bom-row-reviews', where: { matchingRun: { equals: latestRunId } }, sort: 'createdAt', limit: CHUNK, page, depth: 0, overrideAccess: true })
      for (const review of found.docs) {
        if (review.action !== 'confirm_candidate' && review.action !== 'manual_bind') continue
        const materialId = relationId(review.selectedMaterial)
        if (!materialId) continue
        const rowId = relationId(review.bomRow)
        const at = String(review.reviewedAt || review.createdAt)
        const previous = latestReviewByRow.get(rowId)
        if (!previous || previous.at < at) latestReviewByRow.set(rowId, { at, materialId })
      }
      if (!found.hasNextPage) break
    }
    for (const [rowId, entry] of latestReviewByRow) reviewedMaterialByRow.set(rowId, entry.materialId)
  }

  const materialIds = new Set<string>()
  const chosenByRow = new Map<string, string>()
  for (const row of rows) {
    const rowId = String(row.id)
    const reviewed = reviewedMaterialByRow.get(rowId)
    const top = candidatesByRow.get(rowId)?.[0]
    const chosen = reviewed || (row.currentStatus === 'matched' && top ? top : '') || ''
    if (chosen) {
      chosenByRow.set(rowId, chosen)
      materialIds.add(chosen)
      for (const candidate of candidatesByRow.get(rowId) || []) materialIds.add(candidate)
    }
  }
  const materials = new Map<
    string,
    { materialCode: string; manufacturerPN: string; manufacturer: string; category: string } & MaterialFeeFields
  >()
  const allIds = [...materialIds]
  for (let offset = 0; offset < allIds.length; offset += CHUNK) {
    const found = await payload.find({ collection: 'materials', where: { id: { in: allIds.slice(offset, offset + CHUNK) } }, limit: CHUNK, depth: 0, overrideAccess: true })
    for (const material of found.docs) {
      materials.set(String(material.id), {
        materialCode: material.materialCode || '',
        manufacturerPN: material.manufacturerPN || '',
        manufacturer: material.manufacturer || '',
        category: material.category || '',
        ...materialFeeFieldsOf(material as unknown as Record<string, unknown>),
      })
    }
  }

  // 物料参数里的封装键（material-parameters.package_key）：只给进报价的物料取；一个物料取第一条有键的
  const paramKeyByMaterial = new Map<string, string>()
  for (let offset = 0; offset < allIds.length; offset += CHUNK) {
    const found = await payload
      .find({ collection: 'material-parameters', where: { material: { in: allIds.slice(offset, offset + CHUNK) } }, limit: CHUNK, depth: 0, overrideAccess: true })
      .catch(() => ({ docs: [] as Array<Record<string, unknown>> }))
    for (const doc of found.docs as unknown as Array<Record<string, unknown>>) {
      const materialId = relationId(doc.material)
      if (!materialId || paramKeyByMaterial.has(materialId)) continue
      const key = paramPackageKeyOf([doc])
      if (key) paramKeyByMaterial.set(materialId, key)
    }
  }

  const lines: SourceLine[] = rows.map((row) => {
    const rowId = String(row.id)
    const materialId = chosenByRow.get(rowId) || null
    const material = materialId ? materials.get(materialId) : undefined
    const purchaseCost = typeof material?.purchaseCost === 'number' && Number.isFinite(material.purchaseCost) && material.purchaseCost > 0 ? material.purchaseCost : null
    return {
      rowId,
      rowNo: row.rowNo,
      refdes: row.refdes || '',
      description: row.description || '',
      customerPartNumber: row.customerPartNumber || '',
      manufacturerPN: row.manufacturerPN || '',
      qty: typeof row.qty === 'number' && row.qty > 0 ? row.qty : 1,
      layer: row.layer || '',
      layerNo: layerNumbersOf(row.layer || '')[0] ?? null,
      packageRaw: row.packageRaw || '',
      rowStatus: row.currentStatus || 'unprocessed',
      excluded: EXCLUDED_STATUSES.has(row.currentStatus || ''),
      open: OPEN_STATUSES.has(row.currentStatus || ''),
      materialId,
      materialCode: material?.materialCode || '',
      materialManufacturerPN: material?.manufacturerPN || '',
      manufacturer: material?.manufacturer || '',
      category: material?.category || '',
      processCategory: typeof material?.processCategory === 'string' ? material.processCategory : '',
      packageFamily: typeof material?.packageFamily === 'string' ? material.packageFamily : '',
      paramPackageKey: materialId ? paramKeyByMaterial.get(materialId) ?? '' : '',
      feeCodeKey: typeof material?.processingFeeCode?.key === 'string' ? material.processingFeeCode.key : '',
      purchaseCost,
      subBomId: relationId(row.subBom) || null,
      substitutes: (candidatesByRow.get(rowId) || []).filter((id) => id !== materialId).slice(0, 3).map((id) => ({
        materialId: id,
        materialCode: materials.get(id)?.materialCode || '',
        materialManufacturerPN: materials.get(id)?.manufacturerPN || '',
      })),
    }
  })

  return {
    bomFile: {
      id: String(bomFile.id),
      versionLabel: bomFile.versionLabel,
      customerId: relationId(bomFile.customer),
      projectName: bomFile.projectName || '',
      parseStatus: bomFile.parseStatus,
    },
    lines,
    openRows: lines.filter((line) => line.open).length,
    latestRunId,
  }
}

export type QuotationSources = {
  // 报价的那一份 BOM
  root: QuotationSource
  // 它的行引用到的子 BOM，按 BOM 的编号去重；同一份子 BOM 被引用几次只读一次，用在哪一层由引用它的那一行决定
  subs: Map<string, QuotationSource>
  // 展开之后一共几层（单层 BOM 是 1）
  levels: number
}

// 这几份 BOM 里进报价的行引用了哪些子 BOM（去重）
const subBomIdsOf = (source: QuotationSource): string[] => [
  ...new Set(source.lines.filter((line) => !line.excluded && line.subBomId).map((line) => line.subBomId as string)),
]

// 报价要用的全部来源：报价的那一份 BOM，连同它的行引用到的子 BOM（多级 BOM，清单第 164 节）。
// 沿着引用走下去，每一份 BOM 只读一次。引用成环（保存时已经拦下，这里是第二道）或层数超过上限时报出算不了报价的原因；
// 子 BOM 是不是完成了匹配、是不是同一个客户，在 quotations.ts 的 computeQuotation 里接着查
export const loadQuotationSources = async (payload: Payload, bomFileId: string): Promise<QuotationSources | null> => {
  const root = await loadQuotationSource(payload, bomFileId)
  if (!root) return null
  const subs = new Map<string, QuotationSource>()
  const labels = new Map<string, string>([[root.bomFile.id, root.bomFile.versionLabel]])
  // 这一份 BOM 连同它引用的子 BOM 一共几层；算过的记下来，同一份子 BOM 用在几个地方也只走一遍
  const depths = new Map<string, number>()
  // 正在走的这一条路径：走回路径上的某一份就是成环
  const walking = new Set<string>()
  const tooDeep = () => new PublicError(`子 BOM 的层级超过 ${SUB_BOM_MAX_LEVELS} 层，不能报价。`, 422)
  const cycleAt = (id: string) => new PublicError(`子 BOM 的引用形成了循环（${labels.get(id) ?? id}），不能报价。`, 422)
  // loaded：报价的那一份已经在手上，不再读第二遍，也不放进 subs——它不是自己的子 BOM（放进去的话，各层合计的行数会把它数两遍）
  const depthOf = async (id: string, along: number, loaded?: QuotationSource): Promise<number> => {
    const known = depths.get(id)
    if (known !== undefined) return known
    if (walking.has(id)) throw cycleAt(id)
    walking.add(id)
    const source = loaded ?? subs.get(id) ?? (await loadQuotationSource(payload, id))
    // 子 BOM 被删掉而引用还在（不该有）：按没有行处理
    if (source && !loaded) {
      subs.set(id, source)
      labels.set(id, source.bomFile.versionLabel)
    }
    let depth = 1
    for (const childId of source ? subBomIdsOf(source) : []) {
      // 先看成环再看层数：走回路径上的某一份是成环，原因更具体
      if (walking.has(childId)) throw cycleAt(childId)
      // along 是到这一份为止已经展开的层数（报价的那一份是 1）
      if (along + 1 > SUB_BOM_MAX_LEVELS) throw tooDeep()
      depth = Math.max(depth, 1 + (await depthOf(childId, along + 1)))
    }
    walking.delete(id)
    depths.set(id, depth)
    return depth
  }
  const levels = await depthOf(root.bomFile.id, 1, root)
  // 同一份子 BOM 用在更深的地方时，上面按路径的检查不一定触发：整份展开的层数在这里再核一次
  if (levels > SUB_BOM_MAX_LEVELS) throw tooDeep()
  return { root, subs, levels }
}
