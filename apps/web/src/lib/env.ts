import { poolSizeWarnings } from '@/lib/db/pool'
import { getMessagingConfig } from '@/lib/messaging/config'
import { MIN_METRICS_TOKEN_LENGTH, metricsTokenConfigured } from '@/lib/metrics/token'
import { USAGE_TIME_ZONE_ENV_KEY, USAGE_TIME_ZONE_FALLBACK, usageTimeZoneFromEnv } from '@/lib/utils/datetime'

// P2-06：关键环境变量启动校验——必需项缺失 fail-fast，可选项缺失降级告警（中文可读）
const REQUIRED_ENV_KEYS = ['PAYLOAD_SECRET', 'DATABASE_URL'] as const

const optionalEnvNotes: Array<{ key: string; note: string }> = [
  { key: 'REDIS_URL', note: '队列功能（BOM 上传/重跑匹配/导出）将不可用' },
  { key: 'S3_ENDPOINT', note: '对象存储将退化为本地 storage/objects/' },
]

// 表结构只经迁移创建与升级。按集合配置「推送」结构只在两件事同时成立时才打开：PAYLOAD_DB_PUSH=true，
// 并且连接串指向名字以 _push 结尾的一次性库（本机核对手写迁移的工具就是这么用的）。
// 开发库与生产库无论环境变量怎么写都不会被推送改掉结构——以前 .env 里留着一个 true，开发模式一启动就把迁移建的索引删了
export const schemaPushEnabled = (env: Record<string, string | undefined> = process.env) =>
  env.PAYLOAD_DB_PUSH === 'true' && /\/[A-Za-z0-9_]+_push(\?|$)/.test(env.DATABASE_URL || '')

export const assertRequiredEnv = () => {
  const missing = REQUIRED_ENV_KEYS.filter((key) => !String(process.env[key] || '').trim())
  if (missing.length > 0) {
    throw new Error(
      `缺少必需环境变量：${missing.join('、')}。请参考 apps/web/.env.example 配置后再启动（本地开发见 apps/web/README.local-dev.md）。`,
    )
  }

  if (String(process.env.PAYLOAD_SECRET || '').length < 16) {
    console.warn('[env] PAYLOAD_SECRET 长度不足 16 位，生产环境请使用长随机串。')
  }
  // 抓取令牌太短时指标端点不认它：启动时就说清楚，免得配了令牌却一直 401 还找不到原因
  if (String(process.env.METRICS_TOKEN || '').trim() && !metricsTokenConfigured()) {
    console.warn(`[env] METRICS_TOKEN 长度不足 ${MIN_METRICS_TOKEN_LENGTH} 位，已忽略：指标端点只接受登录且有「进入后台」权限的会话。`)
  }
  if (process.env.PAYLOAD_DB_PUSH === 'true' && !schemaPushEnabled()) {
    console.warn('[env] PAYLOAD_DB_PUSH=true 已忽略：表结构只经迁移创建与升级，按配置推送只对名字以 _push 结尾的一次性库生效。')
  }
  // 开放 API 的用量按天统计、每日转化额度都按这个时区算自然日；写错了回退 UTC，启动时就说清楚
  const usageTimeZone = usageTimeZoneFromEnv()
  if (usageTimeZone.source === 'fallback') {
    console.warn(
      `[env] ${USAGE_TIME_ZONE_ENV_KEY} 不是可识别的时区（${usageTimeZone.configured}），已回退 ${USAGE_TIME_ZONE_FALLBACK}：开放 API 的用量按天统计与每日转化额度都按它算自然日，请改成 IANA 时区名（例如 Asia/Shanghai）。`,
    )
  }
  // 本地开发不配也没关系（同源访问用不到跨站白名单）；生产环境不配意味着跨站请求只靠会话 cookie 的 SameSite 挡住
  if (process.env.NODE_ENV === 'production' && !String(process.env.PAYLOAD_SERVER_URL || '').trim()) {
    console.warn('[env] 生产环境未配置 PAYLOAD_SERVER_URL：Payload REST（含 /admin）的跨站请求来源白名单为空，请设置为应用的对外访问地址。')
  }
  for (const { key, note } of optionalEnvNotes) {
    if (!String(process.env[key] || '').trim()) {
      console.warn(`[env] ${key} 未配置：${note}。`)
    }
  }
  for (const warning of poolSizeWarnings()) console.warn(warning)
  // 邮件与短信的提供方在 config/messaging.json 里选，仓库默认是 mock。读取失败（配置写坏了）在这里就抛出来
  const messaging = getMessagingConfig()
  if (process.env.NODE_ENV === 'production') {
    if (messaging.email.provider === 'mock') {
      console.warn('[env] 生产环境的邮件提供方是 mock：注册验证、找回密码这些邮件不会发出（改 config/messaging.json 的 email.provider）。')
    }
    if (messaging.sms.provider === 'mock') {
      console.warn('[env] 生产环境的短信提供方是 mock：短信验证码不会发出（改 config/messaging.json 的 sms.provider）。')
    }
  }
}
