import { APIError, type Payload, type PayloadRequest, type Where } from 'payload'

import type { Locale } from '@/i18n/config'
import type { Translator } from '@/i18n/language'
import { can, deniedMessage, type Actor } from '@/lib/access/policy'
import { withAdvisoryLock } from '@/lib/db/advisoryLock'
import { runInTransaction } from '@/lib/payload/transaction'
import type { User } from '@/payload-types'
import { emailBody, notifyRecipients, type NotificationRecipient } from '@/modules/notify'
import { recordAudit } from '@/modules/platform'

import { applyMaterialMergeInTx } from './governance'
import { SYSTEM_MATERIAL_LIBRARY_ID } from './libraries'

// 物料主数据变更申请与审批服务（N7-02）：
//   - 任何具备 materials.read 的账号均可发起新建 / 修改 / 停用 / 合并申请
//   - 审批需 materials.write，且非系统管理员（无 roles.manage）不能审批自己发起的申请
//   - 审批通过时在同一个数据库事务内落库物料变更并标记申请为 approved，写审计日志
//   - 两个审批同时到达时只有先到的那个生效：同一条申请上的审批排在一把咨询锁后面，后到的拿到锁时读到的已经是处理过的状态
//   - 提交时就把拟变更内容核对一遍（取值、关联的类目节点与制造商是否存在、物料编码有没有被占用），
//     修改申请只留下与当前值不同的字段：审批人看到的都是能执行的内容
//   - 审批时再核对一遍（编码被占用、挂的类目节点或制造商已被删掉；目标物料被删掉时申请上缺了目标）：
//     批不掉的如实拒绝，申请留在待审批，可以驳回
//   - 提交之后通知能审批的人，审批之后通知申请人（都是站内通知；提交申请与驳回另发邮件）
//   - 审批通过时把拟变更字段改之前的值记在申请上（previousChanges）与这条审批的审计记录里（变更前 / 变更后）：
//     在动物料之前、同一个事务里读出来，所以记的是真正被改掉的那一份值（提交之后物料又被改过的话，以审批时为准）；
//     处理过的申请从此显示「改之前 → 改之后」，不用再去翻物料的审计记录（清单第 143 节）
//   - 变更申请只针对系统物料库（清单第 205 节）：这是维护平台主数据的流程，账号私有库里的物料靠重新导入工作簿来更新。
//     目标物料、合并的重复物料与「编码有没有被占用」都只在系统库里看——这里取物料越过访问控制，不按库收窄的话，
//     知道 ID 就能对别人私有库里的物料提修改、停用或合并申请

export type MaterialChangeRequestType = 'create' | 'update' | 'deprecate' | 'merge'

const ALLOWED_MATERIAL_FIELDS = [
  'materialCode',
  'normalizedName',
  'category',
  'categoryNode',
  'manufacturer',
  'manufacturerRef',
  'manufacturerPN',
  'defaultPackage',
  'lifecycleStatus',
  'isActive',
] as const
const TEXT_FIELDS = ['materialCode', 'normalizedName', 'category', 'manufacturer', 'manufacturerPN', 'defaultPackage'] as const
const LIFECYCLE_STATUSES: readonly string[] = ['active', 'trial', 'eol', 'unknown']
const RELATION_LABELS = { categoryNode: '所属类目', manufacturerRef: '制造商主数据' } as const

// 列表与审批都在物料数据治理页的「变更申请」页签；通知里的链接指向这里，并定位到那一条申请
export const CHANGE_REQUESTS_LINK = '/materials/governance?tab=requests'
export const CHANGE_REQUESTS_PAGE_SIZE = 20
export const CHANGE_REQUESTS_MAX_PAGE_SIZE = 100
export const CHANGE_REQUEST_STATUSES = ['pending', 'approved', 'rejected'] as const

const asObject = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}

const relationId = (value: unknown): string => {
  if (!value) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'object' && 'id' in (value as object)) return String((value as { id: unknown }).id)
  return ''
}

const pickMaterialFields = (raw: Record<string, unknown>): Record<string, unknown> => {
  const out: Record<string, unknown> = {}
  for (const key of ALLOWED_MATERIAL_FIELDS) {
    if (key in raw && raw[key] !== undefined) out[key] = raw[key]
  }
  return out
}

