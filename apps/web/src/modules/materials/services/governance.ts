import { APIError, type Payload, type PayloadRequest } from 'payload'
import {
  evaluateMaterialQuality,
  mergeCategoryTemplates,
  normalizeCategoryTemplate,
  normalizeDuplicateKey,
  type CategoryParamSpec,
  type CategoryTreeNodeInput,
  type MaterialParamEntry,
  type MaterialQualityGrade,
  type MaterialQualityIssue,
} from '@autobom/core'

import { can, deniedMessage, type Actor } from '@/lib/access/policy'
import { getDbPool } from '@/lib/db/pool'
import { runInTransaction } from '@/lib/payload/transaction'
import { recordAudit } from '@/modules/platform'

import { SYSTEM_MATERIAL_LIBRARY_ID } from './libraries'

// 物料主数据治理服务（N7-01 / N7-02）：
//   - 类目树与继承参数模板查询
//   - 制造商主数据查询
//   - 物料完整度评分与缺失字段汇总
//   - 重复物料检测与事务内非破坏性合并（保留历史候选与人工确认可追溯性）

const relationId = (value: unknown): string => {
  if (!value) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'object' && 'id' in (value as object)) return String((value as { id: unknown }).id)
  return ''
}

export type CategoryNodeSummary = {
  id: string
  code: string
  name: string
  parentId: string | null
  description: string
  sortOrder: number
  isActive: boolean
  ownTemplate: CategoryParamSpec[]
  effectiveTemplate: CategoryParamSpec[]
}

export const listCategoryTree = async (payload: Payload): Promise<CategoryNodeSummary[]> => {
  const res = await payload.find({
    collection: 'material-categories',
    limit: 500,
    depth: 0,
    sort: 'sortOrder',
    overrideAccess: true,
  })
  const inputs: CategoryTreeNodeInput[] = res.docs.map((doc) => ({
    id: String(doc.id),
    code: doc.code,
    name: doc.name,
    parentId: relationId(doc.parent) || null,
    parameterTemplate: normalizeCategoryTemplate(doc.parameterTemplate),
    sortOrder: Number(doc.sortOrder ?? 0),
  }))
  return res.docs.map((doc, idx) => ({
    id: String(doc.id),
    code: doc.code,
    name: doc.name,
    parentId: inputs[idx].parentId,
    description: doc.description || '',
    sortOrder: Number(doc.sortOrder ?? 0),
    isActive: doc.isActive !== false,
    ownTemplate: inputs[idx].parameterTemplate ?? [],
    effectiveTemplate: mergeCategoryTemplates(inputs, String(doc.id)),
  }))
}

export type MaterialQualityItem = {
  id: string
  materialCode: string
  normalizedName: string
  category: string
  manufacturer: string
  manufacturerPN: string
  defaultPackage: string
  lifecycleStatus: string
  score: number
  grade: MaterialQualityGrade
  missingFields: MaterialQualityIssue[]
  matchedParams: number
  requiredParams: number
}

export type MaterialQualityReport = {
  evaluatedCount: number
  averageScore: number
  gradeCounts: Record<MaterialQualityGrade, number>
  missingFieldCounts: Array<{ field: string; label: string; code?: MaterialQualityIssue['code']; count: number }>
  items: MaterialQualityItem[]
}

