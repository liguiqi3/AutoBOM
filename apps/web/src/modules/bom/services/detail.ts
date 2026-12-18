import type {
  AuditLog,
  BomFile,
  BomRow,
  BomRowReview,
  ImportJob,
  MatchingCandidate,
  MatchingRun,
  Material,
  RuleVersion,
  StoredFile,
  User,
} from '@/payload-types'

import type { Where } from 'payload'
import { buildCandidateEvidence, classifyConfidence, layerNumbersOf, type CandidateEvidence, type ConfidenceLevel } from '@autobom/core'

import { getDbPool } from '@/lib/db/pool'
import { can } from '@/lib/access/policy'
import { getPayloadClient } from '@/lib/payload'

import { layerGroupOf, layerEntriesOf, layerGroupsOf, layerCountsOf, matchesLayerFilter, parseBomLayerFilter, sortByLayer, type BomLayerGroup } from './rowLayers'
import { likeLiteral, rowNoOfKeyword } from './subBom'

type JsonRecord = Record<string, unknown>

const asRecord = (value: unknown): JsonRecord =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as JsonRecord) : {}

const relationId = (value: unknown) => {
  if (!value) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'object' && 'id' in value) return String(value.id)
  return ''
}

const relationObject = <T extends { id: string }>(value: unknown): T | null =>
  value && typeof value === 'object' && 'id' in value ? (value as T) : null

const displayUser = (value: unknown) => {
  const user = relationObject<User>(value)
  if (user) return user.email || user.id
  return relationId(value) || '-'
}

const displayFile = (value: unknown) => {
  const file = relationObject<StoredFile>(value)
  if (file) return file.originalFilename
  return relationId(value) || '-'
}

const displayRuleVersion = (value: unknown) => {
  const rule = relationObject<RuleVersion>(value)
  if (rule) return rule.versionCode
  return relationId(value) || '-'
}

const displayImportJob = (value: unknown) => relationId(value) || '-'

// 复核负责人的显示名：与复核队列一致（用户名优先，其次邮箱）；关系没展开时是 ID
const displayAssignee = (value: unknown) => {
  const account = relationObject<User>(value)
  return account ? account.username || account.email || account.id : relationId(value)
}

const displayMaterial = (value: unknown) => {
  const material = relationObject<Material>(value)
  if (!material) return null
  return {
    id: material.id,
    materialCode: material.materialCode,
    normalizedName: material.normalizedName,
    manufacturer: material.manufacturer || '',
    manufacturerPN: material.manufacturerPN || '',
    defaultPackage: material.defaultPackage || '',
    lifecycleStatus: material.lifecycleStatus || '',
  }
}

// focusRowId：定位到某一行（真值表核对、仿真差异点过来时带的 ?row=）
// layer：按贴装层筛选，层号或 'none'（没有层的行）；group=layer：按层分组、层号小的在前（清单第 193 节）
export type BomDetailQuery = { page: number; limit: number; status: string; q: string; focusRowId?: string; layer?: string | number | null; group?: string }

export const BOM_DETAIL_DEFAULT_LIMIT = 100
export const BOM_DETAIL_MAX_LIMIT = 200

export type BomDetailData = Awaited<ReturnType<typeof loadBomDetail>>

