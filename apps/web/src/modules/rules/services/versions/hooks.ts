import { APIError } from 'payload'
import type { CollectionAfterReadHook, CollectionBeforeChangeHook } from 'payload'

import { can } from '@/lib/access/policy'
import { translatorOf } from '@/i18n/language'
import { type PublicationProblem, ruleVersionPublicationProblem } from '@/modules/matching'
import { recordAudit } from '@/modules/platform'
import type { RuleVersion } from '@/payload-types'

import { evaluatePublishGate } from '../simulations/simulation'
import { describeGateProblem } from '../simulations/gate'
import { countsOf, loadRuleVersionStats } from './stats'

// 越过仿真门槛的原因至少几个字：至少要写成一句话，不留只言片语。上限与接口层（transition 路由）的入参校验一致，这里再核一次：
// 不经接口、直接调本地 API 的路径也走这个钩子
const GATE_OVERRIDE_MIN_LENGTH = 5
const GATE_OVERRIDE_MAX_LENGTH = 500

// 规则生命周期为「草稿 → 发布 → 归档」单向流转；已发布、已归档的版本不可原地修改，调整规则一律从复制草稿开始。
// 下面这些规则原先写在应用自己的接口里，后台表单走不到；现在收进集合钩子，后台与接口共用
const allowedTransitions: Record<string, string[]> = {
  draft: ['published', 'archived'],
  published: ['archived'],
  archived: [],
}

// 集合名到词典里规则族的名字：classification-rules → classification，regex-patterns → regex
const familyKey = (collection: string) => collection.replace(/-(rules|patterns)$/, '')

export const describeProblemFor = (problem: PublicationProblem, t: (key: string) => string): string =>
  problem.code === 'missing_family'
    ? t('ver.problem.missing_family').replace('{family}', t(`ver.family.${familyKey(problem.collection)}`))
    : t(`ver.problem.${problem.code}`)

