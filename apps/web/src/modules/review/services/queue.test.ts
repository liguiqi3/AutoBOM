import { describe, expect, it } from 'vitest'

import { checkReviewProjectName, parseReviewDueAt, parseReviewPriority, parseReviewSeed, REVIEW_PROJECT_MAX_LENGTH } from './queue'
import { parseReviewQueueFilters } from './queueQuery'

// 复核队列的输入解析：上传时带的复核信息与队列页的筛选参数。校验失败时抛的是带状态码的 APIError，
// 这里取出状态码与原因来断言
const rejection = (run: () => unknown): { status: number | null; message: string } => {
  try {
    run()
    return { status: null, message: '' }
  } catch (error) {
    const apiError = error as { status?: number; message?: string }
    return { status: apiError.status ?? null, message: apiError.message || '' }
  }
}

describe('上传时的复核信息', () => {
  it('空值表示不指定', () => {
    expect(parseReviewSeed({})).toEqual({})
    expect(parseReviewSeed(null)).toEqual({})
    expect(parseReviewSeed({ priority: '', dueAt: '  ', projectName: '' })).toEqual({})
  })

  it('截止时间规范化成 UTC，前后空白去掉', () => {
    expect(parseReviewSeed({ priority: ' high ', dueAt: '2026-11-30T17:30:00+08:00', projectName: ' 机型 A ' })).toEqual({
      priority: 'high',
      dueAt: '2026-11-30T09:30:00.000Z',
      projectName: '机型 A',
    })
  })

  it('不带时区的截止时间、不认识的优先级、过长的项目名都拒绝（422）', () => {
    // 不带时区的写法会按服务器的时区解释，和用户想要的差出一个时差
    expect(rejection(() => parseReviewDueAt('2026-11-30T17:30')).status).toBe(422)
    expect(rejection(() => parseReviewDueAt('明天下午')).status).toBe(422)
    expect(parseReviewDueAt(' 2026-11-30T09:00:00Z ')).toBe('2026-11-30T09:00:00.000Z')

    expect(rejection(() => parseReviewPriority('critical')).status).toBe(422)
    expect(parseReviewPriority('urgent')).toBe('urgent')

    const tooLong = rejection(() => checkReviewProjectName('x'.repeat(REVIEW_PROJECT_MAX_LENGTH + 1)))
    expect(tooLong.status).toBe(422)
    expect(tooLong.message).toContain(String(REVIEW_PROJECT_MAX_LENGTH))
    expect(checkReviewProjectName('x'.repeat(REVIEW_PROJECT_MAX_LENGTH))).toHaveLength(REVIEW_PROJECT_MAX_LENGTH)
  })
})

describe('复核队列的筛选参数', () => {
  it('缺省与非法值回退到默认值', () => {
    expect(parseReviewQueueFilters({})).toEqual({ status: 'open', customer: '', priority: '', assignee: 'all', due: 'all', projectId: '', project: '', q: '', sort: 'due' })
    expect(parseReviewQueueFilters({ status: 'bogus', priority: 'critical', due: 'someday', sort: 'random', assignee: '' })).toEqual({
      status: 'open',
      customer: '',
      priority: '',
      assignee: 'all',
      due: 'all',
      projectId: '',
      project: '',
      q: '',
      sort: 'due',
    })
  })

  it('合法的值原样保留；地址栏里不是 UUID 的客户 ID / 项目 ID 当作没有这个筛选', () => {
    const customerId = '49e94928-cb41-4622-8156-d11346f0ec53'
    const assigneeId = '59483ef4-e119-40dd-aa7a-ef2bf68d7201'
    const projectId = '69483ef4-e119-40dd-aa7a-ef2bf68d7202'
    expect(
      parseReviewQueueFilters({ status: 'completed', customer: customerId, priority: 'urgent', assignee: assigneeId, due: 'overdue', projectId, project: ' X1 ', q: 'Aurora', sort: 'open' }),
    ).toEqual({
      status: 'completed',
      customer: customerId,
      priority: 'urgent',
      assignee: assigneeId,
      due: 'overdue',
      projectId,
      project: 'X1',
      q: 'Aurora',
      sort: 'open',
    })
    expect(parseReviewQueueFilters({ customer: 'not-a-uuid' }).customer).toBe('')
    expect(parseReviewQueueFilters({ customer: customerId.toUpperCase() }).customer).toBe(customerId)
    expect(parseReviewQueueFilters({ projectId: 'not-a-uuid' }).projectId).toBe('')
    expect(parseReviewQueueFilters({ projectId: projectId.toUpperCase() }).projectId).toBe(projectId)
  })
})
