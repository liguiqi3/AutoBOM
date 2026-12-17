// @vitest-environment node
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import config from '@/payload.config'
import { getDbPool } from '@/lib/db/pool'
import { clearOutbox, listOutbox, resetMessagingConfig } from '@/lib/messaging'
import {
  listNotifications,
  notifyRecipients,
  sendTestImNotification,
} from '@/modules/notify'
import { roleId } from '../helpers/roles'

describe('N5-04：通知中心分类筛选与即时通讯渠道推送', () => {
  let payload: Payload
  const marker = `nc-${Date.now().toString(36)}`
  const userIds: string[] = []
  let user1Id = ''
  let user2Id = ''

  beforeAll(async () => {
    payload = await getPayload({ config: await config })
    const rId = await roleId(payload, 'engineer')
    const u1 = await payload.create({
      collection: 'users',
      data: { email: `${marker}-1@autobom.local`, username: `${marker}-1`, password: 'TestPassword123!', role: rId, status: 'active' } as never,
      overrideAccess: true,
    })
    const u2 = await payload.create({
      collection: 'users',
      data: { email: `${marker}-2@autobom.local`, username: `${marker}-2`, password: 'TestPassword123!', role: rId, status: 'active' } as never,
      overrideAccess: true,
    })
    user1Id = String(u1.id)
    user2Id = String(u2.id)
    userIds.push(user1Id, user2Id)
  })

  afterAll(async () => {
    clearOutbox()
    resetMessagingConfig()
    const pool = getDbPool()
    await pool.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($2::text[])', [userIds, userIds])
    await pool.query('DELETE FROM notifications WHERE recipient_id = ANY($1::uuid[])', [userIds])
    await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [userIds])
  })

  it('任务完成 / 待复核 / 失败 / 导出通知写入站内并按事件单次推送至 IM（不按人数刷屏）', async () => {
    clearOutbox()
    resetMessagingConfig()

    // 同一事件通知 2 人并开 IM：站内写入 2 条，IM 仅推 1 条
    const res1 = await notifyRecipients(payload, {
      recipients: [{ id: user1Id }, { id: user2Id }],
      kind: 'bom_ready_for_review',
      data: { bomFileId: 'bom-n54-1', label: 'Board-V1.xlsx', customer: '客户A', openRows: 8 },
      targetId: 'bom-n54-1',
      im: true,
    })
    expect(res1.notified).toBe(2)
    expect(res1.imDispatched).toBe('mock')
    expect(listOutbox({ channel: 'im' })).toHaveLength(1)
    expect(listOutbox({ channel: 'im' })[0].subject).toContain('Board-V1.xlsx')

    // 任务完成 / 导出完成 / 失败（链接指向 /import-jobs/）
    await notifyRecipients(payload, {
      recipients: [{ id: user1Id }],
      kind: 'bom_import_completed',
      data: { bomFileId: 'bom-n54-1', label: 'Board-V1.xlsx', customer: '客户A', totalRows: 20, openRows: 8 },
      targetId: 'bom-n54-1',
    })
    await notifyRecipients(payload, {
      recipients: [{ id: user1Id }],
      kind: 'bom_export_completed',
      data: { bomFileId: 'bom-n54-1', label: 'Board-V1.xlsx', customer: '客户A', file: '结果.xlsx' },
      targetId: 'bom-n54-1',
    })
    await notifyRecipients(payload, {
      recipients: [{ id: user1Id }],
      kind: 'bom_import_failed',
      data: { importJobId: 'job-n54-err', label: 'Bad.xlsx', customer: '客户A', note: '表头缺失' },
      targetId: 'job-n54-err',
      im: true,
    })
    await notifyRecipients(payload, {
      recipients: [{ id: user1Id }],
      kind: 'review_approval_requested',
      data: { bomFileId: 'bom-n54-1', label: 'Board-V1.xlsx', customer: '客户A', name: '张三' },
      targetId: 'bom-n54-1',
    })
    await notifyRecipients(payload, {
      recipients: [{ id: user1Id }],
      kind: 'review_overdue',
      data: { bomFileId: 'bom-n54-1', label: 'Board-V1.xlsx', customer: '客户A', openRows: 3 },
      targetId: 'bom-n54-1',
    })

    // 按四大分类筛选精准命中，且保留总计与未读数
    const jobs = await listNotifications(payload, { id: user1Id }, { category: 'jobs' }, 'zh')
    expect(jobs.total).toBe(3)
    expect(jobs.all).toBe(6)
    expect(jobs.unread).toBe(6)
    const failedItem = jobs.items.find((item) => item.kind === 'bom_import_failed')
    expect(failedItem?.link).toBe('/import-jobs/job-n54-err')
    expect(failedItem?.body).toContain('表头缺失')

    const review = await listNotifications(payload, { id: user1Id }, { category: 'review' }, 'en')
    expect(review.total).toBe(1)
    expect(review.items[0].title).toContain('New BOM awaiting review')

    const approval = await listNotifications(payload, { id: user1Id }, { category: 'approval' }, 'zh')
    expect(approval.total).toBe(1)
    expect(approval.items[0].kind).toBe('review_approval_requested')

    const reminder = await listNotifications(payload, { id: user1Id }, { category: 'reminder' }, 'zh')
    expect(reminder.total).toBe(1)
    expect(reminder.items[0].kind).toBe('review_overdue')
  })

  it('IM 渠道测试消息与关闭/异常时的容错', async () => {
    clearOutbox()
    resetMessagingConfig()
    const testRes = await sendTestImNotification('admin')
    expect(testRes).toMatchObject({ skipped: true, mock: true, provider: 'mock' })
    expect(listOutbox({ channel: 'im' })).toHaveLength(1)

    // 关闭 IM 渠道时站内通知不受影响
    process.env.MESSAGING_IM_PROVIDER = 'none'
    resetMessagingConfig()
    try {
      const skipped = await notifyRecipients(payload, {
        recipients: [{ id: user2Id }],
        kind: 'bom_import_completed',
        data: { bomFileId: 'bom-n54-2', label: 'V2.xlsx', customer: '客户A', totalRows: 5, openRows: 0 },
        im: true,
      })
      expect(skipped.notified).toBe(1)
      expect(skipped.imDispatched).toBe('skipped')
    } finally {
      delete process.env.MESSAGING_IM_PROVIDER
      resetMessagingConfig()
    }
  })
})