// 评估一批有效物料的数据质量：优先按 categoryNode 的继承模板打分，未挂节点时按 category 名称匹配同名类目模板
export const loadMaterialQualityReport = async (
  payload: Payload,
  options: { category?: string; limit?: number; maxScore?: number } = {},
): Promise<MaterialQualityReport> => {
  const limit = Math.max(1, Math.min(200, Number(options.limit || 50)))
  const sampleSize = Math.max(limit, 200)
  const categories = await listCategoryTree(payload)
  const templateById = new Map<string, CategoryParamSpec[]>()
  const templateByName = new Map<string, CategoryParamSpec[]>()
  for (const cat of categories) {
    templateById.set(cat.id, cat.effectiveTemplate)
    templateByName.set(cat.name.trim().toLowerCase(), cat.effectiveTemplate)
  }

  const pool = getDbPool()
  // 数据质量治理只看系统库（清单第 205 节）：这一页是给维护系统库的人看的，账号私有库里的物料不混进统计；
  // 重复物料更是只在库内才有意义（不同账号的库里各编各的号、同一只料会在好几个库里出现）
  const params: unknown[] = [SYSTEM_MATERIAL_LIBRARY_ID]
  const whereClauses = ['COALESCE(m.is_active, true) = true', 'm.library_id = $1']
  if (options.category?.trim()) {
    params.push(options.category.trim())
    whereClauses.push(`m.category = $${params.length}`)
  }
  params.push(sampleSize)

  const matRes = await pool.query<{
    id: string
    material_code: string
    normalized_name: string
    category: string | null
    category_node_id: string | null
    manufacturer: string | null
    manufacturer_p_n: string | null
    default_package: string | null
    lifecycle_status: string | null
  }>(
    `SELECT m.id, m.material_code, m.normalized_name, m.category, m.category_node_id,
            m.manufacturer, m.manufacturer_p_n, m.default_package, m.lifecycle_status::text AS lifecycle_status
       FROM materials m
      WHERE ${whereClauses.join(' AND ')}
      ORDER BY (CASE WHEN m.manufacturer IS NULL OR m.manufacturer = '' THEN 0 ELSE 1 END)
             + (CASE WHEN m.manufacturer_p_n IS NULL OR m.manufacturer_p_n = '' THEN 0 ELSE 1 END)
             + (CASE WHEN m.default_package IS NULL OR m.default_package = '' THEN 0 ELSE 1 END)
             + (CASE WHEN m.category IS NULL OR m.category = '' THEN 0 ELSE 1 END) ASC,
               m.updated_at DESC
      LIMIT $${params.length}`,
    params,
  )

  const ids = matRes.rows.map((r) => r.id)
  const paramsByMaterial = new Map<string, MaterialParamEntry[]>()
  if (ids.length > 0) {
    const paramRes = await pool.query<{
      material_id: string
      package: string | null
      capacitance: string | null
      resistance: string | null
      tolerance: string | null
      voltage: string | null
      power: string | null
      inductance: string | null
      frequency: string | null
      temperature: string | null
      extra_parameters: Record<string, unknown> | null
    }>(
      `SELECT material_id, package, capacitance, resistance, tolerance, voltage, power,
              inductance, frequency, temperature, extra_parameters
         FROM material_parameters
        WHERE material_id = ANY($1::uuid[])`,
      [ids],
    )
    const namedCols = [
      'package',
      'capacitance',
      'resistance',
      'tolerance',
      'voltage',
      'power',
      'inductance',
      'frequency',
      'temperature',
    ] as const
    for (const row of paramRes.rows) {
      const list = paramsByMaterial.get(row.material_id) ?? []
      for (const col of namedCols) {
        const v = row[col]
        if (v && v.trim()) list.push({ paramName: col, paramValueText: v.trim() })
      }
      if (row.extra_parameters && typeof row.extra_parameters === 'object' && !Array.isArray(row.extra_parameters)) {
        for (const [k, v] of Object.entries(row.extra_parameters)) {
          if (v !== null && v !== undefined && String(v).trim()) {
            list.push({ paramName: k, paramValueText: String(v).trim() })
          }
        }
      }
      paramsByMaterial.set(row.material_id, list)
    }
  }

  const gradeCounts: Record<MaterialQualityGrade, number> = { A: 0, B: 0, C: 0, D: 0 }
  const missingCounter = new Map<string, { field: string; label: string; code?: MaterialQualityIssue['code']; count: number }>()
  let scoreSum = 0
  const evaluated: MaterialQualityItem[] = []

  for (const row of matRes.rows) {
    const template =
      (row.category_node_id ? templateById.get(row.category_node_id) : undefined) ||
      (row.category ? templateByName.get(row.category.trim().toLowerCase()) : undefined) ||
      []
    const q = evaluateMaterialQuality(
      {
        materialCode: row.material_code,
        normalizedName: row.normalized_name,
        category: row.category,
        manufacturer: row.manufacturer,
        manufacturerPN: row.manufacturer_p_n,
        defaultPackage: row.default_package,
        lifecycleStatus: row.lifecycle_status,
      },
      paramsByMaterial.get(row.id) ?? [],
      template,
    )
    gradeCounts[q.grade] += 1
    scoreSum += q.score
    for (const issue of q.missingFields) {
      const prev = missingCounter.get(issue.field)
      if (prev) prev.count += 1
      else missingCounter.set(issue.field, { field: issue.field, label: issue.label, ...(issue.code ? { code: issue.code } : {}), count: 1 })
    }
    if (options.maxScore === undefined || q.score <= options.maxScore) {
      evaluated.push({
        id: row.id,
        materialCode: row.material_code,
        normalizedName: row.normalized_name,
        category: row.category || '',
        manufacturer: row.manufacturer || '',
        manufacturerPN: row.manufacturer_p_n || '',
        defaultPackage: row.default_package || '',
        lifecycleStatus: row.lifecycle_status || 'unknown',
        score: q.score,
        grade: q.grade,
        missingFields: q.missingFields,
        matchedParams: q.matchedParams,
        requiredParams: q.requiredParams,
      })
    }
  }

  evaluated.sort((a, b) => a.score - b.score || a.materialCode.localeCompare(b.materialCode))

  return {
    evaluatedCount: matRes.rows.length,
    averageScore: matRes.rows.length > 0 ? Math.round((scoreSum / matRes.rows.length) * 10) / 10 : 0,
    gradeCounts,
    missingFieldCounts: [...missingCounter.values()].sort((a, b) => b.count - a.count),
    items: evaluated.slice(0, limit),
  }
}