export const enforceVersionLifecycle: CollectionBeforeChangeHook<RuleVersion> = async ({ data, originalDoc, operation, req }) => {
  // 注意：新建时 Payload 传给钩子的 originalDoc 是空对象，判断「是不是更新」只能看 operation
  const isUpdate = operation === 'update'
  const current = isUpdate ? originalDoc?.status || 'draft' : null
  const next = data.status as string | undefined
  const statusChanged = isUpdate && next !== undefined && next !== current
  // 拒绝原因按后台界面的语言取词
  const t = translatorOf(req)
  const lockedMessage = current === 'archived' ? t('adm.ver.reason.archivedLocked') : t('adm.ver.reason.publishedLocked')

  if (statusChanged) {
    // 提交了新的状态 = 流转，要有「规则版本：复制合并、发布、归档」权限点（后台与接口共用）；导入、迁移这类不带操作人的系统调用不受限
    if (req.user && !can(req.user, 'rules.publish')) {
      throw new APIError(t('adm.ver.reason.publishPermission'), 403)
    }
    if (!allowedTransitions[current ?? '']?.includes(String(next))) throw new APIError(lockedMessage, 422)
  } else if (isUpdate && current !== 'draft') {
    // 状态没变：已发布、已归档的版本任何内容都不能动
    throw new APIError(lockedMessage, 422)
  }

  // 草稿 → 已发布：publishedAt 由这里写入；须通过发布门槛（三类规则齐全）
  if (next === 'published') {
    const problem = await ruleVersionPublicationProblem(req.payload, {
      id: originalDoc?.id,
      versionCode: String(data.versionCode || originalDoc?.versionCode || ''),
    })
    if (problem) throw new APIError(describeProblemFor(problem, t), 422)

    // 仿真门槛（清单第 139 节）：系统设置里打开之后，草稿要有一份覆盖当前规则内容、匹配率没有下降超过上限的仿真才能发布。
    // 判定读的是这次发布事务里的设置与记录（带上 req 读），后台表单与应用自己的接口都走到这里。
    // 确有把握时可以带原因越过：调用方经请求上下文把原因带进来（transitionRuleVersion），原因与那份仿真记在版本上并写审计
    const gate = await evaluatePublishGate(req.payload, String(originalDoc?.id), req)
    if (gate.settings.enabled) {
      const context = req.context as { rulePublishGateOverride?: { reason?: unknown } } | undefined
      const reason = typeof context?.rulePublishGateOverride?.reason === 'string' ? context.rulePublishGateOverride.reason.trim() : ''
      if (gate.verdict.ok) {
        data.publishSimulation = gate.verdict.simulationId
      } else if (reason) {
        if (reason.length < GATE_OVERRIDE_MIN_LENGTH || reason.length > GATE_OVERRIDE_MAX_LENGTH) throw new APIError(t('adm.ver.gate.overrideReasonRequired'), 422)
        const simulation = gate.simulation
        data.publishSimulation = simulation?.id ?? null
        data.publishGateOverridden = true
        data.publishGateReason = reason
        // 匹配率在门槛判定里是 0–1 的数；审计里按仿真记录上的写法存百分数，查日志的人对着记录看得出是同一份
        const percentOf = (rate: number) => Math.round(rate * 10_000) / 100
        await recordAudit(
          req.payload,
          {
            actor: req.user ? String(req.user.id) : undefined,
            module: 'rules',
            action: 'publish_gate_overridden',
            targetType: 'rule-versions',
            targetId: String(originalDoc?.id),
            afterData: {
              versionCode: String(data.versionCode || originalDoc?.versionCode || ''),
              problem: gate.verdict.code,
              simulationId: simulation?.id ?? null,
              baselineRate: simulation ? percentOf(simulation.baselineRate) : null,
              candidateRate: simulation ? percentOf(simulation.candidateRate) : null,
              lostCount: simulation?.lostCount ?? 0,
              changedCount: simulation?.changedCount ?? 0,
              maxRateDrop: Math.round(gate.settings.maxRateDrop * 100),
            },
            meta: { source: 'payload-hook', reason },
          },
          { req },
        )
      } else {
        throw new APIError(describeGateProblem(gate.verdict, gate.settings, t), 422)
      }
    }
  }
  if (next === 'published' && !data.publishedAt) {
    data.publishedAt = new Date().toISOString()
  }
  return data
}

// 读规则版本时顺带算出：三类规则各有多少条、是不是运行采用的版本、状态说明（候选 / 暂不能发布的原因 / 运行中 / 已归档）。
// 这些是不落库的字段，列表与编辑页直接当普通字段用。
// 只在有人操作的读取上算（后台与 REST，overrideAccess 为 false）：导入、复制草稿时规则钩子会反复读版本，
// 那些系统读取不看这些数字，跳过免得每条规则多查四次库
export const withVersionStats: CollectionAfterReadHook<RuleVersion> = async ({ doc, req, overrideAccess }) => {
  if (!doc || overrideAccess) return doc
  const stats = await loadRuleVersionStats(req).catch(() => null)
  const counts = stats ? countsOf(stats, String(doc.id)) : undefined
  doc.classificationCount = counts?.['classification-rules'] ?? 0
  doc.packageCount = counts?.['package-rules'] ?? 0
  doc.regexCount = counts?.['regex-patterns'] ?? 0
  doc.isActive = doc.status === 'published' && stats?.activeVersionId === String(doc.id)

  const t = translatorOf(req)
  if (doc.status === 'archived') {
    doc.stateNote = t('adm.ver.retired')
  } else if (doc.status === 'published') {
    doc.stateNote = doc.isActive ? t('adm.ver.inService') : t('ver.state.stalePublished')
  } else {
    // 发布门槛在服务端预算：界面据此禁用发布按钮并显示原因
    const problem = await ruleVersionPublicationProblem(req.payload, doc, counts).catch(() => null)
    doc.stateNote = problem ? describeProblemFor(problem, t) : t('adm.ver.candidate')
  }
  return doc
}
