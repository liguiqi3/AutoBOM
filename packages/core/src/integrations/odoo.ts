import type { BomDiffEntry } from '../bom/diff'

// 国际标准 ERP / PLM 互操作适配层（Odoo MRP / Odoo PLM mrp.bom / product.product / mrp.eco）
// 零运行时依赖，支持将 Odoo mrp.bom 载荷转成 AutoBOM 标准化行，并将匹配结果回译为 Odoo JSON / CSV / ECO 变更明细。

export interface OdooBomLineInput {
  line_id?: string | number
  product_code?: string | null
  manufacturer_pn?: string | null
  description?: string | null
  package?: string | null
  product_qty?: number | string | null
  refdes?: string | null
  uom?: string | null
  layer?: string | null
}

export interface OdooBomPayload {
  bom_code?: string
  product_code?: string
  product_name?: string
  version?: string
  type?: 'normal' | 'phantom'
  product_qty?: number
  eco_id?: string | number | null
  lines: OdooBomLineInput[]
}

export interface CanonicalHeadlessBomRow {
  rowNo: number
  refdes: string
  customerPartNumber: string
  manufacturerPN: string
  description: string
  packageRaw: string
  qty: number | null
  layer?: string
  externalLineId?: string
}

export interface ResolvedHeadlessBomLine {
  rowNo: number
  refdes: string
  customerPartNumber: string
  manufacturerPN: string
  description: string
  packageRaw: string
  qty: number
  externalLineId?: string
  matched: boolean
  materialCode: string
  normalizedName: string
  manufacturer: string
  resolvedManufacturerPN: string
  resolvedPackage: string
  category: string
  lifecycleStatus: string
  score: number
  confidence: 'high' | 'medium' | 'low' | 'unmatched'
  unmatchedReason?: string
}

export interface OdooBomExportPayload {
  schema: 'odoo.mrp.bom.v1'
  code: string
  product_name: string
  product_code: string
  version: string
  type: 'normal' | 'phantom'
  product_qty: number
  summary: {
    total_lines: number
    matched_lines: number
    unmatched_lines: number
    match_rate_pct: number
  }
  products_to_upsert: Array<{
    default_code: string
    name: string
    categ_name: string
    manufacturer: string
    manufacturer_pn: string
    package: string
    lifecycle_status: string
    type: 'consu' | 'service'
  }>
  bom_line_ids: Array<{
    sequence: number
    external_line_id?: string
    product_default_code: string | null
    product_name: string
    product_qty: number
    x_refdes: string
    x_customer_pn: string
    x_manufacturer_pn: string
    x_package: string
    x_autobom_matched: boolean
    x_autobom_score: number
    x_autobom_confidence: string
    x_autobom_unmatched_reason: string | null
  }>
}

export interface OdooEcoChangeLine {
  change_type: 'add' | 'remove' | 'update' | 'refdes_move'
  product_code: string
  manufacturer_pn: string
  description: string
  old_qty: number | null
  new_qty: number | null
  qty_delta: number | null
  old_refdes: string
  new_refdes: string
  added_refdes: string[]
  removed_refdes: string[]
  field_changes: Array<{ field: string; before: string; after: string }>
}

const toFiniteNumber = (val: unknown): number | null => {
  if (val === null || val === undefined || val === '') return null
  const n = Number(val)
  return Number.isFinite(n) ? n : null
}

// Odoo 17 / 18 的 product.template.type 只有 consu 与 service（旧值 'product' 自 17 起不是合法取值，写入会被拒绝）；
// mrp.bom 的父产品也要求 type = consu。AutoBOM 不掌握客户的库存策略，统一按消耗品建，需要库存的在 Odoo 里改
export const ODOO_PRODUCT_TYPE = 'consu' as const

/** 写入 Odoo 前要先解析出的 ID：BOM 对应成品的 product.template，以及各子件的 product.product */
export interface OdooResolvedIds {
  productTmplId: number
  componentProductIdByCode: Record<string, number>
}

type BomLineCommand = [0, 0, { product_id: number; product_qty: number; sequence: number }]

