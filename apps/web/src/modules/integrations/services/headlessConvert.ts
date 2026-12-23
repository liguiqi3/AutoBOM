import { createHash } from 'node:crypto'
import { APIError, type Payload } from 'payload'
import {
  buildOdooBomCsv,
  buildOdooBomResponse,
  type CanonicalHeadlessBomRow,
  type ResolvedHeadlessBomLine,
} from '@autobom/core'

import { can, canAccessCustomer, deniedMessage, seesEverything, type Actor } from '@/lib/access/policy'
import { getDbPool } from '@/lib/db/pool'
import { runInTransaction } from '@/lib/payload/transaction'
import { putObject } from '@/lib/storage/objectStorage'
import { ensureStoredFileRecord } from '@/lib/storage/storedFiles'
import {
  applyCustomerPreferencesToPolicy,
  findCandidatesWithDiagnostics,
  resolveMatchingProfileForBom,
  runMatchingForBomFile,
} from '@/modules/matching'
import { recordAudit } from '@/modules/platform'
import { resolveMaterialLibrary } from '@/modules/materials'

// Headless API-First BOM 实时转化与批量元器件标准化推荐引擎（v0.29.0）：
// 允许外部 ERP / PLM（含 Odoo PLM）/ MES / CI 脚本完全脱离网页界面，直接以 JSON 行数组调用现有 7.3 万+ 标准化物料库、
// 真值表与已发布规则版本完成自动匹配；支持无状态实时返回（persist: false）或落库追溯（persist: true，带 Idempotency-Key 去重）。

export interface HeadlessConvertInput {
  customerId?: string
  customerCode?: string
  versionLabel?: string
  matchingProfileId?: string | null
  // 物料库（清单第 205 节）：对着哪个物料库匹配；不给时是系统库。调用方（接口密钥绑定的账号）要能用这个库
  materialLibraryId?: string | null
  topK?: number
  persist?: boolean
  idempotencyKey?: string | null
  rows: CanonicalHeadlessBomRow[]
  // 确认这次不是幂等重放、马上要做新的转化之前调用一次（每日转化的名额在这里占，见 modules/platform/services/apiUsage.ts）
  beforeAccept?: () => Promise<void>
  actor: Actor | null
}

type ResolvedCustomer = {
  id: string
  name: string
  code: string
  substitutePolicy?: unknown
  preferredManufacturers?: Array<{ value?: string }> | null
}

// 按 ID 或编码找客户，并按调用方的数据范围校验（同步与异步两条 Headless 入口共用）
export const resolveHeadlessCustomer = async (
  payload: Payload,
  actor: NonNullable<Actor>,
  input: { customerId?: string; customerCode?: string },
): Promise<ResolvedCustomer> => {
  let customerDoc: ResolvedCustomer | null = null
  if (input.customerId) {
    customerDoc = (await payload
      .findByID({ collection: 'customers', id: input.customerId, depth: 0, overrideAccess: true })
      .catch(() => null)) as ResolvedCustomer | null
  } else if (input.customerCode) {
    const found = await payload.find({
      collection: 'customers',
      where: { code: { equals: input.customerCode.trim() } },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    })
    customerDoc = (found.docs[0] as unknown as ResolvedCustomer | undefined) || null
  }
  if (!customerDoc) throw new APIError('指定的客户不存在（请提供有效的 customerId 或 customerCode）。', 404)
  if (!seesEverything(actor) && !canAccessCustomer(actor, customerDoc.id)) {
    throw new APIError('当前账号或 API 密钥无权访问该客户。', 403)
  }
  return customerDoc
}

