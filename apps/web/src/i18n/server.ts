import { cookies as getCookies } from 'next/headers'

import { DEFAULT_LOCALE, isLocale, LOCALE_COOKIE, PAYLOAD_ADMIN_LOCALE_COOKIE, type Locale } from './config'
import { translate } from './dictionaries'

// 服务端取词：读 cookie 中的界面语言（缺省中文，非法值回退）。
// 前台与后台共用同一个选择：工作台的语言切换器两个 cookie 都写；在后台里切换（账号 → 设置 → 语言）时 Payload 只写
// payload-lng，所以它有效时以它为准。这个 cookie 只在显式切换时才写入（不带浏览器的语言），不会把工作台的语言带偏
export const getLocale = async (): Promise<Locale> => {
  const store = await getCookies()
  const admin = store.get(PAYLOAD_ADMIN_LOCALE_COOKIE)?.value
  if (isLocale(admin)) return admin
  const value = store.get(LOCALE_COOKIE)?.value
  return isLocale(value) ? value : DEFAULT_LOCALE
}

// 同时服务 Payload 后台与工作台的接口用。后台界面的语言已经包含在 getLocale 的判定里，保留这个名字给已有的调用处
export const getAdminAwareLocale = async (): Promise<Locale> => getLocale()

// 路由处理函数里取语言。请求自带的 cookie 头就是 getLocale 读的那两份 cookie，判定相同，所以先从请求上读：
// 用例直接调处理函数时没有请求作用域，next/headers 的 cookies() 会抛错（注册与发码的集成用例就这样回过 500）。
// 请求上没有 cookie 头时退回 getLocale（页面与服务端组件仍是那条路），取不到时按中文
export const localeOfRequest = async (request: Request): Promise<Locale> => {
  const header = request.headers.get('cookie')
  if (header !== null) {
    const values = new Map<string, string>()
    for (const part of header.split(';')) {
      const index = part.indexOf('=')
      if (index > 0) values.set(part.slice(0, index).trim(), part.slice(index + 1).trim())
    }
    for (const name of [PAYLOAD_ADMIN_LOCALE_COOKIE, LOCALE_COOKIE]) {
      const value = values.get(name)
      if (isLocale(value)) return value
    }
    return DEFAULT_LOCALE
  }
  return getLocale().catch(() => DEFAULT_LOCALE)
}

export type T = (key: string) => string

export const getT = async (): Promise<{ locale: Locale; t: T }> => {
  const locale = await getLocale()
  return { locale, t: (key: string) => translate(locale, key) }
}
