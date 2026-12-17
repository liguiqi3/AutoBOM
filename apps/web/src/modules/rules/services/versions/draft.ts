import { createHash } from 'crypto'
import type { Payload, PayloadRequest } from 'payload'

import { PublicError } from '@/lib/utils/errors'

import { cloneRulesToVersion, type CloneRulesInput, type CloneRulesResult } from './clone'

// 规则版本复制/合并为新草稿：已发布/已归档版本不可原地修改，规则迭代一律走「复制为新草稿 → 编辑 → 审核发布」。
// 这里只管草稿本身（来源核对、草稿身份、版本号取号）；规则的搬运在 clone.ts（整批写入）。
// 这个服务原先放在 matching 模块；规则版本是规则中心的实体，2026-11-29 挪到这里

// `legacy-` 前缀保留给旧规则文件导入：这类版本只承担来源追溯，不允许单独发布。
// 复制/合并出的草稿必须用独立前缀，否则会被发布门槛误判为旧规则单文件版本。
export const LEGACY_VERSION_PREFIX = 'legacy-'

// 合并草稿的默认版本号：bundle-<日期>-1、-2 …（同日多次合并自动递增）
export const nextVersionCode = (baseCode: string, existingCodes: string[]) => {
  const taken = new Set(existingCodes.map((code) => code.trim().toLowerCase()))
  for (let index = 1; index < 10000; index += 1) {
    const candidate = `${baseCode}-${index}`
    if (!taken.has(candidate.toLowerCase())) return candidate
  }
  return `${baseCode}-${Date.now().toString(36)}`
}

export const bundleCodeForToday = () => `bundle-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}`

// 默认版本号「先查已有、再取下一个空号」，两个复制/合并请求同时到达时可能算出同一个号，
// 直到写库撞上唯一约束才发现。撞车就重新取号再试，这是最多的尝试次数
const DEFAULT_CODE_ATTEMPTS = 5

// 唯一约束是写库时才报出来的，Payload 把它包成字段校验错误（ValidationError），字段名指向撞车的字段。
// 不用 instanceof 判断：服务端产物里 Payload 不止一份副本，跨副本的 instanceof 会判错
const isVersionCodeClash = (error: unknown) => {
  if (typeof error !== 'object' || error === null || !('data' in error)) return false
  const errors = (error as { data?: { errors?: unknown } }).data?.errors
  if (!Array.isArray(errors)) return false
  return errors.some((item) => typeof item === 'object' && item !== null && 'path' in item && (item.path === 'versionCode' || item.path === 'version_code'))
}

export type RuleCloner = (payload: Payload, input: CloneRulesInput) => Promise<CloneRulesResult>

export type DraftFromVersionsInput = {
  sourceVersionIds: string[]
  versionCode?: string
  description?: string
  // 操作人：透传给 Local API，草稿的创建与审计钩子能记上是谁做的
  user?: PayloadRequest['user']
}

export type DraftFromVersionsResult = {
  id: string
  versionCode: string
  counts: CloneRulesResult['counts']
  skippedDuplicates: number
}

// cloneRules 留成可替换的：规则怎么搬由 clone.ts 决定，用例里可以换成一个假的，单独测这里的编排
export const createDraftFromVersions = async (
  payload: Payload,
  input: DraftFromVersionsInput,
  deps: { cloneRules?: RuleCloner } = {},
): Promise<DraftFromVersionsResult> => {
  const cloneRules = deps.cloneRules ?? cloneRulesToVersion
  const sourceIds = [...new Set(input.sourceVersionIds)]
  const sourcesResult = await payload.find({
    collection: 'rule-versions',
    where: { id: { in: sourceIds } },
    limit: sourceIds.length,
    depth: 0,
    overrideAccess: true,
  })
  // 以下三条是写给调用方看的原因（经 rule-versions 接口原样回显）；数据库等别的错误原样抛出，由路由统一处理
  if (sourcesResult.docs.length !== sourceIds.length) throw new PublicError('来源规则版本不存在。', 404)
  // 按调用方给定的来源顺序稳定排列
  const sources = sourceIds.map((id) => sourcesResult.docs.find((doc) => doc.id === id)!)

  const requestedCode = input.versionCode?.trim() || ''
  if (requestedCode.toLowerCase().startsWith(LEGACY_VERSION_PREFIX)) {
    throw new PublicError('版本号不能以 legacy- 开头：该前缀保留给旧规则文件导入。', 422)
  }

  // 草稿身份由全部来源版本的「版本号:Hash」决定，可追溯且与调用顺序无关
  const digest = createHash('sha256')
    .update(sources.map((doc) => `${doc.versionCode}:${doc.hash}`).sort().join('\n'))
    .digest('hex')

  const loadExistingCodes = async () =>
    (await payload.find({ collection: 'rule-versions', limit: 500, depth: 0, overrideAccess: true })).docs.map((doc) => String(doc.versionCode || ''))
  const createVersion = (versionCode: string) =>
    payload.create({
      collection: 'rule-versions',
      data: {
        versionCode,
        status: 'draft',
        hash: `draft-${digest.slice(0, 16)}`,
        description: input.description?.trim() || `由 ${sources.map((doc) => doc.versionCode).join('、')} 复制合并`,
        createdBy: input.user?.id,
      },
      user: input.user,
      overrideAccess: true,
    })

  let version: { id: string }
  let versionCode: string
  if (requestedCode) {
    const existingCodes = await loadExistingCodes()
    if (existingCodes.some((code) => code.toLowerCase() === requestedCode.toLowerCase())) throw new PublicError(`版本号已存在：${requestedCode}`, 409)
    versionCode = requestedCode
    version = await createVersion(versionCode)
  } else {
    // 调用方没有指定版本号：撞车就重新取号再试；试满仍不行，或遇到别的错误，原样抛出
    for (let attempt = 1; ; attempt += 1) {
      versionCode = nextVersionCode(bundleCodeForToday(), await loadExistingCodes())
      try {
        version = await createVersion(versionCode)
        break
      } catch (error) {
        if (attempt >= DEFAULT_CODE_ATTEMPTS || !isVersionCodeClash(error)) throw error
      }
    }
  }

  let cloned: CloneRulesResult
  try {
    cloned = await cloneRules(payload, { sourceVersionIds: sourceIds, targetVersionId: version.id })
  } catch (error) {
    // 规则是一个事务里整批写入的：失败时一条都没写进来。这里只需把刚建的空草稿删掉，不触碰任何来源版本
    await payload.delete({ collection: 'rule-versions', id: version.id, overrideAccess: true }).catch(() => undefined)
    throw error
  }

  return { id: version.id, versionCode, counts: cloned.counts, skippedDuplicates: cloned.skippedDuplicates }
}