const isTextField = (key: string): boolean => (TEXT_FIELDS as readonly string[]).includes(key)

const invalidValue = (key: string) => new APIError(`拟变更内容的字段 ${key} 取值不合法。`, 422)

// 把拟变更的字段整理成能直接写进物料的取值。文字与关联给 null 记成空串（修改时表示清空），去首尾空白；
// 文字或关联给了对象、布尔值这类类型，生命周期给了范围外的值，有效物料给了不是布尔的值，都在这里拒掉——
// 不拒的话，要到审批那一刻才由集合校验或数据库报错（实测：400「下面的字段是无效的： …」，英文界面下也是这句中文；
// 关联记录不存在时是 500、把 SQL 语句回给调用方），审批人拿到的是一句看不懂的原因，这条申请也就批不掉
const normalizeProposedChanges = (raw: Record<string, unknown>): Record<string, unknown> => {
  const out: Record<string, unknown> = {}
  for (const key of ALLOWED_MATERIAL_FIELDS) {
    if (!(key in raw) || raw[key] === undefined) continue
    const value = raw[key]
    if (key === 'lifecycleStatus') {
      if (typeof value !== 'string' || !LIFECYCLE_STATUSES.includes(value)) throw invalidValue(key)
      out[key] = value
    } else if (key === 'isActive') {
      if (typeof value !== 'boolean') throw invalidValue(key)
      out[key] = value
    } else {
      // 文字与关联：null 记成空串（修改时表示清空）；数字按文字处理（此前就是这么存的，接口调用方把料号给成数字的不算错）；
      // 其余类型拒掉
      if (value !== null && typeof value !== 'string' && !(typeof value === 'number' && Number.isFinite(value))) throw invalidValue(key)
      out[key] = value === null ? '' : String(value).trim()
    }
  }
  return out
}

// 新建申请里没填的可选字段不写进拟变更内容（空串在新建时没有含义）
const compactForCreate = (changes: Record<string, unknown>): Record<string, unknown> => {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(changes)) {
    if (key === 'lifecycleStatus' || key === 'isActive' || value !== '') out[key] = value
  }
  return out
}

// 物料当前的字段值，按与拟变更相同的口径取出来，好逐字段比较
const currentValueOf = (material: Record<string, unknown>, key: string): unknown => {
  if (key === 'lifecycleStatus') return String(material[key] ?? '')
  if (key === 'isActive') return material[key] === true
  if (isTextField(key)) return String(material[key] ?? '').trim()
  return relationId(material[key])
}

// 修改申请只留下与当前值不同的字段
const withoutUnchangedFields = (changes: Record<string, unknown>, material: Record<string, unknown>): Record<string, unknown> => {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(changes)) {
    if (currentValueOf(material, key) !== value) out[key] = value
  }
  return out
}

// 写进物料的数据：关联字段上的空串表示清空（写成 null），其余照拟变更内容
const toMaterialData = (changes: Record<string, unknown>): Record<string, unknown> => {
  const data: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(changes)) {
    data[key] = key === 'categoryNode' || key === 'manufacturerRef' ? (typeof value === 'string' && value !== '' ? value : null) : value
  }
  return data
}

// 物料在这几个字段上的取值，与拟变更内容同一口径（文字去首尾空白、关联给记录 ID、空的给空串）。
// 审批通过时在动物料之前读出来当「改之前的值」；读不到物料（已删掉）时各项按空串——调用之前已经确认过物料还在
const valuesOf = (material: Record<string, unknown> | null, fields: readonly string[]): Record<string, unknown> =>
  Object.fromEntries(fields.map((key) => [key, material ? currentValueOf(material, key) : '']))

const findMaterial = async (payload: Payload, id: string, req?: PayloadRequest): Promise<Record<string, unknown> | null> =>
  (await payload
    .findByID({ collection: 'materials', id, depth: 0, overrideAccess: true, disableErrors: true, req })
    .catch(() => null)) as Record<string, unknown> | null

// 系统库里的物料；不在系统库里的（账号的私有库）对变更申请来说等于不存在
const systemMaterialOf = async (payload: Payload, id: string, req?: PayloadRequest): Promise<Record<string, unknown> | null> => {
  const material = await findMaterial(payload, id, req)
  return material && relationId(material.library) === SYSTEM_MATERIAL_LIBRARY_ID ? material : null
}

