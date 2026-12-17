// @vitest-environment node
import { getPayload, type Payload } from 'payload'

import { roleId } from '../helpers/roles'
import type { User } from '@/payload-types'
import config from '@/payload.config'
import { getDbPool } from '@/lib/db/pool'
import { assessRollback, rollbackBlockMessage } from '@/modules/conversion'
import { addRowComment, listMentionCandidates, listRowComments, normalizeCommentBody, normalizeMentionIds, parseCommentKind, resolveRowComment } from '@/modules/review'
import { loadReviewWorkbench } from '@/modules/review/services/workbenchQuery'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

// 邮件的发送函数换成替身（与 notifications 用例同一个做法）：仓库默认的 mock 提供方不发信，这里要核对「配置了 SMTP 时被提及的人有邮件」
const sentEmails = vi.hoisted(() => [] as Array<{ to: string; subject: string; text: string; html: string }>)
vi.mock('@/lib/notifications/email', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/notifications/email')>()
  return {
    ...actual,
    isEmailConfigured: () => process.env.TEST_EMAIL_CONFIGURED === '1',
    sendTransactionalEmail: vi.fn(async (message: { to: string; subject: string; text: string; html: string }) => {
      sentEmails.push(message)
      return { accepted: [message.to] }
    }),
  }
})

type Account = User & { collection: 'users' }

