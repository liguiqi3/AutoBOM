// @vitest-environment node
import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import config from '@/payload.config'
import type { User } from '@/payload-types'
import { getDbPool } from '@/lib/db/pool'
import { loadBomLifecycle, mergeBomFiles, splitBomFile, transitionBomLifecycle } from '@/modules/bom'
import { assessRollback } from '@/modules/conversion'

import {
  addRowComment,
  carryOverReviews,
  claimReview,
  decideApproval,
  decideRow,
  decideRows,
  loadReviewQueue,
  requestApproval,
  triageReview,
} from '@/modules/review'
import { lockTeardown } from '../helpers/teardownLock'

type Account = User & { collection: 'users' }

describe('N5-03：BOM 生命周期状态机、写锁与多文件合并拆分', () => {
  let payload: Payload
  const marker = `lc-${Date.now().toString(36)}`
  const ids = {
    customers: [] as string[],
    projects: [] as string[],
    roles: [] as string[],
    users: [] as string[],
    storedFiles: [] as string[],
    importJobs: [] as string[],
    bomFiles: [] as string[],
    materials: [] as string[],
    comments: [] as string[],
  }

  let customerA = ''
  let customerB = ''
  let projectA = ''
  let storedFileA = ''
  let storedFileB = ''
  let materialId = ''
  let ruleVersionId = ''

  let lifecycleUserA: Account
  let lifecycleUserB: Account
  let reviewerUserA: Account // 无 bom.lifecycle，有 bom.review / bom.import / review.claim / review.triage / review.note
  let approverUserA: Account // 有 review.approve
  let auditorUser: Account // 仅 bom.read（无 bom.lifecycle，无 bom.import）

  const makeAccount = async (
    slug: string,
    permissions: string[],
    dataScope: 'all' | 'customers',
    allowedCustomers: string[],
  ): Promise<Account> => {
    const role = await payload.create({
      collection: 'roles',
      data: {
        name: `LC角色-${marker}-${slug}`,
        code: `lc_${marker}_${slug}`,
        permissions,
        dataScope,
        status: 'active',
      } as never,
      overrideAccess: true,
    })
    ids.roles.push(String(role.id))
    const user = await payload.create({
      collection: 'users',
      data: {
        email: `${marker}-${slug}@autobom.local`,
        username: `${marker}-${slug}`,
        password: 'TestPassword123!',
        role: role.id,
        status: 'active',
        accessibleCustomers: allowedCustomers,
      } as never,
      overrideAccess: true,
    })
    ids.users.push(String(user.id))
    const loaded = (await payload.findByID({ collection: 'users', id: user.id, depth: 1, overrideAccess: true })) as User
    return { ...loaded, collection: 'users' }
  }

  const makeBom = async (
    key: string,
    customerId: string,
    storedFileId: string,
    lines: Array<{ refdes?: string; mpn: string; desc: string; qty?: number; status?: string }>,
    options: { parseStatus?: string; projectId?: string; withRun?: boolean } = {},
  ) => {
    const bom = await payload.create({
      collection: 'bom-files',
      data: {
        file: storedFileId,
        customer: customerId,
        versionLabel: `${marker}-${key}.xlsx`,
        hash: `${marker}-${key}`,
        parseStatus: options.parseStatus ?? 'completed',
        rowCount: lines.length,
        project: options.projectId,
      } as never,
      overrideAccess: true,
    })
    ids.bomFiles.push(String(bom.id))

    const rowIds: string[] = []
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i]
      const row = await payload.create({
        collection: 'bom-rows',
        data: {
          bomFile: bom.id,
          customer: customerId,
          rowNo: i + 1,
          rawData: { MPN: line.mpn, Desc: line.desc, Refdes: line.refdes ?? '' },
          refdes: line.refdes,
          manufacturerPN: line.mpn,
          description: line.desc,
          qty: line.qty ?? 1,
          normalizedData: { mpn: line.mpn },
          currentStatus: line.status ?? 'matched',
        } as never,
        overrideAccess: true,
      })
      rowIds.push(String(row.id))
    }

    let runId = ''
    const candidateIds: string[] = []
    if (options.withRun !== false) {
      const run = await payload.create({
        collection: 'matching-runs',
        data: { bomFile: bom.id, customer: customerId, ruleVersion: ruleVersionId, status: 'completed' } as never,
        overrideAccess: true,
      })
      runId = String(run.id)
      for (const rowId of rowIds) {
        const cand = await payload.create({
          collection: 'matching-candidates',
          data: {
            bomRow: rowId,
            matchingRun: run.id,
            customer: customerId,
            material: materialId,
            rank: 1,
            score: 95,
            matchSource: 'pn',
            reviewStatus: 'pending',
            isSelected: false,
          } as never,
          overrideAccess: true,
        })
        candidateIds.push(String(cand.id))
      }
    }

    return { bomId: String(bom.id), rowIds, runId, candidateIds }
  }

  beforeAll(async () => {
    payload = await getPayload({ config: await config })
    const rv = await payload.create({
      collection: 'rule-versions',
      data: { versionCode: `lc-rv-${marker}`, status: 'draft', hash: `lc-rv-${marker}` } as never,
      overrideAccess: true,
    })
    ruleVersionId = String(rv.id)

    const cA = await payload.create({
      collection: 'customers',
      data: { name: `LC客户A-${marker}`, code: `${marker}-A`, status: 'active', reviewApprovalRequired: true } as never,
      overrideAccess: true,
    })
    const cB = await payload.create({
      collection: 'customers',
      data: { name: `LC客户B-${marker}`, code: `${marker}-B`, status: 'active', reviewApprovalRequired: false } as never,
      overrideAccess: true,
    })
    customerA = String(cA.id)
    customerB = String(cB.id)
    ids.customers.push(customerA, customerB)

    const prj = await payload.create({
      collection: 'projects',
      data: { name: `LC项目A-${marker}`, code: `LCP-${marker.slice(-6).toUpperCase()}`, customer: customerA, status: 'active' } as never,
      overrideAccess: true,
    })
    projectA = String(prj.id)
    ids.projects.push(projectA)

    const sfA = await payload.create({
      collection: 'stored-files',
      data: { filename: `${marker}-a.xlsx`, originalFilename: `${marker}-a.xlsx`, size: 128, sha256: `${marker}-sfa`, storageKey: `int/${marker}-a.xlsx`, bucket: 'autobom', sourceType: 'bom' } as never,
      overrideAccess: true,
    })
    const sfB = await payload.create({
      collection: 'stored-files',
      data: { filename: `${marker}-b.xlsx`, originalFilename: `${marker}-b.xlsx`, size: 128, sha256: `${marker}-sfb`, storageKey: `int/${marker}-b.xlsx`, bucket: 'autobom', sourceType: 'bom' } as never,
      overrideAccess: true,
    })
    storedFileA = String(sfA.id)
    storedFileB = String(sfB.id)
    ids.storedFiles.push(storedFileA, storedFileB)

    const mat = await payload.create({
      collection: 'materials',
      data: { materialCode: `LCM-${marker}-1`, normalizedName: `贴片电容 100nF ${marker}`, manufacturerPN: `LCMPN-${marker}-1`, status: 'active' } as never,
      overrideAccess: true,
    })
    materialId = String(mat.id)
    ids.materials.push(materialId)

    lifecycleUserA = await makeAccount(
      'lc-a',
      ['bom.read', 'bom.lifecycle', 'bom.import', 'bom.review', 'review.claim', 'review.triage', 'review.note'],
      'customers',
      [customerA],
    )
    lifecycleUserB = await makeAccount('lc-b', ['bom.read', 'bom.lifecycle', 'bom.import'], 'customers', [customerB])
    reviewerUserA = await makeAccount(
      'rev-a',
      ['bom.read', 'bom.review', 'bom.import', 'review.claim', 'review.triage', 'review.note'],
      'customers',
      [customerA],
    )
    approverUserA = await makeAccount('apv-a', ['bom.read', 'review.approve'], 'customers', [customerA])
    auditorUser = await makeAccount('aud', ['bom.read'], 'all', [])
  })

  afterAll(async () => {
    const pool = getDbPool()
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      // 与其它并行用例文件的收尾事务排队执行，不让两边互相等对方锁住的通知行（成因见 helpers/teardownLock.ts）
      await lockTeardown(client)
      const targets = [...ids.bomFiles, ...ids.projects, ...ids.customers, ...ids.users, ...ids.roles, ...ids.importJobs, ...ids.comments]
      await client.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($2::text[])', [ids.users, targets])
      await client.query('DELETE FROM notifications WHERE recipient_id = ANY($1::uuid[])', [ids.users])
      await client.query('DELETE FROM bom_status_transitions WHERE bom_file_id = ANY($1::uuid[])', [ids.bomFiles])
      await client.query('DELETE FROM bom_row_comments WHERE bom_file_id = ANY($1::uuid[])', [ids.bomFiles])
      await client.query(
        'DELETE FROM bom_row_reviews WHERE bom_row_id IN (SELECT id FROM bom_rows WHERE bom_file_id = ANY($1::uuid[]))',
        [ids.bomFiles],
      )
      await client.query(
        'DELETE FROM matching_candidates WHERE bom_row_id IN (SELECT id FROM bom_rows WHERE bom_file_id = ANY($1::uuid[]))',
        [ids.bomFiles],
      )
      await client.query('DELETE FROM matching_runs WHERE bom_file_id = ANY($1::uuid[])', [ids.bomFiles])
      await client.query('DELETE FROM bom_rows WHERE bom_file_id = ANY($1::uuid[])', [ids.bomFiles])
      await client.query('DELETE FROM bom_files_rels WHERE parent_id = ANY($1::uuid[]) OR bom_files_id = ANY($1::uuid[])', [ids.bomFiles])
      await client.query('DELETE FROM import_jobs WHERE id = ANY($1::uuid[])', [ids.importJobs])
      await client.query('DELETE FROM bom_files WHERE id = ANY($1::uuid[])', [ids.bomFiles])
      await client.query('DELETE FROM projects WHERE id = ANY($1::uuid[])', [ids.projects])
      await client.query('DELETE FROM stored_files WHERE id = ANY($1::uuid[])', [ids.storedFiles])
      await client.query('DELETE FROM materials WHERE id = ANY($1::uuid[])', [ids.materials])
      if (ruleVersionId) await client.query('DELETE FROM rule_versions WHERE id = $1::uuid', [ruleVersionId])
      await client.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [ids.users])
      await client.query('DELETE FROM roles WHERE id = ANY($1::uuid[])', [ids.roles])
      await client.query('DELETE FROM customers WHERE id = ANY($1::uuid[])', [ids.customers])
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined)
      throw error
    } finally {
      client.release()
    }
  })

  it('状态机推导、流转门槛、只追加记录与权限/范围守卫', async () => {
    const bom = await makeBom('flow', customerA, storedFileA, [
      { refdes: 'C1', mpn: 'CAP-100N', desc: '100nF 0402' },
    ])

    // 1. 初始待复核；有未复核行时不能交付
    const v0 = await loadBomLifecycle(payload, { bomFileId: bom.bomId, user: lifecycleUserA })
    expect(v0.stage).toBe('pending_review')
    expect(v0.lockReason).toBeNull()
    await expect(transitionBomLifecycle(payload, { bomFileId: bom.bomId, user: lifecycleUserA, action: 'deliver' })).rejects.toMatchObject({ status: 422 })

    // 2. 领取后进入复核中
    await claimReview(payload, { id: bom.bomId, user: reviewerUserA })
    const v1 = await loadBomLifecycle(payload, { bomFileId: bom.bomId, user: lifecycleUserA })
    expect(v1.stage).toBe('in_review')

    // 3. 全部行确认后（客户 A 开启四眼审批）进入待审批；审批未通过前不能交付
    await decideRow(payload, {
      rowId: bom.rowIds[0],
      user: reviewerUserA,
      decision: { action: 'confirm_candidate', candidateId: bom.candidateIds[0] },
    })
    const v2 = await loadBomLifecycle(payload, { bomFileId: bom.bomId, user: lifecycleUserA })
    expect(v2.stage).toBe('pending_approval')
    await expect(transitionBomLifecycle(payload, { bomFileId: bom.bomId, user: lifecycleUserA, action: 'deliver' })).rejects.toMatchObject({ status: 422 })

    // 4. 申请并由另一人通过四眼审批 → 待交付
    await requestApproval(payload, { bomFileId: bom.bomId, user: reviewerUserA })
    await decideApproval(payload, { bomFileId: bom.bomId, user: approverUserA, decision: 'approve' })
    const v3 = await loadBomLifecycle(payload, { bomFileId: bom.bomId, user: lifecycleUserA })
    expect(v3.stage).toBe('ready_to_deliver')
    expect(v3.availableActions).toContain('deliver')

    // 5. 标记已交付；重复交付 409
    const v4 = await transitionBomLifecycle(payload, { bomFileId: bom.bomId, user: lifecycleUserA, action: 'deliver', note: '发版交付客户' })
    expect(v4.stage).toBe('delivered')
    expect(v4.lifecycleStatus).toBe('delivered')
    expect(v4.lockReason).toBe('delivered')
    expect(v4.deliveredAt).toBeTruthy()
    expect(v4.transitions[0]).toMatchObject({ action: 'deliver', fromStage: 'ready_to_deliver', toStage: 'delivered', note: '发版交付客户' })
    await expect(transitionBomLifecycle(payload, { bomFileId: bom.bomId, user: lifecycleUserA, action: 'deliver' })).rejects.toMatchObject({ status: 409 })

    // 6. 撤回交付必须写原因；填写后回到 ready_to_deliver
    await expect(transitionBomLifecycle(payload, { bomFileId: bom.bomId, user: lifecycleUserA, action: 'reopen_delivery', note: '   ' })).rejects.toMatchObject({ status: 422 })
    const v5 = await transitionBomLifecycle(payload, { bomFileId: bom.bomId, user: lifecycleUserA, action: 'reopen_delivery', note: '客户变更 ECO-1' })
    expect(v5.stage).toBe('ready_to_deliver')
    expect(v5.lifecycleStatus).toBe('active')
    expect(v5.lockReason).toBeNull()

    // 7. 归档 → 归档后禁止冻结 → 取消归档恢复活跃
    const v6 = await transitionBomLifecycle(payload, { bomFileId: bom.bomId, user: lifecycleUserA, action: 'archive' })
    expect(v6.stage).toBe('archived')
    expect(v6.lockReason).toBe('archived')
    await expect(transitionBomLifecycle(payload, { bomFileId: bom.bomId, user: lifecycleUserA, action: 'freeze' })).rejects.toMatchObject({ status: 422 })
    const v7 = await transitionBomLifecycle(payload, { bomFileId: bom.bomId, user: lifecycleUserA, action: 'unarchive' })
    expect(v7.stage).toBe('ready_to_deliver')
    expect(v7.transitions.length).toBe(4)

    // 8. 集合级守卫：bom-status-transitions 不可经 Payload REST/API 修改或删除；bom-files 生命周期字段不能绕过服务直接 update
    const trId = v7.transitions[0].id
    await expect(
      payload.update({ collection: 'bom-status-transitions', id: trId, data: { note: '篡改' } as never, user: lifecycleUserA, overrideAccess: false }),
    ).rejects.toThrow()
    await expect(
      payload.delete({ collection: 'bom-status-transitions', id: trId, user: lifecycleUserA, overrideAccess: false }),
    ).rejects.toThrow()
    await expect(
      payload.update({ collection: 'bom-files', id: bom.bomId, data: { frozen: true } as never, overrideAccess: true }),
    ).rejects.toMatchObject({ status: 400 })

    // 9. 权限与客户范围守卫
    await expect(transitionBomLifecycle(payload, { bomFileId: bom.bomId, user: null, action: 'freeze' })).rejects.toMatchObject({ status: 401 })
    await expect(transitionBomLifecycle(payload, { bomFileId: bom.bomId, user: reviewerUserA, action: 'freeze' })).rejects.toMatchObject({ status: 403 })
    await expect(transitionBomLifecycle(payload, { bomFileId: bom.bomId, user: auditorUser, action: 'freeze' })).rejects.toMatchObject({ status: 403 })
    await expect(transitionBomLifecycle(payload, { bomFileId: bom.bomId, user: lifecycleUserB, action: 'freeze' })).rejects.toMatchObject({ status: 403 })
    await expect(loadBomLifecycle(payload, { bomFileId: bom.bomId, user: lifecycleUserB })).rejects.toMatchObject({ status: 404 })
  })

  it('冻结 / 已交付 / 已归档写锁守卫覆盖复核、沿用、队列、审批、评论、回滚与队列视图', async () => {
    const base = await makeBom('lock-base', customerA, storedFileA, [{ refdes: 'R1', mpn: 'RES-10K', desc: '10k 0402' }])
    const target = await makeBom('lock-target', customerA, storedFileA, [{ refdes: 'R1', mpn: 'RES-10K', desc: '10k 0402' }])
    await decideRow(payload, {
      rowId: base.rowIds[0],
      user: reviewerUserA,
      decision: { action: 'confirm_candidate', candidateId: base.candidateIds[0] },
    })

    // 挂一条导入任务以验证 assessRollback 守卫
    const job = await payload.create({
      collection: 'import-jobs',
      data: {
        jobType: 'bom_import',
        sourceFile: storedFileA,
        sourceHash: `${marker}-lock-job`,
        status: 'completed',
        rollbackable: true,
        stagingStats: { customerId: customerA },
        finalStats: { bomFile: target.bomId },
      } as never,
      overrideAccess: true,
    })
    ids.importJobs.push(String(job.id))

    // 冻结目标 BOM
    const frozenView = await transitionBomLifecycle(payload, { bomFileId: target.bomId, user: lifecycleUserA, action: 'freeze', note: '等待客户确认 ECO' })
    expect(frozenView.frozen).toBe(true)
    expect(frozenView.lockReason).toBe('frozen')

    // 全链路写操作均被拒绝（422）
    await expect(
      decideRow(payload, { rowId: target.rowIds[0], user: reviewerUserA, decision: { action: 'confirm_candidate', candidateId: target.candidateIds[0] } }),
    ).rejects.toMatchObject({ status: 422 })
    await expect(
      decideRows(payload, { bomFileId: target.bomId, user: reviewerUserA, action: 'confirm_top', rowIds: target.rowIds }),
    ).rejects.toMatchObject({ status: 422 })
    await expect(
      carryOverReviews(payload, { baseBomId: base.bomId, targetBomId: target.bomId, user: reviewerUserA }),
    ).rejects.toMatchObject({ status: 422 })
    await expect(claimReview(payload, { id: target.bomId, user: reviewerUserA })).rejects.toMatchObject({ status: 422 })
    await expect(triageReview(payload, { id: target.bomId, user: reviewerUserA, input: { priority: 'high' } })).rejects.toMatchObject({ status: 422 })
    await expect(
      addRowComment(payload, { rowId: target.rowIds[0], user: reviewerUserA, comment: { body: '冻结期评论', kind: 'internal' } }),
    ).rejects.toMatchObject({ status: 422 })

    // 回滚评估被 bomLocked 拦下
    const rb = await assessRollback(payload, job)
    expect(rb).toMatchObject({ ok: false, reason: 'bomLocked' })

    // 解冻后恢复可写；完成复核后冻结再测试四眼审批申请被拦
    await transitionBomLifecycle(payload, { bomFileId: target.bomId, user: lifecycleUserA, action: 'unfreeze' })
    await decideRow(payload, {
      rowId: target.rowIds[0],
      user: reviewerUserA,
      decision: { action: 'confirm_candidate', candidateId: target.candidateIds[0] },
    })
    await transitionBomLifecycle(payload, { bomFileId: target.bomId, user: lifecycleUserA, action: 'freeze' })
    await expect(requestApproval(payload, { bomFileId: target.bomId, user: reviewerUserA })).rejects.toMatchObject({ status: 422 })

    // 归档后不再出现在待复核队列中
    const openBom = await makeBom('lock-arch-q', customerA, storedFileA, [{ refdes: 'U1', mpn: 'MCU-1', desc: 'MCU' }])
    const beforeQueue = await loadReviewQueue(reviewerUserA, { status: 'open', q: `${marker}-lock-arch-q` })
    expect(beforeQueue.items.some((item) => item.id === openBom.bomId)).toBe(true)
    await transitionBomLifecycle(payload, { bomFileId: openBom.bomId, user: lifecycleUserA, action: 'archive' })
    const afterQueue = await loadReviewQueue(reviewerUserA, { status: 'open', q: `${marker}-lock-arch-q` })
    expect(afterQueue.items.some((item) => item.id === openBom.bomId)).toBe(false)
  })

  it('多文件合并：复制全部行并保留每行来源追溯，拒绝跨客户/不足两份/转化中/越权', async () => {
    const src1 = await makeBom('m1', customerA, storedFileA, [
      { refdes: 'R1', mpn: 'R-1K', desc: '1K' },
      { refdes: 'R2', mpn: 'R-2K', desc: '2K' },
    ])
    const src2 = await makeBom('m2', customerA, storedFileA, [
      { refdes: 'C1', mpn: 'C-10U', desc: '10uF' },
    ])
    const srcB = await makeBom('mB', customerB, storedFileB, [{ refdes: 'D1', mpn: 'D-1N', desc: 'Diode' }])
    const srcMatching = await makeBom('mBusy', customerA, storedFileA, [{ refdes: 'L1', mpn: 'L-1U', desc: 'Ind' }], { parseStatus: 'matching', withRun: false })

    // 正常合并（runMatching: false 不依赖 Worker）
    const merged = await mergeBomFiles(payload, {
      sourceBomIds: [src1.bomId, src2.bomId],
      versionLabel: `${marker}-merged-v1`,
      projectId: projectA,
      notes: '主副板合并',
      runMatching: false,
      user: reviewerUserA,
    })
    ids.bomFiles.push(merged.bomFileId)
    expect(merged.rowCount).toBe(3)
    expect(merged.matchingQueued).toBe(false)

    const mergedDoc = await payload.findByID({ collection: 'bom-files', id: merged.bomFileId, depth: 0, overrideAccess: true })
    expect(mergedDoc.derivationKind).toBe('merge')
    expect(mergedDoc.source).toBe('bom-merge')
    expect(mergedDoc.sourceBoms).toEqual([src1.bomId, src2.bomId])
    expect(mergedDoc.rowCount).toBe(3)

    const mergedRows = await payload.find({
      collection: 'bom-rows',
      where: { bomFile: { equals: merged.bomFileId } },
      sort: 'rowNo',
      overrideAccess: true,
    })
    expect(mergedRows.docs.map((r) => ({ rowNo: r.rowNo, refdes: r.refdes, origin: (r.normalizedData as Record<string, unknown>)?._origin }))).toEqual([
      { rowNo: 1, refdes: 'R1', origin: { bomFileId: src1.bomId, bomLabel: `${marker}-m1.xlsx`, rowId: src1.rowIds[0], rowNo: 1 } },
      { rowNo: 2, refdes: 'R2', origin: { bomFileId: src1.bomId, bomLabel: `${marker}-m1.xlsx`, rowId: src1.rowIds[1], rowNo: 2 } },
      { rowNo: 3, refdes: 'C1', origin: { bomFileId: src2.bomId, bomLabel: `${marker}-m2.xlsx`, rowId: src2.rowIds[0], rowNo: 1 } },
    ])

    // 守卫校验
    await expect(mergeBomFiles(payload, { sourceBomIds: [src1.bomId], versionLabel: 'only1', runMatching: false, user: reviewerUserA })).rejects.toMatchObject({ status: 422 })
    await expect(mergeBomFiles(payload, { sourceBomIds: [src1.bomId, src2.bomId], versionLabel: '  ', runMatching: false, user: reviewerUserA })).rejects.toMatchObject({ status: 422 })
    await expect(mergeBomFiles(payload, { sourceBomIds: [src1.bomId, srcMatching.bomId], versionLabel: 'busy', runMatching: false, user: reviewerUserA })).rejects.toMatchObject({ status: 422 })
    // 客户范围外 → 404
    await expect(mergeBomFiles(payload, { sourceBomIds: [src1.bomId, srcB.bomId], versionLabel: 'oos', runMatching: false, user: reviewerUserA })).rejects.toMatchObject({ status: 404 })
    // 跨客户（全局范围账号）→ 422
    const wideImporter = await makeAccount('wide-imp', ['bom.read', 'bom.import'], 'all', [])
    await expect(mergeBomFiles(payload, { sourceBomIds: [src1.bomId, srcB.bomId], versionLabel: 'cross', runMatching: false, user: wideImporter })).rejects.toMatchObject({ status: 422 })
    // 无权限 → 403
    await expect(mergeBomFiles(payload, { sourceBomIds: [src1.bomId, src2.bomId], versionLabel: 'noauth', runMatching: false, user: auditorUser })).rejects.toMatchObject({ status: 403 })
  })

  it('按行拆分：非破坏性复制选中行到新 BOM，原 BOM 行与确认记录毫发无损', async () => {
    const src = await makeBom('sp', customerA, storedFileA, [
      { refdes: 'R1', mpn: 'SP-1', desc: 'Row 1' },
      { refdes: 'R2', mpn: 'SP-2', desc: 'Row 2' },
      { refdes: 'R3', mpn: 'SP-3', desc: 'Row 3' },
    ])
    const other = await makeBom('sp-other', customerA, storedFileA, [{ refdes: 'X1', mpn: 'OTH-1', desc: 'Other' }])
    await decideRow(payload, {
      rowId: src.rowIds[0],
      user: reviewerUserA,
      decision: { action: 'confirm_candidate', candidateId: src.candidateIds[0] },
    })

    const split = await splitBomFile(payload, {
      sourceBomId: src.bomId,
      rowIds: [src.rowIds[2], src.rowIds[0]], // 乱序传入，输出仍按原 rowNo 升序排列
      versionLabel: `${marker}-split-v1`,
      runMatching: false,
      user: reviewerUserA,
    })
    ids.bomFiles.push(split.bomFileId)
    expect(split.rowCount).toBe(2)

    const splitDoc = await payload.findByID({ collection: 'bom-files', id: split.bomFileId, depth: 0, overrideAccess: true })
    expect(splitDoc.derivationKind).toBe('split')
    expect(splitDoc.source).toBe('bom-split')
    expect(splitDoc.sourceBoms).toEqual([src.bomId])

    const splitRows = await payload.find({
      collection: 'bom-rows',
      where: { bomFile: { equals: split.bomFileId } },
      sort: 'rowNo',
      overrideAccess: true,
    })
    expect(splitRows.docs.map((r) => ({ rowNo: r.rowNo, refdes: r.refdes, status: r.currentStatus }))).toEqual([
      { rowNo: 1, refdes: 'R1', status: 'parsed' },
      { rowNo: 2, refdes: 'R3', status: 'parsed' },
    ])

    // 原 BOM 行数与已确认状态完全不变
    const srcRows = await payload.find({
      collection: 'bom-rows',
      where: { bomFile: { equals: src.bomId } },
      sort: 'rowNo',
      overrideAccess: true,
    })
    expect(srcRows.docs.length).toBe(3)
    expect(srcRows.docs[0].currentStatus).toBe('confirmed')

    // 守卫校验：空行 / 夹带其他 BOM 的行 / 客户范围外 / 无权限
    await expect(splitBomFile(payload, { sourceBomId: src.bomId, rowIds: [], versionLabel: 'empty', runMatching: false, user: reviewerUserA })).rejects.toMatchObject({ status: 422 })
    await expect(splitBomFile(payload, { sourceBomId: src.bomId, rowIds: [src.rowIds[0], other.rowIds[0]], versionLabel: 'badrow', runMatching: false, user: reviewerUserA })).rejects.toMatchObject({ status: 422 })
    await expect(splitBomFile(payload, { sourceBomId: src.bomId, rowIds: [src.rowIds[0]], versionLabel: 'oos', runMatching: false, user: lifecycleUserB })).rejects.toMatchObject({ status: 404 })
    await expect(splitBomFile(payload, { sourceBomId: src.bomId, rowIds: [src.rowIds[0]], versionLabel: 'noauth', runMatching: false, user: auditorUser })).rejects.toMatchObject({ status: 403 })
  })
})
