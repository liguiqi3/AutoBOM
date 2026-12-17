import 'dotenv/config'

import { messagingCheck } from '../src/lib/messaging/check'
import { sendEmail, sendSmsCode } from '../src/lib/messaging/index'

// 交付前核对邮件、短信与验证码的设置：列出当前生效的提供方、缺的项与矛盾之处。默认不联网。
// 加 --send-email <邮箱> 或 --send-sms <手机号> 才会真的发一条测试消息（提供方是 mock 时只进发件箱与日志）。
// 用法：pnpm messaging:check [--send-email you@example.com] [--send-sms 13800000000]
const args = process.argv.slice(2)
const valueOf = (flag: string) => {
  const index = args.indexOf(flag)
  return index >= 0 ? args[index + 1] : undefined
}
const sendTo = valueOf('--send-email')
const sendSmsTo = valueOf('--send-sms')

const { lines, ok } = messagingCheck()
const marks = { ok: '✔', warn: '!', error: '✘' }
for (const line of lines) console.log(`${marks[line.level]} ${line.text}`)

const describeOutcome = (result: { skipped?: true; reason?: string } | object) =>
  'skipped' in result && result.skipped ? `没有发出（${result.reason}）` : '已交给真实的服务'

if (sendTo) {
  const result = await sendEmail({ to: sendTo, subject: 'AutoBOM 测试邮件', text: '这是一封测试邮件：收到它说明邮件提供方已经配置好了。' })
  console.log(`· 测试邮件${describeOutcome(result)}`)
}
if (sendSmsTo) {
  const result = await sendSmsCode(sendSmsTo, '000000')
  console.log(`· 测试短信${describeOutcome(result)}`)
}

if (!ok) {
  console.error('\n有必须先处理的问题（标 ✘ 的行），处理完再交付。')
  process.exit(1)
}
console.log('\n交付前还要人工确认的事见文档「部署与运维 → 邮件与短信」。')
