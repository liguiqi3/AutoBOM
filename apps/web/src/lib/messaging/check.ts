// 交付前的核对：把当前生效的邮件、短信与验证码设置列出来，指出缺的与矛盾的。只读配置与环境变量，不联网。
// pnpm messaging:check 打印的就是这里的结果
import { existsSync } from 'node:fs'
import path from 'node:path'

import { aliyunReadiness } from './aliyunSms'
import { getMessagingConfig } from './config'
import { imReadiness } from './imWebhook'
import { mockCodeExposed } from './index'
import { smtpReadiness } from './smtp'

export type CheckLine = { level: 'ok' | 'warn' | 'error'; text: string }

export const messagingCheck = (): { lines: CheckLine[]; ok: boolean } => {
  const config = getMessagingConfig()
  const production = process.env.NODE_ENV === 'production'
  const lines: CheckLine[] = []
  const note = (text: string) => lines.push({ level: 'ok', text })
  const warn = (text: string) => lines.push({ level: 'warn', text })
  const error = (text: string) => lines.push({ level: 'error', text })

  const overrideFile = process.env.MESSAGING_CONFIG_FILE || path.join(process.cwd(), 'config', 'messaging.local.json')
  note(
    existsSync(overrideFile)
      ? `配置来源：config/messaging.json，叠加覆盖文件 ${overrideFile}，再被环境变量覆盖`
      : `配置来源：config/messaging.json（没有覆盖文件 ${overrideFile}；环境变量里设了的项会覆盖它）`,
  )

  const { email, sms, im, code } = config

  // 缺项先列配置里的键、再列环境变量
  const missingList = (items: string[]) => items.slice().sort((a, b) => Number(a.startsWith('环境变量')) - Number(b.startsWith('环境变量'))).join('、')

  note(`邮件：提供方 ${email.provider}，发件人「${email.fromName}」<${email.from}>`)
  const smtp = smtpReadiness(email.smtp)
  if (email.provider === 'mock') {
    if (production) warn('邮件提供方是 mock：注册验证、找回密码这些邮件不会真的发出，只记在发件箱与日志里')
    if (smtp.ok) warn('SMTP 的主机、账号、口令已经齐了，但 email.provider 还是 mock，所以不会发；要发就把它改成 smtp')
    else note(`要切到真实邮件：把 email.provider 改成 smtp，并补上 ${missingList(smtp.missing)}`)
  } else if (smtp.ok) {
    note(`SMTP：${email.smtp.host}:${email.smtp.port}（${email.smtp.secure ? 'SSL/TLS' : 'STARTTLS 或明文'}），账号 ${email.smtp.user}`)
  } else {
    error(`邮件提供方选的是 smtp，但没配置完整：缺 ${smtp.missing.join('、')}，所有邮件都会被跳过`)
  }

  note(`短信：提供方 ${sms.provider}，验证码 ${Math.round(sms.codeSeconds / 60)} 分钟内有效`)
  const aliyun = aliyunReadiness(sms.aliyun)
  if (sms.provider === 'mock') {
    if (production) warn('短信提供方是 mock：短信验证码登录与找回密码收不到短信，验证码只记在发件箱与日志里')
    if (aliyun.ok) warn('阿里云的签名、模板与密钥已经齐了，但 sms.provider 还是 mock，所以不会发；要发就把它改成 aliyun')
    else note(`要切到真实短信：把 sms.provider 改成 aliyun，并补上 ${missingList(aliyun.missing)}`)
  } else if (aliyun.ok) {
    note(`阿里云号码认证：签名「${sms.aliyun.signName}」，模板 ${sms.aliyun.templateCode}，方案 ${sms.aliyun.schemeName}，区号 +${sms.aliyun.countryCode}`)
  } else {
    error(`短信提供方选的是 aliyun，但没配置完整：缺 ${aliyun.missing.join('、')}，所有短信都会被跳过`)
  }

  note(`即时通讯（IM）：提供方 ${im.provider}`)
  const imReady = imReadiness(im)
  if (im.provider === 'none') {
    note('即时通讯已关闭；需要接入企业微信 / 钉钉 / 飞书群机器人时，将 im.provider 改为 wecom / dingtalk / feishu 并配置对应 Webhook 环境变量')
  } else if (im.provider === 'mock') {
    if (production) warn('即时通讯提供方是 mock：任务与审批推送不会发往企业微信/钉钉/飞书，只记在发件箱与日志里')
    else note('要切到真实即时通讯：把 im.provider 改成 wecom / dingtalk / feishu，并设置对应 Webhook 地址环境变量')
  } else if (imReady.ok) {
    note(`即时通讯 Webhook（${im.provider}）：已配置${imReady.secret ? '（含加签密钥）' : ''}`)
  } else {
    error(`即时通讯提供方选的是 ${im.provider}，但没配置完整：缺 ${imReady.missing.join('、')}，所有 IM 推送都会被跳过`)
  }

  note(`验证码：${code.length} 位，${Math.round(code.ttlSeconds / 60)} 分钟内可以使用`)
  const exposed = [mockCodeExposed('email') && '邮件', mockCodeExposed('sms') && '短信'].filter(Boolean)
  if (exposed.length) {
    lines.push({
      level: production ? 'warn' : 'ok',
      text: `${exposed.join('、')}的提供方是 mock：签发验证码的接口会把验证码带回来（devCode），供开发、演示与端到端使用`,
    })
  }
  if (process.env.ALIYUN_SMS_RETURN_VERIFY_CODE === 'true') {
    warn('ALIYUN_SMS_RETURN_VERIFY_CODE=true：阿里云的接口响应会带回验证码，对外的部署必须关掉')
  }

  return { lines, ok: !lines.some((line) => line.level === 'error') }
}