// 这个物料编码在系统库里是否已经有别的物料在用（与库里的唯一约束同口径：编码按库唯一、区分大小写、整串相等；
// 私有库里的编码各编各的，不算占用）
const codeInUse = async (payload: Payload, code: string, excludeId: string, req?: PayloadRequest): Promise<boolean> => {
  const where: Where = {
    and: [{ materialCode: { equals: code } }, { library: { equals: SYSTEM_MATERIAL_LIBRARY_ID } }, ...(excludeId ? [{ id: { not_equals: excludeId } }] : [])],
  }
  const { totalDocs } = await payload.count({ collection: 'materials', where, overrideAccess: true, req })
  return totalDocs > 0
}

// 拟变更里挂的类目节点、制造商主数据要真的存在，否则写不进去（外键）。提交时与审批时各查一遍：
// 这两个关联只记在拟变更内容里，删除守卫看不到它们，提交之后记录仍可能被删掉
const relationExists = async (payload: Payload, collection: 'material-categories' | 'manufacturers', id: string, req?: PayloadRequest): Promise<boolean> =>
  Boolean(await payload.findByID({ collection, id, depth: 0, overrideAccess: true, disableErrors: true, req }).catch(() => null))

const assertRelationsExist = async (
  payload: Payload,
  changes: Record<string, unknown>,
  req: PayloadRequest | undefined,
  stage: 'submit' | 'approve',
): Promise<void> => {
  for (const key of Object.keys(RELATION_LABELS) as Array<keyof typeof RELATION_LABELS>) {
    const id = changes[key]
    if (typeof id !== 'string' || id === '') continue
    const exists =
      key === 'categoryNode'
        ? await relationExists(payload, 'material-categories', id, req)
        : await relationExists(payload, 'manufacturers', id, req)
    if (!exists) {
      throw new APIError(
        stage === 'approve' ? `拟变更的${RELATION_LABELS[key]}已不存在，这条申请无法通过；请驳回它。` : `拟变更的${RELATION_LABELS[key]}不存在。`,
        422,
      )
    }
  }
}

const accountName = (user: Actor): string => {
  const account = user as { username?: string | null; email?: string | null } | null | undefined
  return account?.username || account?.email || String(user?.id ?? '')
}

// 能审批的人：启用中的账号里持「物料：维护」的，去掉申请人自己（他批不了自己的申请）。
// 与四眼审批同一个做法：最多查 500 个启用账号，账号再多时要另想办法
const approversOf = async (payload: Payload, excludeId: string): Promise<NotificationRecipient[]> => {
  const { docs } = await payload.find({ collection: 'users', where: { status: { equals: 'active' } }, limit: 500, depth: 0, overrideAccess: true })
  return docs
    .filter((account) => String(account.id) !== excludeId && can(account as unknown as Actor, 'materials.write'))
    .map((account) => ({ id: String(account.id), email: account.email ?? null }))
}