// 行号：没给的按顺序从 1 开始补；补完之后不能重复。Excel 上传的行号天然唯一，接口给的行号要是不唯一，
// 工作台里「第几行」就有了歧义（同步与异步两条 Headless 入口共用）
export const numberHeadlessRows = <T extends { rowNo?: number | null }>(rows: T[]): Array<T & { rowNo: number }> => {
  const numbered = rows.map((row, index) => {
    const rowNo = Number(row.rowNo)
    return { ...row, rowNo: Number.isInteger(rowNo) && rowNo > 0 ? rowNo : index + 1 }
  })
  const seen = new Set<number>()
  const duplicated: number[] = []
  for (const row of numbered) {
    const rowNo = Number(row.rowNo)
    if (seen.has(rowNo) && !duplicated.includes(rowNo)) duplicated.push(rowNo)
    seen.add(rowNo)
  }
  if (duplicated.length > 0) {
    const shown = duplicated.slice(0, 10).join('、')
    throw new APIError(`rows 里的行号（rowNo）不能重复：${shown}${duplicated.length > 10 ? ' 等' : ''}。没给 rowNo 的行按顺序从 1 开始编号，与显式给的行号相同也算重复。`, 422)
  }
  return numbered
}

const loadMaterialDetailsMap = async (payload: Payload, ids: string[]) => {
  const unique = [...new Set(ids.filter(Boolean))]
  if (unique.length === 0) return new Map<string, Record<string, unknown>>()
  const map = new Map<string, Record<string, unknown>>()
  for (let i = 0; i < unique.length; i += 200) {
    const chunk = unique.slice(i, i + 200)
    const res = await payload.find({
      collection: 'materials',
      where: { id: { in: chunk } },
      limit: chunk.length,
      depth: 0,
      overrideAccess: true,
    })
    for (const doc of res.docs) {
      map.set(String(doc.id), doc as unknown as Record<string, unknown>)
    }
  }
  return map
}

