import { describe, expect, it } from 'vitest'

import {
  categoryOfNotificationKind,
  describeNotification,
  isNotificationKind,
  NOTIFICATION_KINDS,
  notificationLink,
  toNotificationItem,
  type NotificationKind,
} from './describe'

// 站内通知的文案渲染：通知记录只存类型与参数，标题与正文在读取时按语言从词典取。
// 词典里每种类型、每种语言都要有文案（六种语言各渲染一遍，查不到键时会把键名原样显示出来）

const data = {
  bomFileId: 'bom-1',
  label: '客户BOM.xlsx',
  customer: 'Aurora',
  dueAt: '2026-12-01T01:00:00.000Z',
  openRows: 12,
  totalRows: 3,
  succeeded: 2,
  failed: 1,
  note: 'Odoo-1',
  name: 'zhang.san',
}

describe('通知的文案渲染', () => {
  it.each([...NOTIFICATION_KINDS])('%s：六种语言都有标题与正文，参数都被填进去', (kind) => {
    for (const locale of ['zh', 'en', 'ja', 'fr', 'de', 'ko'] as const) {
      const view = describeNotification(kind as NotificationKind, { ...data, unclaimed: false, repeat: false }, locale)
      expect(view.kind).toBe(kind)
      expect(view.title, `${kind} ${locale} 标题`).not.toContain('notif.')
      expect(view.body, `${kind} ${locale} 正文`).not.toContain('notif.')
      // 占位符全部被替换掉
      expect(view.body).not.toMatch(/\{\w+\}/)
    }
  })

  it('中文文案与参数', () => {
    expect(describeNotification('review_assigned', data, 'zh')).toEqual({
      kind: 'review_assigned',
      tone: 'info',
      title: '复核任务分派给你',
      body: '客户BOM.xlsx（Aurora）已由 zhang.san 分派给你复核。',
    })
    expect(describeNotification('review_overdue', data, 'zh').body).toMatch(/^客户BOM\.xlsx（Aurora）已于 .+ 到期，还有 12 行待处理。$/)
    // 没有负责人、每日提醒：超期的另外两句话
    expect(describeNotification('review_overdue', { ...data, unclaimed: true }, 'zh').body).toContain('还没有人领取')
    expect(describeNotification('review_overdue', { ...data, repeat: true }, 'zh').body).toContain('仍然超期')
    expect(describeNotification('review_due_soon', data, 'zh').body).toContain('将在')
  })

  it('英文按英文渲染', () => {
    // 数据本身用 ASCII：这样正文里只要出现汉字，就是模板没被翻译
    const view = describeNotification('review_released', { ...data, label: 'customer-bom.xlsx' }, 'en')
    expect(view.title).toBe('Review released')
    expect(view.body).toBe('customer-bom.xlsx (Aurora), which you had claimed, was released back to the queue by zhang.san.')
    expect(view.body).not.toMatch(/[\u3400-\u9fff]/)
  })

  // 正文里待处理的行数（占位符叫 {n}）：数量是 1 时英文、法文、德文取单数那一条；中文、日文、韩文的名词不随数量变（清单第 148 节）
  it('待处理的行数是 1 时用单数', () => {
    const one = { ...data, label: 'customer-bom.xlsx', openRows: 1 }
    expect(describeNotification('review_overdue', one, 'en').body).toMatch(/^customer-bom\.xlsx \(Aurora\) was due .+; 1 row is still open\.$/)
    expect(describeNotification('review_overdue', one, 'fr').body).toMatch(/ ; 1 ligne reste à traiter\.$/)
    expect(describeNotification('review_overdue', one, 'de').body).toMatch(/; 1 Zeile ist noch offen\.$/)
    expect(describeNotification('review_overdue', { ...one, unclaimed: true }, 'en').body).toMatch(/; 1 row is still open\.$/)
    expect(describeNotification('review_due_soon', { ...one, openRows: 2 }, 'en').body).toMatch(/; 2 rows are still open\.$/)
    expect(describeNotification('bom_ready_for_review', one, 'en').body).toBe('Customer “Aurora” has 1 open row waiting for review in the queue.')
    expect(describeNotification('bom_ready_for_review', { ...one, openRows: 2 }, 'en').body).toBe('Customer “Aurora” has 2 open rows waiting for review in the queue.')
    expect(describeNotification('review_due_soon', one, 'zh').body).toMatch(/还有 1 行待处理。$/)
    expect(describeNotification('review_due_soon', one, 'ja').body).toMatch(/まだ 1 行あります。$/)
    // 不带数量占位的正文（改成了叫法在前、数量在后）照常
    expect(describeNotification('bom_import_completed', { ...one, totalRows: 5 }, 'en').body).toBe('Customer “Aurora” · rows in total: 5, awaiting review: 1.')
  })

  it('缺参数时用破折号占位，不抛错；参数不是对象也照样渲染', () => {
    expect(() => describeNotification('review_overdue', null, 'zh')).not.toThrow()
    expect(() => describeNotification('review_overdue', 'oops', 'zh')).not.toThrow()
    const view = describeNotification('review_overdue', {}, 'zh')
    expect(view.body).toContain('—')
    expect(view.body).not.toMatch(/\{\w+\}/)
  })

  it('类型判断与链接', () => {
    expect(isNotificationKind('review_assigned')).toBe(true)
    expect(isNotificationKind('review_approved')).toBe(false)
    expect(isNotificationKind(null)).toBe(false)
    expect(notificationLink(data)).toBe('/bom/bom-1')
    // ID 里的特殊字符要转义，不能拼出一个别的地址
    expect(notificationLink({ bomFileId: 'a/b?c' })).toBe('/bom/a%2Fb%3Fc')
    expect(notificationLink({ importJobId: 'job-99' })).toBe('/import-jobs/job-99')
    expect(notificationLink({})).toBe('')
    expect(categoryOfNotificationKind('bom_import_completed')).toBe('jobs')
    expect(categoryOfNotificationKind('external_sync_completed')).toBe('jobs')
    expect(categoryOfNotificationKind('external_sync_failed')).toBe('jobs')
    expect(categoryOfNotificationKind('bom_ready_for_review')).toBe('review')
    expect(categoryOfNotificationKind('review_approval_requested')).toBe('approval')
    expect(categoryOfNotificationKind('review_overdue')).toBe('reminder')
  })

  // 物料变更申请（2026-12-07）：记录里只存类型代码与物料编码，类型的叫法在读取时按语言取；
  // 合并申请的对象是主物料与重复物料两条；链接直达治理页上那一条申请。归在「审批」分类
  it('物料变更申请：类型的叫法按语言取、合并申请列出两条编码、链接定位到那一条申请', () => {
    const change = { requestId: 'req-1', requestType: 'merge', code: 'RC-1', duplicateCode: 'RC-2', name: 'zhang.san', note: '重复录入' }
    expect(describeNotification('material_change_requested', change, 'zh'), 'MERGE_REQUESTED_ZH').toEqual({
      kind: 'material_change_requested',
      tone: 'warn',
      title: '物料变更申请待审批',
      body: 'zhang.san 提交了一条合并重复物料申请（RC-1、RC-2），等你审批。',
    })
    expect(describeNotification('material_change_approved', { ...change, requestType: 'update', duplicateCode: '' }, 'en'), 'UPDATE_APPROVED_EN').toEqual({
      kind: 'material_change_approved',
      tone: 'info',
      title: 'Material change request approved',
      body: 'zhang.san approved your Update material request (RC-1).',
    })
    expect(describeNotification('material_change_rejected', change, 'en').body, 'MERGE_REJECTED_EN').toBe(
      'zhang.san rejected your Merge duplicate request (RC-1, RC-2): 重复录入',
    )
    // 类型代码不在词典里时显示代码本身，不把词典的键名露出来；缺了物料编码用破折号占位
    expect(describeNotification('material_change_requested', { ...change, requestType: 'archive', code: '', duplicateCode: '' }, 'zh').body, 'UNKNOWN_TYPE').toBe(
      'zhang.san 提交了一条archive申请（—），等你审批。',
    )
    expect(notificationLink(change), 'CHANGE_LINK').toBe('/materials/governance?tab=requests&focus=req-1')
    expect(notificationLink({ requestId: 'a/b' }), 'CHANGE_LINK_ESCAPED').toBe('/materials/governance?tab=requests&focus=a%2Fb')
    expect(categoryOfNotificationKind('material_change_requested'), 'CATEGORY_REQUESTED').toBe('approval')
    expect(categoryOfNotificationKind('material_change_rejected'), 'CATEGORY_REJECTED').toBe('approval')
  })

  it('转成界面条目：带渲染好的文字与链接；类型下线了的条目显示类型名', () => {
    const item = toNotificationItem({ id: 'n1', kind: 'review_due_soon', data, readAt: null, createdAt: '2026-12-01T00:00:00.000Z' }, 'zh')
    expect(item).toMatchObject({ id: 'n1', kind: 'review_due_soon', tone: 'warn', link: '/bom/bom-1', readAt: null, title: '复核即将到期' })
    const retired = toNotificationItem({ id: 'n2', kind: 'review_approved', data: {}, link: '/review', createdAt: '2026-12-01T00:00:00.000Z' }, 'zh')
    expect(retired).toMatchObject({ kind: 'review_approved', title: 'review_approved', body: '', tone: '', link: '/review' })
  })
})