/** 成品（BOM 的父产品）的 product.template 写入值 */
export const buildOdooProductTemplateVals = (payload: OdooBomExportPayload) => ({
  name: payload.product_name || payload.product_code,
  default_code: payload.product_code,
  type: ODOO_PRODUCT_TYPE,
})

/** 子件的 product.product 写入值 */
export const buildOdooComponentProductVals = (product: OdooBomExportPayload['products_to_upsert'][number]) => ({
  name: product.name || product.default_code,
  default_code: product.default_code,
  type: ODOO_PRODUCT_TYPE,
})

/**
 * mrp.bom 的写入值（Odoo 17 / 18 的 product_tmpl_id 是必填）。
 * replaceLines=true 用于更新已有 BOM：先清空原有行（(5, 0, 0)）再写入，保证 Odoo 里的行与 AutoBOM 的结果完全一致。
 * 未匹配的行没有对应物料，不写入 Odoo（它们在载荷的 bom_line_ids 里保留，供补库与报告使用）。
 */
export const buildOdooMrpBomVals = (
  payload: OdooBomExportPayload,
  ids: OdooResolvedIds,
  options: { replaceLines?: boolean } = {},
) => {
  const lineCommands: BomLineCommand[] = payload.bom_line_ids
    .filter((line) => line.product_default_code && ids.componentProductIdByCode[line.product_default_code] !== undefined)
    .map((line) => [
      0,
      0,
      {
        product_id: ids.componentProductIdByCode[line.product_default_code as string],
        product_qty: line.product_qty,
        sequence: line.sequence,
      },
    ])
  const commands: Array<[number, number, number] | BomLineCommand> = []
  if (options.replaceLines) commands.push([5, 0, 0])
  commands.push(...lineCommands)
  return {
    product_tmpl_id: ids.productTmplId,
    code: payload.code,
    type: payload.type,
    product_qty: payload.product_qty,
    bom_line_ids: commands,
  }
}

export const parseOdooBomPayload = (input: OdooBomPayload): CanonicalHeadlessBomRow[] => {
  const lines = Array.isArray(input.lines) ? input.lines : []
  return lines.map((line, index) => ({
    rowNo: index + 1,
    refdes: String(line.refdes ?? '').trim(),
    customerPartNumber: String(line.product_code ?? '').trim(),
    manufacturerPN: String(line.manufacturer_pn ?? '').trim(),
    description: String(line.description ?? '').trim(),
    packageRaw: String(line.package ?? '').trim(),
    qty: toFiniteNumber(line.product_qty),
    layer: line.layer ? String(line.layer).trim() : undefined,
    externalLineId: line.line_id !== undefined && line.line_id !== null ? String(line.line_id) : undefined,
  }))
}

export const buildOdooBomResponse = (input: {
  code: string
  productName: string
  productCode?: string
  version?: string
  type?: 'normal' | 'phantom'
  productQty?: number
  lines: ResolvedHeadlessBomLine[]
}): OdooBomExportPayload => {
  const productMap = new Map<string, OdooBomExportPayload['products_to_upsert'][number]>()
  let matchedLines = 0

  const bomLineIds = input.lines.map((line, idx) => {
    if (line.matched && line.materialCode) {
      matchedLines += 1
      if (!productMap.has(line.materialCode)) {
        productMap.set(line.materialCode, {
          default_code: line.materialCode,
          name: line.normalizedName || line.materialCode,
          categ_name: line.category || 'Components',
          manufacturer: line.manufacturer || '',
          manufacturer_pn: line.resolvedManufacturerPN || line.manufacturerPN || '',
          package: line.resolvedPackage || line.packageRaw || '',
          lifecycle_status: line.lifecycleStatus || 'active',
          type: ODOO_PRODUCT_TYPE,
        })
      }
    }

    return {
      sequence: (idx + 1) * 10,
      ...(line.externalLineId ? { external_line_id: line.externalLineId } : {}),
      product_default_code: line.matched && line.materialCode ? line.materialCode : null,
      product_name: line.matched ? line.normalizedName : line.description || line.manufacturerPN || line.customerPartNumber,
      product_qty: line.qty > 0 ? line.qty : 1,
      x_refdes: line.refdes,
      x_customer_pn: line.customerPartNumber,
      x_manufacturer_pn: line.matched ? line.resolvedManufacturerPN || line.manufacturerPN : line.manufacturerPN,
      x_package: line.matched ? line.resolvedPackage || line.packageRaw : line.packageRaw,
      x_autobom_matched: line.matched,
      x_autobom_score: line.score,
      x_autobom_confidence: line.confidence,
      x_autobom_unmatched_reason: line.matched ? null : line.unmatchedReason || 'no_candidate',
    }
  })

  const total = input.lines.length
  const unmatched = total - matchedLines
  return {
    schema: 'odoo.mrp.bom.v1',
    code: input.code,
    product_name: input.productName,
    product_code: input.productCode || input.code,
    version: input.version || '1.0',
    type: input.type || 'normal',
    product_qty: input.productQty && input.productQty > 0 ? input.productQty : 1,
    summary: {
      total_lines: total,
      matched_lines: matchedLines,
      unmatched_lines: unmatched,
      match_rate_pct: total > 0 ? Math.round((matchedLines / total) * 1000) / 10 : 0,
    },
    products_to_upsert: [...productMap.values()],
    bom_line_ids: bomLineIds,
  }
}

