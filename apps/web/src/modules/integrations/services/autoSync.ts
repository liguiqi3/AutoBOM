import { APIError, type Payload } from 'payload'

import { can, canAccessCustomer, deniedMessage, type Actor } from '@/lib/access/policy'
import { withBomJobLock } from '@/lib/db/bomMutex'
import { getDbPool } from '@/lib/db/pool'
import { notifyRecipients } from '@/modules/notify'
import {
  emptyStagedWebhookEvents,
  flushStagedWebhookEvents,
  recordAudit,
  stageWebhookEventInPgTransaction,
  type StagedWebhookEvents,
} from '@/modules/platform'

import type { AsyncConvertAutoSync } from './asyncConvert'
import { createJiraIssueForBom, publishBomReportToConfluence, pushBomToOdoo, type ConnectorFetch } from './connectors'

// 转化完成后的自动联动（v0.36.0）与失败连接一键重试（v0.37.0）：
// 1. 连接级：外部系统连接开启了 autoSyncOnComplete（且启用、客户范围匹配）时，该范围内每份 BOM 转化完成后自动同步，
//    以开启人（autoSyncEnabledBy）的身份执行——事后可追溯是谁授权把 BOM 自动写出到外部系统。
// 2. 请求级：Odoo 异步接口传了 pushBack=true + connectionId 时，任务完成后把结果推送到指定 Odoo 连接，
//    以提交任务的账号身份执行。
// 3. 故障自愈：当部分或全部连接失败时，有 bom.export 权限的操作人可调用 retryAutoSyncForJob 仅重试失败的连接，
//    保留已成功的目标结果、以当前操作人身份重新校验并同步，更新任务摘要、审计与通知。

export const AUTO_SYNC_JOB = 'auto-sync-bom'

export const autoSyncJobId = (bomFileId: string) => `auto-sync-${bomFileId}`

export type AutoSyncTarget = {
  connectionId: string
  source: 'connection' | 'push_back'
  // 执行本次自动同步的身份：连接级是开启人，请求级 pushBack 是提交任务的账号
  actorId: string | null
}

export type AutoSyncJobData = {
  bomFileId: string
  importJobId: string
  customerId: string
  targets: AutoSyncTarget[]
  // 兜底通知人（通常是触发本次转化的账号）
  triggeredBy?: string
}

export type AutoSyncTargetResult = {
  connectionId: string
  connectionName: string
  provider: string
  source: 'connection' | 'push_back'
  actorId: string | null
  ok: boolean
  action?: 'created' | 'updated'
  externalKey?: string
  externalUrl?: string
  error?: string
}

export type AutoSyncSummary = {
  status: 'queued' | 'completed' | 'partial' | 'failed'
  total: number
  succeeded: number
  failed: number
  results: AutoSyncTargetResult[]
  queuedAt?: string
  finishedAt?: string
}

const relationId = (value: unknown): string => {
  if (!value) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'object' && 'id' in (value as object)) return String((value as { id: unknown }).id)
  return ''
}

const isSupportedProvider = (value: unknown): value is 'odoo' | 'jira' | 'confluence' =>
  value === 'odoo' || value === 'jira' || value === 'confluence'

// 规划这份刚转化完成的 BOM 需要自动同步到哪些连接：
// 请求级 pushBack 与连接级开关命中同一个连接时只保留一次（归为 push_back，保留提交者的授权身份），避免重复推送
export const planAutoSyncForCompletedBom = async (
  payload: Payload,
  input: { customerId: string; pushBack?: AsyncConvertAutoSync | null },
): Promise<AutoSyncTarget[]> => {
  const targets: AutoSyncTarget[] = []
  const seen = new Set<string>()

  const pushBackConnId = (input.pushBack?.pushBackConnectionId || '').trim()
  if (pushBackConnId) {
    seen.add(pushBackConnId)
    targets.push({
      connectionId: pushBackConnId,
      source: 'push_back',
      actorId: input.pushBack?.requestedBy ? String(input.pushBack.requestedBy) : null,
    })
  }

  const found = await payload.find({
    collection: 'integration-connections',
    where: {
      and: [{ isActive: { equals: true } }, { autoSyncOnComplete: { equals: true } }],
    },
    limit: 50,
    depth: 0,
    overrideAccess: true,
  })

  for (const conn of found.docs) {
    const connId = String(conn.id)
    if (seen.has(connId)) continue
    if (!isSupportedProvider(conn.type)) continue
    const scopedCustomerId = relationId(conn.customer)
    if (scopedCustomerId && scopedCustomerId !== input.customerId) continue
    seen.add(connId)
    targets.push({
      connectionId: connId,
      source: 'connection',
      actorId: relationId(conn.autoSyncEnabledBy) || null,
    })
  }

  return targets
}

