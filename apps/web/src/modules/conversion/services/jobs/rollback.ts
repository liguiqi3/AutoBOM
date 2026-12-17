import { APIError } from 'payload'
import type { Payload, PayloadRequest } from 'payload'

import { can, canAccessCustomer, deniedMessage, seesEverything } from '@/lib/access/policy'
import { withBomJobLock } from '@/lib/db/bomMutex'
import { getDbPool } from '@/lib/db/pool'
import { runInTransaction } from '@/lib/payload/transaction'
import { enqueueInPgTransaction, flushOutboxById } from '@/lib/queue/outbox'
import { deleteObject } from '@/lib/storage/objectStorage'
import { translatorFor } from '@/i18n/language'
import type { ImportJob, User } from '@/payload-types'
import { deleteBomFile, listBomRowIds } from '@/modules/bom'
import { deleteMatchingDataOfBomFile } from '@/modules/matching'
import { recordAudit } from '@/modules/platform'
import { countReviewsOfRows } from '@/modules/review'
import { deleteDraftVersion } from '@/modules/rules'

// 导入任务的回滚：撤销一次导入产生的数据（PRD §10.5.2 的 rollback(importJobId)，清单 N2-02）。
//   BOM 转化（含重新解析）  删除这次导入新建的 BOM 及其全部行、匹配运行、候选与转化结果文件；
//                           来源文件与暂存记录保留（追溯用）。BOM 上已有确认记录时不能回滚——那是人的判断。
//                           结果文件的记录还被别的任务或匹配运行引用时保留（同一条记录可能被多处复用）
//   规则导入               只在这次导入新建了草稿版本、且版本仍是草稿时可回滚：删除这个版本及其中的规则
//   真值表 / 物料库导入     不可回滚：它们按业务键更新已有记录，没有改之前的快照
//
// 回滚在队列里执行（删上万条候选不该占着一个请求），过程与结果记在任务上：
//   rollbackStatus  rolling_back（已受理）→ rolled_back（完成）| failed（失败，原因在 rollbackError）
// 执行时放进一个数据库事务：要么全删掉，要么一条不动；失败后可以重新发起

export type RollbackBlockReason =
  | 'unsupported'
  | 'notCompleted'
  | 'inProgress'
  | 'alreadyRolledBack'
  | 'hasReviews'
  | 'hasComments'
  | 'hasQuotations'
  | 'hasSubBomReferences'
  | 'bomLocked'
  | 'versionLocked'
  | 'targetMissing'

export type RollbackAssessment =
  | { ok: true; target: { kind: 'bom'; bomFileId: string; rows: number } | { kind: 'ruleVersion'; versionId: string } }
  | { ok: false; reason: RollbackBlockReason; count?: number }

export type RollbackJobData = { importJobId: string; requestedBy?: string }

const relationId = (value: unknown) => {
  if (!value) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'object' && 'id' in (value as object)) return String((value as { id: unknown }).id)
  return ''
}

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}

export const rollbackBlockMessage = (block: { reason: RollbackBlockReason; count?: number }, language?: string | null) =>
  translatorFor(language)(`job.rollback.block.${block.reason}`, block.count === undefined ? undefined : { n: block.count })

