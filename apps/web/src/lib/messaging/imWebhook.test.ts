import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  buildDingtalkPayload,
  buildFeishuPayload,
  buildWecomPayload,
  clearOutbox,
  listOutbox,
  messagingChannelStatus,
  ProviderDeliveryError,
  resetMessagingConfig,
  sendImMessage,
  signDingtalkUrl,
  signFeishu,
} from './index'
import { messagingCheck } from './check'

describe('即时通讯（IM）Webhook 渠道', () => {
  const savedEnv = { ...process.env }

  afterEach(() => {
    for (const key of ['MESSAGING_IM_PROVIDER', 'IM_WECOM_WEBHOOK_URL', 'IM_DINGTALK_WEBHOOK_URL', 'IM_DINGTALK_SECRET', 'IM_FEISHU_WEBHOOK_URL', 'IM_FEISHU_SECRET']) {
      if (savedEnv[key] === undefined) delete process.env[key]
      else process.env[key] = savedEnv[key]
    }
    clearOutbox()
    resetMessagingConfig()
  })

  it('默认 mock 提供方不联网，记入发件箱 channel=im', async () => {
    clearOutbox()
    resetMessagingConfig()
    const result = await sendImMessage({ title: 'BOM 转化完成', text: '客户 A · 10 行已匹配', linkUrl: 'https://bom.local/bom/1' })
    expect(result).toMatchObject({ skipped: true, mock: true, provider: 'mock' })
    const outbox = listOutbox({ channel: 'im' })
    expect(outbox).toHaveLength(1)
    expect(outbox[0].subject).toBe('BOM 转化完成')
    expect(outbox[0].text).toContain('https://bom.local/bom/1')
  })

  it('provider=none 时静默跳过且不入发件箱', async () => {
    process.env.MESSAGING_IM_PROVIDER = 'none'
    resetMessagingConfig()
    const result = await sendImMessage({ title: '忽略', text: '关闭状态' })
    expect(result).toMatchObject({ skipped: true, provider: 'none' })
    if ('reason' in result) expect(result.reason).toContain('已关闭')
    expect(listOutbox({ channel: 'im' })).toHaveLength(0)
  })

  it('企业微信 / 钉钉 / 飞书报文构造与加签算法确定且正确', () => {
    const wecom = buildWecomPayload({ title: '待审批', text: '请复核', linkUrl: 'https://bom.local/review/1' })
    expect(wecom.msgtype).toBe('markdown')
    expect(wecom.markdown.content).toContain('### 待审批')
    expect(wecom.markdown.content).toContain('[查看详情](https://bom.local/review/1)')

    const dtSigned = signDingtalkUrl('https://oapi.dingtalk.com/robot/send?access_token=abc', 'SECtest', 1700000000000)
    expect(dtSigned).toContain('&timestamp=1700000000000&sign=')
    expect(buildDingtalkPayload({ title: '超期提醒', text: '已超期 2 天' }).markdown.title).toBe('超期提醒')

    const fsSign = signFeishu('feishu-secret', 1700000000)
    expect(fsSign).toBeTruthy()
    const fsPayload = buildFeishuPayload({ title: '导入完成', text: '共 20 行', linkUrl: 'https://bom.local/bom/2' }, 'feishu-secret', 1700000000)
    expect(fsPayload.msg_type).toBe('post')
    expect(fsPayload.timestamp).toBe('1700000000')
    expect(fsPayload.sign).toBe(fsSign)
  })

  it('真实渠道（wecom / dingtalk / feishu）校验环境变量、发送 JSON 并在 errcode!=0 时抛错', async () => {
    // 缺环境变量时 skipped 且 messagingCheck 报 error
    process.env.MESSAGING_IM_PROVIDER = 'wecom'
    delete process.env.IM_WECOM_WEBHOOK_URL
    resetMessagingConfig()
    expect(messagingChannelStatus().im).toMatchObject({ provider: 'wecom', ready: false })
    expect(messagingCheck().ok).toBe(false)
    const missingRes = await sendImMessage({ title: '测试', text: '缺配置' })
    expect(missingRes).toMatchObject({ skipped: true, provider: 'wecom' })

    // 补齐 Webhook 后通过注入的 fetch 发送
    process.env.IM_WECOM_WEBHOOK_URL = 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=demo'
    resetMessagingConfig()
    expect(messagingChannelStatus().im).toMatchObject({ provider: 'wecom', ready: true })
    expect(messagingCheck().ok).toBe(true)

    const okFetch = vi.fn(async () => new Response(JSON.stringify({ errcode: 0, errmsg: 'ok' }), { status: 200 }))
    const sent = await sendImMessage({ title: '测试推送', text: '正文' }, okFetch as unknown as typeof fetch)
    expect(sent).toEqual({ provider: 'wecom', status: 200 })
    expect(okFetch).toHaveBeenCalledTimes(1)

    // 钉钉带加签发送，errcode != 0 抛错
    process.env.MESSAGING_IM_PROVIDER = 'dingtalk'
    process.env.IM_DINGTALK_WEBHOOK_URL = 'https://oapi.dingtalk.com/robot/send?access_token=demo'
    process.env.IM_DINGTALK_SECRET = 'SEC123'
    resetMessagingConfig()
    const errFetch = vi.fn(async () => new Response(JSON.stringify({ errcode: 310000, errmsg: 'sign not match' }), { status: 200 }))
    await expect(sendImMessage({ title: '钉钉', text: '失败测试' }, errFetch as unknown as typeof fetch)).rejects.toThrow(/310000/)
    expect(String((errFetch.mock.calls[0] as unknown[])[0])).toContain('&sign=')

    // 飞书 code != 0 抛错
    process.env.MESSAGING_IM_PROVIDER = 'feishu'
    process.env.IM_FEISHU_WEBHOOK_URL = 'https://open.feishu.cn/open-apis/bot/v2/hook/demo'
    process.env.IM_FEISHU_SECRET = 'fs-sec'
    resetMessagingConfig()
    const fsErrFetch = vi.fn(async () => new Response(JSON.stringify({ code: 19021, msg: 'sign invalid' }), { status: 200 }))
    await expect(sendImMessage({ title: '飞书', text: '失败测试' }, fsErrFetch as unknown as typeof fetch)).rejects.toThrow(/19021/)
  })

  it('渠道拒绝、HTTP 非 2xx、网络错误都是 ProviderDeliveryError（带渠道名）——路由靠它决定要不要把原因回显', async () => {
    process.env.MESSAGING_IM_PROVIDER = 'wecom'
    process.env.IM_WECOM_WEBHOOK_URL = 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=demo'
    resetMessagingConfig()
    const send = (fetchImpl: unknown) =>
      sendImMessage({ title: '测试', text: '正文' }, fetchImpl as typeof fetch).catch((error: unknown) => error)

    const rejected = await send(async () => new Response(JSON.stringify({ errcode: 93000, errmsg: 'invalid webhook url' }), { status: 200 }))
    expect(rejected).toBeInstanceOf(ProviderDeliveryError)
    expect(rejected).toMatchObject({ provider: 'wecom' })
    expect(String((rejected as Error).message)).toContain('errcode=93000')

    const httpFailed = await send(async () => new Response('', { status: 503 }))
    expect(httpFailed).toBeInstanceOf(ProviderDeliveryError)
    expect(String((httpFailed as Error).message)).toContain('HTTP 503')

    // 网络错误：底层原因跟在 cause 上、文案里带它那一句；没有这个类的话路由会把它当成意外错误，管理员只看得到通用文案
    const cause = new Error('fetch failed')
    const unreachable = await send(async () => {
      throw cause
    })
    expect(unreachable).toBeInstanceOf(ProviderDeliveryError)
    expect(String((unreachable as Error).message)).toContain('fetch failed')
    expect((unreachable as { cause?: unknown }).cause).toBe(cause)
  })
})