export const createMaterialChangeRequest = async (
  payload: Payload,
  input: {
    requestType: MaterialChangeRequestType
    targetMaterialId?: string | null
    duplicateMaterialId?: string | null
    proposedChanges: Record<string, unknown>
    reason: string
    user: Actor | null
  },
) => {
  if (!input.user) throw new APIError('请先登录后再提交物料变更申请。', 401)
  if (!can(input.user, 'materials.read')) throw new APIError(deniedMessage('materials.read'), 403)
  const reason = (input.reason || '').trim()
  if (!reason) throw new APIError('请填写变更申请原因。', 422)

  let changes = normalizeProposedChanges(input.proposedChanges || {})
  // 通知里指明改的是哪一条物料：新建申请是拟新建的编码，其余是目标物料此刻的编码（合并申请另带重复物料的编码）
  let code = ''
  let duplicateCode = ''

  if (input.requestType === 'create') {
    if (!changes.materialCode || !changes.normalizedName) {
      throw new APIError('新建物料申请必须填写物料编码与标准名称。', 422)
    }
    if (await codeInUse(payload, String(changes.materialCode), '')) {
      throw new APIError(`物料编码已存在：${String(changes.materialCode)}。`, 422)
    }
    await assertRelationsExist(payload, changes, undefined, 'submit')
    changes = compactForCreate(changes)
    code = String(changes.materialCode)
  } else {
    if (!input.targetMaterialId) throw new APIError('请指定目标物料。', 422)
    const target = await systemMaterialOf(payload, input.targetMaterialId)
    if (!target) throw new APIError('目标物料不存在。', 404)
    if (input.requestType === 'update') {
      changes = withoutUnchangedFields(changes, target)
      if (Object.keys(changes).length === 0) {
        throw new APIError('修改申请至少需要提供一个变更字段。', 422)
      }
      if (typeof changes.materialCode === 'string' && changes.materialCode !== '' && (await codeInUse(payload, changes.materialCode, String(target.id)))) {
        throw new APIError(`物料编码已存在：${changes.materialCode}。`, 422)
      }
      await assertRelationsExist(payload, changes, undefined, 'submit')
    }
    if (input.requestType === 'deprecate' && target.isActive === false) {
      throw new APIError('这个物料已经是停用状态，不用再提停用申请。', 422)
    }
    if (input.requestType === 'merge') {
      if (!input.duplicateMaterialId) throw new APIError('合并申请必须指定待合并的重复物料。', 422)
      if (input.duplicateMaterialId === input.targetMaterialId) throw new APIError('主物料与重复物料不能相同。', 422)
      const dup = await systemMaterialOf(payload, input.duplicateMaterialId)
      if (!dup) throw new APIError('待合并的重复物料不存在。', 404)
      // 已经停用的重复物料合并时会拒绝；提交时就拦住，免得留下一条批不掉的申请
      if (dup.isActive === false) throw new APIError('待合并物料已处于停用状态。', 422)
      duplicateCode = String(dup.materialCode ?? '')
    }
    code = String(target.materialCode ?? '')
  }

  const proposedChanges = changes
  const created = await runInTransaction(payload, async (req) => {
    const created = await payload.create({
      collection: 'material-change-requests',
      data: {
        requestType: input.requestType,
        targetMaterial: input.targetMaterialId || undefined,
        duplicateMaterial: input.duplicateMaterialId || undefined,
        proposedChanges,
        reason,
        status: 'pending',
        requestedBy: String(input.user!.id),
      },
      req,
      overrideAccess: true,
    })

    await recordAudit(
      payload,
      {
        actor: String(input.user!.id),
        module: 'materials',
        action: 'create_material_change_request',
        targetType: 'material-change-requests',
        targetId: String(created.id),
        afterData: {
          requestType: input.requestType,
          targetMaterialId: input.targetMaterialId || null,
          duplicateMaterialId: input.duplicateMaterialId || null,
          proposedChanges,
          reason,
        },
      },
      { req },
    )

    return created
  })

  // 事务提交之后才通知：通知写不进去不该让申请作废，申请也没必要等通知
  const requesterId = String(input.user!.id)
  const approvers = await approversOf(payload, requesterId)
  await notifyQuietly(payload, '提交申请', () =>
    notifyRequested(payload, { id: String(created.id), requestType: input.requestType, code, duplicateCode, name: accountName(input.user) }, approvers),
  )
  return created
}

type DecideInput = {
  id: string
  action: 'approve' | 'reject'
  note?: string
  user: Actor | null
}

// 审批的咨询锁的类号（BOM 后台任务锁的类号是 1094864717，这里顺延一位，两个锁互不相干）
const CHANGE_REQUEST_LOCK_CLASS_ID = 1094864718

// 同一条申请上同时到达的审批在这里排成队：先到的批完（事务提交之后）才轮到后到的，后到的开头读到的状态
// 已经是处理过的，按「已处理」拒绝。只靠事务里开头那一次读不行——两个请求几乎同时到达时，两边都读到「待审批」
// （对方还没提交的写入它看不到），后提交的那个会把状态盖掉：可能物料已经改了，申请上记的却是另一个人的「已驳回」
export const decideMaterialChangeRequest = async (payload: Payload, input: DecideInput) => {
  if (!input.user) throw new APIError('请先登录后再审批物料变更申请。', 401)
  if (!can(input.user, 'materials.write')) throw new APIError(deniedMessage('materials.write'), 403)
  const note = (input.note || '').trim()
  if (input.action === 'reject' && !note) throw new APIError('驳回申请时必须填写审批意见。', 422)

  return withAdvisoryLock(CHANGE_REQUEST_LOCK_CLASS_ID, input.id, () => decideOne(payload, { ...input, user: input.user }, note))
}

