// 邮件、短信与验证码的设置：一份 JSON（仓库里的 config/messaging.json，固定是 mock）→ 部署时的覆盖文件
// （config/messaging.local.json，不入库；或环境变量 MESSAGING_CONFIG_FILE 指定的路径）→ 环境变量，后者覆盖前者。
// 口令与密钥不进 JSON，只从环境变量读。这里只做读取、校验与合并，不发任何请求；
// 按提供方分发在 lib/messaging/index.ts，交付前的核对在 lib/messaging/check.ts
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { z } from 'zod'

// 仓库里的默认值在运行时读文件，不用 import：JSON 的 import 在原生 ESM（Playwright 加载用例、tsx 跑的脚本）里
// 要求写 import attribute，各个加载器的支持参差不齐。应用的工作目录一律是 apps/web（开发、Worker、脚本、镜像都是）
const baseConfigPath = path.join(process.cwd(), 'config', 'messaging.json')

const smtpSchema = z.object({
  host: z.string().default(''),
  port: z.number().int().min(1).max(65535).default(465),
  secure: z.boolean().default(true),
  user: z.string().default(''),
  // SMTP 口令所在的环境变量名
  passwordEnv: z.string().min(1).default('EMAIL_SMTP_PASSWORD'),
})

const aliyunSchema = z.object({
  endpoint: z.string().min(1).default('dypnsapi.aliyuncs.com'),
  signName: z.string().default(''),
  templateCode: z.string().default(''),
  // 模板参数的 JSON 原文（验证码写成 ##code##、分钟数用 min）；留空时按 { code: '##code##', min: 有效分钟数 } 生成
  templateParam: z.string().default(''),
  schemeName: z.string().min(1).default('AutoBOM'),
  countryCode: z.string().min(1).default('86'),
  // 阿里云访问密钥所在的环境变量名
  accessKeyIdEnv: z.string().min(1).default('ALIYUN_ACCESS_KEY_ID'),
  accessKeySecretEnv: z.string().min(1).default('ALIYUN_ACCESS_KEY_SECRET'),
})

const imSchema = z.object({
  // none：关闭；mock：不联网只记进发件箱；wecom/dingtalk/feishu：真实 Webhook 推送
  provider: z.enum(['none', 'mock', 'wecom', 'dingtalk', 'feishu']).default('mock'),
  wecom: z.object({ webhookUrlEnv: z.string().min(1).default('IM_WECOM_WEBHOOK_URL') }).prefault({}),
  dingtalk: z
    .object({
      webhookUrlEnv: z.string().min(1).default('IM_DINGTALK_WEBHOOK_URL'),
      secretEnv: z.string().min(1).default('IM_DINGTALK_SECRET'),
    })
    .prefault({}),
  feishu: z
    .object({
      webhookUrlEnv: z.string().min(1).default('IM_FEISHU_WEBHOOK_URL'),
      secretEnv: z.string().min(1).default('IM_FEISHU_SECRET'),
    })
    .prefault({}),
})

// prefault：这一段整个没写时按空对象解析，各项再用各自的默认值
export const messagingSchema = z.object({
  email: z
    .object({
      // mock：不连任何服务，只记进发件箱；smtp：用 nodemailer 发
      provider: z.enum(['mock', 'smtp']).default('mock'),
      from: z.string().min(3).default('noreply@autobom.local'),
      fromName: z.string().default('AutoBOM'),
      smtp: smtpSchema.prefault({}),
    })
    .prefault({}),
  sms: z
    .object({
      // mock：同上；aliyun：阿里云号码认证服务（Dypnsapi）
      provider: z.enum(['mock', 'aliyun']).default('mock'),
      // 短信验证码在服务侧的有效秒数
      codeSeconds: z.number().int().min(30).max(3600).default(300),
      aliyun: aliyunSchema.prefault({}),
    })
    .prefault({}),
  im: imSchema.prefault({}),
  code: z
    .object({
      length: z.number().int().min(4).max(8).default(6),
      // 应用签发的验证码（邮件、短信都是）多久之内可以消费
      ttlSeconds: z.number().int().min(30).max(3600).default(600),
      // 提供方是 mock 时接口要不要把验证码带回来（开发、演示、端到端用）。真实提供方下永远不带回；
      // 生产环境下即使提供方是 mock 也不带回，除非显式设置 MESSAGING_EXPOSE_MOCK_CODE=true（流水线里的端到端就是这么跑的）
      exposeInMock: z.boolean().default(true),
    })
    .prefault({}),
})

export type MessagingConfig = z.infer<typeof messagingSchema>
export type EmailProvider = MessagingConfig['email']['provider']
export type SmsProvider = MessagingConfig['sms']['provider']
export type ImProvider = MessagingConfig['im']['provider']

type Raw = Record<string, unknown>

const isRecord = (value: unknown): value is Raw => typeof value === 'object' && value !== null && !Array.isArray(value)

