import { headers as getHeaders } from 'next/headers'

import { localizeApiMessage } from '@/i18n/apiMessages'
import { localeOfRequest } from '@/i18n/server'
import { can } from '@/lib/access/policy'
import { messagingChannelStatus } from '@/lib/messaging'
import { getPayloadClient } from '@/lib/payload'
import { readSystemSettings } from '@/lib/settings'
import { handleRouteError, jsonError, jsonOk } from '@/lib/utils/http'

export const runtime = 'nodejs'

// 通知渠道状态只读查询：只返回提供方名、是否就绪与缺失项名称，绝不泄露任何密钥或 Webhook URL
export const GET = async (request: Request) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    const locale = await localeOfRequest(request)
    if (!auth.user) return jsonError('请先登录后再查看通知渠道状态。', 401, undefined, locale)
    const status = messagingChannelStatus()
    // 缺项的说明按请求的语言取词（lib/messaging 里是中文原文，例如「环境变量 IM_WECOM_WEBHOOK_URL（需为 …）」；
    // 配置文件里的键名没有中文，原样返回）。脚本要判断配没配齐只认 ready
    const describe = (channel: { provider: string; ready: boolean; missing: string[] }) => ({
      ...channel,
      missing: channel.missing.map((item) => localizeApiMessage(item, locale).text),
    })
    const channels = { email: describe(status.email), sms: describe(status.sms), im: describe(status.im) }
    // imEnabled：系统设置里的「启用即时通讯渠道推送」，关掉时渠道配得再全，业务事件也不推送
    const imEnabled = (await readSystemSettings(payload)).enableImNotifications
    return jsonOk({ channels, canTestIm: can(auth.user, 'admin.access'), imEnabled })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
