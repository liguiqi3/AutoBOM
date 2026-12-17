// 真实提供方之一：SMTP（nodemailer）。只有 config/messaging.json 把 email.provider 选成 smtp、
// 并且主机、账号、口令都齐了，才会走到这里；口令只从环境变量读（变量名在配置的 passwordEnv 里）
import { createTransport } from 'nodemailer'

import { type MessagingConfig, secretOf } from './config'

export type SmtpCredentials = { host: string; port: number; secure: boolean; user: string; password: string }

export type SmtpReadiness = { ok: true; value: SmtpCredentials } | { ok: false; missing: string[] }

// 四项是否齐了；不齐时列出缺的是哪几项（口令只看环境变量里有没有，不读出来做展示）
export const smtpReadiness = (smtp: MessagingConfig['email']['smtp']): SmtpReadiness => {
  const password = secretOf(smtp.passwordEnv)
  const missing = [
    ...(smtp.host ? [] : ['email.smtp.host']),
    ...(smtp.user ? [] : ['email.smtp.user']),
    ...(password ? [] : [`环境变量 ${smtp.passwordEnv}`]),
  ]
  if (missing.length || !password) return { ok: false, missing }
  return { ok: true, value: { host: smtp.host, port: smtp.port, secure: smtp.secure, user: smtp.user, password } }
}

type Transport = ReturnType<typeof createTransport>

let transporter: Transport | undefined

// 发件人：配置里已经写成「名称 <地址>」的原样用，否则用 fromName 与 from 拼一个
export const formatFrom = (email: MessagingConfig['email']) =>
  email.from.includes('<') ? email.from : `"${email.fromName.replace(/"/g, '')}" <${email.from}>`

export const sendSmtpEmail = async (
  email: MessagingConfig['email'],
  credentials: SmtpCredentials,
  message: { to: string; subject: string; text: string; html?: string },
) => {
  // 一个进程只建一次连接池；启动时不做 verify（那会立刻联网），连接问题在第一封邮件发不出去时才暴露
  transporter ??= createTransport({
    host: credentials.host,
    port: credentials.port,
    secure: credentials.secure,
    auth: { user: credentials.user, pass: credentials.password },
  })
  return transporter.sendMail({ from: formatFrom(email), ...message })
}

// 只在测试里用
export const resetSmtpTransport = () => {
  transporter = undefined
}