// 调用的时候已经拿住这一条申请的锁
const decideOne = async (payload: Payload, input: DecideInput & { user: Actor }, note: string) => {
  const { request, appliedMaterialId, notice } = await runInTransaction(payload, async (req) => {
    const doc = await payload
      .findByID({ collection: 'material-change-requests', id: input.id, depth: 0, overrideAccess: true, req })
      .catch(() => null)
    if (!doc) throw new APIError('物料变更申请不存在。', 404)
    if (doc.status !== 'pending') throw new APIError('该变更申请已处理，不能重复审批。', 422)

    const requesterId = relationId(doc.requestedBy)
    const actorId = String(input.user!.id)
    // 非系统管理员（无 roles.manage）不得审批自己发起的申请，保持基础四眼隔离
    if (requesterId === actorId && !can(input.user, 'roles.manage')) {
      throw new APIError('不能审批自己提交的物料变更申请，请由其他物料工程师或管理员审批。', 403)
    }

    let targetMaterialId = relationId(doc.targetMaterial) || ''
    // 通知里指明的是哪一条物料
    let code = ''
    let duplicateCode = ''
    // 改之前的值：动物料之前读出来。previous 记在申请上（修改、停用申请的逐字段旧值；新建与合并申请不记）；
    // auditedPrevious 与 applied 进这条审批的审计记录（变更前 / 变更后），说的是 auditedMaterialId 这一条物料——
    // 修改与新建是目标物料，合并是被并掉的那条重复物料（它被停用）
    let previous: Record<string, unknown> | null = null
    let auditedPrevious: Record<string, unknown> | null = null
    let applied: Record<string, unknown> | null = null
    let auditedMaterialId = ''
    let mergeResult: { duplicateId: string; copiedAliases: number; copiedParameters: number } | null = null

    if (input.action === 'approve') {
      // 拟变更内容是提交时核对过再存下来的；这里再整理一遍，这一轮之前提交的申请也按同样的口径过一遍
      const changes = normalizeProposedChanges(pickMaterialFields(asObject(doc.proposedChanges)))
      if (doc.requestType === 'create') {
        const materialCode = String(changes.materialCode ?? '').trim()
        // 提交之后有人直接建了同编码的物料：批下去会撞唯一约束，如实说清楚
        if (await codeInUse(payload, materialCode, '', req)) {
          throw new APIError(`物料编码已经被占用：${materialCode}，这条申请无法通过；请驳回它。`, 422)
        }
        await assertRelationsExist(payload, changes, req, 'approve')
        const createdMat = await payload.create({
          collection: 'materials',
          data: {
            ...toMaterialData(changes),
            // 新建的是系统库的物料（变更申请只针对系统库）
            library: SYSTEM_MATERIAL_LIBRARY_ID,
            materialCode,
            normalizedName: String(changes.normalizedName ?? '').trim(),
            lifecycleStatus: (changes.lifecycleStatus as 'active' | 'trial' | 'eol' | 'unknown') || 'active',
            isActive: changes.isActive !== false,
          },
          req,
          overrideAccess: true,
        })
        targetMaterialId = String(createdMat.id)
        code = materialCode
        auditedMaterialId = targetMaterialId
        applied = valuesOf(createdMat as unknown as Record<string, unknown>, Object.keys(changes))
      } else {
        // 目标物料（合并申请的重复物料）在提交之后被删掉时，外键会把申请上的关联置空（ON DELETE SET NULL），这里就缺了目标
        if (!targetMaterialId) throw new APIError('申请缺少目标物料。', 422)
        // 提交时核对过它在系统库里；这里再确认一遍（物料不能在库之间移动，查不到就是被删了）
        const target = await systemMaterialOf(payload, targetMaterialId, req)
        if (!target) throw new APIError('目标物料不存在。', 404)
        code = String(target.materialCode ?? '')
        if (doc.requestType === 'update') {
          if (
            typeof changes.materialCode === 'string' &&
            changes.materialCode !== '' &&
            (await codeInUse(payload, changes.materialCode, targetMaterialId, req))
          ) {
            throw new APIError(`物料编码已经被占用：${changes.materialCode}，这条申请无法通过；请驳回它。`, 422)
          }
          await assertRelationsExist(payload, changes, req, 'approve')
          previous = valuesOf(await findMaterial(payload, targetMaterialId, req), Object.keys(changes))
          auditedPrevious = previous
          auditedMaterialId = targetMaterialId
          applied = changes
          await payload.update({
            collection: 'materials',
            id: targetMaterialId,
            data: toMaterialData(changes),
            req,
            overrideAccess: true,
          })
        } else if (doc.requestType === 'deprecate') {
          previous = valuesOf(await findMaterial(payload, targetMaterialId, req), ['isActive', 'lifecycleStatus'])
          auditedPrevious = previous
          auditedMaterialId = targetMaterialId
          applied = { isActive: false, lifecycleStatus: 'eol' }
          await payload.update({
            collection: 'materials',
            id: targetMaterialId,
            data: { isActive: false, lifecycleStatus: 'eol' },
            req,
            overrideAccess: true,
          })
        } else if (doc.requestType === 'merge') {
          const dupId = relationId(doc.duplicateMaterial)
          if (!dupId) throw new APIError('合并申请缺少主物料或重复物料。', 422)
          const dup = await systemMaterialOf(payload, dupId, req)
          if (!dup) throw new APIError('待合并的重复物料不存在。', 404)
          duplicateCode = String(dup.materialCode ?? '')
          auditedPrevious = valuesOf(dup, ['isActive', 'lifecycleStatus'])
          auditedMaterialId = dupId
          applied = { isActive: false, lifecycleStatus: 'eol' }
          const merged = await applyMaterialMergeInTx(payload, req, {
            primaryId: targetMaterialId,
            duplicateId: dupId,
            actorId,
            reason: doc.reason,
          })
          mergeResult = { duplicateId: dupId, copiedAliases: merged.copiedAliases, copiedParameters: merged.copiedParameters }
        }
      }
    } else {
      code = String((await findMaterial(payload, targetMaterialId, req))?.materialCode ?? '')
      if (doc.requestType === 'merge') duplicateCode = String((await findMaterial(payload, relationId(doc.duplicateMaterial), req))?.materialCode ?? '')
    }

    const approved = input.action === 'approve'
    const updated = await payload.update({
      collection: 'material-change-requests',
      id: doc.id,
      data: {
        status: approved ? 'approved' : 'rejected',
        targetMaterial: targetMaterialId || undefined,
        decidedBy: actorId,
        decidedAt: new Date().toISOString(),
        decisionNote: note || undefined,
        // 改之前的值只在通过时记；驳回没有改动，不写（留着空）
        ...(approved && previous ? { previousChanges: previous } : {}),
      },
      req,
      overrideAccess: true,
    })

    await recordAudit(
      payload,
      {
        actor: actorId,
        module: 'materials',
        action: approved ? 'approve_material_change_request' : 'reject_material_change_request',
        targetType: 'material-change-requests',
        targetId: String(doc.id),
        // 通过：变更前 / 变更后成对记下动的是哪一条物料的哪些字段（新建申请没有「之前」）；
        // 驳回：物料没有动，只有申请自己的状态变了，照旧只记变更后
        beforeData: approved
          ? { requestType: doc.requestType, status: 'pending', materialId: auditedMaterialId || null, changes: auditedPrevious }
          : undefined,
        afterData: {
          requestType: doc.requestType,
          status: updated.status,
          appliedMaterialId: targetMaterialId || null,
          decisionNote: note,
          ...(approved
            ? { materialId: auditedMaterialId || null, changes: applied, ...(mergeResult ? { merge: mergeResult } : {}) }
            : {}),
        },
      },
      { req },
    )

    return {
      request: updated,
      appliedMaterialId: targetMaterialId || null,
      notice: { requesterId, requestType: doc.requestType, code, duplicateCode },
    }
  })

  await notifyQuietly(payload, '审批结果', () =>
    notifyDecided(
      payload,
      { ...notice, id: input.id, name: accountName(input.user), actorId: String(input.user!.id) },
      input.action,
      note,
    ),
  )
  return { request, appliedMaterialId }
}

