import { DEFAULT_LOCALE, isLocale, type Locale } from '@/i18n/config'

// 接收人的通知语言（清单第 159、160 节）：发给谁的通知就按谁账号上记的语言写。
// 这里是纯函数，查库在 notifications.ts 里（notifyRecipients）

// 一个接收人一种语言：账号上记了通知语言的按记的，没记的（或账号已经不在了）按系统默认语言（中文）
export const localeForRecipient = (preferred: ReadonlyMap<string, string>, recipientId: string): Locale => {
  const value = preferred.get(recipientId)
  return isLocale(value) ? value : DEFAULT_LOCALE
}

// 去掉重复的语言，先后按第一次出现的来
export const distinctLocales = (locales: Iterable<Locale>): Locale[] => [...new Set(locales)]

// 群机器人推送用哪些语言：一条推送发到一个群，没法按人分开，所以这次事件通知到的人各按各的语言，
// 每种语言推一条（同一个群里说不同语言的人都能读到自己那一条）；一个人也没通知到时按系统默认语言
export const imLocalesFor = (byRecipient: ReadonlyMap<string, Locale>): Locale[] => {
  const locales = distinctLocales(byRecipient.values())
  return locales.length > 0 ? locales : [DEFAULT_LOCALE]
}
