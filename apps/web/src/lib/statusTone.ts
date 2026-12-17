// 状态 → 色调。显示文案由各自的词典提供（工作台用 status.<value>，后台用选项的中英标签），色彩集合语言无关。
// 工作台的 StatusBadge 与 Payload 后台的状态单元格共用这一份。复核优先级也走这里：urgent 红、high 黄、normal 中性。
// 成本与报价的几个状态（报价单、批量任务、明细的计价结果、价格表）也在这里定色调
const dangerStatuses = new Set(['failed', 'disabled', 'locked', 'rejected', 'approval_rejected', 'reject_all', 'invalid', 'eol', 'urgent', 'cancelled', 'unmatched', 'voided'])
const okStatuses = new Set([
  'completed',
  'active',
  'published',
  'confirmed',
  'parsed',
  'matched',
  'confirm_candidate',
  'valid',
  'committed',
  'issued',
  'accepted',
  'approval_approved',
  'priced',
  'customer_priced',
  'delivered',
  'ready_to_deliver',
])
const warnStatuses = new Set([
  'queued',
  'running',
  'pending',
  'pending_verification',
  'needs_review',
  'draft',
  'uploaded',
  'parsing',
  'matching',
  'converting',
  'pending_review',
  'in_review',
  'pending_approval',
  'frozen',
  'mark_pending',
  'trial',
  'high',
  'no_price',
  'expired',
  'archived',
  'on_hold',
  'approval_needed',
  'approval_pending',
])

export type StatusTone = 'danger' | 'ok' | 'warn' | ''

export const statusTone = (value?: string | null): StatusTone => {
  if (!value) return ''
  if (dangerStatuses.has(value)) return 'danger'
  if (okStatuses.has(value)) return 'ok'
  return warnStatuses.has(value) ? 'warn' : ''
}
