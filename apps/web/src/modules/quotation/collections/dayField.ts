import type { Field } from 'payload'

import type { BiLabel } from '@/lib/payload/labels'

import { normalizeDay } from '../services/dates'

// 纯日期字段：后台只选日期、列表里只显示年月日（DayCell）；写入前统一存成 UTC 零点（原因见 services/dates.ts）
export const dayField = (options: { name: string; label: BiLabel; required?: boolean; index?: boolean }): Field => ({
  type: 'date',
  name: options.name,
  label: options.label,
  required: options.required,
  index: options.index,
  admin: { date: { pickerAppearance: 'dayOnly' }, components: { Cell: '/components/admin/DayCell#DayCell' } },
  hooks: {
    beforeValidate: [({ value }) => normalizeDay(value)],
  },
})