export type DuplicateMaterialMember = {
  id: string
  materialCode: string
  normalizedName: string
  manufacturer: string
  manufacturerPN: string
  defaultPackage: string
  lifecycleStatus: string
}

export type DuplicateMaterialCluster = {
  normalizedKey: string
  basis: 'manufacturerPN'
  count: number
  members: DuplicateMaterialMember[]
}

// 归一化制造商 PN 的 SQL 表达式（去掉空白与 - _ /、转大写），与核心包的 normalizeDuplicateKey 同口径；重复簇按它聚合
const DUPLICATE_KEY_SQL = `upper(regexp_replace(trim(manufacturer_p_n), '[\\s\\-_/]+', '', 'g'))`
// 参与重复检测的物料：有效、制造商 PN 不为空
// 只看系统库：重复物料只在库内才有意义（清单第 205 节）；库的 ID 是常量，直接写进 SQL
const DUPLICATE_SCOPE_SQL = `COALESCE(is_active, true) = true
        AND manufacturer_p_n IS NOT NULL
        AND trim(manufacturer_p_n) <> ''
        AND library_id = '${SYSTEM_MATERIAL_LIBRARY_ID}'`

// 检索词（归一化之后）变成 WHERE 片段与它的参数：按归一化 PN 的一部分匹配。检索词里的 % 是要找的字，不当通配符用
const duplicateQueryClause = (query?: string): { where: string; params: unknown[] } => {
  const normQuery = normalizeDuplicateKey(query)
  if (!normQuery) return { where: '', params: [] }
  return { where: `AND ${DUPLICATE_KEY_SQL} LIKE $1`, params: [`%${normQuery.replace(/%/g, '\\%')}%`] }
}

// 重复物料检测：按归一化制造商 PN 聚合有效物料，返回 count > 1 的重复簇（可选按 PN 子串过滤）。
// 只返回最大的若干簇（最多 100）；库里一共有多少簇见 countDuplicateMaterialClusters
export const detectDuplicateMaterials = async (options: { limit?: number; query?: string } = {}): Promise<DuplicateMaterialCluster[]> => {
  const limit = Math.max(1, Math.min(100, Number(options.limit || 30)))
  const pool = getDbPool()
  const { where: extraWhere, params: queryParams } = duplicateQueryClause(options.query)
  const sqlParams: unknown[] = [...queryParams]
  sqlParams.push(limit)
  const keyRes = await pool.query<{ norm_key: string; cnt: number }>(
    `SELECT ${DUPLICATE_KEY_SQL} AS norm_key,
            count(*)::int AS cnt
       FROM materials
      WHERE ${DUPLICATE_SCOPE_SQL}
        ${extraWhere}
      GROUP BY 1
     HAVING count(*) > 1
      ORDER BY cnt DESC, norm_key ASC
      LIMIT $${sqlParams.length}`,
    sqlParams,
  )
  const keys = keyRes.rows.map((r) => r.norm_key).filter(Boolean)
  if (keys.length === 0) return []

  const membersRes = await pool.query<{
    id: string
    material_code: string
    normalized_name: string
    manufacturer: string | null
    manufacturer_p_n: string
    default_package: string | null
    lifecycle_status: string | null
  }>(
    `SELECT id, material_code, normalized_name, manufacturer, manufacturer_p_n,
            default_package, lifecycle_status::text AS lifecycle_status
       FROM materials
      WHERE COALESCE(is_active, true) = true
        AND manufacturer_p_n IS NOT NULL
        AND library_id = '${SYSTEM_MATERIAL_LIBRARY_ID}'
        AND upper(regexp_replace(trim(manufacturer_p_n), '[\\s\\-_/]+', '', 'g')) = ANY($1::text[])
      ORDER BY library_order ASC NULLS LAST, created_at ASC`,
    [keys],
  )

  const grouped = new Map<string, DuplicateMaterialMember[]>()
  for (const row of membersRes.rows) {
    const key = normalizeDuplicateKey(row.manufacturer_p_n)
    if (!key) continue
    const list = grouped.get(key) ?? []
    list.push({
      id: row.id,
      materialCode: row.material_code,
      normalizedName: row.normalized_name,
      manufacturer: row.manufacturer || '',
      manufacturerPN: row.manufacturer_p_n,
      defaultPackage: row.default_package || '',
      lifecycleStatus: row.lifecycle_status || 'unknown',
    })
    grouped.set(key, list)
  }

  return keys
    .map((key) => {
      const members = grouped.get(key) ?? []
      return { normalizedKey: key, basis: 'manufacturerPN' as const, count: members.length, members }
    })
    .filter((c) => c.members.length > 1)
}

