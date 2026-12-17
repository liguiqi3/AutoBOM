import { describe, expect, it, vi } from 'vitest'

import { PAYLOAD_ADMIN_LOCALE_COOKIE } from '@/i18n/config'

import { GET } from '@/app/api/notifications/channels/route'

// 清单第 147 节：通知渠道状态接口里缺项的说明（missing）此前是 lib/messaging 里的中文原文，任何语言下都是中文。
// 现在按请求的语言取词；配置文件里的键名没有中文，原样返回。没有登录照旧 401，只返回提供方名、是否就绪与缺项
const state = vi.hoisted(() => ({
  user: null as unknown,
  status: {
    email: { provider: 'smtp', ready: false, missing: ['email.smtp.host', '环境变量 SMTP_PASSWORD'] },
    sms: { provider: 'aliyun', ready: false, missing: ['环境变量 ALIYUN_ACCESS_KEY_ID', 'sms.aliyun.signName'] },
    im: { provider: 'wecom', ready: false, missing: ['环境变量 IM_WECOM_WEBHOOK_URL（需为 https:// 开头的企业微信 Webhook 地址）'] },
  },
}))

vi.mock('next/headers', () => ({ headers: async () => new Headers() }))
vi.mock('@/lib/payload', () => ({ getPayloadClient: async () => ({ auth: async () => ({ user: state.user }) }) }))
vi.mock('@/lib/messaging', () => ({ messagingChannelStatus: () => state.status }))
vi.mock('@/lib/settings', () => ({ readSystemSettings: async () => ({ enableImNotifications: true }) }))

const call = (locale?: string) =>
  GET(
    new Request('https://autobom.example/api/notifications/channels', {
      headers: locale === undefined ? {} : { cookie: `${PAYLOAD_ADMIN_LOCALE_COOKIE}=${locale}` },
    }),
  )
const bodyOf = async (response: Response) => (await response.json()) as {
  success: boolean
  message?: string
  canTestIm?: boolean
  imEnabled?: boolean
  channels: Record<string, { provider: string; ready: boolean; missing: string[] }>
}

describe('通知渠道状态：缺项的说明按请求的语言取词', () => {
  it('没有登录：401，不回渠道状态', async () => {
    state.user = null
    const response = await call('en')
    expect(response.status).toBe(401)
    const body = await bodyOf(response)
    expect(body).toMatchObject({ success: false, message: 'Please sign in before viewing the notification channel status.' })
    expect(body.channels).toBeUndefined()
  })

  it('中文请求保持原文；请求上没有语言 cookie 时按中文', async () => {
    state.user = { id: 'u1', permissions: ['admin.access'] }
    const chinese = {
      success: true,
      canTestIm: true,
      imEnabled: true,
      channels: state.status,
    }
    expect(await bodyOf(await call('zh'))).toEqual(chinese)
    expect(await bodyOf(await call())).toEqual(chinese)
  })

  it('其它语言：缺的环境变量换成那一种语言的说法，配置文件里的键名原样返回，就绪与否不变', async () => {
    const english = await bodyOf(await call('en'))
    expect(english.success).toBe(true)
    expect(english.channels).toEqual({
      email: { provider: 'smtp', ready: false, missing: ['email.smtp.host', 'Environment variable SMTP_PASSWORD'] },
      sms: { provider: 'aliyun', ready: false, missing: ['Environment variable ALIYUN_ACCESS_KEY_ID', 'sms.aliyun.signName'] },
      im: { provider: 'wecom', ready: false, missing: ['Environment variable IM_WECOM_WEBHOOK_URL (it must be a WeCom webhook URL starting with https://)'] },
    })

    const korean = await bodyOf(await call('ko'))
    expect(korean.channels?.im.missing).toEqual(['환경 변수 IM_WECOM_WEBHOOK_URL（https://로 시작하는 WeCom Webhook 주소여야 합니다）'])
    // 回给调用方的那一份换了说法，lib/messaging 的那一份没有被改动
    expect(state.status.im.missing).toEqual(['环境变量 IM_WECOM_WEBHOOK_URL（需为 https:// 开头的企业微信 Webhook 地址）'])
  })

  it('没有后台权限的账号拿不到发测试消息的资格，缺项的说明照常按语言取词', async () => {
    state.user = { id: 'u2', permissions: [] }
    const body = await bodyOf(await call('fr'))
    expect(body.canTestIm).toBe(false)
    expect(body.channels?.sms.missing[0]).toBe("Variable d'environnement ALIYUN_ACCESS_KEY_ID")
  })
})
