import type { BomFile, ImportJob, StoredFile, User } from '@/payload-types'

import { getPayloadClient } from '@/lib/payload'

import { SUB_BOM_CARRY_REASONS, type SubBomCarryReason } from '@/modules/bom'

import { assessRollback, type RollbackAssessment } from './rollback'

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

const displayStoredFile = (value: unknown) => {
  const file = relationObject<StoredFile>(value)
  if (!file) return null
  return {
    id: file.id,
    originalFilename: file.originalFilename,
    size: file.size,
    sha256: file.sha256,
    bucket: file.bucket,
    storageKey: file.storageKey,
    sourceType: file.sourceType,
  }
}

// 任务统计里的子 BOM 引用沿用结果（Worker 在重新解析与上传时沿用结论之后写的）：行号与工作表取出来，原因只认 SUB_BOM_CARRY_REASONS 里的值。
// 任务统计是 JSON，别的值一律当 other，页面按键取词时不会取到词典外面的键
const displayCarryRows = (value: unknown, withReason: boolean) =>
  (Array.isArray(value) ? value : []).flatMap((item) => {
    const row = asRecord(item)
    const rowNo = Number(row.rowNo)
    if (!Number.isFinite(rowNo)) return []
    const base = { rowId: typeof row.rowId === 'string' ? row.rowId : '', rowNo, sheet: typeof row.sheet === 'string' ? row.sheet : '' }
    if (!withReason) return [base]
    const reason = SUB_BOM_CARRY_REASONS.find((candidate) => candidate === row.reason) ?? 'other'
    return [{ ...base, reason }]
  })

export type ImportJobDetailData = Awaited<ReturnType<typeof loadImportJobDetail>>

// 导入任务详情。user 用于 Local API 的权限上下文；不传时按未登录处理，一律读不到
export const loadImportJobDetail = async (id: string, user?: User | null) => {
  const payload = await getPayloadClient()
  // 授权在这一步完成：必须显式 overrideAccess: false——Local API 默认绕过访问控制（此前没有传，
  // 普通用户凭 URL 就能打开任何任务，包括别人的规则/物料导入任务）。范围外与不存在一律视为不存在，由页面返回 404
  const allowed = await payload.findByID({ collection: 'import-jobs', id, user, depth: 0, overrideAccess: false }).catch(() => null)
  if (!allowed) return null
  // 授权通过后再带关系读一遍供页面展示：普通用户无权读 stored-files，按权限展开会让来源文件等信息缺失
  const job = (await payload.findByID({ collection: 'import-jobs', id, depth: 2 })) as ImportJob
  const finalStats = asRecord(job.finalStats)
  const bomFileId = typeof finalStats.bomFile === 'string' ? finalStats.bomFile : ''

  // 关联的 BOM 按当前用户的客户范围读取：任务是自己触发的，不代表该客户现在仍在自己的范围内
  const bomFile = bomFileId
    ? ((await payload.findByID({ collection: 'bom-files', id: bomFileId, depth: 1, user, overrideAccess: false }).catch(() => null)) as BomFile | null)
    : null

  // 这份任务现在能不能回滚（界面据此决定显示入口还是原因）。不支持回滚的类型不用查库
  const unsupported: RollbackAssessment = { ok: false, reason: 'unsupported' }
  const assessment = job.rollbackable || job.rollbackStatus ? await assessRollback(payload, job) : unsupported

  // 子 BOM 的引用带过来的情况（重新解析带原 BOM 的引用，上传时沿用结论带被沿用那一行的引用）：基准 BOM 按当前用户的客户范围读，读不到时只列行、不给链接
  const carry = asRecord(finalStats.subBomCarryOver)
  const carryBaseBomId = typeof carry.baseBomId === 'string' ? carry.baseBomId : ''
  const carryBaseBom = carryBaseBomId
    ? ((await payload.findByID({ collection: 'bom-files', id: carryBaseBomId, depth: 0, user, overrideAccess: false }).catch(() => null)) as BomFile | null)
    : null

  return {
    id: job.id,
    jobType: job.jobType,
    status: job.status,
    sourceHash: job.sourceHash || '',
    sourceFile: displayStoredFile(job.sourceFile),
    stagingStats: asRecord(job.stagingStats),
    finalStats,
    errorDetails: asRecord(job.errorDetails),
    // 失败/取消原因按次序保留（markImportFailed 追加写入数组）；供详情页醒目展示
    errors: Array.isArray(job.errorDetails)
      ? job.errorDetails.map((item) => {
          const entry = (item && typeof item === 'object' ? item : {}) as { message?: unknown; name?: unknown; at?: unknown; attempt?: unknown; stack?: unknown }
          return {
            message: String(entry.message || ''),
            name: String(entry.name || ''),
            at: String(entry.at || ''),
            attempt: typeof entry.attempt === 'number' ? entry.attempt : undefined,
            stack: String(entry.stack || ''),
          }
        })
      : [],
    retryCount: job.retryCount || 0,
    rollbackable: Boolean(job.rollbackable),
    rolledBackAt: job.rolledBackAt || '',
    // 回滚：过程状态、失败原因，以及现在能不能发起、不能的原因（界面按词典键取文案）
    rollback: {
      status: job.rollbackStatus || '',
      error: job.rollbackError || '',
      kind: job.jobType === 'bom_import' ? 'bom' : 'ruleVersion',
      canRequest: assessment.ok,
      blockedReason: assessment.ok ? '' : assessment.reason,
      blockedCount: !assessment.ok && assessment.count !== undefined ? assessment.count : 0,
    },
    triggeredBy: displayUser(job.triggeredBy),
    // 带了子 BOM 引用的任务才有这一项：重新解析（清单第 170 节）与上传时沿用结论（清单第 192 节）
    subBomCarryOver: carryBaseBomId
      ? {
          baseBom: carryBaseBom ? { id: carryBaseBom.id, versionLabel: carryBaseBom.versionLabel } : null,
          carried: displayCarryRows(carry.carried, false),
          notCarried: displayCarryRows(carry.notCarried, true) as Array<{
            rowId: string
            rowNo: number
            sheet: string
            reason: SubBomCarryReason
          }>,
          failed: carry.failed === true,
        }
      : null,
    bomFile: bomFile
      ? {
          id: bomFile.id,
          versionLabel: bomFile.versionLabel,
          parseStatus: bomFile.parseStatus,
          rowCount: bomFile.rowCount || 0,
        }
      : null,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
  }
}