// 自动联动结束时的落库（v0.39.0）：摘要回写 import_jobs.final_stats.autoSync（单列 JSONB 局部更新，不触碰其余
// 统计字段、也不触发整行覆写）与「本次失败的目标」的失败事件放进同一个原生事务——摘要写了事件就一定在外箱里，
// 事务回滚则两者都不留下。事务失败只告警（与此前摘要回写尽力而为的口径一致）。返回登记结果，由调用方刷出
const commitAutoSyncOutcome = async (input: {
  importJobId: string
  customerId: string
  bomFileId: string
  summary: AutoSyncSummary
  failedNow: AutoSyncTargetResult[]
}): Promise<StagedWebhookEvents | null> => {
  const client = await getDbPool().connect()
  try {
    await client.query('BEGIN')
    await client.query(
      `UPDATE import_jobs
          SET final_stats = jsonb_set(coalesce(final_stats, '{}'::jsonb), '{autoSync}', $2::jsonb, true)
        WHERE id = $1`,
      [input.importJobId, JSON.stringify(input.summary)],
    )
    let staged = emptyStagedWebhookEvents()
    for (const failure of input.failedNow) {
      const more = await stageWebhookEventInPgTransaction(client, {
        event: 'integration.sync.failed',
        customerId: input.customerId || null,
        data: {
          provider: failure.provider,
          connectionId: failure.connectionId,
          connectionName: failure.connectionName,
          bomFileId: input.bomFileId,
          importJobId: input.importJobId,
          source: failure.source,
          trigger: 'auto',
          error: failure.error,
        },
      })
      staged = { events: [...staged.events, ...more.events] }
    }
    await client.query('COMMIT')
    return staged
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined)
    console.error(JSON.stringify({ level: 'error', message: 'failed to write auto-sync summary', reason: String(error) }))
    return null
  } finally {
    client.release()
  }
}