export const convertBomHeadless = async (payload: Payload, input: HeadlessConvertInput) => {
  if (!input.actor) throw new APIError('请先认证后再调用转化接口。', 401)
  if (input.persist && !can(input.actor, 'bom.import')) throw new APIError(deniedMessage('bom.import'), 403)
  if (!input.persist && !can(input.actor, 'bom.read') && !can(input.actor, 'materials.read')) {
    throw new APIError(deniedMessage('bom.read'), 403)
  }

  if (!Array.isArray(input.rows) || input.rows.length === 0) {
    throw new APIError('rows 不能为空，请至少提供 1 行 BOM 明细。', 400)
  }
  if (input.rows.length > 500) {
    throw new APIError(
      '同步 JSON 转化单次最多支持 500 行；行数更多时请用异步接口：JSON 行走 POST /api/v1/convert/async，Excel 文件走 POST /api/v1/boms/import。',
      413,
    )
  }

  // 行号在这条流水线里保持原样（没给的补上、重复的拒绝），后续一律用它
  const numberedRows = numberHeadlessRows(input.rows)

  const customer = await resolveHeadlessCustomer(payload, input.actor, {
    customerId: input.customerId,
    customerCode: input.customerCode,
  })
  const topK = Math.max(1, Math.min(10, Number(input.topK || 3)))
  const versionLabel = (input.versionLabel || `API-BOM-${new Date().toISOString().slice(0, 10)}`).trim()
  // 物料库：给了就核对调用方用得了（系统库或自己的私有库），不给是系统库
  const materialLibrary = await resolveMaterialLibrary(payload, { user: input.actor, libraryId: input.materialLibraryId })

  // 幂等去重：persist=true 且提供 Idempotency-Key 时，若同 hash 的 BOM 已存在则直接返回已落库结果
  const idemHash = input.idempotencyKey
    ? createHash('sha256').update(`api-v1:${customer.id}:${input.idempotencyKey}`, 'utf8').digest('hex')
    : null

  if (input.persist && idemHash) {
    const existing = await payload.find({
      collection: 'bom-files',
      where: { and: [{ customer: { equals: customer.id } }, { hash: { equals: idemHash } }] },
      limit: 1,
      depth: 0,
      overrideAccess: true,
    })
    if (existing.docs[0]) {
      const existingBomId = String(existing.docs[0].id)
      const exported = await exportBomStructuredResult(payload, { bomFileId: existingBomId, actor: input.actor })
      return {
        idempotentReplay: true,
        persisted: true,
        bomFileId: existingBomId,
        customerId: customer.id,
        customerCode: customer.code,
        customerName: customer.name,
        versionLabel: existing.docs[0].versionLabel,
        summary: exported.summary,
        rows: exported.lines,
      }
    }
  }

  // 幂等重放已经在上面返回了：从这里开始是一次新的转化，每日转化的名额在这里占
  await input.beforeAccept?.()

  // 解析匹配方案 + 客户偏好（与 Web 转化 100% 同一口径）
  const matchingProfile = await resolveMatchingProfileForBom(payload, {
    customerId: customer.id,
    profileId: input.matchingProfileId,
  })
  const policyWithPrefs = applyCustomerPreferencesToPolicy(matchingProfile?.policy, {
    substitutePolicy:
      customer.substitutePolicy === 'strict_pn' || customer.substitutePolicy === 'require_approval' || customer.substitutePolicy === 'allow'
        ? customer.substitutePolicy
        : undefined,
    preferredManufacturers: Array.isArray(customer.preferredManufacturers)
      ? customer.preferredManufacturers.map((item) => String(item?.value || '').trim()).filter(Boolean)
      : undefined,
  })
  const policy = { ...policyWithPrefs, version: 1 as const, candidateLimit: topK }

  // 读取当前已发布的规则版本与客户真值表（一次读取，整批复用）
  const [rvRes, truthRes] = await Promise.all([
    payload.find({
      collection: 'rule-versions',
      where: { status: { equals: 'published' } },
      sort: '-publishedAt',
      limit: 1,
      depth: 0,
      overrideAccess: true,
    }),
    payload.find({
      collection: 'truth-records',
      where: { customer: { equals: customer.id } },
      limit: 1000,
      depth: 0,
      overrideAccess: true,
    }),
  ])
  const ruleVersion = rvRes.docs[0] || null

  // 若 persist=true：写入 stored-files（JSON 原文）+ bom-files + bom-rows，并走标准 runMatchingForBomFile
  if (input.persist) {
    const rawJsonBuf = Buffer.from(JSON.stringify({ customerCode: customer.code, versionLabel, rows: numberedRows }, null, 2), 'utf8')
    const hash = idemHash || createHash('sha256').update(rawJsonBuf).digest('hex')
    const stored = await putObject({
      type: 'bom',
      originalFilename: `${versionLabel}.json`,
      buffer: rawJsonBuf,
      contentType: 'application/json',
    })

    const bomFileId = await runInTransaction(payload, async (req) => {
      const storedDoc = await ensureStoredFileRecord(payload, {
        storageKey: stored.storageKey,
        filename: stored.filename,
        originalFilename: `${versionLabel}.json`,
        mimeType: 'application/json',
        size: stored.size,
        sha256: stored.sha256,
        bucket: stored.bucket,
        uploadedBy: input.actor?.id ? String(input.actor.id) : undefined,
        sourceType: 'bom',
      })
      const bom = await payload.create({
        collection: 'bom-files',
        data: {
          file: storedDoc.id,
          customer: customer.id,
          versionLabel,
          hash,
          parseStatus: 'parsed',
          rowCount: numberedRows.length,
        },
        req,
        overrideAccess: true,
      })
      for (const r of numberedRows) {
        await payload.create({
          collection: 'bom-rows',
          data: {
            bomFile: bom.id,
            customer: customer.id,
            rowNo: r.rowNo,
            refdes: r.refdes || undefined,
            customerPartNumber: r.customerPartNumber || undefined,
            manufacturerPN: r.manufacturerPN || undefined,
            description: r.description || undefined,
            packageRaw: r.packageRaw || undefined,
            qty: r.qty ?? undefined,
            rawData: r as unknown as Record<string, unknown>,
            currentStatus: 'unprocessed',
          },
          req,
          overrideAccess: true,
        })
      }
      return String(bom.id)
    })

    await runMatchingForBomFile(payload, {
      bomFileId,
      customerId: customer.id,
      ruleVersionId: ruleVersion ? String(ruleVersion.id) : undefined,
      matchingProfileId: input.matchingProfileId,
      materialLibraryId: String(materialLibrary.id),
      triggeredBy: input.actor.id ? String(input.actor.id) : undefined,
    })

    await payload.update({
      collection: 'bom-files',
      id: bomFileId,
      data: { parseStatus: 'completed' },
      overrideAccess: true,
      context: { skipAudit: true },
    })

    await recordAudit(payload, {
      actor: input.actor.id ? String(input.actor.id) : undefined,
      module: 'bom',
      action: 'api_v1_convert_bom',
      targetType: 'bom-files',
      targetId: bomFileId,
      afterData: { customerId: customer.id, versionLabel, rowCount: numberedRows.length, persisted: true },
    })

    const exported = await exportBomStructuredResult(payload, { bomFileId, actor: input.actor })
    return {
      idempotentReplay: false,
      persisted: true,
      bomFileId,
      customerId: customer.id,
      customerCode: customer.code,
      customerName: customer.name,
      versionLabel,
      ruleVersion: ruleVersion?.versionCode || null,
      matchingProfile: matchingProfile?.name || 'default',
      summary: exported.summary,
      rows: exported.lines,
    }
  }

  // 无状态实时模式（persist=false）：逐行跑真实匹配管线（不落业务表，毫秒级返回）
  const rawResults = []
  const allMaterialIds: string[] = []
  for (const row of numberedRows) {
    const pipelineRes = await findCandidatesWithDiagnostics(
      payload,
      {
        refdes: row.refdes,
        manufacturerPN: row.manufacturerPN || row.customerPartNumber,
        description: row.description,
        packageRaw: row.packageRaw,
      },
      {
        customerName: customer.name,
        policy,
        truthRecords: truthRes.docs as never,
        libraries: [String(materialLibrary.id)],
      },
    )
    for (const c of pipelineRes.candidates) allMaterialIds.push(c.material)
    rawResults.push({ row, pipelineRes })
  }

  const materialsById = await loadMaterialDetailsMap(payload, allMaterialIds)
  let matchedRows = 0
  const confidenceCounts = { high: 0, medium: 0, low: 0 }

  const resolvedRows: Array<
    ResolvedHeadlessBomLine & {
      candidates: Array<{
        rank: number
        materialId: string
        materialCode: string
        normalizedName: string
        manufacturer: string
        manufacturerPN: string
        package: string
        category: string
        lifecycleStatus: string
        score: number
        confidence: string
        matchSource: string
        reasonSummary: string
      }>
    }
  > = rawResults.map(({ row, pipelineRes }) => {
    const candidates = pipelineRes.candidates.map((c, idx) => {
      const m = materialsById.get(c.material)
      return {
        rank: idx + 1,
        materialId: c.material,
        materialCode: String(m?.materialCode || ''),
        normalizedName: String(m?.normalizedName || ''),
        manufacturer: String(m?.manufacturer || ''),
        manufacturerPN: String(m?.manufacturerPN || ''),
        package: String(m?.defaultPackage || ''),
        category: String(m?.category || ''),
        lifecycleStatus: String(m?.lifecycleStatus || 'unknown'),
        score: c.score,
        confidence: String(c.confidence || 'low'),
        matchSource: c.matchSource,
        reasonSummary: c.reasonSummary,
      }
    })
    const top = candidates[0]
    const matched = Boolean(top && top.materialCode)
    if (matched && top) {
      matchedRows += 1
      if (top.confidence === 'high') confidenceCounts.high += 1
      else if (top.confidence === 'medium') confidenceCounts.medium += 1
      else confidenceCounts.low += 1
    }

    return {
      rowNo: row.rowNo,
      refdes: row.refdes,
      customerPartNumber: row.customerPartNumber,
      manufacturerPN: row.manufacturerPN,
      description: row.description,
      packageRaw: row.packageRaw,
      qty: row.qty ?? 1,
      externalLineId: row.externalLineId,
      matched,
      materialCode: top?.materialCode || '',
      normalizedName: top?.normalizedName || '',
      manufacturer: top?.manufacturer || '',
      resolvedManufacturerPN: top?.manufacturerPN || '',
      resolvedPackage: top?.package || '',
      category: top?.category || '',
      lifecycleStatus: top?.lifecycleStatus || '',
      score: top?.score || 0,
      confidence: (top?.confidence as 'high' | 'medium' | 'low') || 'unmatched',
      unmatchedReason: matched ? undefined : pipelineRes.unmatchedReason || 'no_candidate',
      candidates,
    }
  })

  const totalRows = numberedRows.length
  return {
    idempotentReplay: false,
    persisted: false,
    bomFileId: null,
    customerId: customer.id,
    customerCode: customer.code,
    customerName: customer.name,
    versionLabel,
    ruleVersion: ruleVersion?.versionCode || null,
    matchingProfile: matchingProfile?.name || 'default',
    summary: {
      totalRows,
      matchedRows,
      unmatchedRows: totalRows - matchedRows,
      matchRatePct: totalRows > 0 ? Math.round((matchedRows / totalRows) * 1000) / 10 : 0,
      confidenceCounts,
    },
    rows: resolvedRows,
  }
}