// 加载 BOM 详情（PRD §6.2.7 / §12.3）
// 行按页读取：状态与关键词筛选、翻页都在服务端完成（大表可达数千行，不能一次全量下发）；
// 信息条上的行数/匹配率/待确认/已确认始终按整个文件统计，不受当前页与筛选影响
export const loadBomDetail = async (id: string, user?: User | null, query?: Partial<BomDetailQuery>) => {
  let page = Math.max(1, query?.page || 1)
  const limit = Math.min(BOM_DETAIL_MAX_LIMIT, Math.max(1, query?.limit || BOM_DETAIL_DEFAULT_LIMIT))
  let status = query?.status || ''
  let q = (query?.q || '').trim()

  const payload = await getPayloadClient()
  // 授权在这一步完成：必须显式 overrideAccess: false——Local API 默认绕过访问控制（不传等于全量可读），
  // 客户范围之外的 BOM 要靠 bom-files 的 access 拦下，抛错后由页面返回 404。
  // 授权通过后再带关系读一遍供页面展示，下面的行、运行、候选、确认也都以这个已授权的 BOM 为条件：
  // 这些查询沿用默认的 overrideAccess，规则版本、确认人等关系字段才照常展开，
  // 不会因为普通用户无权读用户/规则集合而退化成一串 ID
  await payload.findByID({ collection: 'bom-files', id, user, depth: 0, overrideAccess: false })
  const bomFile = (await payload.findByID({ collection: 'bom-files', id, depth: 2 })) as BomFile
  const importJobId = relationId(bomFile.importJob)

  // 定位到某一行：这一行必须属于这份 BOM（别的 BOM 的行、不存在的行都当没给）。状态与关键词筛选可能把它筛掉，
  // 定位时两个筛选都不带；页码按它前面有多少行算出来，它一定在取回的这一页里
  const focusRow = query?.focusRowId
    ? ((await payload
        .find({ collection: 'bom-rows', user, where: { and: [{ id: { equals: query.focusRowId } }, { bomFile: { equals: id } }] }, limit: 1, depth: 0 })
        .catch(() => null))?.docs[0] ?? null)
    : null
  if (focusRow) {
    status = ''
    q = ''
    const before = await payload.find({
      collection: 'bom-rows',
      user,
      where: { and: [{ bomFile: { equals: id } }, { rowNo: { less_than: focusRow.rowNo } }] },
      limit: 1,
      depth: 0,
    })
    page = Math.floor(before.totalDocs / limit) + 1
  }

  const clauses: Where[] = [{ bomFile: { equals: id } }]
  if (status) clauses.push({ currentStatus: { equals: status } })
  if (q) {
    // 关键字按字面找（% 与 _ 不当通配符、反斜杠不吞字符），与「子 BOM」一栏找行是同一个转义；
    // 纯数字关键词同时按行号精确命中（只认 15 位以内的，更长的数字串只按文字找，免得超出整数列的范围）
    const literal = likeLiteral(q)
    const numericRow = rowNoOfKeyword(q)
    clauses.push({
      or: [
        { refdes: { contains: literal } },
        { customerPartNumber: { contains: literal } },
        { manufacturerPN: { contains: literal } },
        { description: { contains: literal } },
        ...(numericRow !== null ? [{ rowNo: { equals: numericRow } }] : []),
      ],
    })
  }

  // 按层筛选与分组（清单第 193 节）：层号不落库，按行上的层文字现算。定位到某一行时这两个都不带，否则那一行可能被筛掉
  const layerFilter = focusRow ? '' : parseBomLayerFilter(query?.layer)
  const groupByLayer = !focusRow && query?.group === 'layer'

  // 行按页读取。按层筛选或分组时数据库没法直接按层筛（层号是从文字现算的）：先只取每行的编号、行号与层
  // （轻量读取，不带关系），在内存里筛、排、切出这一页，再按编号取回这一页的行；其余情况照常让数据库筛与分页
  const readRows = async () => {
    if (layerFilter === '' && !groupByLayer) {
      const result = await payload.find({ collection: 'bom-rows', user, where: { and: clauses }, sort: 'rowNo', limit, page, depth: 1 })
      return { docs: result.docs as BomRow[], totalDocs: result.totalDocs, totalPages: result.totalPages, groups: [] as BomLayerGroup[], continues: false }
    }
    const light = await payload.find({
      collection: 'bom-rows',
      user,
      where: { and: clauses },
      sort: 'rowNo',
      limit: 0,
      depth: 0,
      select: { id: true, rowNo: true, layer: true },
    })
    let entries = layerEntriesOf(light.docs as Array<{ id: string; rowNo: number; layer?: string | null }>)
    if (layerFilter !== '') entries = entries.filter((entry) => matchesLayerFilter(entry, layerFilter))
    let groups: BomLayerGroup[] = []
    if (groupByLayer) {
      entries = sortByLayer(entries)
      groups = layerGroupsOf(entries)
    }
    const totalDocs = entries.length
    const totalPages = Math.max(1, Math.ceil(totalDocs / limit))
    // 筛出来的行比请求的页少时落在最后一页上（例如改了地址栏里的层号）
    page = Math.min(page, totalPages)
    const start = (page - 1) * limit
    const slice = entries.slice(start, start + limit)
    const docs = slice.length
      ? ((await payload.find({ collection: 'bom-rows', user, where: { id: { in: slice.map((entry) => entry.id) } }, limit: slice.length, depth: 1 })).docs as BomRow[])
      : []
    const byId = new Map(docs.map((doc) => [doc.id, doc]))
    // 页上第一行接着上一页的同一组时标出来（组头写「续」）
    const continues = start > 0 && slice.length > 0 && layerGroupOf(entries[start - 1].layerNos) === layerGroupOf(slice[0].layerNos)
    return { docs: slice.map((entry) => byId.get(entry.id)).filter((doc): doc is BomRow => Boolean(doc)), totalDocs, totalPages, groups, continues }
  }

  const [rowsResult, runsResult, layerStatsResult] = await Promise.all([
    readRows(),
    payload.find({ collection: 'matching-runs', user, where: { bomFile: { equals: id } }, sort: '-createdAt', limit: 5, depth: 2 }),
    // 整份文件各层的行数（按层的原文分组数出来，在这里归成层号）：与信息条上的数字一样不受筛选影响，给层筛选条用
    getDbPool().query<{ layer: string | null; n: number }>('SELECT layer, count(*)::int AS n FROM bom_rows WHERE bom_file_id = $1 GROUP BY layer', [id]),
  ])
  const layerCounts = layerCountsOf(layerStatsResult.rows)

  const rows = rowsResult.docs
  const runs = runsResult.docs as MatchingRun[]
  const latestRun = runs[0]
  const importJob = importJobId
    ? ((await payload
        .findByID({ collection: 'import-jobs', id: importJobId, depth: 1, overrideAccess: true })
        .catch(() => null)) as ImportJob | null)
    : null

  // 全文件统计（直连 SQL 聚合）：当前页之外的行同样计入
  const pool = getDbPool()
  const countByStatus = () =>
    pool.query<{ current_status: string; n: number }>(
      'SELECT current_status, count(*)::int AS n FROM bom_rows WHERE bom_file_id = $1 GROUP BY 1',
      [id],
    )
  const [statusRows, matchedRowsResult, reviewedRowsResult, transitionsResult] = latestRun
    ? await Promise.all([
        countByStatus(),
        pool.query<{ n: number }>(
          'SELECT count(DISTINCT bom_row_id)::int AS n FROM matching_candidates WHERE matching_run_id = $1',
          [latestRun.id],
        ),
        pool.query<{ n: number }>(
          'SELECT count(DISTINCT bom_row_id)::int AS n FROM bom_row_reviews WHERE matching_run_id = $1',
          [latestRun.id],
        ),
        pool.query<{
          id: string
          action: string
          from_stage: string
          to_stage: string
          note: string | null
          transitioned_at: Date
          actor_name: string | null
        }>(
          `SELECT t.id, t.action, t.from_stage, t.to_stage, t.note, t.transitioned_at,
                  COALESCE(NULLIF(u.username, ''), u.email, t.actor_id::text) AS actor_name
             FROM bom_status_transitions t
             LEFT JOIN users u ON u.id = t.actor_id
            WHERE t.bom_file_id = $1
            ORDER BY t.transitioned_at DESC
            LIMIT 50`,
          [id],
        ),
      ])
    : [
        await countByStatus(),
        { rows: [{ n: 0 }] },
        { rows: [{ n: 0 }] },
        await pool.query<{
          id: string
          action: string
          from_stage: string
          to_stage: string
          note: string | null
          transitioned_at: Date
          actor_name: string | null
        }>(
          `SELECT t.id, t.action, t.from_stage, t.to_stage, t.note, t.transitioned_at,
                  COALESCE(NULLIF(u.username, ''), u.email, t.actor_id::text) AS actor_name
             FROM bom_status_transitions t
             LEFT JOIN users u ON u.id = t.actor_id
            WHERE t.bom_file_id = $1
            ORDER BY t.transitioned_at DESC
            LIMIT 50`,
          [id],
        ),
      ]
  const totalRows = statusRows.rows.reduce((sum, row) => sum + Number(row.n), 0)
  const pendingRows = Number(statusRows.rows.find((row) => row.current_status === 'needs_review')?.n || 0)
  const matchedRows = Number(matchedRowsResult.rows[0]?.n || 0)
  // 已匹配且尚无确认结论（行状态仍为 matched）的行：批量确认首选候选的对象
  const matchedUnreviewed = Number(statusRows.rows.find((row) => row.current_status === 'matched')?.n || 0)
  const reviewedRows = Number(reviewedRowsResult.rows[0]?.n || 0)
  // 待处理行（与复核队列同一个口径）：已匹配 + 待确认。还有待处理行时导出的是草稿结果
  const openRows = matchedUnreviewed + pendingRows

  // 候选与确认只取当前页的行（按最近一次匹配运行）
  const rowIds = rows.map((row) => row.id)
  const scoped = rowIds.length > 0 && Boolean(latestRun)
  const [candidatesResult, reviewsResult] = await Promise.all([
    scoped
      ? payload.find({
          collection: 'matching-candidates',
          user,
          where: { and: [{ matchingRun: { equals: latestRun.id } }, { bomRow: { in: rowIds } }] },
          sort: 'rank',
          limit: 500,
          depth: 2,
        })
      : Promise.resolve({ docs: [] as MatchingCandidate[] }),
    scoped
      ? payload.find({
          collection: 'bom-row-reviews',
          user,
          where: { and: [{ matchingRun: { equals: latestRun.id } }, { bomRow: { in: rowIds } }] },
          sort: '-reviewedAt',
          limit: 100,
          depth: 2,
        })
      : Promise.resolve({ docs: [] as BomRowReview[] }),
  ])

  const targetIds = [
    bomFile.id,
    relationId(bomFile.importJob),
    ...rowIds,
    ...runs.map((run) => run.id),
  ].filter(Boolean)

  // 审计日志只对管理人员与只读审计员开放（与 audit-logs 的读取权限一致）；
  // 普通用户不查也不展示这个页签，此前他们能在 BOM 详情里看到该 BOM 的全部审计记录
  const canReadAudit = Boolean(user && can(user, 'audit.read'))
  const auditLogsResult = canReadAudit
    ? await payload
        .find({
          collection: 'audit-logs',
          user,
          where: { targetId: { in: targetIds } },
          sort: '-createdAt',
          limit: 100,
          depth: 1,
          overrideAccess: true,
        })
        .catch(() => ({ docs: [] as AuditLog[] }))
    : { docs: [] as AuditLog[] }

  const candidates = (candidatesResult.docs as MatchingCandidate[]).map((candidate) => {
    const breakdown = asRecord(candidate.scoreBreakdown)
    const matchSource = (candidate.matchSource || 'rule') as 'pn' | 'precise' | 'gear' | 'rule' | 'truth'
    const confidence =
      breakdown.confidence === 'high' || breakdown.confidence === 'medium' || breakdown.confidence === 'low'
        ? (breakdown.confidence as ConfidenceLevel)
        : classifyConfidence({ matchSource, score: candidate.score, scoreBreakdown: breakdown })
    const evidence = Array.isArray(breakdown.evidence)
      ? (breakdown.evidence as CandidateEvidence[])
      : buildCandidateEvidence({ matchSource, score: candidate.score, scoreBreakdown: breakdown })
    return {
      id: candidate.id,
      rowId: relationId(candidate.bomRow),
      rowNo: relationObject<BomRow>(candidate.bomRow)?.rowNo || null,
      material: displayMaterial(candidate.material),
      rank: candidate.rank,
      score: candidate.score,
      matchSource,
      confidence,
      evidence,
      reasonSummary: candidate.reasonSummary || '',
      scoreBreakdown: breakdown,
      reviewStatus: candidate.reviewStatus || 'pending',
      isSelected: Boolean(candidate.isSelected),
      createdAt: candidate.createdAt,
    }
  })

  const reviews = (reviewsResult.docs as BomRowReview[]).map((review) => ({
    id: review.id,
    rowId: relationId(review.bomRow),
    rowNo: relationObject<BomRow>(review.bomRow)?.rowNo || null,
    matchingRunId: relationId(review.matchingRun),
    selectedCandidateId: relationId(review.selectedCandidate),
    selectedMaterial: displayMaterial(review.selectedMaterial),
    action: review.action,
    comment: review.comment || '',
    reviewedBy: displayUser(review.reviewedBy),
    reviewedAt: review.reviewedAt,
  }))

  const auditLogs = (auditLogsResult.docs as AuditLog[]).map((log) => ({
    id: log.id,
    module: log.module,
    action: log.action,
    targetType: log.targetType,
    targetId: log.targetId,
    actor: displayUser(log.actor),
    meta: asRecord(log.meta),
    createdAt: log.createdAt,
  }))

  const matchedRowIds = new Set(candidates.map((candidate) => candidate.rowId))
  const reviewedRowIds = new Set(reviews.map((review) => review.rowId))
  const stagingStats = asRecord(importJob?.stagingStats)
  const finalStats = asRecord(importJob?.finalStats)
  const conversionMode = asRecord(finalStats.conversionMode)

  return {
    // 正在定位的那一行（没有定位时是 null）：页面上高亮并滚到它
    focusRowId: focusRow?.id ?? null,
    pagination: {
      page,
      limit,
      status,
      q,
      // 层筛选（层号或 'none'，没筛是空串）与是否按层分组：页面上拼链接时原样带走
      layer: layerFilter === '' ? '' : String(layerFilter),
      group: groupByLayer ? 'layer' : '',
      totalDocs: rowsResult.totalDocs,
      totalPages: rowsResult.totalPages,
    },
    // 贴装层（清单第 193 节）：整份文件各层的行数（一行写在几个层上就各算一次）、有层与没有层的行数；
    // 按层分组时另有筛选出来的各组行数。这份 BOM 的行都没有写层时 counts 是空的，页面上不出层筛选条
    layers: {
      counts: layerCounts.counts,
      labelled: layerCounts.labelled,
      unlabelled: layerCounts.unlabelled,
      groups: rowsResult.groups,
    },
    bomFile: {
      id: bomFile.id,
      versionLabel: bomFile.versionLabel,
      source: bomFile.source || '-',
      parseStatus: bomFile.parseStatus,
      lifecycleStatus: (bomFile.lifecycleStatus as 'active' | 'delivered' | 'archived') || 'active',
      frozen: Boolean(bomFile.frozen),
      derivationKind: (bomFile.derivationKind as 'upload' | 'merge' | 'split') || 'upload',
      sourceBoms: Array.isArray(bomFile.sourceBoms)
        ? bomFile.sourceBoms
            .map((item) => {
              const obj = relationObject<{ id: string; versionLabel?: string }>(item)
              if (obj) return { id: obj.id, versionLabel: obj.versionLabel || obj.id }
              const sid = relationId(item)
              return sid ? { id: sid, versionLabel: sid } : null
            })
            .filter((item): item is { id: string; versionLabel: string } => item !== null)
        : [],
      rowCount: bomFile.rowCount || totalRows,
      hash: bomFile.hash,
      customerId: relationId(bomFile.customer),
      customerName: relationObject<{ id: string; name?: string }>(bomFile.customer)?.name || relationId(bomFile.customer),
      sourceFile: displayFile(bomFile.file),
      importJobId: displayImportJob(bomFile.importJob),
      uploadedBy: displayUser(bomFile.uploadedBy),
      notes: bomFile.notes || '',
      createdAt: bomFile.createdAt,
      updatedAt: bomFile.updatedAt,
      // 复核安排（字段由 review 模块的服务维护，这里只读出来展示）
      review: {
        priority: (bomFile.reviewPriority as 'normal' | 'high' | 'urgent') || 'normal',
        dueAt: bomFile.reviewDueAt || null,
        // 超期按服务器的当前时间算：还有待处理行、并且截止时间已过
        overdue: Boolean(bomFile.reviewDueAt && !bomFile.reviewCompletedAt && new Date(bomFile.reviewDueAt).getTime() < Date.now()),
        projectId: relationId(bomFile.project),
        projectName: bomFile.projectName || '',
        assigneeId: relationId(bomFile.reviewAssignee),
        assigneeName: displayAssignee(bomFile.reviewAssignee),
        assignedAt: bomFile.reviewAssignedAt || null,
        completedAt: bomFile.reviewCompletedAt || null,
      },
    },
    importJob: {
      id: importJobId,
      status: importJob?.status || '',
      stagingStats,
      finalStats,
      matchedRows: typeof finalStats.matchedRows === 'number' ? finalStats.matchedRows : 0,
      pendingRows: typeof finalStats.pendingRows === 'number' ? finalStats.pendingRows : 0,
      conversionRows: typeof finalStats.conversionRows === 'number' ? finalStats.conversionRows : 0,
      conversionFileId: typeof finalStats.conversionFile === 'string' ? finalStats.conversionFile : '',
      conversionFilename:
        typeof finalStats.conversionFilename === 'string' ? finalStats.conversionFilename : 'BOM转化结果.xlsx',
      conversionMode: {
        arrangement: typeof conversionMode.arrangement === 'string' ? conversionMode.arrangement : '列',
        matchMode: typeof conversionMode.matchMode === 'string' ? conversionMode.matchMode : '性能优先',
        needGearQuery: Boolean(conversionMode.needGearQuery),
      },
    },
    rows: rows.map((row, index) => {
      // 这一行归到的层号（认法在核心包）：页面上的叫法、按层分组的组头都用它
      const layerNos = layerNumbersOf(row.layer)
      // 按层分组时：这一行是不是页上一组的头一行（页上第一行也算——它接着上一页的同一组时组头写「续」，见 groupContinues）
      const groupStart = groupByLayer && (index === 0 || layerGroupOf(layerNumbersOf(rows[index - 1].layer)) !== layerGroupOf(layerNos))
      return {
        id: row.id,
        rowNo: row.rowNo,
        rawData: asRecord(row.rawData),
        normalizedData: asRecord(row.normalizedData),
        customerPartNumber: row.customerPartNumber || '',
        manufacturerPN: row.manufacturerPN || '',
        description: row.description || '',
        refdes: row.refdes || '',
        qty: row.qty ?? null,
        packageRaw: row.packageRaw || '',
        layer: row.layer || '',
        layerNos,
        groupStart,
        groupContinues: groupByLayer && index === 0 && rowsResult.continues,
        parseErrors: row.parseErrors,
        // 这一行引用的子 BOM（多级 BOM，清单第 164 节）；没有引用是 null
        subBom: (() => {
          const doc = relationObject<{ id: string; versionLabel?: string; parseStatus?: string }>(row.subBom)
          return doc ? { id: doc.id, versionLabel: doc.versionLabel || doc.id, parseStatus: doc.parseStatus || '' } : null
        })(),
        currentStatus: row.currentStatus || 'unprocessed',
        hasCandidates: matchedRowIds.has(row.id),
        hasReview: reviewedRowIds.has(row.id),
        updatedAt: row.updatedAt,
      }
    }),
    runs: runs.map((run) => ({
      id: run.id,
      status: run.status,
      ruleVersion: displayRuleVersion(run.ruleVersion),
      startedAt: run.startedAt || '',
      finishedAt: run.finishedAt || '',
      durationMs: run.durationMs || 0,
      stats: asRecord(run.stats),
      errorMessage: run.errorMessage || '',
      createdAt: run.createdAt,
    })),
    latestRunId: latestRun?.id || '',
    canReadAudit,
    candidates,
    reviews,
    auditLogs,
    timeline: buildTimeline({
      bomFile,
      importJob,
      runs: runs.map((run) => ({
        id: run.id,
        status: run.status,
        ruleVersion: displayRuleVersion(run.ruleVersion),
        startedAt: run.startedAt || '',
        finishedAt: run.finishedAt || '',
        durationMs: run.durationMs || 0,
        stats: asRecord(run.stats),
        errorMessage: run.errorMessage || '',
        createdAt: run.createdAt,
      })),
      reviews,
      transitions: transitionsResult.rows.map((row) => ({
        id: row.id,
        action: row.action,
        fromStage: row.from_stage,
        toStage: row.to_stage,
        note: row.note || '',
        actor: row.actor_name || '',
        transitionedAt: row.transitioned_at.toISOString(),
      })),
      auditLogs,
    }),
    stats: {
      displayedRows: rows.length,
      totalRows,
      matchedRows,
      pendingRows,
      reviewedRows,
      matchedUnreviewed,
      openRows,
      candidates: candidates.length,
      successRate: totalRows > 0 ? matchedRows / totalRows : 0,
    },
  }
}