// 执行单个外部连接同步目标；返回 null 表示排队期间连接级开关已被关闭、安静跳过
const executeSingleTarget = async (
  payload: Payload,
  params: {
    target: AutoSyncTarget
    bomFileId: string
    customerId: string
    respectSwitchOff: boolean
    explicitActor?: NonNullable<Actor> | null
    fetchImpl?: ConnectorFetch
  },
): Promise<AutoSyncTargetResult | null> => {
  const { target, bomFileId, customerId } = params
  const conn = await payload
    .findByID({ collection: 'integration-connections', id: target.connectionId, depth: 0, overrideAccess: true })
    .catch(() => null)

  // 排队期间管理员关掉了连接级开关：自动触发时尊重当前设置、安静跳过；人工显式重试时不跳过
  if (params.respectSwitchOff && target.source === 'connection' && conn && !conn.autoSyncOnComplete) {
    return null
  }

  const connectionName = conn ? String(conn.name) : target.connectionId
  const provider = conn ? String(conn.type) : 'unknown'

  // 失败事件由调用方在汇总落库时与摘要一起登记（见 commitAutoSyncOutcome），这里只拼结果
  const makeFailure = (errorMessage: string): AutoSyncTargetResult => {
    return {
      connectionId: target.connectionId,
      connectionName,
      provider,
      source: target.source,
      actorId: target.actorId,
      ok: false,
      error: errorMessage,
    }
  }

  if (!conn || conn.isActive === false) {
    return makeFailure(!conn ? '外部连接不存在或已删除。' : `外部连接「${connectionName}」已停用。`)
  }

  if (!isSupportedProvider(conn.type)) {
    return makeFailure(`连接「${connectionName}」类型（${conn.type}）不支持自动同步。`)
  }

  const scopedCustomerId = relationId(conn.customer)
  if (scopedCustomerId && scopedCustomerId !== customerId) {
    return makeFailure(`外部连接「${connectionName}」已限定其它客户，不能同步当前 BOM。`)
  }

  let account: (Record<string, unknown> & NonNullable<Actor>) | null = null
  if (params.explicitActor) {
    account = params.explicitActor as Record<string, unknown> & NonNullable<Actor>
  } else {
    if (!target.actorId) {
      return makeFailure('开启自动同步时未记录开启人，请关闭开关后由有权限的管理员重新开启。')
    }
    account = (await payload
      .findByID({ collection: 'users', id: target.actorId, depth: 1, overrideAccess: true })
      .catch(() => null)) as (Record<string, unknown> & NonNullable<Actor>) | null
    if (!account || account.status !== 'active') {
      return makeFailure('自动同步授权账号不存在或已停用。')
    }
  }

  if (!can(account, 'bom.export')) {
    return makeFailure(deniedMessage('bom.export'))
  }
  if (!canAccessCustomer(account, customerId)) {
    return makeFailure('自动同步授权账号无权访问该客户。')
  }

  try {
    if (conn.type === 'odoo') {
      const res = await pushBomToOdoo(payload, {
        connectionId: String(conn.id),
        bomFileId,
        actor: account,
        trigger: 'auto',
        fetchImpl: params.fetchImpl,
      })
      return {
        connectionId: String(conn.id),
        connectionName,
        provider: 'odoo',
        source: target.source,
        actorId: account.id ? String(account.id) : target.actorId,
        ok: true,
        action: res.action,
        externalKey: res.externalBomId,
        externalUrl: res.externalUrl,
      }
    }
    if (conn.type === 'jira') {
      const res = await createJiraIssueForBom(payload, {
        connectionId: String(conn.id),
        bomFileId,
        actor: account,
        trigger: 'auto',
        fetchImpl: params.fetchImpl,
      })
      return {
        connectionId: String(conn.id),
        connectionName,
        provider: 'jira',
        source: target.source,
        actorId: account.id ? String(account.id) : target.actorId,
        ok: true,
        action: res.action,
        externalKey: res.issueKey,
        externalUrl: res.issueUrl,
      }
    }
    const res = await publishBomReportToConfluence(payload, {
      connectionId: String(conn.id),
      bomFileId,
      actor: account,
      trigger: 'auto',
      fetchImpl: params.fetchImpl,
    })
    return {
      connectionId: String(conn.id),
      connectionName,
      provider: 'confluence',
      source: target.source,
      actorId: account.id ? String(account.id) : target.actorId,
      ok: true,
      action: res.action,
      externalKey: res.pageId,
      externalUrl: res.pageUrl,
    }
  } catch (error) {
    return makeFailure(error instanceof Error ? error.message : String(error))
  }
}

const buildSummary = (results: AutoSyncTargetResult[]): AutoSyncSummary => {
  const succeeded = results.filter((r) => r.ok).length
  const failed = results.length - succeeded
  return {
    status: failed === 0 ? 'completed' : succeeded > 0 ? 'partial' : 'failed',
    total: results.length,
    succeeded,
    failed,
    results,
    finishedAt: new Date().toISOString(),
  }
}

const sendAutoSyncNotifications = async (
  payload: Payload,
  params: {
    recipientIds: Iterable<string>
    bomFileId: string
    importJobId: string
    bomLabel: string
    customerName: string
    summary: AutoSyncSummary
  },
) => {
  const recipients = [...new Set([...params.recipientIds].filter(Boolean))].map((id) => ({ id }))
  if (recipients.length === 0) return

  if (params.summary.failed === 0) {
    await notifyRecipients(payload, {
      recipients,
      kind: 'external_sync_completed',
      data: {
        bomFileId: params.bomFileId,
        importJobId: params.importJobId,
        label: params.bomLabel,
        customer: params.customerName,
        totalRows: params.summary.total,
        succeeded: params.summary.succeeded,
        failed: 0,
        note: params.summary.results.map((r) => r.connectionName).join('、'),
      },
      targetId: params.bomFileId,
    }).catch(() => undefined)
  } else {
    const failureNote = params.summary.results
      .filter((r) => !r.ok)
      .map((r) => `${r.connectionName}：${r.error || '未知原因'}`)
      .join('；')
      .slice(0, 300)
    await notifyRecipients(payload, {
      recipients,
      kind: 'external_sync_failed',
      data: {
        bomFileId: params.bomFileId,
        importJobId: params.importJobId,
        label: params.bomLabel,
        customer: params.customerName,
        totalRows: params.summary.total,
        succeeded: params.summary.succeeded,
        failed: params.summary.failed,
        note: failureNote,
      },
      targetId: params.bomFileId,
      im: true,
    }).catch(() => undefined)
  }
}