// 深合并：两边的同名键都是普通对象时逐项合并，其余以后者为准
const merge = (base: Raw, extra: Raw): Raw => {
  const result: Raw = { ...base }
  for (const [key, value] of Object.entries(extra)) {
    const current = result[key]
    result[key] = isRecord(current) && isRecord(value) ? merge(current, value) : value
  }
  return result
}

const parseConfigFile = (file: string, mustExist: boolean): Raw | undefined => {
  if (!mustExist && !existsSync(file)) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    throw new Error(`消息配置 ${file} 读不出来或不是合法的 JSON：${(error as Error).message}`)
  }
  if (!isRecord(parsed)) throw new Error(`消息配置 ${file} 应当是一个 JSON 对象`)
  return parsed
}

const localConfigPath = () =>
  process.env.MESSAGING_CONFIG_FILE || path.join(process.cwd(), 'config', 'messaging.local.json')

const readLocalConfig = (): Raw => parseConfigFile(localConfigPath(), false) ?? {}

const nonEmpty = (value: string | undefined) => (value && value.trim() ? value.trim() : undefined)

// 环境变量覆盖：与旧版的变量名保持一致，设了非空的值才覆盖 JSON 里的项
const applyEnv = (target: Raw) => {
  const env = process.env
  const email = (target.email ??= {}) as Raw
  const smtp = (email.smtp ??= {}) as Raw
  const sms = (target.sms ??= {}) as Raw
  const aliyun = (sms.aliyun ??= {}) as Raw

  const emailProvider = nonEmpty(env.MESSAGING_EMAIL_PROVIDER)
  if (emailProvider) email.provider = emailProvider
  const from = nonEmpty(env.EMAIL_FROM)
  if (from) email.from = from
  const fromName = nonEmpty(env.EMAIL_FROM_NAME)
  if (fromName) email.fromName = fromName
  const host = nonEmpty(env.EMAIL_SMTP_HOST)
  if (host) smtp.host = host
  const port = Number(env.EMAIL_SMTP_PORT)
  if (env.EMAIL_SMTP_PORT && Number.isInteger(port) && port > 0) smtp.port = port
  if (env.EMAIL_SMTP_SECURE === 'true' || env.EMAIL_SMTP_SECURE === 'false') smtp.secure = env.EMAIL_SMTP_SECURE === 'true'
  const user = nonEmpty(env.EMAIL_SMTP_USER)
  if (user) smtp.user = user

  const smsProvider = nonEmpty(env.MESSAGING_SMS_PROVIDER)
  if (smsProvider) sms.provider = smsProvider
  const codeSeconds = Number(env.ALIYUN_SMS_VALID_SECONDS)
  if (env.ALIYUN_SMS_VALID_SECONDS && Number.isInteger(codeSeconds) && codeSeconds > 0) sms.codeSeconds = codeSeconds
  const endpoint = nonEmpty(env.ALIYUN_DYPNS_ENDPOINT)
  if (endpoint) aliyun.endpoint = endpoint
  const signName = nonEmpty(env.ALIYUN_DYPNS_SIGN_NAME) ?? nonEmpty(env.ALIYUN_SMS_SIGN_NAME)
  if (signName) aliyun.signName = signName
  const templateCode = nonEmpty(env.ALIYUN_DYPNS_TEMPLATE_CODE) ?? nonEmpty(env.ALIYUN_SMS_TEMPLATE_CODE)
  if (templateCode) aliyun.templateCode = templateCode
  const templateParam = nonEmpty(env.ALIYUN_DYPNS_TEMPLATE_PARAM)
  if (templateParam) aliyun.templateParam = templateParam
  const countryCode = nonEmpty(env.ALIYUN_DYPNS_COUNTRY_CODE)
  if (countryCode) aliyun.countryCode = countryCode

  const imProvider = nonEmpty(env.MESSAGING_IM_PROVIDER)
  if (imProvider) {
    const im = (target.im ??= {}) as Raw
    im.provider = imProvider
  }
}

const load = (): MessagingConfig => {
  const merged = merge(parseConfigFile(baseConfigPath, true) ?? {}, readLocalConfig())
  applyEnv(merged)
  const parsed = messagingSchema.safeParse(merged)
  if (!parsed.success) {
    const problems = parsed.error.issues.map((issue) => `${issue.path.map(String).join('.') || '(根)'}：${issue.message}`)
    throw new Error(`消息配置无效（config/messaging.json${existsSync(localConfigPath()) ? ` 与 ${localConfigPath()}` : ''}）——${problems.join('；')}`)
  }
  return parsed.data
}

let cached: MessagingConfig | undefined

// 每个进程读一次；测试里改了环境变量或覆盖文件之后用 resetMessagingConfig 重新读
export const getMessagingConfig = (): MessagingConfig => (cached ??= load())

export const resetMessagingConfig = () => {
  cached = undefined
}

// 环境变量里有没有这个变量（名字来自配置：passwordEnv、accessKeyIdEnv 之类）
export const secretOf = (name: string) => nonEmpty(process.env[name])