// ── BOM 转化时间线：聚合导入/匹配/确认/导出/审计为统一事件流 ──
// 数据层只产出结构化事件（key 指向词典键 + 插值参数），文案由界面层按当前语言拼装

export type TimelineEvent = {
  id: string
  timestamp: string
  type: 'upload' | 'parse' | 'match' | 'review' | 'export' | 'retry' | 'fail' | 'system'
  key: string
  params: Record<string, string | number | boolean>
  actor: string
  tone: 'ok' | 'warn' | 'danger' | 'info' | ''
}

type TimelineAuditLog = { id: string; module: string; action: string; actor: string; createdAt: string; meta: Record<string, unknown> }

const buildTimeline = (input: {
  bomFile: BomFile
  importJob: ImportJob | null
  runs: Array<{ id: string; status: string; ruleVersion: string; startedAt: string; finishedAt: string; durationMs: number; stats: Record<string, unknown>; errorMessage: string; createdAt: string }>
  reviews: Array<{ id: string; rowNo: number | null; action: string; selectedMaterial: { materialCode: string } | null; reviewedBy: string; reviewedAt: string }>
  transitions: Array<{ id: string; action: string; fromStage: string; toStage: string; note: string; actor: string; transitionedAt: string }>
  auditLogs: TimelineAuditLog[]
}): TimelineEvent[] => {
  const events: TimelineEvent[] = []
  const { bomFile, importJob } = input
  const percent = (value: unknown) => (typeof value === 'number' ? Math.round(value * 100) : null)

  // 1. 上传 + 解析
  events.push({
    id: `upload-${bomFile.id}`,
    timestamp: bomFile.createdAt,
    type: 'upload',
    key: 'tl.upload',
    params: { file: bomFile.versionLabel, source: bomFile.source || 'web-upload' },
    actor: displayUser(bomFile.uploadedBy),
    tone: 'info',
  })

  if (importJob) {
    const state = importJob.status === 'completed' ? 'done' : importJob.status === 'failed' ? 'failed' : 'running'
    events.push({
      id: `parse-${importJob.id}`,
      timestamp: importJob.updatedAt || importJob.createdAt,
      type: 'parse',
      key: `tl.parse.${state}`,
      params: { stagingDone: Boolean(importJob.stagingStats), finalDone: Boolean(importJob.finalStats) },
      actor: '',
      tone: state === 'done' ? 'ok' : state === 'failed' ? 'danger' : 'warn',
    })
  }

  // 2. 匹配运行（含运行内记录的导出）
  for (const run of input.runs) {
    const stats = run.stats || {}
    const state = run.status === 'completed' ? 'done' : run.status === 'failed' ? 'failed' : 'running'
    const rate = percent(stats.successRate)
    events.push({
      id: `match-${run.id}`,
      timestamp: run.finishedAt || run.createdAt,
      type: 'match',
      key: `tl.match.${state}`,
      params: {
        rule: run.ruleVersion,
        rate: rate === null ? '' : `${rate}%`,
        ms: run.durationMs || 0,
        error: run.errorMessage || '',
      },
      actor: '',
      tone: state === 'done' ? 'ok' : state === 'failed' ? 'danger' : 'warn',
    })

    if (typeof stats.conversionFile === 'string' && stats.conversionFile) {
      events.push({
        id: `export-${run.id}`,
        timestamp: typeof stats.exportedAt === 'string' ? stats.exportedAt : run.finishedAt || run.createdAt,
        type: 'export',
        key: 'tl.export',
        params: { file: typeof stats.conversionFilename === 'string' ? stats.conversionFilename : '' },
        actor: '',
        tone: 'ok',
      })
    }
  }

  // 3. 人工确认
  for (const review of input.reviews) {
    events.push({
      id: `review-${review.id}`,
      timestamp: review.reviewedAt,
      type: 'review',
      key: 'tl.review',
      params: {
        action: review.action,
        row: review.rowNo ?? '',
        material: review.selectedMaterial ? review.selectedMaterial.materialCode : '',
      },
      actor: review.reviewedBy,
      tone: review.action === 'reject_all' ? 'warn' : 'ok',
    })
  }

  // 3.5 状态流转与冻结（N5-03）
  for (const tr of input.transitions) {
    events.push({
      id: `lifecycle-${tr.id}`,
      timestamp: tr.transitionedAt,
      type: 'system',
      key: 'tl.lifecycle',
      params: { action: tr.action, fromStage: tr.fromStage, toStage: tr.toStage, note: tr.note },
      actor: tr.actor,
      tone: tr.action === 'deliver' || tr.action === 'unfreeze' || tr.action === 'unarchive' ? 'ok' : 'warn',
    })
  }

  // 4. 审计日志（排除已在上面覆盖的动作）
  for (const log of input.auditLogs) {
    events.push({
      id: `audit-${log.id}`,
      timestamp: log.createdAt,
      type: 'system',
      key: 'tl.audit',
      params: { module: log.module, action: log.action, target: String(log.meta?.targetId || log.meta?.targetType || '').slice(0, 80) },
      actor: log.actor,
      tone: '',
    })
  }

  // 按时间倒序
  return events.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())
}