// 行级评论（平台蓝图 9.4 / 9.5、阶段 3-4，真实数据库）：内部备注与对客户的提问、按权限点与数据范围可见、
// 只追加、标已解决、回复与提及的核对、通知与邮件。断言只针对本用例自己造的数据，收尾按 ID 清理
describe('行评论：内部备注、提问、提及与标已解决', () => {
  let payload: Payload
  const marker = `int-cmt-${Date.now().toString(36)}`
  const ids = { customer: '', otherCustomer: '', roleQuestionOnly: '', roleForeign: '', stored: '', bom: '', run: '' }
  const userIds: string[] = []
  const accounts = {} as Record<'lead' | 'engineer' | 'questionOnly' | 'foreign' | 'auditor', Account>
  const rows: Record<string, string> = {}
  const commentIds: string[] = []
  const everything: string[] = []
  let jobId = ''

  const add = (account: Account, rowId: string, comment: Record<string, unknown>) =>
    addRowComment(payload, { rowId, user: account, comment: comment as never })
  const listed = async (account: Account) => (await listRowComments(payload, { bomFileId: ids.bom, user: account })).map((item) => item.id)
  const notificationsOf = async (recipient: string, kind: string) =>
    (await payload.find({ collection: 'notifications', where: { and: [{ recipient: { equals: recipient } }, { kind: { equals: kind } }] }, limit: 50, depth: 0, overrideAccess: true })).docs
  const statusOf = async (work: () => Promise<unknown>) => {
    try {
      await work()
      return 'ok'
    } catch (error) {
      return (error as { status?: number }).status ?? String(error)
    }
  }

  beforeAll(async () => {
    payload = await getPayload({ config })
    ids.customer = String((await payload.create({ collection: 'customers', data: { name: `${marker}-A`, code: `${marker}-A`, status: 'active' }, overrideAccess: true })).id)
    ids.otherCustomer = String((await payload.create({ collection: 'customers', data: { name: `${marker}-B`, code: `${marker}-B`, status: 'active' }, overrideAccess: true })).id)
    // 只能提问的复核员：有「人工确认」、没有「复核：内部备注」，范围是客户 A；另一个只看得到客户 B
    const role = async (suffix: string) =>
      String(
        (
          await payload.create({
            collection: 'roles',
            data: { name: `行评论 ${suffix} ${marker}`, code: `cmt-${suffix}-${marker}`, permissions: ['bom.read', 'bom.review'], dataScope: 'customers', isSystem: false, status: 'active' },
            overrideAccess: true,
          })
        ).id,
      )
    ids.roleQuestionOnly = await role('q')
    ids.roleForeign = await role('f')
    const account = async (email: string, role: string) => {
      const user = await payload.create({
        collection: 'users',
        data: { email, username: email.split('@')[0], password: 'TestPassword123!', role, status: 'active', _verified: true },
        overrideAccess: true,
      })
      userIds.push(String(user.id))
      return { ...(await payload.findByID({ collection: 'users', id: user.id, depth: 0, overrideAccess: true })), collection: 'users' as const } as Account
    }
    accounts.lead = await account(`${marker}-lead@autobom.test`, await roleId(payload, 'engineer'))
    accounts.engineer = await account(`${marker}-eng@autobom.test`, await roleId(payload, 'engineer'))
    accounts.auditor = await account(`${marker}-aud@autobom.test`, await roleId(payload, 'auditor'))
    accounts.questionOnly = await account(`${marker}-q@autobom.test`, ids.roleQuestionOnly)
    accounts.foreign = await account(`${marker}-f@autobom.test`, ids.roleForeign)
    await payload.update({ collection: 'users', id: accounts.questionOnly.id, data: { accessibleCustomers: [ids.customer] } as never, overrideAccess: true })
    await payload.update({ collection: 'users', id: accounts.foreign.id, data: { accessibleCustomers: [ids.otherCustomer] } as never, overrideAccess: true })
    // 账号上的数据范围是读出来时由钩子补上的：改过客户清单要重新读一遍，手里那份才带着新的范围
    const reload = async (key: keyof typeof accounts) => {
      accounts[key] = { ...(await payload.findByID({ collection: 'users', id: accounts[key].id, depth: 0, overrideAccess: true })), collection: 'users' as const } as Account
    }
    await reload('questionOnly')
    await reload('foreign')
    everything.push(ids.customer, ids.otherCustomer, ids.roleQuestionOnly, ids.roleForeign, ...userIds)

    ids.stored = String(
      (
        await payload.create({
          collection: 'stored-files',
          data: { filename: `${marker}.xlsx`, originalFilename: `${marker}.xlsx`, size: 128, sha256: marker, storageKey: `int/${marker}.xlsx`, bucket: 'autobom', sourceType: 'bom' },
          overrideAccess: true,
        })
      ).id,
    )
    ids.bom = String(
      (
        await payload.create({
          collection: 'bom-files',
          data: { file: ids.stored, customer: ids.customer, versionLabel: `int-bom-${marker}`, hash: marker, parseStatus: 'completed' },
          overrideAccess: true,
        })
      ).id,
    )
    everything.push(ids.stored, ids.bom)
    for (const [index, label] of ['r1', 'r2'].entries()) {
      const row = await payload.create({
        collection: 'bom-rows',
        data: { bomFile: ids.bom, customer: ids.customer, rowNo: index + 1, refdes: `R${index + 1}0${marker.slice(-2)}`, rawData: { label, marker }, description: `INT 占位行 ${marker}`, currentStatus: 'matched' },
        overrideAccess: true,
      })
      rows[label] = String(row.id)
      everything.push(String(row.id))
    }
    // 负责人是 lead：别人在这份 BOM 上写评论时 lead 收站内通知
    await getDbPool().query('UPDATE bom_files SET review_assignee_id = $2 WHERE id = $1', [ids.bom, accounts.lead.id])
  })

  afterAll(async () => {
    // 只清理本用例创建的数据，按记下来的 ID 删：审计 → 通知 → 评论（先子后父，按整份 BOM）→ 行 → BOM → 文件 → 账号 → 角色 → 客户
    const pool = getDbPool()
    await pool.query('DELETE FROM audit_logs WHERE target_id = ANY($1::text[]) OR actor_id = ANY($2::uuid[])', [[...everything, ...commentIds, jobId], userIds])
    await pool.query('DELETE FROM notifications WHERE recipient_id = ANY($1::uuid[])', [userIds])
    if (jobId) await pool.query('DELETE FROM import_jobs WHERE id = $1::uuid', [jobId])
    await pool.query('DELETE FROM bom_row_comments WHERE bom_file_id = $1::uuid', [ids.bom])
    await pool.query('DELETE FROM bom_rows WHERE id = ANY($1::uuid[])', [Object.values(rows)])
    await pool.query('DELETE FROM bom_files WHERE id = $1::uuid', [ids.bom])
    await pool.query('DELETE FROM stored_files WHERE id = $1::uuid', [ids.stored])
    for (const id of userIds) await pool.query('DELETE FROM users WHERE id = $1::uuid', [id])
    await pool.query('DELETE FROM roles WHERE id = ANY($1::uuid[])', [[ids.roleQuestionOnly, ids.roleForeign].filter(Boolean)])
    await pool.query('DELETE FROM customers WHERE id = ANY($1::uuid[])', [[ids.customer, ids.otherCustomer].filter(Boolean)])
  })

  it('参数校验：空内容、超长、未知类型、太多的提及都被拒绝', () => {
    expect(() => normalizeCommentBody('   ')).toThrowError('评论内容不能为空。')
    expect(() => normalizeCommentBody('x'.repeat(2001))).toThrowError('不能超过')
    expect(normalizeCommentBody('  第一行\n第二行  ')).toBe('第一行\n第二行')
    expect(parseCommentKind(undefined)).toBe('internal')
    expect(parseCommentKind('question')).toBe('question')
    expect(() => parseCommentKind('shout')).toThrowError('评论类型只能是')
    expect(normalizeMentionIds(['a', ' a ', '', 'b'])).toEqual(['a', 'b'])
    expect(() => normalizeMentionIds(Array.from({ length: 21 }, (_, index) => `u${index}`))).toThrowError('一次最多提及')
  })

  it('没有「人工确认」权限点的账号不能评论；未登录是 401', async () => {
    expect(await statusOf(() => add(accounts.auditor, rows.r1, { body: 'x', kind: 'question' }))).toBe(403)
    expect(await statusOf(() => addRowComment(payload, { rowId: rows.r1, user: null, comment: { body: 'x' } }))).toBe(401)
  })

  it('内部备注：有权限点的人写得成；没有的人既写不了、也看不到', async () => {
    const note = await add(accounts.engineer, rows.r1, { body: '这一行的封装与库里差一位，先按库里的来。' })
    commentIds.push(note.id)
    expect(note).toMatchObject({ kind: 'internal', authorName: accounts.engineer.username, replyToId: '' })
    expect(await listed(accounts.engineer)).toContain(note.id)
    expect(await listed(accounts.lead)).toContain(note.id)
    expect(await listed(accounts.questionOnly)).not.toContain(note.id)
    expect(await statusOf(() => add(accounts.questionOnly, rows.r1, { body: '我也想写内部备注', kind: 'internal' }))).toBe(403)
  })

  it('对客户的提问：同范围内的人写得了、看得到，负责人收站内通知，被提及的人另收一条带邮件的', async () => {
    const question = await add(accounts.engineer, rows.r1, { body: '位号 R1 的用量是 5 还是 50？请客户确认。', kind: 'question', mentionedUserIds: [accounts.questionOnly.id] })
    commentIds.push(question.id)
    expect(question).toMatchObject({ kind: 'question', mentions: [{ id: accounts.questionOnly.id }] })
    expect(await listed(accounts.questionOnly)).toEqual([question.id])

    // 负责人（lead）对别人在这份 BOM 上写的每一条评论各收一条「行有新评论」（前面那条内部备注也算）；
    // 被提及的 questionOnly 收到「提到了你」
    const forLead = await notificationsOf(accounts.lead.id, 'review_comment')
    expect(forLead).toHaveLength(2)
    expect(forLead.some((item) => (item.data as Record<string, unknown>).kind === 'question' && (item.data as Record<string, unknown>).rowId === rows.r1)).toBe(true)
    expect(forLead[0].data).toMatchObject({ bomFileId: ids.bom, name: accounts.engineer.username })
    const forMentioned = await notificationsOf(accounts.questionOnly.id, 'review_mention')
    expect(forMentioned).toHaveLength(1)
    // 被提及的人有邮件：mock 提供方不发信，邮件这一路由 notifications 用例替身过的发送函数核对；这里只核对站内通知与参数
    expect(forMentioned[0].data).toMatchObject({ bomFileId: ids.bom, rowId: rows.r1, ref: expect.stringContaining('R1'), name: accounts.engineer.username })
    expect(forMentioned[0].emailedAt).toBeNull()
    // 作者自己没有收到通知
    expect(await notificationsOf(accounts.engineer.id, 'review_comment')).toHaveLength(0)
    expect(await notificationsOf(accounts.engineer.id, 'review_mention')).toHaveLength(0)
  })

  it('配置了 SMTP 时，被提及的人另收一封邮件（链接直达复核台里的那一行）；负责人只收站内通知', async () => {
    vi.stubEnv('TEST_EMAIL_CONFIGURED', '1')
    try {
      const question = await add(accounts.engineer, rows.r1, { body: '请核对这一行的用量。', kind: 'question', mentionedUserIds: [accounts.questionOnly.id] })
      commentIds.push(question.id)
      const mail = sentEmails.find((message) => message.to === accounts.questionOnly.email)
      expect(mail?.subject).toContain('提到了你')
      expect(mail?.html).toContain(`/review/${ids.bom}?row=${rows.r1}`)
      const forMentioned = (await notificationsOf(accounts.questionOnly.id, 'review_mention')).find(
        (item) => (item.data as Record<string, unknown>).rowId === rows.r1 && (item.data as Record<string, unknown>).name === accounts.engineer.username,
      )
      expect(forMentioned?.emailedAt).not.toBeNull()
      expect((forMentioned?.data as Record<string, unknown>).ref).toContain('R1')
      // 负责人只收站内通知，不发邮件
      expect(sentEmails.some((message) => message.to === accounts.lead.email)).toBe(false)
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('数据范围：范围之外的账号既写不了也列不出；被提及的人也必须在范围内', async () => {
    expect(await statusOf(() => add(accounts.foreign, rows.r1, { body: '别的客户的行', kind: 'question' }))).toBe(403)
    expect(await statusOf(() => listRowComments(payload, { bomFileId: ids.bom, user: accounts.foreign }))).toBe(403)
    expect(await statusOf(() => add(accounts.engineer, rows.r1, { body: '提及范围外的人', kind: 'question', mentionedUserIds: [accounts.foreign.id] }))).toBe(422)
    // 内部备注不能提及看不到内部备注的人
    expect(await statusOf(() => add(accounts.engineer, rows.r1, { body: '内部的话', kind: 'internal', mentionedUserIds: [accounts.questionOnly.id] }))).toBe(422)
    expect(await statusOf(() => add(accounts.engineer, rows.r1, { body: '提及不存在的人', kind: 'question', mentionedUserIds: ['00000000-0000-4000-8000-000000000000'] }))).toBe(422)
  })

  it('只能提问的账号写得了提问；回复自己看不到的内部备注等于不存在', async () => {
    const question = await add(accounts.questionOnly, rows.r1, { body: '客户那边确认是 50。', kind: 'question' })
    commentIds.push(question.id)
    expect(question.kind).toBe('question')
    const [internalNote] = (await listRowComments(payload, { bomFileId: ids.bom, user: accounts.engineer })).filter((item) => item.kind === 'internal')
    expect(internalNote).toBeTruthy()
    expect(await statusOf(() => add(accounts.questionOnly, rows.r1, { body: '看不见的回复', kind: 'question', replyToId: internalNote.id }))).toBe(404)
    // 有权限点的人可以回复内部备注
    const reply = await add(accounts.lead, rows.r1, { body: '按库里的来，已同步给客户。', kind: 'internal', replyToId: internalNote.id })
    commentIds.push(reply.id)
    expect(reply).toMatchObject({ replyToId: internalNote.id, replyToName: internalNote.authorName })
    // 回复别行的评论不行
    expect(await statusOf(() => add(accounts.lead, rows.r2, { body: '串行了', kind: 'internal', replyToId: internalNote.id }))).toBe(422)
  })

  it('标已解决：只有提问能标，范围内的人都能标，标过再标原样返回；内部备注不能标', async () => {
    const internalNote = (await listRowComments(payload, { bomFileId: ids.bom, user: accounts.engineer })).find((item) => item.kind === 'internal')
    expect(internalNote).toBeTruthy()
    if (!internalNote) return
    expect(await statusOf(() => resolveRowComment(payload, { id: internalNote.id, user: accounts.lead }))).toBe(422)
    const question = (await listRowComments(payload, { bomFileId: ids.bom, user: accounts.questionOnly })).find((item) => item.kind === 'question' && item.authorId === accounts.engineer.id)
    expect(question).toBeTruthy()
    if (!question) return
    // 范围之外的账号不能标
    expect(await statusOf(() => resolveRowComment(payload, { id: question.id, user: accounts.foreign }))).toBe(403)
    const resolved = await resolveRowComment(payload, { id: question.id, user: accounts.questionOnly })
    expect(resolved).toMatchObject({ id: question.id, resolvedByName: accounts.questionOnly.username })
    expect(resolved.resolvedAt).toBeTruthy()
    const again = await resolveRowComment(payload, { id: question.id, user: accounts.lead })
    expect(again.resolvedAt).toBe(resolved.resolvedAt)
    // 审计里有标已解决这一笔
    const audits = await payload.count({ collection: 'audit-logs', where: { and: [{ action: { equals: 'review_resolve_comment' } }, { targetId: { equals: question.id } }] }, overrideAccess: true })
    expect(audits.totalDocs).toBe(1)
  })

  it('只追加：对 Payload 的修改与删除一律关闭，审计里有添加这一笔', async () => {
    const question = (await listRowComments(payload, { bomFileId: ids.bom, user: accounts.engineer })).find((item) => item.kind === 'question')
    expect(question).toBeTruthy()
    if (!question) return
    // Local API 默认绕过访问控制（overrideAccess 为 true），这里显式关掉才是在走集合的访问策略
    await expect(payload.update({ collection: 'bom-row-comments', id: question.id, data: { body: '改掉' }, user: accounts.lead as never, overrideAccess: false })).rejects.toThrow()
    await expect(payload.delete({ collection: 'bom-row-comments', id: question.id, user: accounts.lead as never, overrideAccess: false })).rejects.toThrow()
    await expect(
      payload.create({ collection: 'bom-row-comments', data: { bomRow: rows.r2, bomFile: ids.bom, customer: ids.customer, author: accounts.lead.id, kind: 'internal', body: '绕过服务' }, user: accounts.lead as never, overrideAccess: false }),
    ).rejects.toThrow()
    const audits = await payload.count({ collection: 'audit-logs', where: { and: [{ action: { equals: 'review_comment' } }, { targetId: { equals: question.id } }] }, overrideAccess: true })
    expect(audits.totalDocs).toBe(1)
  })

  it('行下有评论的 BOM 不能回滚它来自的那次导入', async () => {
    const job = await payload.create({
      collection: 'import-jobs',
      data: { jobType: 'bom_import', sourceFile: ids.stored, sourceHash: `${marker}-job`, status: 'completed', retryCount: 0, rollbackable: true, stagingStats: { customerId: ids.customer }, finalStats: { bomFile: ids.bom, rowCount: 2 } },
      overrideAccess: true,
    })
    jobId = String(job.id)
    const assessment = await assessRollback(payload, job as never)
    expect(assessment).toEqual({ ok: false, reason: 'hasComments', count: expect.any(Number) })
    expect(rollbackBlockMessage(assessment as { reason: 'hasComments'; count: number })).toContain('评论')
  })

  it('行下有评论时行与 BOM 都不能删，写过评论的账号也不能删', async () => {
    await expect(payload.delete({ collection: 'bom-rows', id: rows.r1, overrideAccess: true })).rejects.toThrow(/行评论/)
    // BOM 的守卫按顺序先撞上的是行（行还在），同样是拒绝
    await expect(payload.delete({ collection: 'bom-files', id: ids.bom, overrideAccess: true })).rejects.toThrow(/引用/)
    await expect(payload.delete({ collection: 'users', id: accounts.engineer.id, overrideAccess: true })).rejects.toThrow(/行评论/)
    // 没有评论的行照常能删
    await payload.delete({ collection: 'bom-rows', id: rows.r2, overrideAccess: true })
  })

  it('复核台的取数：按权限点过滤内部备注；可以被提及的名单只有够得着这个客户、又不是自己的人', async () => {
    const asEngineer = await loadReviewWorkbench(ids.bom, accounts.engineer, { view: 'all' })
    const asQuestionOnly = await loadReviewWorkbench(ids.bom, accounts.questionOnly, { view: 'all' })
    expect(asEngineer.canNoteInternal).toBe(true)
    expect(asQuestionOnly.canNoteInternal).toBe(false)
    const rowEngineer = asEngineer.rows.find((row) => row.id === rows.r1)
    const rowQuestionOnly = asQuestionOnly.rows.find((row) => row.id === rows.r1)
    expect(rowEngineer?.comments.some((item) => item.kind === 'internal')).toBe(true)
    expect(rowQuestionOnly?.comments.every((item) => item.kind === 'question')).toBe(true)
    const candidates = await listMentionCandidates(payload, ids.customer, accounts.engineer.id)
    expect(candidates.map((item) => item.id)).toEqual(expect.arrayContaining([accounts.lead.id, accounts.questionOnly.id]))
    expect(candidates.map((item) => item.id)).not.toContain(accounts.engineer.id)
    expect(candidates.map((item) => item.id)).not.toContain(accounts.foreign.id)
  })
})
