import React from 'react'

// 导入任务列表里的「错误摘要」列：errorDetails 是按次序追加的数组，只显示第一条错误的开头，完整内容在详情页。
// 服务端组件，不需要后台语言（只原样显示服务端写下的错误信息）
export const ErrorSummaryCell = ({ cellData }: { cellData?: unknown }) => {
  const entries = Array.isArray(cellData) ? cellData : cellData ? [cellData] : []
  const first = entries.find((item) => item && typeof item === 'object' && 'message' in item && String((item as { message?: unknown }).message || '').trim())
  const message = first ? String((first as { message?: unknown }).message).trim() : ''
  if (!message) return <span className="ab__row-note">—</span>
  return (
    <span className="ab__row-note" title={message}>
      {message.length > 60 ? `${message.slice(0, 60)}…` : message}
    </span>
  )
}
