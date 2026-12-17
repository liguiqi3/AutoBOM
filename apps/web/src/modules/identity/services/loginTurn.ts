import { randomUUID } from 'node:crypto'

import { getRedisConnection } from '@/lib/queue/queues'

// 同一个账号的登录排成一队：后一个等前一个把会话写完再开始。
//
// 为什么需要：Payload 的登录把「会话列表」整份写回——在操作开始时读到的列表上追加这一次的会话，再整份写进用户行
// （payload 的 auth/sessions.js，addSessionToUser）。同一个账号的两台设备几乎同时登录时，后写的那个用的还是先读到的旧列表，
// 先写进去的那条会话就被冲掉：那一台设备拿到的令牌随即被判为未登录（接口 401 / 403，页面跳回登录页）。
// 2026-12-08 压测时查到：同一个账号错开 100 毫秒登录 20 次，其中 3 个会话随即失效；间隔 400 毫秒就不丢。
// 排队之后同样的 20 次错开 100 毫秒登录，一个也不丢（同一个探针、同一台机器、同一份构建流程）。
// 公开的试用账号人人共用，这种情况在演示站上会经常出现。
//
// 两道排队，叠在一起用：
//   进程内   按账号排成一列——同一个进程里的登录一定不重叠，不依赖 Redis；
//   跨进程   配了 Redis 时再加一把带过期时间的锁——多个实例之间也排成一列。
// 排队期间不占数据库连接。等锁超过时限、Redis 不可用或者前一个登录迟迟不结束，都照常登录：
// 排队是为了少丢会话，登录不能因为排队而失败。
//
// 用它的两处：密码登录接口包住 payload.login（它整份写回会话列表）；短信验证码与企业单点登录签发会话时
// （issueSessionForUser）包住那一条插入——不排队的话，密码登录的整份写回会把它刚插进去的那一行删掉。
// 登出与续期走 Payload 自己的接口，同样整份写回，这里管不到：同一个账号在同一瞬间一处登录、一处登出时理论上仍可能丢会话。
// 2026-12-08 在生产模式的构建上实测：一处登出、另一处登录 200 轮，一处续期、另一处登录 400 轮，一次也没有丢
// （推断：它们读完紧接着就写，中间没有验口令那一段，窗口只有几毫秒）。
//
// Redis 那把锁的一处短板：连接显示正常却迟迟不回话时，发出去的命令留在客户端的队列里，Redis 恢复后依次执行——
// 其中一条会拿到锁而已没有人去放（等的一方早已照常登录），它到过期时间自己消失。这段时间里别的实例上同一个账号的登录要等它。

// 锁的过期时间：要比一次登录长得多（验口令在机器很忙时要几秒）
export const LOGIN_TURN_TTL_MS = 20_000
// 最多等多久：公开的试用账号可能几十个人同时登录，一个接一个也要排得完
export const LOGIN_TURN_WAIT_MS = 30_000
// Redis 的一步命令最多等多久：连接卡住时不当成拿到了锁，也不挡住登录
const REDIS_STEP_TIMEOUT_MS = 1_000
const REDIS_READY_WAIT_MS = 500
const POLL_MS = 40

type TurnOptions = { turnWaitMs?: number; localWaitMs?: number }

// 进程内的队尾：每个账号一个「做完时会结束」的 Promise，后来的排在它后面
type TurnBook = { tails: Map<string, Promise<void>> }
const book: TurnBook = ((globalThis as { __autobomLoginTurns?: TurnBook }).__autobomLoginTurns ??= { tails: new Map() })

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

const keyOf = (userId: string) => `autobom:login-turn:${userId}`

// 释放时只删自己那一把：过了过期时间之后锁被别人拿走了，不能把别人的删掉
const RELEASE_SCRIPT = "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end"

// 测试进程里不连 Redis（与接口限流同一个约定）
const redisEnabled = () => Boolean(process.env.REDIS_URL && process.env.VITEST !== 'true')

// 连接还没就绪时最多等这么久；超时要把监听摘掉，否则 Redis 不可用期间每次登录都往连接上挂一个监听
const readyWithin = (connection: ReturnType<typeof getRedisConnection>, ms: number): Promise<boolean> => {
  if (connection.status === 'ready') return Promise.resolve(true)
  if (connection.status === 'end') return Promise.resolve(false)
  return new Promise<boolean>((resolve) => {
    const onReady = () => {
      clearTimeout(timer)
      resolve(true)
    }
    const timer = setTimeout(() => {
      connection.off('ready', onReady)
      resolve(false)
    }, ms)
    connection.once('ready', onReady)
  })
}

const within = async <T>(work: Promise<T>, ms: number): Promise<T | null> =>
  new Promise<T | null>((resolve) => {
    const timer = setTimeout(() => resolve(null), ms)
    work.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      () => {
        clearTimeout(timer)
        resolve(null)
      },
    )
  })

export const withLoginTurn = async <T>(userId: string, work: () => Promise<T>, options: TurnOptions = {}): Promise<T> => {
  const localWaitMs = options.localWaitMs ?? LOGIN_TURN_WAIT_MS
  const turnWaitMs = options.turnWaitMs ?? LOGIN_TURN_WAIT_MS
  const previous = book.tails.get(userId) ?? Promise.resolve()
  let releaseTurn = () => undefined as void
  const turn = new Promise<void>((resolve) => {
    releaseTurn = resolve
  })
  book.tails.set(userId, turn)
  // 前一个迟迟不结束（卡在数据库上）时不再等它
  await within(previous, localWaitMs)

  let connection: ReturnType<typeof getRedisConnection> | null = null
  let token = ''
  let acquired = false
  try {
    if (redisEnabled()) {
      try {
        const candidate = getRedisConnection()
        if (await readyWithin(candidate, REDIS_READY_WAIT_MS)) {
          token = randomUUID()
          const key = keyOf(userId)
          const deadline = Date.now() + turnWaitMs
          // 拿不到就隔一小会儿再看（带一点随机，免得几个实例每次都同时去拿）
          while (!(acquired = (await within(candidate.set(key, token, 'PX', LOGIN_TURN_TTL_MS, 'NX'), REDIS_STEP_TIMEOUT_MS)) === 'OK')) {
            if (Date.now() >= deadline) break
            await sleep(POLL_MS * (0.5 + Math.random()))
          }
          if (acquired) connection = candidate
        }
      } catch {
        acquired = false
        connection = null
      }
    }
    return await work()
  } finally {
    if (connection && acquired) await within(connection.eval(RELEASE_SCRIPT, 1, keyOf(userId), token), REDIS_STEP_TIMEOUT_MS)
    releaseTurn()
    if (book.tails.get(userId) === turn) book.tails.delete(userId)
  }
}