// ── 通知 ──

const notifyQuietly = async (payload: Payload, what: string, work: () => Promise<unknown>) => {
  try {
    await work()
  } catch (error) {
    payload.logger?.error({ err: error }, `物料变更申请的通知没有发出去（${what}）`)
  }
}

type ChangeNotice = {
  id: string
  requestType: MaterialChangeRequestType
  code: string
  duplicateCode: string
  name: string
}

// 通知记录里只存参数：类型代码、物料编码、人名；标题与正文在读取时按界面语言渲染（见 notify 的 describe.ts）
const noticeData = (notice: ChangeNotice, note?: string) => ({
  requestId: notice.id,
  requestType: notice.requestType,
  code: notice.code,
  ...(notice.duplicateCode ? { duplicateCode: notice.duplicateCode } : {}),
  name: notice.name,
  ...(note ? { note } : {}),
})

// 邮件里的两个参数按接收人的通知语言写：类型的叫法取词；并列的两个编码在中文与日文里用顿号隔开，其余语言用逗号（同 describe.ts）
const emailParams = (notice: ChangeNotice, t: Translator, locale: Locale) => ({
  type: t(`notif.materialChangeType.${notice.requestType}`),
  target: notice.duplicateCode ? [notice.code, notice.duplicateCode].join(locale === 'zh' || locale === 'ja' ? '、' : ', ') : notice.code || '—',
})