export const runAutoSyncForBom = async (
  payload: Payload,
  input: AutoSyncJobData,
  options: { fetchImpl?: ConnectorFetch } = {},
): Promise<{ skipped: boolean; reason?: string; summary: AutoSyncSummary | null }> => {
  const bomFile = await payload
    .findByID({ collection: 'bom-files', id: input.bomFileId, depth: 1, overrideAccess: true })
    .catch(() => null)
  if (!bomFile) {
    return { skipped: true, reason: 'bom_not_found', summary: null }
  }
  if (bomFile.parseStatus === 'failed') {
    return { skipped: true, reason: 'bom_failed', summary: null }
  }

  const customerObj = typeof bomFile.customer === 'object' && bomFile.customer ? bomFile.customer : null
  const customerId = customerObj ? String(customerObj.id) : String(bomFile.customer || input.customerId || '')
  const customerName = customerObj && 'name' in customerObj && typeof customerObj.name === 'string' ? customerObj.name : customerId
  const bomLabel = String(bomFile.versionLabel || input.bomFileId)

  // 去重防御：同一任务数据里重复出现同一个 connectionId 时只跑一次
  const uniqueTargets: AutoSyncTarget[] = []
  const seen = new Set<string>()
  for (const target of input.targets || []) {
    const cid = String(target.connectionId || '').trim()
    if (!cid || seen.has(cid)) continue
    seen.add(cid)
    uniqueTargets.push({ ...target, connectionId: cid })
  }

  const results: AutoSyncTargetResult[] = []
  for (const target of uniqueTargets) {
    const outcome = await executeSingleTarget(payload, {
      target,
      bomFileId: input.bomFileId,
      customerId,
      respectSwitchOff: true,
      fetchImpl: options.fetchImpl,
    })
    if (outcome) results.push(outcome)
  }

  if (results.length === 0) {
    return { skipped: true, reason: 'no_active_targets', summary: null }
  }

  const summary = buildSummary(results)
  // 摘要回写与本次失败目标的失败事件在同一个事务里，提交后刷出事件外箱（v0.39.0）
  await flushStagedWebhookEvents(
    payload,
    await commitAutoSyncOutcome({
      importJobId: input.importJobId,
      customerId,
      bomFileId: input.bomFileId,
      summary,
      failedNow: results.filter((r) => !r.ok),
    }),
  )

  const primaryActor = results.find((r) => r.actorId)?.actorId || input.triggeredBy || null
  await recordAudit(payload, {
    actor: primaryActor,
    module: 'bom',
    action: 'sync_external_auto',
    targetType: 'bom-files',
    targetId: input.bomFileId,
    afterData: {
      importJobId: input.importJobId,
      status: summary.status,
      total: summary.total,
      succeeded: summary.succeeded,
      failed: summary.failed,
      results: results.map((r) => ({
        connectionId: r.connectionId,
        connectionName: r.connectionName,
        provider: r.provider,
        source: r.source,
        ok: r.ok,
        action: r.action,
        externalKey: r.externalKey,
        error: r.error,
      })),
    },
    meta: { source: 'export-worker' },
  })

  const recipientIds: string[] = []
  for (const r of results) if (r.actorId) recipientIds.push(r.actorId)
  if (input.triggeredBy) recipientIds.push(input.triggeredBy)
  await sendAutoSyncNotifications(payload, {
    recipientIds,
    bomFileId: input.bomFileId,
    importJobId: input.importJobId,
    bomLabel,
    customerName,
    summary,
  })

  return { skipped: false, summary }
}

