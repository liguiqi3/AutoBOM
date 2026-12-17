import { headers as getHeaders } from 'next/headers'
import { redirect } from 'next/navigation'

import type { User } from '@/payload-types'
import { getPayloadClient } from '@/lib/payload'

export const getCurrentUser = async (): Promise<User | null> => {
  const payload = await getPayloadClient()
  const headers = await getHeaders()
  const { user } = await payload.auth({ headers })
  return user
}

// 禁用/锁定账号一律视为不可用；pending_verification 待 P0-03 邮箱验证闭环落地后再收紧
export const isUsableAccount = (user: User | null): user is User =>
  Boolean(user && user.status !== 'disabled' && user.status !== 'locked')

// 页面守卫：未登录或账号不可用时跳转登录页
export const requireAuthenticatedUser = async (): Promise<User> => {
  const user = await getCurrentUser()
  if (!isUsableAccount(user)) redirect('/login')
  return user
}
