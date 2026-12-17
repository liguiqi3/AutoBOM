import { Queue } from 'bullmq'
import IORedis from 'ioredis'

const redisUrl = process.env.REDIS_URL || 'redis://127.0.0.1:6379'

let connection: IORedis | undefined

export const getRedisConnection = () => {
  if (!connection) {
    connection = new IORedis(redisUrl, {
      maxRetriesPerRequest: null,
    })
    connection.on('error', () => {
      // 避免 Redis 瞬断或未启动时 Node 输出 Unhandled error event 刷屏；真实队列调用仍按预期抛错或降级
    })
  }
  return connection
}

const buildQueue = (name: string, attempts: number, delay: number) => {
  const queue = new Queue(name, {
    connection: getRedisConnection(),
    defaultJobOptions: {
      attempts,
      backoff: {
        type: 'exponential',
        delay,
      },
      removeOnComplete: 500,
      removeOnFail: 1000,
    },
  })
  queue.on('error', () => {
    // 防止 Redis 瞬断时 BullMQ 队列对象向 stderr 反复打印未捕获错误事件
  })
  return queue
}

let importQueue: Queue | undefined
let matchingQueue: Queue | undefined
let exportQueue: Queue | undefined
let notificationQueue: Queue | undefined
let quotationQueue: Queue | undefined
let maintenanceQueue: Queue | undefined

export const getImportQueue = () => {
  importQueue ??= buildQueue('import-queue', 3, 3000)
  return importQueue
}

export const getMatchingQueue = () => {
  matchingQueue ??= buildQueue('matching-queue', 3, 5000)
  return matchingQueue
}

export const getExportQueue = () => {
  exportQueue ??= buildQueue('export-queue', 2, 5000)
  return exportQueue
}

// 成本与报价（阶段 9）：批量报价 quote-batch、导出 quote-export
export const getQuotationQueue = () => {
  quotationQueue ??= buildQueue('quotation-queue', 1, 5000)
  return quotationQueue
}

export const getNotificationQueue = () => {
  notificationQueue ??= buildQueue('notification-queue', 3, 3000)
  return notificationQueue
}

// 数据维护（v0.43.0，平台蓝图 4.10）：每日维护（存储对账、孤儿对象回收、保留期清理）与人工在后台发起的维护。
// 不自动重试：每一轮都是幂等的扫描与清理，失败了等下一轮或由人重新发起
export const getMaintenanceQueue = () => {
  maintenanceQueue ??= buildQueue('maintenance-queue', 1, 3000)
  return maintenanceQueue
}