const escapeCsvCell = (val: unknown): string => {
  const text = val === null || val === undefined ? '' : String(val)
  if (/[",\r\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`
  return text
}

// 生成可直接导入 Odoo MRP（mrp.bom）的标准 CSV 格式（首行带主表列，后续行仅填子表列）
export const buildOdooBomCsv = (payload: OdooBomExportPayload): string => {
  const headers = [
    'id',
    'code',
    'product_tmpl_id/default_code',
    'type',
    'product_qty',
    'bom_line_ids/sequence',
    'bom_line_ids/product_id/default_code',
    'bom_line_ids/product_qty',
    'bom_line_ids/x_refdes',
    'bom_line_ids/x_manufacturer_pn',
    'bom_line_ids/x_autobom_confidence',
  ]
  const rows: string[] = [headers.join(',')]
  const extId = `autobom_bom_${payload.code.replace(/[^A-Za-z0-9_-]/g, '_')}`

  payload.bom_line_ids.forEach((line, idx) => {
    const isFirst = idx === 0
    const cols = [
      isFirst ? extId : '',
      isFirst ? payload.code : '',
      isFirst ? payload.product_code : '',
      isFirst ? payload.type : '',
      isFirst ? payload.product_qty : '',
      line.sequence,
      line.product_default_code || '',
      line.product_qty,
      line.x_refdes,
      line.x_manufacturer_pn,
      line.x_autobom_confidence,
    ]
    rows.push(cols.map(escapeCsvCell).join(','))
  })
  return rows.join('\n')
}

export const buildOdooEcoDiff = (entries: BomDiffEntry[]): OdooEcoChangeLine[] => {
  const result: OdooEcoChangeLine[] = []
  for (const entry of entries) {
    if (entry.kind === 'unchanged') continue
    const refRow = entry.target || entry.base
    const oldQty = entry.base?.qty ?? null
    const newQty = entry.target?.qty ?? null
    const qtyDelta =
      oldQty !== null && newQty !== null
        ? newQty - oldQty
        : newQty !== null
          ? newQty
          : oldQty !== null
            ? -oldQty
            : null

    result.push({
      change_type:
        entry.kind === 'added'
          ? 'add'
          : entry.kind === 'removed'
            ? 'remove'
            : entry.kind === 'refdes_moved'
              ? 'refdes_move'
              : 'update',
      product_code: String(refRow?.customerPartNumber || ''),
      manufacturer_pn: String(refRow?.manufacturerPN || ''),
      description: String(refRow?.description || ''),
      old_qty: oldQty,
      new_qty: newQty,
      qty_delta: qtyDelta,
      old_refdes: String(entry.base?.refdes || ''),
      new_refdes: String(entry.target?.refdes || ''),
      added_refdes: entry.addedRefdes,
      removed_refdes: entry.removedRefdes,
      field_changes: entry.changes.map((c) => ({ field: c.field, before: c.before, after: c.after })),
    })
  }
  return result
}
