import type { Payload } from 'payload'

import { LOGIN_ROUTE_CONTEXT } from '@/modules/identity'

// 用例里要造一个会话时走这里：带上应用自己的登录接口调 payload.login 时用的那个标记。
// 用户集合的登录钩子只认带标记的调用（不带标记就回 404），Payload 自带的 REST 登录入口因此不可用——
// 2026-12-06 之前开了两步验证的账号只凭邮箱 + 密码调它就能拿到会话
export const appLogin = (payload: Payload, input: { email: string; password: string }) =>
  payload.login({ collection: 'users', data: input, context: LOGIN_ROUTE_CONTEXT })
