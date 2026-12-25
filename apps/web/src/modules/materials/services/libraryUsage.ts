import { APIError } from 'payload'
import type { Payload } from 'payload'

import type { Actor } from '@/lib/access/policy'
import { getDbPool } from '@/lib/db/pool'
import type { MaterialLibrary } from '@/payload-types'

import { LIBRARY_NOT_ACCESSIBLE, LIBRARY_NOT_FOUND, canUseLibrary, libraryScopeOf } from './libraries'
import { usageCustomerScope, usageScopeClause } from './usage'

// 私有库复用报告（清单第 209 节，v2.36.0）：把物料库里的物料与物料使用现状连起来看——
// 这个库有多少只物料被 BOM 确认用过、用它的 BOM 与项目有多少、最常被复用的是哪几只、还没用上的有哪些。
// 读侧权限与「用得了这个库」一致（系统库、自己的私有库、共享给自己的私有库、范围是「全部」的账号）；
// 使用数据按调用人的客户范围收窄（与物料详情的复用统计同一个口径，见 usage.ts 的 usageCustomerScope）。
// 每只物料的「复用次数」沿用清单第 196 节的口径：用过它的 BOM 份数。

export type LibraryUsageTopMaterial = {
  materialId: string
  materialCode: string
  legacyCode: string | null
  normalizedName: string
  manufacturerPN: string | null
  bomCount: number
  projectCount: number
  usageRows: number
  lastUsedAt: string | null
}

export type LibraryUsageUnusedMaterial = {
  materialId: string
  materialCode: string
  normalizedName: string
}

export type LibraryUsageReport = {
  generatedAt: string
  library: {
    id: string
    name: string
    kind: 'system' | 'private'
    description: string
  }
  // 使用数据是否按调用人的客户范围收窄（范围是「全部」的账号为 false）
  customerScoped: boolean
  totals: {
    materials: number
    usedMaterials: number
    usageRatePct: number
    usageRows: number
    bomCount: number
    projectCount: number
    firstUsedAt: string | null
    lastUsedAt: string | null
  }
  topMaterials: LibraryUsageTopMaterial[]
  unusedMaterials: {
    total: number
    sample: LibraryUsageUnusedMaterial[]
  }
}

export const LIBRARY_USAGE_TOP_LIMIT = 15
export const LIBRARY_USAGE_UNUSED_SAMPLE_LIMIT = 20

const iso = (value: Date | string | null | undefined): string | null => {
  if (!value) return null
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
}

