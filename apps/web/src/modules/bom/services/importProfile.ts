import type { Payload } from 'payload'

import {
  applyImportSpec,
  importSpecSchema,
  isEmptyImportSpec,
  legacyProfileToSpec,
  materializeSpecValues,
  type ImportSpec,
} from '@autobom/importers/shared'

const relationId = (value: unknown) => {
  if (!value) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'object' && 'id' in value) return String(value.id)
  return ''
}

// v0.18.0 起 bom-import-profiles 多了一列 spec（结构化导入规格：sheet、列映射、行过滤、推导字段）。
// 旧的五个 JSON 列（sheetRules / headerMappings / rowStartRules / requiredFields / preprocessRules）原样兼容：
// 没写 spec 的老配置照旧生效，写了 spec 时两者合并（spec 优先）。Worker 与上传前的实时预览都走这里，口径一致
export type ResolvedBomImportProfile = {
  profileId: string
  profileName: string
  // 新规格（已与旧写法合并；没有可用规则时各项为空）
  spec: ImportSpec
  // 兼容旧调用方：这些字段与 spec 同源
  parse: { sheetName?: string; headerRow?: number }
  requiredFields?: string[]
  // 这份规格里有没有任何会改变解析结果的规则（没有时 Worker 走原有的默认链路）
  hasRules: boolean
}

// 规格里的正则在 Zod 校验时只查「能不能编译」，这里再过滤一遍结构；解析失败的配置按可读错误抛出
const parseSpec = (value: unknown): ImportSpec | undefined => {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'object') return undefined
  const parsed = importSpecSchema.safeParse(value)
  if (!parsed.success) return undefined
  return parsed.data
}

const mergeSpec = (base: ImportSpec, extra: ImportSpec | undefined): ImportSpec => {
  if (!extra) return base
  const pick = <T>(a: T | undefined, b: T | undefined): T | undefined => (b !== undefined ? b : a)
  // 旧写法的列映射（别名）与新规格的列映射合并：同一目标字段以新规格为准，旧别名只补新规格没写的字段
  const newTargets = new Set((extra.columns ?? []).map((column) => column.target))
  const mergedColumns = [...(base.columns ?? []).filter((column) => !newTargets.has(column.target)), ...(extra.columns ?? [])]
  return {
    version: 1,
    sheet: pick(base.sheet, extra.sheet),
    arrangement: pick(base.arrangement, extra.arrangement),
    columns: mergedColumns.length > 0 ? mergedColumns : undefined,
    requiredFields: pick(base.requiredFields, extra.requiredFields),
    rowFilters: pick(base.rowFilters, extra.rowFilters),
    derivedFields: pick(base.derivedFields, extra.derivedFields),
    preprocessRules: pick(base.preprocessRules, extra.preprocessRules),
  }
}

// 导入配置解析（P1-03 + v0.18.0）：显式指定 profileId 时校验归属；否则取客户默认配置
// 配置与客户不符按可读错误抛出，由 Worker 失败回写链路呈现
export const resolveBomImportProfile = async (
  payload: Payload,
  input: { customerId: string; importProfileId?: string },
): Promise<ResolvedBomImportProfile | null> => {
  let profile: Record<string, unknown> | null = null

  if (input.importProfileId) {
    profile = (await payload
      .findByID({ collection: 'bom-import-profiles', id: input.importProfileId, depth: 0, overrideAccess: true })
      .catch(() => null)) as unknown as Record<string, unknown> | null
    if (!profile) throw new Error(`导入配置不存在：${input.importProfileId}`)
    if (relationId(profile.customer) !== input.customerId) {
      throw new Error(`导入配置 ${String(profile.profileName || '')} 不属于当前客户，请检查后重试。`)
    }
  } else {
    const found = await payload.find({
      collection: 'bom-import-profiles',
      where: { and: [{ customer: { equals: input.customerId } }, { isDefault: { equals: true } }] },
      sort: '-updatedAt',
      limit: 1,
      depth: 0,
      overrideAccess: true,
    })
    profile = (found.docs[0] ?? null) as unknown as Record<string, unknown> | null
  }

  if (!profile) return null

  // 旧写法翻译成规格，再与新规格合并（新规格优先）
  const legacySpec = legacyProfileToSpec({
    sheetRules: profile.sheetRules,
    headerMappings: profile.headerMappings,
    rowStartRules: profile.rowStartRules,
    requiredFields: profile.requiredFields,
    preprocessRules: profile.preprocessRules,
  })
  const explicit = parseSpec(profile.spec)
  const spec = mergeSpec(legacySpec, explicit)
  const sheetName = spec.sheet?.name
  const headerRow = spec.sheet?.headerRow
  const requiredFields = spec.requiredFields && spec.requiredFields.length > 0 ? spec.requiredFields : undefined

  return {
    profileId: String(profile.id),
    profileName: String(profile.profileName || ''),
    spec,
    parse: {
      sheetName: sheetName && sheetName.trim() ? sheetName : undefined,
      headerRow: headerRow && headerRow > 0 ? headerRow : undefined,
    },
    requiredFields,
    hasRules: !isEmptyImportSpec(spec),
  }
}

// 给导入 Worker 与上传前预览共用的「套用规格」：过滤行、映射列、推导字段，再把规格值落到标准键上。
// 没有规格时原样返回（与 v0.18.0 之前的行为完全一致）
export const applyProfileSpec = (
  records: Parameters<typeof applyImportSpec>[0],
  spec: ImportSpec | undefined,
): { records: typeof records; skipped: Array<{ rowNo: number; filterId: string }>; warnings: string[] } => {
  if (!spec || isEmptyImportSpec(spec)) return { records, skipped: [], warnings: [] }
  const applied = applyImportSpec(records, spec)
  return { records: materializeSpecValues(applied.records), skipped: applied.skipped, warnings: applied.warnings }
}
