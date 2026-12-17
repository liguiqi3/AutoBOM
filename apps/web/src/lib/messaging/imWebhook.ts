import { createHmac } from 'node:crypto'

import { secretOf, type MessagingConfig } from './config'

// 即时通讯 Webhook 渠道（阶段 5 N5-04）：支持企业微信（wecom）、钉钉（dingtalk）、飞书（feishu）。
// Webhook URL（内含机器人 token）与可选加签密钥全部经环境变量读取，不进 JSON 配置文件与日志。
// 构造报文与签名均为纯函数，单测直接核对；实际发送仅在 provider 为真实渠道且配置齐备时触发，带 10 秒超时。

export type ImMessage = {
  title: string
  text: string
  linkUrl?: string
  kind?: string
}

export type RealImProvider = 'wecom' | 'dingtalk' | 'feishu'

// 提供方拒绝了或没应答（HTTP 非 2xx、errcode / code 不为 0、网络错误）。原因本身不含凭据与内部路径，
// 但是不是回给调用方由调用方按自己的对象决定：管理员的测试推送要回显，签发验证码那类回给没登录的人的接口
// 不回原文（经 handleRouteError 按意外错误处理）。在路由里用 instanceof 认这个类，不要按文案猜
export class ProviderDeliveryError extends Error {
  readonly provider: RealImProvider

  constructor(provider: RealImProvider, message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'ProviderDeliveryError'
    this.provider = provider
  }
}

export type ImReadiness =
  | { ok: true; provider: RealImProvider; webhookUrl: string; secret?: string }
  | { ok: false; missing: string[] }

const isHttpUrl = (value: string) => /^https?:\/\/\S+$/i.test(value)

export const imReadiness = (im: MessagingConfig['im']): ImReadiness => {
  if (im.provider === 'none' || im.provider === 'mock') {
    return { ok: false, missing: [`即时通讯提供方为 ${im.provider}`] }
  }
  if (im.provider === 'wecom') {
    const envName = im.wecom.webhookUrlEnv
    const url = secretOf(envName)
    if (!url || !isHttpUrl(url)) return { ok: false, missing: [`环境变量 ${envName}（需为 https:// 开头的企业微信 Webhook 地址）`] }
    return { ok: true, provider: 'wecom', webhookUrl: url }
  }
  if (im.provider === 'dingtalk') {
    const envName = im.dingtalk.webhookUrlEnv
    const url = secretOf(envName)
    if (!url || !isHttpUrl(url)) return { ok: false, missing: [`环境变量 ${envName}（需为 https:// 开头的钉钉 Webhook 地址）`] }
    return { ok: true, provider: 'dingtalk', webhookUrl: url, secret: secretOf(im.dingtalk.secretEnv) }
  }
  const envName = im.feishu.webhookUrlEnv
  const url = secretOf(envName)
  if (!url || !isHttpUrl(url)) return { ok: false, missing: [`环境变量 ${envName}（需为 https:// 开头的飞书 Webhook 地址）`] }
  return { ok: true, provider: 'feishu', webhookUrl: url, secret: secretOf(im.feishu.secretEnv) }
}

// ── 报文与签名纯函数 ──

export const buildWecomPayload = (message: ImMessage) => {
  const lines = [`### ${message.title}`, message.text]
  if (message.linkUrl) lines.push(`[查看详情](${message.linkUrl})`)
  return {
    msgtype: 'markdown',
    markdown: { content: lines.join('\n') },
  }
}

// 钉钉自定义机器人加签：HMAC-SHA256(secret, `${timestamp}\n${secret}`) → Base64 → URL encode
export const signDingtalkUrl = (webhookUrl: string, secret: string, timestampMs: number): string => {
  const sign = createHmac('sha256', secret).update(`${timestampMs}\n${secret}`).digest('base64')
  const sep = webhookUrl.includes('?') ? '&' : '?'
  return `${webhookUrl}${sep}timestamp=${timestampMs}&sign=${encodeURIComponent(sign)}`
}

export const buildDingtalkPayload = (message: ImMessage) => {
  const lines = [`### ${message.title}`, '', message.text]
  if (message.linkUrl) lines.push('', `[查看详情](${message.linkUrl})`)
  return {
    msgtype: 'markdown',
    markdown: {
      title: message.title,
      text: lines.join('\n'),
    },
  }
}

// 飞书自定义机器人加签：key = `${timestampSec}\n${secret}`，对空串做 HMAC-SHA256 → Base64
export const signFeishu = (secret: string, timestampSec: number): string =>
  createHmac('sha256', `${timestampSec}\n${secret}`).update('').digest('base64')

export const buildFeishuPayload = (message: ImMessage, secret?: string, timestampSec = Math.floor(Date.now() / 1000)) => {
  const rows: Array<Array<Record<string, string>>> = [[{ tag: 'text', text: message.text }]]
  if (message.linkUrl) rows.push([{ tag: 'a', text: '查看详情', href: message.linkUrl }])
  const base: Record<string, unknown> = {
    msg_type: 'post',
    content: {
      post: {
        zh_cn: {
          title: message.title,
          content: rows,
        },
      },
    },
  }
  if (secret) {
    base.timestamp = String(timestampSec)
    base.sign = signFeishu(secret, timestampSec)
  }
  return base
}

export const sendImWebhook = async (
  readiness: Extract<ImReadiness, { ok: true }>,
  message: ImMessage,
  fetchImpl: typeof fetch = fetch,
): Promise<{ provider: RealImProvider; status: number }> => {
  let url = readiness.webhookUrl
  let body: Record<string, unknown>
  if (readiness.provider === 'wecom') {
    body = buildWecomPayload(message)
  } else if (readiness.provider === 'dingtalk') {
    if (readiness.secret) url = signDingtalkUrl(url, readiness.secret, Date.now())
    body = buildDingtalkPayload(message)
  } else {
    body = buildFeishuPayload(message, readiness.secret)
  }

  const fail = (reason: string, cause?: unknown): ProviderDeliveryError =>
    new ProviderDeliveryError(readiness.provider, reason, cause === undefined ? undefined : { cause })

  let response: Response
  try {
    response = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    })
  } catch (error) {
    // 网络错误、超时。底层的原因（fetch failed 之类）对管理员有用，留在文案里；带凭据的地址不写进去
    throw fail(`即时通讯 Webhook 没有应答（${error instanceof Error ? error.message : String(error)}）`, error)
  }
  const payload = (await response.json().catch(() => ({}))) as { errcode?: number; errmsg?: string; code?: number; msg?: string }
  if (!response.ok) {
    throw fail(`即时通讯 Webhook 返回 HTTP ${response.status}`)
  }
  if (readiness.provider === 'wecom' || readiness.provider === 'dingtalk') {
    if (typeof payload.errcode === 'number' && payload.errcode !== 0) {
      throw fail(`即时通讯 Webhook 拒绝（errcode=${payload.errcode}：${payload.errmsg || 'unknown'}）`)
    }
  } else if (typeof payload.code === 'number' && payload.code !== 0) {
    throw fail(`飞书 Webhook 拒绝（code=${payload.code}：${payload.msg || 'unknown'}）`)
  }
  return { provider: readiness.provider, status: response.status }
}
