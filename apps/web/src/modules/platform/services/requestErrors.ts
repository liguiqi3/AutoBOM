import { Forbidden, type Payload } from 'payload'

import type { RequestError, User } from '@/payload-types'

// 接口错误记录的读取（清单第 141 节）：运维台凭追踪号查一条、看最近几条。
// 写入在平台基础设施层（lib/errors/record.ts 直接写 SQL）；这里用 Payload 的本地查询读，带着传入的账号按
// request-errors 集合的读取权限（后台：进入）把关——不传账号、或账号没有这个权限点时查不到东西（Payload 抛的 Forbidden 按查不到处理，
// 运维台的页面不会因此整页报错；别的错误照旧抛出去）。不展开关联：账号只给 ID，叫法由页面另查

export type RequestErrorRecord = {
  id: string
  requestId: string
  method: string | null
  path: string | null
  status: number | null
  errorName: string | null
  errorMessage: string | null
  errorCode: string | null
  stack: string | null
  userId: string | null
  appVersion: string | null
  createdAt: string
}

export const REQUEST_ERROR_ID_PATTERN = /^[0-9A-F]{12}$/

const toRecord = (doc: RequestError): RequestErrorRecord => ({
  id: String(doc.id),
  requestId: doc.requestId,
  method: doc.method ?? null,
  path: doc.path ?? null,
  status: typeof doc.status === 'number' ? doc.status : null,
  errorName: doc.errorName ?? null,
  errorMessage: doc.errorMessage ?? null,
  errorCode: doc.errorCode ?? null,
  stack: doc.stack ?? null,
  userId: doc.user ? (typeof doc.user === 'object' ? String(doc.user.id) : String(doc.user)) : null,
  appVersion: doc.appVersion ?? null,
  createdAt: doc.createdAt,
})

// 追踪号不分大小写、去首尾空白；格式不对的按查不到处理，不去查库
export const normalizeRequestErrorId = (raw: string): string => raw.trim().toUpperCase()

// 没有读取权限时 Payload 抛 Forbidden：按查不到处理。数据库之类的错误不归这里吞
const readDocs = async (read: () => Promise<RequestError[]>): Promise<RequestError[]> => {
  try {
    return await read()
  } catch (error) {
    if (error instanceof Forbidden) return []
    throw error
  }
}

export const findRequestError = async (payload: Payload, rawRequestId: string, user: User): Promise<RequestErrorRecord | null> => {
  const requestId = normalizeRequestErrorId(rawRequestId)
  if (!REQUEST_ERROR_ID_PATTERN.test(requestId)) return null
  const docs = await readDocs(async () =>
    (await payload.find({
      collection: 'request-errors',
      where: { requestId: { equals: requestId } },
      depth: 0,
      limit: 1,
      user,
      overrideAccess: false,
    })).docs,
  )
  const doc = docs[0]
  return doc ? toRecord(doc) : null
}

export const listRecentRequestErrors = async (payload: Payload, user: User, limit = 20): Promise<RequestErrorRecord[]> => {
  const docs = await readDocs(async () =>
    (await payload.find({
      collection: 'request-errors',
      sort: '-createdAt',
      depth: 0,
      limit,
      user,
      overrideAccess: false,
    })).docs,
  )
  return docs.map(toRecord)
}

// 记录里只存账号的 ID；运维台显示叫法时按 ID 取邮箱。用系统身份读：能进后台的人看运维台，不必再各自有「账号：查看」权限点
export const requestErrorAccountLabels = async (payload: Payload, records: RequestErrorRecord[]): Promise<Record<string, string>> => {
  const ids = [...new Set(records.map((record) => record.userId).filter((id): id is string => Boolean(id)))].slice(0, 100)
  if (ids.length === 0) return {}
  const { docs } = await payload.find({ collection: 'users', where: { id: { in: ids } }, depth: 0, limit: ids.length, overrideAccess: true })
  return Object.fromEntries(docs.map((doc) => [String(doc.id), doc.email]))
}