// 提交：通知每一位能审批的人，站内加邮件（审批之前变更不会生效，要尽快知道）
const notifyRequested = async (payload: Payload, notice: ChangeNotice, approvers: NotificationRecipient[]) => {
  if (approvers.length === 0) return
  await notifyRecipients(payload, {
    recipients: approvers,
    kind: 'material_change_requested',
    data: noticeData(notice),
    targetId: notice.id,
    email: (t, locale) =>
      emailBody({
        subject: t('notif.email.material_change_requested.subject', emailParams(notice, t, locale)),
        lines: [
          t('notif.email.material_change_requested.line1', { ...emailParams(notice, t, locale), name: notice.name }),
          t('notif.email.material_change_requested.line2'),
        ],
        linkPath: `${CHANGE_REQUESTS_LINK}&focus=${notice.id}`,
        linkLabel: t('notif.email.openGovernance'),
      }),
  })
}

// 通过或驳回：通知申请人。系统管理员审批自己提交的申请时没有别人要通知；驳回带原因，另发邮件
const notifyDecided = async (
  payload: Payload,
  notice: ChangeNotice & { requesterId: string; actorId: string },
  action: 'approve' | 'reject',
  note: string,
) => {
  if (notice.requesterId === notice.actorId || !notice.requesterId) return
  const account = await payload
    .findByID({ collection: 'users', id: notice.requesterId, depth: 0, overrideAccess: true, disableErrors: true })
    .catch(() => null)
  if (!account) return
  const rejected = action === 'reject'
  await notifyRecipients(payload, {
    recipients: [{ id: notice.requesterId, email: account.email ?? null }],
    kind: rejected ? 'material_change_rejected' : 'material_change_approved',
    data: noticeData(notice, rejected ? note : ''),
    targetId: notice.id,
    ...(rejected
      ? {
          email: (t, locale) =>
            emailBody({
              subject: t('notif.email.material_change_rejected.subject', emailParams(notice, t, locale)),
              lines: [t('notif.email.material_change_rejected.line1', { ...emailParams(notice, t, locale), name: notice.name }), note],
              linkPath: `${CHANGE_REQUESTS_LINK}&focus=${notice.id}`,
              linkLabel: t('notif.email.openGovernance'),
            }),
        }
      : {}),
  })
}

// ── 读取（给物料数据治理页与列表接口用） ──

export type ChangeRequestQuery = { status?: string; page?: number; limit?: number }

