import { readAppVersion } from '@/lib/appVersion'
import { getCurrentUser } from '@/lib/auth/currentUser'
import { getDbPool } from '@/lib/db/pool'

import { newRecordBudget, takeRecordBudget, type RecordBudget } from './budget'
import { requestContextOf, summarizeError } from './summarize'

// 意外错误落库（清单第 141 节）：路由的统一错误出口在回 500 之前把这一条记进 request_errors，
// 运维台凭响应里的追踪号查得到是哪个接口、什么时候、什么原因。
// 这里是平台基础设施，不能引业务模块（架构守护 R1），所以直接写 SQL；表由第 47 条迁移建，
// 读取在 platform 模块的 request-errors 集合。几条规矩：
//   不拖慢响应：认账号与落库都限时，等不到就先回响应，落库在后台接着做；
//   不因为落库再出错：这里面的任何失败只多记一行日志，调用方照常回响应；
//   不刷库：每个进程一份额度（见 budget.ts），超出额度的只进日志，日志里写明没有落库；
//   只记方法、路径（不带查询串）、状态码、错误的名称 / 原因 / 代码 / 调用栈（都脱敏、截断）、应用版本；
//   带着登录会话的 cookie 时去认账号（认不出、来不及都按没有账号；开放 API 用密钥调用的不记账号）。

// 登录会话的 cookie 名，与 proxy.ts、登录接口写的那一个一致；没有它就不去认账号
const SESSION_COOKIE = 'payload-token'
// 认账号至多等这么久
const USER_BUDGET_MS = 400
// 等连接至多这么久（共享连接池没有取连接的超时，池子满时会一直等）
const CONNECT_BUDGET_MS = 600
// 等写入至多这么久；写入那一句自己再带一个语句超时
const WRITE_BUDGET_MS = 800
const STATEMENT_TIMEOUT_MS = 2_000

const INSERT_SQL =
  'INSERT INTO request_errors (request_id, method, path, status, error_name, error_message, error_code, stack, user_id, app_version) ' +
  'VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)'

// recorded：已经写进去了；pending：等不及了、先回响应，后台还在写；too_dense / daily_cap：超出额度，只记了日志；
// failed：数据库这一侧出了错（连不上、写不进去），只记了日志
export type RecordOutcome = 'recorded' | 'pending' | 'too_dense' | 'daily_cap' | 'failed'

export type RecordRequestErrorInput = {
  requestId: string
  error: unknown
  request?: Request
  status?: number
}

type Client = {
  query: (text: string, values?: unknown[]) => Promise<unknown>
  release: () => void
}

const TIMEOUT = Symbol('timeout')

// 至多等 promise 这么久：先结束就给它结果（出错照抛），等不到回 TIMEOUT。
// 等待超时之后它才结束时不抛未处理的拒绝（处理函数已经挂上了），迟到的结果交给 onLate
const awaitWithin = <T>(promise: Promise<T>, ms: number, onLate?: (value: T) => void): Promise<T | typeof TIMEOUT> =>
  new Promise((resolve, reject) => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      resolve(TIMEOUT)
    }, ms)
    promise.then(
      (value) => {
        clearTimeout(timer)
        if (settled) {
          onLate?.(value)
          return
        }
        settled = true
        resolve(value)
      },
      (error: unknown) => {
        clearTimeout(timer)
        if (settled) return
        settled = true
        reject(error)
      },
    )
  })

const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error)).slice(0, 200)

const resolveUserId = async (request: Request): Promise<string | null> => {
  try {
    const cookie = request.headers.get('cookie')
    if (!cookie || !cookie.includes(`${SESSION_COOKIE}=`)) return null
    const user = await getCurrentUser()
    return user ? String(user.id) : null
  } catch {
    // 不在请求作用域里、或者数据库已经不好用了：按没有账号处理，不影响落库
    return null
  }
}

const insertRow = async (values: (string | number | null)[]): Promise<void> => {
  const connecting = getDbPool().connect()
  const client = (await awaitWithin(connecting, CONNECT_BUDGET_MS, (late) => late.release())) as Client | typeof TIMEOUT
  if (client === TIMEOUT) throw new Error('等不到数据库连接')
  try {
    await client.query('BEGIN')
    await client.query(`SET LOCAL statement_timeout = ${STATEMENT_TIMEOUT_MS}`)
    await client.query(INSERT_SQL, values)
    await client.query('COMMIT')
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined)
    throw error
  } finally {
    client.release()
  }
}

// 每个进程一份额度（状态挂在这个模块上；模块被重新加载时额度从头算）
const budget: RecordBudget = newRecordBudget()

// 把一条意外错误记进 request_errors。永不抛出；至多拖慢调用方 1.2 秒（认账号 0.4 秒、取连接与写入合计 0.8 秒）
export const recordRequestError = async (input: RecordRequestErrorInput): Promise<RecordOutcome> => {
  const notRecorded = (outcome: RecordOutcome, reason: string): RecordOutcome => {
    console.error(`[api] request error ${input.requestId} not recorded (${reason})`)
    return outcome
  }
  try {
    const verdict = takeRecordBudget(budget, Date.now())
    if (verdict === 'too_dense') return notRecorded('too_dense', 'too dense in this process')
    if (verdict === 'daily_cap') return notRecorded('daily_cap', 'daily cap reached in this process')

    const summary = summarizeError(input.error)
    const context = input.request ? requestContextOf(input.request) : { method: '', path: null }
    let userId: string | null = null
    if (input.request) {
      const found = await awaitWithin(resolveUserId(input.request), USER_BUDGET_MS)
      if (found !== TIMEOUT) userId = found
    }
    const values = [
      input.requestId,
      context.method || null,
      context.path,
      input.status ?? 500,
      summary.name,
      summary.message || null,
      summary.code,
      summary.stack,
      userId,
      readAppVersion(),
    ]
    const writing = insertRow(values)
    const written = await awaitWithin(writing, WRITE_BUDGET_MS)
    if (written === TIMEOUT) {
      // 先回响应；后台那一笔写完就完了，写不进去再记一行
      writing.then(
        () => undefined,
        (error: unknown) => console.error(`[api] request error ${input.requestId} not recorded (${reasonOf(error)})`),
      )
      return 'pending'
    }
    return 'recorded'
  } catch (error) {
    return notRecorded('failed', reasonOf(error))
  }
}