export const loadLibraryUsageReport = async (
  payload: Payload,
  input: { user: Actor | null; libraryId: string },
): Promise<LibraryUsageReport> => {
  if (!input.user) throw new APIError('请先登录。', 401)
  const scope = await libraryScopeOf(payload, input.user)
  const library = (await payload
    .findByID({ collection: 'material-libraries', id: input.libraryId, depth: 0, overrideAccess: true, disableErrors: true })
    .catch(() => null)) as MaterialLibrary | null
  if (!library) throw new APIError(LIBRARY_NOT_FOUND, 422)
  if (!canUseLibrary(scope, String(library.id))) throw new APIError(LIBRARY_NOT_ACCESSIBLE, 403)

  const libraryId = String(library.id)
  const usageScope = usageCustomerScope(input.user)
  const pool = getDbPool()
  const customerScoped = usageScope.kind === 'customers'

  const totalRes = await pool.query<{ n: number }>('SELECT count(*)::int AS n FROM materials WHERE library_id = $1', [libraryId])
  const totalMaterials = Number(totalRes.rows[0]?.n ?? 0)

  if (usageScope.kind === 'deny') {
    const unused = await pool.query<{ id: string; material_code: string; normalized_name: string }>(
      `SELECT id, material_code, normalized_name FROM materials WHERE library_id = $1 ORDER BY material_code ASC LIMIT $2`,
      [libraryId, LIBRARY_USAGE_UNUSED_SAMPLE_LIMIT],
    )
    return {
      generatedAt: new Date().toISOString(),
      library: { id: libraryId, name: library.name || '', kind: library.kind === 'system' ? 'system' : 'private', description: library.description || '' },
      customerScoped: true,
      totals: { materials: totalMaterials, usedMaterials: 0, usageRatePct: 0, usageRows: 0, bomCount: 0, projectCount: 0, firstUsedAt: null, lastUsedAt: null },
      topMaterials: [],
      unusedMaterials: {
        total: totalMaterials,
        sample: unused.rows.map((row) => ({ materialId: row.id, materialCode: row.material_code, normalizedName: row.normalized_name })),
      },
    }
  }

  const scopeFilter = usageScopeClause(usageScope, 'u.customer_id', 2)
  const usageParams: unknown[] = [libraryId, ...scopeFilter.values]

  const [usageRes, topRes] = await Promise.all([
    pool.query<{
      used_materials: number
      usage_rows: number
      bom_count: number
      project_count: number
      first_used_at: Date | null
      last_used_at: Date | null
    }>(
      `SELECT count(DISTINCT u.material_id)::int AS used_materials,
              count(u.id)::int AS usage_rows,
              count(DISTINCT u.bom_file_id)::int AS bom_count,
              count(DISTINCT (COALESCE(u.customer_id::text, ''), u.project_name))::int AS project_count,
              min(u.first_used_at) AS first_used_at,
              max(u.last_used_at) AS last_used_at
         FROM material_usages u
         JOIN materials m ON m.id = u.material_id
        WHERE m.library_id = $1${scopeFilter.clause}`,
      usageParams,
    ),
    pool.query<{
      id: string
      material_code: string
      legacy_code: string | null
      normalized_name: string
      manufacturer_p_n: string | null
      bom_count: number
      project_count: number
      usage_rows: number
      last_used_at: Date | null
    }>(
      `SELECT m.id, m.material_code, m.legacy_code, m.normalized_name, m.manufacturer_p_n,
              count(DISTINCT u.bom_file_id)::int AS bom_count,
              count(DISTINCT (COALESCE(u.customer_id::text, ''), u.project_name))::int AS project_count,
              count(u.id)::int AS usage_rows,
              max(u.last_used_at) AS last_used_at
         FROM materials m
         JOIN material_usages u ON u.material_id = m.id
        WHERE m.library_id = $1${scopeFilter.clause}
        GROUP BY m.id, m.material_code, m.legacy_code, m.normalized_name, m.manufacturer_p_n
        ORDER BY bom_count DESC, usage_rows DESC, m.material_code ASC
        LIMIT $${usageParams.length + 1}`,
      [...usageParams, LIBRARY_USAGE_TOP_LIMIT],
    ),
  ])

  const used = usageRes.rows[0]
  const usedMaterials = Number(used?.used_materials ?? 0)
  const unusedTotal = Math.max(0, totalMaterials - usedMaterials)
  let unusedSample: LibraryUsageUnusedMaterial[] = []
  if (unusedTotal > 0) {
    const unusedFilter = usageScopeClause(usageScope, 'u.customer_id', 2)
    const unusedRes = await pool.query<{ id: string; material_code: string; normalized_name: string }>(
      `SELECT m.id, m.material_code, m.normalized_name
         FROM materials m
        WHERE m.library_id = $1
          AND NOT EXISTS (
            SELECT 1 FROM material_usages u
             WHERE u.material_id = m.id${unusedFilter.clause}
          )
        ORDER BY m.material_code ASC
        LIMIT $${unusedFilter.values.length + 2}`,
      [libraryId, ...unusedFilter.values, LIBRARY_USAGE_UNUSED_SAMPLE_LIMIT],
    )
    unusedSample = unusedRes.rows.map((row) => ({ materialId: row.id, materialCode: row.material_code, normalizedName: row.normalized_name }))
  }

  return {
    generatedAt: new Date().toISOString(),
    library: { id: libraryId, name: library.name || '', kind: library.kind === 'system' ? 'system' : 'private', description: library.description || '' },
    customerScoped,
    totals: {
      materials: totalMaterials,
      usedMaterials,
      usageRatePct: totalMaterials > 0 ? Math.round((usedMaterials / totalMaterials) * 1000) / 10 : 0,
      usageRows: Number(used?.usage_rows ?? 0),
      bomCount: Number(used?.bom_count ?? 0),
      projectCount: Number(used?.project_count ?? 0),
      firstUsedAt: iso(used?.first_used_at),
      lastUsedAt: iso(used?.last_used_at),
    },
    topMaterials: topRes.rows.map((row) => ({
      materialId: row.id,
      materialCode: row.material_code,
      legacyCode: row.legacy_code,
      normalizedName: row.normalized_name,
      manufacturerPN: row.manufacturer_p_n,
      bomCount: Number(row.bom_count ?? 0),
      projectCount: Number(row.project_count ?? 0),
      usageRows: Number(row.usage_rows ?? 0),
      lastUsedAt: iso(row.last_used_at),
    })),
    unusedMaterials: { total: unusedTotal, sample: unusedSample },
  }
}