// 按状态筛选、分页，最新在前；同时给出待审批与全部的条数（页签与汇总卡片上显示的数字要的是全量，不是这一页）
export const listMaterialChangeRequests = async (payload: Payload, user: User | null, query: ChangeRequestQuery = {}) => {
  const status = (CHANGE_REQUEST_STATUSES as readonly string[]).includes(query.status || '') ? (query.status as string) : ''
  const limit = Math.min(CHANGE_REQUESTS_MAX_PAGE_SIZE, Math.max(1, query.limit || CHANGE_REQUESTS_PAGE_SIZE))
  const page = Math.max(1, query.page || 1)
  const [pending, all, list] = await Promise.all([
    payload.count({ collection: 'material-change-requests', where: { status: { equals: 'pending' } }, user, overrideAccess: false }),
    payload.count({ collection: 'material-change-requests', user, overrideAccess: false }),
    payload.find({
      collection: 'material-change-requests',
      where: status ? { status: { equals: status } } : {},
      sort: '-createdAt',
      limit,
      page,
      depth: 1,
      user,
      overrideAccess: false,
    }),
  ])
  return { docs: list.docs, totalDocs: list.totalDocs, page, limit, pending: pending.totalDocs, all: all.totalDocs }
}

// 列表上「申请人」「审批人」显示的账号叫法（记录 ID → 用户名，没有用户名用邮箱）。
// 申请上的这两个关系是按当前账号的读取权限展开的：没有「查看用户」权限点的账号（物料工程师、普通用户都没有）
// 拿到的是一串 ID 而不是账号文档，所以不依赖展开结果，另查一次。只取叫法，不把账号文档带给页面
export const loadChangeRequestAccountNames = async (payload: Payload, ids: Array<string | undefined | null>): Promise<Record<string, string>> => {
  const unique = [...new Set(ids.filter((id): id is string => Boolean(id)))]
  if (unique.length === 0) return {}
  const { docs } = await payload.find({
    collection: 'users',
    where: { id: { in: unique } },
    limit: Math.min(500, unique.length),
    depth: 0,
    overrideAccess: true,
    pagination: false,
  })
  return Object.fromEntries(
    docs.map((doc) => {
      const account = doc as { id: unknown; username?: string | null; email?: string | null }
      return [String(account.id), account.username || account.email || String(account.id)]
    }),
  )
}

// 一条申请里逐字段的变化，给页面渲染「当前 → 拟改为」（待审批）或「改之前 → 改之后」（已通过）：
// 修改申请取目标物料此刻的值做当前值，新建申请只有拟改为，停用申请是固定的两项，
// 合并申请没有逐字段的变化（页面上另行说明合并之后会发生什么）。
// 「当前值」只在待审批时成立：处理过的申请，目标物料此刻的值已经是改动之后的样子（或者又被别的申请改过），
// 再拿它当当前值会显示成「0805 → 0805」。已通过的申请用审批那一刻记下的改之前的值（previousChanges，与拟变更内容同一口径）；
// 驳回的申请物料没有动、这一版之前通过的申请没有记，这两种只显示拟改为
export type ChangeRequestFieldRow = { field: string; from: unknown; to: unknown }

export const changeRequestFieldRows = (
  request: { requestType: string; status?: string; proposedChanges: unknown; previousChanges?: unknown },
  target: Record<string, unknown> | null,
): ChangeRequestFieldRow[] => {
  const changes = pickMaterialFields(asObject(request.proposedChanges))
  const pending = request.status === undefined || request.status === 'pending'
  const previous = request.status === 'approved' ? asObject(request.previousChanges) : {}
  // 待审批取目标物料此刻的值（目标物料已经不在了——外键把关联置空——时也没有当前值可取）；
  // 已通过取审批时记下的那一份；记下的里面没有这个字段时同样没有旧值
  const before = (field: string): unknown =>
    pending ? (target ? currentValueOf(target, field) : undefined) : field in previous ? previous[field] : undefined
  if (request.requestType === 'update') {
    return Object.entries(changes).map(([field, to]) => ({ field, from: before(field), to }))
  }
  if (request.requestType === 'create') return Object.entries(changes).map(([field, to]) => ({ field, from: undefined, to }))
  if (request.requestType === 'deprecate') {
    return [
      { field: 'isActive', from: pending ? true : before('isActive'), to: false },
      { field: 'lifecycleStatus', from: pending ? (target?.lifecycleStatus ?? '') : before('lifecycleStatus'), to: 'eol' },
    ]
  }
  return []
}