// 批量元器件推荐（不要求指定客户，直接查标准化的物料库；给了 materialLibraryId 时对着那一个库查，不给是系统库）
export const matchMaterialsBatch = async (
  payload: Payload,
  input: {
    items: Array<{ refdes?: string; manufacturerPN?: string; customerPartNumber?: string; description?: string; packageRaw?: string }>
    topK?: number
    actor: Actor | null
    materialLibraryId?: string | null
  },
) => {
  if (!input.actor) throw new APIError('请先认证。', 401)
  if (!can(input.actor, 'materials.read')) throw new APIError(deniedMessage('materials.read'), 403)
  if (!Array.isArray(input.items) || input.items.length === 0) throw new APIError('items 不能为空。', 400)
  if (input.items.length > 100) throw new APIError('单次最多查询 100 条元器件。', 413)

  const topK = Math.max(1, Math.min(10, Number(input.topK || 5)))
  const materialLibrary = await resolveMaterialLibrary(payload, { user: input.actor, libraryId: input.materialLibraryId })
  const rawRes = []
  const matIds: string[] = []
  for (const item of input.items) {
    const res = await findCandidatesWithDiagnostics(
      payload,
      {
        refdes: item.refdes || '',
        manufacturerPN: item.manufacturerPN || item.customerPartNumber || '',
        description: item.description || '',
        packageRaw: item.packageRaw || '',
      },
      { policy: { version: 1 as const, candidateLimit: topK }, libraries: [String(materialLibrary.id)] },
    )
    for (const c of res.candidates) matIds.push(c.material)
    rawRes.push({ item, res })
  }
  const materialsById = await loadMaterialDetailsMap(payload, matIds)

  return rawRes.map(({ item, res }, index) => ({
    index,
    input: item,
    unmatchedReason: res.candidates.length === 0 ? res.unmatchedReason || 'no_candidate' : null,
    candidates: res.candidates.map((c, idx) => {
      const m = materialsById.get(c.material)
      return {
        rank: idx + 1,
        materialId: c.material,
        materialCode: String(m?.materialCode || ''),
        normalizedName: String(m?.normalizedName || ''),
        manufacturer: String(m?.manufacturer || ''),
        manufacturerPN: String(m?.manufacturerPN || ''),
        package: String(m?.defaultPackage || ''),
        category: String(m?.category || ''),
        lifecycleStatus: String(m?.lifecycleStatus || 'unknown'),
        score: c.score,
        confidence: String(c.confidence || 'low'),
        matchSource: c.matchSource,
        reasonSummary: c.reasonSummary,
      }
    }),
  }))
}

