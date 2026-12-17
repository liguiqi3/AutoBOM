import { headers as getHeaders } from 'next/headers'

import { localeOfRequest } from '@/i18n/server'
import { can, deniedMessage } from '@/lib/access/policy'
import { imProvider, ProviderDeliveryError } from '@/lib/messaging'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk, PublicError } from '@/lib/utils/http'
import { sendTestImNotification } from '@/modules/notify'
import { recordAudit } from '@/modules/platform'

export const runtime = 'nodejs'

// 向当前配置的即时通讯渠道（企业微信 / 钉钉 / 飞书 / mock）发送一条测试消息（需 admin.access）
export const POST = async (request: Request) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录后再测试即时通讯渠道。', 401)
    if (!can(auth.user, 'admin.access')) return jsonError(deniedMessage('admin.access'), 403)
    if (imProvider() === 'none') {
      return jsonError('当前未启用即时通讯渠道（im.provider = none）。', 422)
    }

    const actorName = auth.user.username || auth.user.email || String(auth.user.id)
    const result = await sendTestImNotification(actorName)
    await recordAudit(payload, {
      actor: String(auth.user.id),
      module: 'system',
      action: 'test_im_channel',
      targetType: 'notifications',
      targetId: result.provider,
      afterData: { provider: result.provider, skipped: Boolean(result.skipped), mock: 'mock' in result ? Boolean(result.mock) : false },
    }).catch(() => undefined)

    // 渠道选了、却没配齐（缺环境变量或配置项）：消息没有发出去。此前照旧回 200 与 skipped，页面显示成「已发送」；
    // 现在如实回失败，缺的是哪几项写在原因里，文案按请求的语言。提供方是 mock 时不算（那是有意的「不真的发出」）
    if (result.skipped && !result.mock) {
      return handleRouteError(
        new PublicError(result.reason, 503, { code: 'im_not_configured', details: { provider: result.provider } }),
        await localeOfRequest(request),
        request,
      )
    }

    return jsonOk({ result })
  } catch (error) {
    // 渠道拒绝或没应答的原因要回显给管理员：这个接口只有管理员能调，管理员靠它判断配置哪里不对（502、原因与渠道名）。
    // 同一个错误在别的路径上（比如签发验证码）不回原文；这里显式把它改成公开错误，别的错误照统一规则处理
    if (error instanceof ProviderDeliveryError) {
      return handleRouteError(new PublicError(error.message, 502, { code: 'im_provider_error', details: { provider: error.provider } }), undefined, request)
    }
    return handleRouteError(error, undefined, request)
  }
}