// 重复簇的总数（口径、检索词都与 detectDuplicateMaterials 相同）。
// 治理页的汇总卡片与页签上显示的数字要的是全量：此前显示的是列表的条数（最多 30），库里有几千个重复簇时也写着 30
export const countDuplicateMaterialClusters = async (options: { query?: string } = {}): Promise<number> => {
  const { where, params } = duplicateQueryClause(options.query)
  const res = await getDbPool().query<{ cnt: number }>(
    `SELECT count(*)::int AS cnt
       FROM (SELECT 1
               FROM materials
              WHERE ${DUPLICATE_SCOPE_SQL}
                ${where}
              GROUP BY ${DUPLICATE_KEY_SQL}
             HAVING count(*) > 1) clusters`,
    params,
  )
  return Number(res.rows[0]?.cnt ?? 0)
}

export type MergeMaterialResult = {
  primaryId: string
  duplicateId: string
  copiedAliases: number
  copiedParameters: number
}

// 合并重复物料的核心实现（可在外层事务中复用，如变更审批通过时原子执行）：
//   - 不覆盖历史候选与人工确认（保留完整追溯），改为把重复物料停用（isActive=false, lifecycleStatus='eol'）
//   - 将重复物料的物料编码、制造商 PN、既有别名与缺失参数合并到主物料上，确保后续 BOM 匹配仍可命中主物料
export const applyMaterialMergeInTx = async (
  payload: Payload,
  req: PayloadRequest,
  input: { primaryId: string; duplicateId: string; actorId: string; reason?: string },
): Promise<MergeMaterialResult> => {
  if (!input.primaryId || !input.duplicateId) throw new APIError('请同时指定主物料与待合并的重复物料。', 422)
  if (input.primaryId === input.duplicateId) throw new APIError('主物料与待合并物料不能是同一条。', 422)

  const [primary, duplicate] = await Promise.all([
    payload.findByID({ collection: 'materials', id: input.primaryId, depth: 0, overrideAccess: true, req }).catch(() => null),
    payload.findByID({ collection: 'materials', id: input.duplicateId, depth: 0, overrideAccess: true, req }).catch(() => null),
  ])
  if (!primary) throw new APIError('主物料不存在。', 404)
  if (!duplicate) throw new APIError('待合并的重复物料不存在。', 404)
  if (duplicate.isActive === false) throw new APIError('待合并物料已处于停用状态。', 422)

  const [primaryAliasesRes, dupAliasesRes, primaryParamsRes, dupParamsRes] = await Promise.all([
    payload.find({ collection: 'material-aliases', where: { material: { equals: primary.id } }, limit: 200, depth: 0, overrideAccess: true, req }),
    payload.find({ collection: 'material-aliases', where: { material: { equals: duplicate.id } }, limit: 200, depth: 0, overrideAccess: true, req }),
    payload.find({ collection: 'material-parameters', where: { material: { equals: primary.id } }, limit: 200, depth: 0, overrideAccess: true, req }),
    payload.find({ collection: 'material-parameters', where: { material: { equals: duplicate.id } }, limit: 200, depth: 0, overrideAccess: true, req }),
  ])

  const existingAliasKeys = new Set(
    primaryAliasesRes.docs.map((a) => `${a.aliasType}:${String(a.aliasValue).trim().toUpperCase()}`),
  )
  const aliasesToAdd: Array<{ aliasType: 'manufacturerPN' | 'supplierPN' | 'customerPN' | 'legacyName'; aliasValue: string }> = []

  // 把重复物料本身的编码和制造商 PN 保留为主物料别名
  if (duplicate.materialCode && duplicate.materialCode !== primary.materialCode) {
    aliasesToAdd.push({ aliasType: 'legacyName', aliasValue: duplicate.materialCode })
  }
  if (duplicate.manufacturerPN && duplicate.manufacturerPN !== primary.manufacturerPN) {
    aliasesToAdd.push({ aliasType: 'manufacturerPN', aliasValue: duplicate.manufacturerPN })
  }
  for (const a of dupAliasesRes.docs) {
    aliasesToAdd.push({ aliasType: a.aliasType, aliasValue: a.aliasValue })
  }

  let copiedAliases = 0
  for (const item of aliasesToAdd) {
    const sig = `${item.aliasType}:${item.aliasValue.trim().toUpperCase()}`
    if (!item.aliasValue.trim() || existingAliasKeys.has(sig)) continue
    existingAliasKeys.add(sig)
    await payload.create({
      collection: 'material-aliases',
      data: { material: primary.id, aliasType: item.aliasType, aliasValue: item.aliasValue.trim() },
      req,
      overrideAccess: true,
    })
    copiedAliases += 1
  }

  // 把重复物料的结构化参数补齐到主物料（主物料已有字段保留不覆盖）
  let copiedParameters = 0
  const dupParamDoc = dupParamsRes.docs[0]
  if (dupParamDoc) {
    const primaryParamDoc = primaryParamsRes.docs[0]
    const paramFields = [
      'category',
      'package',
      'capacitance',
      'resistance',
      'tolerance',
      'voltage',
      'power',
      'inductance',
      'frequency',
      'temperature',
    ] as const
    if (!primaryParamDoc) {
      await payload.create({
        collection: 'material-parameters',
        data: {
          material: primary.id,
          category: dupParamDoc.category,
          package: dupParamDoc.package,
          capacitance: dupParamDoc.capacitance,
          resistance: dupParamDoc.resistance,
          tolerance: dupParamDoc.tolerance,
          voltage: dupParamDoc.voltage,
          power: dupParamDoc.power,
          inductance: dupParamDoc.inductance,
          frequency: dupParamDoc.frequency,
          temperature: dupParamDoc.temperature,
          extraParameters: dupParamDoc.extraParameters,
        },
        req,
        overrideAccess: true,
      })
      copiedParameters = 1
    } else {
      const patch: Record<string, unknown> = {}
      for (const f of paramFields) {
        if (!primaryParamDoc[f] && dupParamDoc[f]) patch[f] = dupParamDoc[f]
      }
      if (Object.keys(patch).length > 0) {
        await payload.update({
          collection: 'material-parameters',
          id: primaryParamDoc.id,
          data: patch,
          req,
          overrideAccess: true,
        })
        copiedParameters = Object.keys(patch).length
      }
    }
  }

  // 停用重复物料，保留其记录供历史 BOM 候选与人工确认回溯
  await payload.update({
    collection: 'materials',
    id: duplicate.id,
    data: { isActive: false, lifecycleStatus: 'eol' },
    req,
    overrideAccess: true,
  })

  await recordAudit(
    payload,
    {
      actor: input.actorId,
      module: 'materials',
      action: 'merge_materials',
      targetType: 'materials',
      targetId: String(primary.id),
      afterData: {
        primaryId: String(primary.id),
        primaryCode: primary.materialCode,
        duplicateId: String(duplicate.id),
        duplicateCode: duplicate.materialCode,
        copiedAliases,
        copiedParameters,
        reason: input.reason || '',
      },
    },
    { req },
  )

  return { primaryId: String(primary.id), duplicateId: String(duplicate.id), copiedAliases, copiedParameters }
}

export const mergeDuplicateMaterials = async (
  payload: Payload,
  input: { primaryId: string; duplicateId: string; reason?: string; user: Actor | null },
): Promise<MergeMaterialResult> => {
  if (!input.user) throw new APIError('请先登录后再合并物料。', 401)
  if (!can(input.user, 'materials.write')) throw new APIError(deniedMessage('materials.write'), 403)
  return runInTransaction(payload, (req) =>
    applyMaterialMergeInTx(payload, req, {
      primaryId: input.primaryId,
      duplicateId: input.duplicateId,
      actorId: String(input.user!.id),
      reason: input.reason,
    }),
  )
}
