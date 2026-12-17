// 把 Payload 自己发的邮件（找回密码、账号验证、解锁、后台邀请）也接到统一的出口上：
// 提供方是 mock 时进发件箱，是 smtp 时真的发。不再用 @payloadcms/email-nodemailer——它在初始化时就建好连接
// 并（除非关掉）立刻联网验证，与「仓库默认不联网」相冲
import type { EmailAdapter } from 'payload'

import { getMessagingConfig } from './config'
import { sendEmail } from './index'

// 收件人按 nodemailer 的地址头写法给：地址字符串、地址对象（带名称或分组）、任意深度的数组；统一摊平成地址字符串
type AddressInput = string | { address?: string; group?: readonly AddressInput[] } | readonly AddressInput[]

const isList = (to: AddressInput | undefined): to is readonly AddressInput[] => Array.isArray(to)

const addressesOf = (to: AddressInput | undefined): string[] => {
  if (typeof to === 'string') return [to]
  if (isList(to)) return to.flatMap(addressesOf)
  return [...(to?.address ? [to.address] : []), ...(to?.group ? to.group.flatMap(addressesOf) : [])]
}

export const messagingEmailAdapter: EmailAdapter = () => {
  const { email } = getMessagingConfig()
  return {
    name: 'autobom-messaging',
    defaultFromAddress: email.from,
    defaultFromName: email.fromName,
    sendEmail: async (message) => {
      // Payload 传进来的正文与标题可以是二进制或流；应用自己发的邮件都是纯文本与 HTML 字符串，其余的按空处理
      const html = typeof message.html === 'string' ? message.html : undefined
      const text = typeof message.text === 'string' ? message.text : ''
      const subject = typeof message.subject === 'string' ? message.subject : ''
      return sendEmail({
        to: addressesOf(message.to)
          .filter((address) => Boolean(address))
          .join(', '),
        subject,
        text,
        html,
      })
    },
  }
}