// 这份任务现在能不能回滚、要动的是哪份数据。界面显示原因、受理与执行前核对用的是同一个判断。
// executing：执行时的核对——任务此时已经是「回滚中」（受理时置的），不能再被这一条拦下
export const assessRollback = async (
  payload: Payload,
  job: ImportJob,
  req?: PayloadRequest,
  options: { executing?: boolean } = {},
): Promise<RollbackAssessment> => {
  if (!job.rollbackable) return { ok: false, reason: 'unsupported' }
  if (job.status !== 'completed') return { ok: false, reason: 'notCompleted' }
  if (!options.executing && job.rollbackStatus === 'rolling_back') return { ok: false, reason: 'inProgress' }
  if (job.rollbackStatus === 'rolled_back') return { ok: false, reason: 'alreadyRolledBack' }

  if (job.jobType === 'bom_import') {
    const bomFileId = relationId(asRecord(job.finalStats).bomFile)
    const bomFile = bomFileId
      ? await payload.findByID({ collection: 'bom-files', id: bomFileId, depth: 0, overrideAccess: true, req }).catch(() => null)
      : null
    if (!bomFile) return { ok: false, reason: 'targetMissing' }
    if (bomFile.frozen || (bomFile.lifecycleStatus && bomFile.lifecycleStatus !== 'active')) {
      return { ok: false, reason: 'bomLocked' }
    }
    const transitions = await payload.count({ collection: 'bom-status-transitions', where: { bomFile: { equals: bomFileId } }, overrideAccess: true, req })
    if (transitions.totalDocs > 0) return { ok: false, reason: 'bomLocked', count: transitions.totalDocs }
    const rowIds = await listBomRowIds(payload, bomFileId, req)
    const reviews = await countReviewsOfRows(payload, rowIds, req)
    if (reviews > 0) return { ok: false, reason: 'hasReviews', count: reviews }
    // 行下有评论（阶段 3-4）同理：评论是对这些行的讨论，连同来源一起删掉就没了出处。按集合名直接数，不引用 review 模块
    const comments = await payload.count({ collection: 'bom-row-comments', where: { bomFile: { equals: bomFileId } }, overrideAccess: true, req })
    if (comments.totalDocs > 0) return { ok: false, reason: 'hasComments', count: comments.totalDocs }
    // 这份 BOM 已经报过价（阶段 9）：报价单是发给客户的依据，不能连同它的来源一起删掉。
    // 按集合名直接数，不引用 quotation 模块——那个模块只被页面、路由与 Worker 引用，不让转化反过来依赖它
    const quotations = await payload.count({ collection: 'quotations', where: { bomFile: { equals: bomFileId } }, overrideAccess: true, req })
    if (quotations.totalDocs > 0) return { ok: false, reason: 'hasQuotations', count: quotations.totalDocs }
    // 别的 BOM 的行引用它作子 BOM（多级 BOM）：回滚会把这份 BOM 连同行一起删掉，那些行上的引用随之被清空，
    // 报价里滚上来的成本就没了出处。按集合名与字段名直接数，不引用 bom 模块
    const subBomReferences = await payload.count({ collection: 'bom-rows', where: { subBom: { equals: bomFileId } }, overrideAccess: true, req })
    if (subBomReferences.totalDocs > 0) return { ok: false, reason: 'hasSubBomReferences', count: subBomReferences.totalDocs }
    return { ok: true, target: { kind: 'bom', bomFileId, rows: rowIds.length } }
  }

  if (job.jobType === 'rule_import') {
    const stats = asRecord(job.finalStats)
    const versionId = relationId(stats.ruleVersion)
    // 复用了已有版本（同文件重复导入）的那次没有新建任何东西，没有可撤销的
    if (stats.reusedExistingVersion === true || !versionId) return { ok: false, reason: 'unsupported' }
    const version = await payload.findByID({ collection: 'rule-versions', id: versionId, depth: 0, overrideAccess: true, req }).catch(() => null)
    if (!version) return { ok: false, reason: 'targetMissing' }
    if (version.status !== 'draft') return { ok: false, reason: 'versionLocked' }
    // 只撤销这次导入自己建的版本：别的任务建的、复制出来的都不归它管
    if (relationId(version.sourceImportJob) !== String(job.id)) return { ok: false, reason: 'unsupported' }
    return { ok: true, target: { kind: 'ruleVersion', versionId } }
  }

  return { ok: false, reason: 'unsupported' }
}

// 数据范围：受限的角色只能动自己触达的客户名下的任务。规则、真值、物料导入没有客户，有权限点就能动
const assertCustomerScope = (user: User, job: ImportJob, message: string) => {
  if (seesEverything(user) || job.jobType !== 'bom_import') return
  if (!canAccessCustomer(user, relationId(asRecord(job.stagingStats).customerId))) throw new APIError(message, 403)
}

// 受理那一步：把任务置为「回滚中」并在同一数据库事务里写入任务外箱（N6-01），返回有没有抢到及外箱 ID。
// 做成一条「比较并设置」的 UPDATE：只有「从没回滚过」（状态为空）或「上次回滚失败」的任务能被受理。
// 两个请求同时到达时，后到的 UPDATE 会等先到的提交，再按最新的行重新判断条件——条件已经不成立，一行都改不到。
// 当调用方注入自定义 enqueue（测试用例）时只做 CAS UPDATE，不写外箱。
const claimRollback = async (
  id: string,
  outboxData?: RollbackJobData,
): Promise<{ claimed: boolean; outboxId: string }> => {
  const client = await getDbPool().connect()
  try {
    await client.query('BEGIN')
    const result = await client.query(
      "update import_jobs set rollback_status = 'rolling_back', rollback_error = null, updated_at = now() where id = $1 and (rollback_status is null or rollback_status = 'failed')",
      [id],
    )
    if ((result.rowCount ?? 0) === 0) {
      await client.query('COMMIT')
      return { claimed: false, outboxId: '' }
    }
    let outboxId = ''
    if (outboxData) {
      outboxId = await enqueueInPgTransaction(client, {
        queue: 'import-queue',
        jobName: 'rollback-import',
        jobId: `rollback-import-${id}-${Date.now()}`,
        data: outboxData,
        // 不自动重试：失败时一条都不会删（事务回滚），原因记在任务上，由人看过后重新发起
        options: { attempts: 1 },
      })
    }
    await client.query('COMMIT')
    return { claimed: true, outboxId }
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined)
    throw error
  } finally {
    client.release()
  }
}