// 失败连接一键重试（v0.37.0）：只重试上次失败的目标，保留已经成功的连接结果，以当前操作人身份重新校验并写回任务摘要与审计
export const retryAutoSyncForJob = async (
  payload: Payload,
  input: {
    importJobId: string
    actor: Actor | null
    connectionIds?: string[]
    fetchImpl?: ConnectorFetch
  },
): Promise<{ importJobId: string; bomFileId: string; retriedCount: number; summary: AutoSyncSummary }> => {
  if (!input.actor) throw new APIError('请先认证后再重试自动联动。', 401)
  if (!can(input.actor, 'bom.export')) throw new APIError(deniedMessage('bom.export'), 403)

  const job = await payload
    .findByID({ collection: 'import-jobs', id: input.importJobId, depth: 0, user: input.actor, overrideAccess: false })
    .catch(() => null)
  if (!job) throw new APIError('任务不存在或无权查看。', 404)
  if (job.status !== 'completed') throw new APIError('只有已完成的导入任务才能重试自动联动。', 422)

  const finalStats = job.finalStats && typeof job.finalStats === 'object' ? (job.finalStats as Record<string, unknown>) : {}
  const bomFileId = typeof finalStats.bomFile === 'string' ? finalStats.bomFile : ''
  if (!bomFileId) throw new APIError('该任务尚未生成关联 BOM，无法重试自动联动。', 422)

  const bomFile = await payload
    .findByID({ collection: 'bom-files', id: bomFileId, depth: 1, user: input.actor, overrideAccess: false })
    .catch(() => null)
  if (!bomFile) throw new APIError('关联 BOM 不存在或无权访问。', 404)

  const prevAutoSync =
    finalStats.autoSync && typeof finalStats.autoSync === 'object' ? (finalStats.autoSync as Partial<AutoSyncSummary>) : null
  const prevResults = Array.isArray(prevAutoSync?.results) ? (prevAutoSync.results as AutoSyncTargetResult[]) : []
  const failedResults = prevResults.filter((r) => !r.ok)
  if (failedResults.length === 0) {
    throw new APIError('该任务没有失败的自动联动记录需要重试。', 422)
  }

  const filterSet =
    Array.isArray(input.connectionIds) && input.connectionIds.length > 0
      ? new Set(input.connectionIds.map((id) => id.trim()).filter(Boolean))
      : null
  const toRetry = filterSet ? failedResults.filter((r) => filterSet.has(r.connectionId)) : failedResults
  if (toRetry.length === 0) {
    throw new APIError('所选连接里没有需要重试的失败记录。', 422)
  }

  const customerObj = typeof bomFile.customer === 'object' && bomFile.customer ? bomFile.customer : null
  const customerId = customerObj ? String(customerObj.id) : String(bomFile.customer || '')
  const customerName = customerObj && 'name' in customerObj && typeof customerObj.name === 'string' ? customerObj.name : customerId
  const bomLabel = String(bomFile.versionLabel || bomFileId)
  const actorId = input.actor.id ? String(input.actor.id) : null

  return withBomJobLock(`auto-sync:${bomFileId}`, { waitMs: 15_000 }, async () => {
    const retriedByConn = new Map<string, AutoSyncTargetResult>()
    for (const prev of toRetry) {
      const outcome = await executeSingleTarget(payload, {
        target: {
          connectionId: prev.connectionId,
          source: prev.source === 'push_back' ? 'push_back' : 'connection',
          actorId,
        },
        bomFileId,
        customerId,
        respectSwitchOff: false,
        explicitActor: input.actor as NonNullable<Actor>,
        fetchImpl: input.fetchImpl,
      })
      if (outcome) retriedByConn.set(prev.connectionId, outcome)
    }

    // 保留已成功（以及本次未选中）的旧结果，替换本次重试的连接结果
    const mergedResults = prevResults.map((prev) => retriedByConn.get(prev.connectionId) ?? prev)
    const summary = buildSummary(mergedResults)
    // 只有本次重试仍然失败的目标才发失败事件；上次失败、这次没被选中的不重发
    await flushStagedWebhookEvents(
      payload,
      await commitAutoSyncOutcome({
        importJobId: input.importJobId,
        customerId,
        bomFileId,
        summary,
        failedNow: [...retriedByConn.values()].filter((r) => !r.ok),
      }),
    )

    await recordAudit(payload, {
      actor: actorId,
      module: 'bom',
      action: 'retry_external_auto_sync',
      targetType: 'bom-files',
      targetId: bomFileId,
      afterData: {
        importJobId: input.importJobId,
        retriedCount: retriedByConn.size,
        retriedConnectionIds: [...retriedByConn.keys()],
        status: summary.status,
        total: summary.total,
        succeeded: summary.succeeded,
        failed: summary.failed,
      },
    })

    if (actorId) {
      await sendAutoSyncNotifications(payload, {
        recipientIds: [actorId],
        bomFileId,
        importJobId: input.importJobId,
        bomLabel,
        customerName,
        summary,
      })
    }

    return {
      importJobId: input.importJobId,
      bomFileId,
      retriedCount: retriedByConn.size,
      summary,
    }
  })
}
