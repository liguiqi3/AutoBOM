import React from 'react'

// Payload 后台里纯日期字段（生效日期、汇率日期、报价日、有效期）的单元格：只显示年月日。
// 这些字段统一存成当天的 UTC 零点（modules/quotation/services/dates.ts），Payload 自带的日期单元格会按浏览器时区
// 显示成「2026-04-01 08:00」——对一个只有日期的字段，后面的时间只是噪音
type DayCellProps = { cellData?: unknown }

export const dayText = (value: unknown): string => {
  if (value === undefined || value === null || value === '') return ''
  const iso = typeof value === 'number' ? new Date(value).toISOString() : String(value)
  // 存的是 ISO 串：直接取日期部分，不经过浏览器时区
  return /^\d{4}-\d{2}-\d{2}/.test(iso) ? iso.slice(0, 10) : iso
}

export const DayCell = ({ cellData }: DayCellProps) => {
  const value = Array.isArray(cellData) ? cellData[0] : cellData
  return <span className="mono-num">{dayText(value) || '—'}</span>
}