// enqueue 默认通过事务外箱投递到导入队列；用例里可注入自定义实现，不去连队列
export const requestRollback = async (
  payload: Payload,
  { id, user, enqueue }: { id: string; user: User | null | undefined; enqueue?: (data: RollbackJobData) => Promise<unknown> },
) => {
  if (!user) throw new APIError('请先登录后再回滚导入任务。', 401)
  if (!can(user, 'jobs.rollback')) throw new APIError(deniedMessage('jobs.rollback'), 403)

  const job = await payload.findByID({ collection: 'import-jobs', id, depth: 0, overrideAccess: true }).catch(() => null)
  if (!job) throw new APIError('导入任务不存在。', 404)
  assertCustomerScope(user, job, '当前账号无权回滚该客户的导入任务。')

  const assessment = await assessRollback(payload, job)
  if (!assessment.ok) throw new APIError(rollbackBlockMessage(assessment), 422)

  // 受理：把任务置为「回滚中」并在同一事务内写入外箱（除非用例传入自定义 enqueue）
  const data: RollbackJobData = { importJobId: id, requestedBy: String(user.id) }
  const { claimed, outboxId } = await claimRollback(id, enqueue ? undefined : data)
  if (!claimed) {
    const latest = await payload.findByID({ collection: 'import-jobs', id, depth: 0, overrideAccess: true }).catch(() => null)
    throw new APIError(rollbackBlockMessage({ reason: latest?.rollbackStatus === 'rolled_back' ? 'alreadyRolledBack' : 'inProgress' }), 422)
  }

  if (enqueue) {
    try {
      await enqueue(data)
    } catch (error) {
      await payload
        .update({
          collection: 'import-jobs',
          id,
          data: { rollbackStatus: 'failed', rollbackError: error instanceof Error ? error.message : String(error) },
          overrideAccess: true,
        })
        .catch(() => undefined)
      throw error
    }
  } else if (outboxId) {
    // 事务已提交：立即尽力投递至 BullMQ；Redis 瞬断时由 Worker 定时中继自动补发
    await flushOutboxById(outboxId)
  }

  await recordAudit(payload, {
    actor: String(user.id),
    module: 'import',
    action: 'rollback_import',
    targetType: 'import-jobs',
    targetId: id,
    afterData: { jobType: job.jobType, phase: 'queued' },
  })
  return { status: 'rolling_back' as const }
}

// 结果文件的记录是否还被这次导入之外的任务或匹配运行引用。在删掉这份 BOM 的匹配数据之后问：
// 这份 BOM 自己的运行已经不在了，剩下的引用都来自别处
const isConversionFileShared = async (payload: Payload, fileId: string, importJobId: string, req: PayloadRequest) => {
  const [jobs, runs] = await Promise.all([
    payload.count({
      collection: 'import-jobs',
      where: { and: [{ 'finalStats.conversionFile': { equals: fileId } }, { id: { not_equals: importJobId } }] },
      overrideAccess: true,
      req,
    }),
    payload.count({ collection: 'matching-runs', where: { 'stats.conversionFile': { equals: fileId } }, overrideAccess: true, req }),
  ])
  return jobs.totalDocs > 0 || runs.totalDocs > 0
}

// 执行时的核对（在事务里、带着事务的请求做）：不能回滚就带着原因中止，事务随之回滚。
// 只靠删除前的依赖守卫也拦得住，但那要等删到一半才拦，原因说的是「仍有记录引用」，不如这里说得清楚
const assertStillRollbackable = async (
  payload: Payload,
  job: ImportJob,
  req: PayloadRequest,
): Promise<Extract<RollbackAssessment, { ok: true }>> => {
  const assessment = await assessRollback(payload, job, req, { executing: true })
  if (!assessment.ok) throw new APIError(rollbackBlockMessage(assessment), 422)
  return assessment
}