// 读取已落库 BOM 的结构化标准化交付结果（供 JSON / Odoo JSON / Odoo CSV / Jira / Confluence 复用）
export const exportBomStructuredResult = async (
  payload: Payload,
  input: { bomFileId: string; actor: Actor | null },
) => {
  if (!input.actor) throw new APIError('请先认证。', 401)
  if (!can(input.actor, 'bom.read')) throw new APIError(deniedMessage('bom.read'), 403)

  const bom = await payload
    .findByID({ collection: 'bom-files', id: input.bomFileId, depth: 1, user: input.actor, overrideAccess: false })
    .catch(() => null)
  if (!bom) throw new APIError('BOM 不存在或无权访问。', 404)

  const customerObj = typeof bom.customer === 'object' && bom.customer ? bom.customer : null
  const customerId = customerObj ? String(customerObj.id) : String(bom.customer || '')
  const customerName = customerObj && 'name' in customerObj ? String(customerObj.name || '') : ''
  const customerCode = customerObj && 'code' in customerObj ? String(customerObj.code || '') : ''

  const pool = getDbPool()
  const [rowsRes, latestRunRes] = await Promise.all([
    pool.query<{
      id: string
      row_no: number
      refdes: string | null
      customer_part_number: string | null
      manufacturer_p_n: string | null
      description: string | null
      package_raw: string | null
      qty: number | null
      current_status: string
      normalized_data: Record<string, unknown> | null
      raw_data: Record<string, unknown> | null
    }>(
      `SELECT id, row_no, refdes, customer_part_number, manufacturer_p_n, description, package_raw, qty, current_status::text, normalized_data, raw_data
         FROM bom_rows
        WHERE bom_file_id = $1
        ORDER BY row_no ASC`,
      [bom.id],
    ),
    pool.query<{ id: string }>(
      `SELECT id FROM matching_runs WHERE bom_file_id = $1 ORDER BY created_at DESC LIMIT 1`,
      [bom.id],
    ),
  ])

  const rowIds = rowsRes.rows.map((r) => r.id)
  const latestRunId = latestRunRes.rows[0]?.id || null
  const candMap = new Map<
    string,
    { score: number; materialCode: string; normalizedName: string; manufacturer: string; manufacturerPN: string; pkg: string; category: string; lifecycle: string }
  >()
  const revMap = new Map<
    string,
    { action: string; materialCode: string; normalizedName: string; manufacturer: string; manufacturerPN: string; pkg: string; category: string; lifecycle: string }
  >()

  if (rowIds.length > 0) {
    const [candRes, revRes] = await Promise.all([
      latestRunId
        ? pool.query<{
            bom_row_id: string
            score: number
            material_code: string | null
            normalized_name: string | null
            manufacturer: string | null
            manufacturer_p_n: string | null
            default_package: string | null
            category: string | null
            lifecycle_status: string | null
          }>(
            `SELECT DISTINCT ON (mc.bom_row_id)
                    mc.bom_row_id, mc.score::float8 AS score,
                    m.material_code, m.normalized_name, m.manufacturer, m.manufacturer_p_n, m.default_package, m.category, m.lifecycle_status::text AS lifecycle_status
               FROM matching_candidates mc
               LEFT JOIN materials m ON m.id = mc.material_id
              WHERE mc.matching_run_id = $1 AND mc.bom_row_id = ANY($2::uuid[])
              ORDER BY mc.bom_row_id, mc.rank ASC`,
            [latestRunId, rowIds],
          )
        : Promise.resolve({ rows: [] }),
      pool.query<{
        bom_row_id: string
        action: string
        material_code: string | null
        normalized_name: string | null
        manufacturer: string | null
        manufacturer_p_n: string | null
        default_package: string | null
        category: string | null
        lifecycle_status: string | null
      }>(
        `SELECT DISTINCT ON (br.bom_row_id)
                br.bom_row_id, br.action::text AS action,
                m.material_code, m.normalized_name, m.manufacturer, m.manufacturer_p_n, m.default_package, m.category, m.lifecycle_status::text AS lifecycle_status
           FROM bom_row_reviews br
           LEFT JOIN materials m ON m.id = br.selected_material_id
          WHERE br.bom_row_id = ANY($1::uuid[])
          ORDER BY br.bom_row_id, br.created_at DESC`,
        [rowIds],
      ),
    ])

    for (const c of candRes.rows) {
      candMap.set(c.bom_row_id, {
        score: Number(c.score || 0),
        materialCode: c.material_code || '',
        normalizedName: c.normalized_name || '',
        manufacturer: c.manufacturer || '',
        manufacturerPN: c.manufacturer_p_n || '',
        pkg: c.default_package || '',
        category: c.category || '',
        lifecycle: c.lifecycle_status || 'unknown',
      })
    }
    for (const r of revRes.rows) {
      revMap.set(r.bom_row_id, {
        action: r.action,
        materialCode: r.material_code || '',
        normalizedName: r.normalized_name || '',
        manufacturer: r.manufacturer || '',
        manufacturerPN: r.manufacturer_p_n || '',
        pkg: r.default_package || '',
        category: r.category || '',
        lifecycle: r.lifecycle_status || 'unknown',
      })
    }
  }

  let matchedRows = 0
  const confidenceCounts = { high: 0, medium: 0, low: 0 }

  const lines: ResolvedHeadlessBomLine[] = rowsRes.rows.map((row) => {
    const rev = revMap.get(row.id)
    const cand = candMap.get(row.id)
    const resolvedByReview = rev && (rev.action === 'confirm_candidate' || rev.action === 'manual_bind')
    const rejected = rev && (rev.action === 'reject_all' || rev.action === 'ignore_row')
    const chosen = resolvedByReview ? rev : rejected ? null : cand || null
    const matched = Boolean(chosen && chosen.materialCode)
    const score = resolvedByReview ? cand?.score || 100 : cand?.score || 0
    const confidence: 'high' | 'medium' | 'low' | 'unmatched' = !matched
      ? 'unmatched'
      : score >= 90
        ? 'high'
        : score >= 75
          ? 'medium'
          : 'low'

    if (matched) {
      matchedRows += 1
      if (confidence === 'high') confidenceCounts.high += 1
      else if (confidence === 'medium') confidenceCounts.medium += 1
      else confidenceCounts.low += 1
    }

    const diag =
      row.normalized_data && typeof row.normalized_data.matchingDiagnostics === 'object'
        ? (row.normalized_data.matchingDiagnostics as { unmatchedReason?: string })
        : null

    // 外部系统给的行引用（Odoo 插件传 mrp.bom.line 的 id）只存在于原始行数据里：落库再读出时要带回去，
    // 否则 Odoo 格式的导出里没有 external_line_id，插件一行都对不上、一行都不回写（真实 Odoo 上才暴露）
    const rawExternal = row.raw_data ? (row.raw_data as { externalLineId?: unknown }).externalLineId : undefined

    return {
      rowNo: row.row_no,
      ...(typeof rawExternal === 'string' || typeof rawExternal === 'number' ? { externalLineId: String(rawExternal) } : {}),
      refdes: row.refdes || '',
      customerPartNumber: row.customer_part_number || '',
      manufacturerPN: row.manufacturer_p_n || '',
      description: row.description || '',
      packageRaw: row.package_raw || '',
      qty: Number(row.qty || 1),
      matched,
      materialCode: chosen?.materialCode || '',
      normalizedName: chosen?.normalizedName || '',
      manufacturer: chosen?.manufacturer || '',
      resolvedManufacturerPN: chosen?.manufacturerPN || '',
      resolvedPackage: chosen?.pkg || '',
      category: chosen?.category || '',
      lifecycleStatus: chosen?.lifecycle || '',
      score,
      confidence,
      unmatchedReason: matched ? undefined : diag?.unmatchedReason || 'no_candidate',
    }
  })

  const totalRows = lines.length
  const odooPayload = buildOdooBomResponse({
    code: bom.versionLabel || String(bom.id),
    productName: bom.versionLabel || String(bom.id),
    productCode: customerCode ? `${customerCode}-${bom.versionLabel}` : bom.versionLabel,
    lines,
  })

  return {
    bomFileId: String(bom.id),
    versionLabel: bom.versionLabel,
    customerId,
    customerCode,
    customerName,
    reviewPriority: bom.reviewPriority || 'normal',
    summary: {
      totalRows,
      matchedRows,
      unmatchedRows: totalRows - matchedRows,
      matchRatePct: totalRows > 0 ? Math.round((matchedRows / totalRows) * 1000) / 10 : 0,
      confidenceCounts,
    },
    lines,
    odooPayload,
    odooCsv: buildOdooBomCsv(odooPayload),
  }
}
