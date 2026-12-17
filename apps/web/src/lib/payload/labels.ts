import type { Field } from 'payload'

import { isLocale, type Locale } from '@/i18n/config'

import { LABEL_TRANSLATIONS } from './labelTranslations'

// 后台用的多语言叫法：中英两种写法在调用处给出（L('中文', 'English')），日、法、德、韩按英文写法从术语表取
// （lib/payload/labelTranslations.ts）。英文写法与应用界面词典（src/i18n/dictionaries.ts）里已有的保持一致，后台与工作台用同一套叫法。
// 语言怎么判定见 payload.config.ts 的 i18n：只认后台自己的语言（cookie payload-lng → 浏览器语言 → 中文）
export type AdminLabel = { zh: string; en: string } & Partial<Record<Locale, string>>
// 旧名字，保留给已有的引用
export type BiLabel = AdminLabel

export const L = (zh: string, en: string): AdminLabel => {
  const extra = LABEL_TRANSLATIONS[en]
  return extra ? { zh, en, ...extra } : { zh, en }
}

// 按后台语言取叫法。没有这种语言的写法时退回英文，再退回中文，再退回它给出的第一种写法；本身是字符串的原样返回；不是支持的语言按中文。
// 也接受 Payload 传进来的、语言键不确定齐全的叫法对象
export const labelText = (label: string | Partial<Record<Locale, string>> | undefined | null, language?: string | null): string => {
  if (!label) return ''
  if (typeof label === 'string') return label
  const wanted: Locale = isLocale(language) ? language : 'zh'
  return label[wanted] ?? label.en ?? label.zh ?? Object.values(label).find((value): value is string => typeof value === 'string') ?? ''
}

// 集合标签：Payload 新建时用单数（Create New …），导航与列表用复数。中文不分单复数
export const N = (zh: string, singular: string, plural = `${singular}s`) => ({
  singular: L(zh, singular),
  plural: L(zh, plural),
})

export const jsonField = (name: string, label: AdminLabel, required = false): Field => ({
  name,
  label,
  type: 'json',
  required,
})

export const statusField = (
  options: { label: AdminLabel; value: string }[],
  defaultValue = options[0]?.value,
): Field => ({
  name: 'status',
  label: L('状态', 'Status'),
  type: 'select',
  // 列表里显示为带色调的徽标（工作台的状态徽标同一套色调）
  admin: { components: { Cell: '/components/admin/StatusCell#StatusCell' } },
  defaultValue,
  index: true,
  options,
  required: true,
})