// Worker 执行：删数据、把任务置为已回滚，两件事在同一个事务里提交
export const performRollback = async (payload: Payload, { importJobId, requestedBy }: RollbackJobData) => {
  const job = await payload.findByID({ collection: 'import-jobs', id: importJobId, depth: 0, overrideAccess: true }).catch(() => null)
  // 重复投递，或者任务已经不在「回滚中」：什么也不做
  if (!job || job.rollbackStatus !== 'rolling_back') return { skipped: true as const }

  // BOM 回滚获取数据库级互斥锁（N6-01），避免与匹配 / 导出并发冲突
  const bomLockId = job.jobType === 'bom_import' ? relationId(asRecord(job.finalStats).bomFile) : ''
  const runBody = async () => {
    const { removed, exportObject } = await runInTransaction(payload, async (req) => {
      // 受理到执行之间可能有人在 BOM 上做了确认、或把版本发布了：执行时在事务里重新核对一遍
      const current = (await payload.findByID({ collection: 'import-jobs', id: importJobId, depth: 0, overrideAccess: true, req })) as ImportJob
      const assessment = await assertStillRollbackable(payload, current, req)

      let removed: Record<string, unknown>
      let exportObject: { bucket: string; storageKey: string } | null = null
      if (assessment.target.kind === 'bom') {
        const { bomFileId } = assessment.target
        const rowIds = await listBomRowIds(payload, bomFileId, req)
        const matching = await deleteMatchingDataOfBomFile(payload, { bomFileId, rowIds, req })
        const bom = await deleteBomFile(payload, { bomFileId, req })
        removed = { bomFile: bomFileId, rows: bom.rows, candidates: matching.candidates, matchingRuns: matching.runs }

        // 转化结果文件随 BOM 一起撤销；上传的原始文件保留。
        // 结果文件的记录可能还被这次导入之外的任务或匹配运行引用：内容、文件名与日期都相同的导出复用同一条记录
        // （lib/storage/storedFiles.ts）。还有别人在用就留下这条记录与它的对象，只撤销这一次导入自己的数据
        const conversionFileId = relationId(asRecord(current.finalStats).conversionFile)
        const conversionFile = conversionFileId
          ? await payload.findByID({ collection: 'stored-files', id: conversionFileId, depth: 0, overrideAccess: true, req }).catch(() => null)
          : null
        const conversionFileShared = conversionFile ? await isConversionFileShared(payload, conversionFile.id, importJobId, req) : false
        if (conversionFile && !conversionFileShared) {
          await payload.delete({ collection: 'stored-files', id: conversionFile.id, overrideAccess: true, overrideLock: true, req })
          exportObject = { bucket: conversionFile.bucket, storageKey: conversionFile.storageKey }
        }
        if (conversionFile && conversionFileShared) removed.conversionFileKept = String(conversionFile.id)
      } else {
        await deleteDraftVersion(payload, { id: assessment.target.versionId, req })
        removed = { ruleVersion: assessment.target.versionId }
      }

      await payload.update({
        collection: 'import-jobs',
        id: importJobId,
        data: { rollbackStatus: 'rolled_back', rolledBackAt: new Date().toISOString(), rollbackError: null },
        overrideAccess: true,
        req,
      })
      // 完成审计与状态改进同一个事务：任务显示「已回滚」时，审计里一定有这一条。
      // 先提交状态、再补审计的话，两步之间进程挂掉就少一条审计；端到端用例也曾在这两步之间读到「只有受理、没有完成」
      await recordAudit(
        payload,
        {
          actor: requestedBy,
          module: 'import',
          action: 'rollback_import',
          targetType: 'import-jobs',
          targetId: importJobId,
          afterData: { jobType: job.jobType, phase: 'completed', removed },
        },
        { req },
      )
      return { removed, exportObject }
    })

    // 对象存储里的文件在提交之后才删：删不掉只是留下一个没人引用的对象，不该让整个回滚失败
    if (exportObject) await deleteObject(exportObject.bucket, exportObject.storageKey).catch(() => undefined)
    return removed
  }

  try {
    return bomLockId ? await withBomJobLock(bomLockId, { waitMs: 3_000 }, runBody) : await runBody()
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    // 把任务记为失败这一步不经过集合的审计钩子：失败原因多半正是审计写不进去，而钩子在事务里写审计失败会让
    // 这次更新一起作废，任务就永远停在「回滚中」、也不能重新发起。失败的审计在下面单独尽力写一条
    await payload.update({
      collection: 'import-jobs',
      id: importJobId,
      data: { rollbackStatus: 'failed', rollbackError: message },
      overrideAccess: true,
      context: { skipAudit: true },
    }).catch(() => undefined)
    await recordAudit(payload, {
      actor: requestedBy,
      module: 'import',
      action: 'rollback_import',
      targetType: 'import-jobs',
      targetId: importJobId,
      afterData: { jobType: job.jobType, phase: 'failed', message },
    }).catch(() => undefined)
    throw error
  }
}
