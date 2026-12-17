// 发件箱：提供方是 mock 时，本来要发出去的邮件与短信记在这里（只在当前进程的内存里，最多留最近 200 条）。
// 用途有三：开发与演示时看「刚才都发了什么」；集成与端到端用例核对发给了谁；pnpm messaging:check --send 的结果从这里取。
// 真实提供方（smtp、aliyun）发出去的消息不经过这里
import { randomUUID } from 'node:crypto'

export type OutboxChannel = 'email' | 'sms' | 'im'

export type OutboxMessage = {
  id: string
  channel: OutboxChannel
  to: string
  subject?: string
  text: string
  html?: string
  // 短信验证码：mock 提供方自己不生成，这里记应用签发的那一个
  code?: string
  createdAt: string
}

const LIMIT = 200

let messages: OutboxMessage[] = []

export const recordOutbox = (message: Omit<OutboxMessage, 'id' | 'createdAt'>): OutboxMessage => {
  const stored: OutboxMessage = { ...message, id: `mock-${randomUUID().slice(0, 8)}`, createdAt: new Date().toISOString() }
  messages = [...messages, stored].slice(-LIMIT)
  return stored
}

// 最新的排在前面
export const listOutbox = (filter: { channel?: OutboxChannel; to?: string; limit?: number } = {}): OutboxMessage[] => {
  const matched = messages.filter(
    (message) => (!filter.channel || message.channel === filter.channel) && (!filter.to || message.to === filter.to),
  )
  return matched.slice(-(filter.limit ?? 20)).reverse()
}

// 只在测试与 messaging:check --send 之后调用
export const clearOutbox = () => {
  messages = []
}
