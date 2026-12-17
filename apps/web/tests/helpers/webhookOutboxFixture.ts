import type { Payload } from 'payload'

import { getDbPool } from '@/lib/db/pool'
import { ensureDefaultRuleVersion } from '@/modules/matching'
import { decideApproval, decideRow, requestApproval } from '@/modules/review'

import { roleId } from './roles'

type Account = Record<string, unknown> & { id: string | number; collection: 'users' }

export type JsonBomFixture = {
  user: Account
  userId: string
  customerId: string
  bomFileId: string
  materialId: string
  candidateId: string
  storedFileIds: string[]
  roleIds: string[]
  allUserIds: string[]
  // 客户要求审批时可用：申请人与审批人（审批人没有人工确认权限，也没参与复核）
  requestApproval: () => Promise<unknown>
  decideApproval: (decision: 'approve' | 'reject', note?: string) => Promise<unknown>
}

// 给「事务事件外箱」这类用例造一份最小的 BOM：文件记录 + 两行（一行已匹配、一行已人工确认）+ 匹配运行。
// requireApproval 时把两行都做成已有结论（复核完成），这样唯一拦下申请的条件就只剩客户没勾要求审批；
// 同时准备一个只审批不复核的账号，以及一个有权申请审批的工程师账号
export const createJsonBomFixture = async (
  payload: Payload,
  input: { marker: string; label: string; requireApproval?: boolean },
): Promise<JsonBomFixture> => {
  const roleIds: string[] = []
  const allUserIds: string[] = []
  const storedFileIds: string[] = []
  let materialId = ''

  const customer = await payload.create({
    collection: 'customers',
    data: {
      name: `${input.marker} ${input.label} 客户`,
      code: `${input.marker.toUpperCase()}-${input.label.toUpperCase()}`,
      status: 'active',
      reviewApprovalRequired: Boolean(input.requireApproval),
    },
    overrideAccess: true,
  })
  const customerId = String(customer.id)

  // 邮箱要全局唯一：同一份用例里会用不同的 label 建多份夹具，marker 相同，所以把 label 也并进邮箱
  const emailPrefix = `${input.marker}-${input.label}`.toLowerCase()
  const makeAccount = async (suffix: string, role: string) => {
    const user = await payload.create({
      collection: 'users',
      data: { email: `${emailPrefix}-${suffix}@autobom.test`, username: `${emailPrefix}-${suffix}`, password: 'TestPassword123!', role, status: 'active', _verified: true },
      overrideAccess: true,
    })
    const id = String(user.id)
    allUserIds.push(id)
    return { ...(await payload.findByID({ collection: 'users', id, depth: 0, overrideAccess: true })), collection: 'users' as const } as Account
  }

  // 操作人有导出权限（内置工程师角色）；审批人只审批不复核，避免「参与过复核不能审批」
  const user = await makeAccount('ops', await roleId(payload, 'engineer'))
  let approver: Account | null = null
  if (input.requireApproval) {
  const approverRole = await payload.create({
    collection: 'roles',
    data: {
      name: `四眼审批 ${input.marker}-${input.label}`,
      // 角色编码只能是小写字母、数字、下划线与连字符
      code: `apv_${input.marker.replace(/[^a-z0-9]+/g, '_')}_${input.label.replace(/[^a-z0-9]+/g, '_')}`.slice(0, 32),
      permissions: ['bom.read', 'review.approve'],
      dataScope: 'all',
      isSystem: false,
      status: 'active',
    },
    overrideAccess: true,
  })
  roleIds.push(String(approverRole.id))
  approver = await makeAccount('apv', String(approverRole.id))
}

const material = await payload.create({
  collection: 'materials',
  data: { materialCode: `${input.marker}-${input.label}-M`, normalizedName: `${input.marker}-${input.label}-M` },
  overrideAccess: true,
})
materialId = String(material.id)

  const stored = await payload.create({
    collection: 'stored-files',
    data: {
      filename: `${input.marker}-${input.label}.xlsx`,
      originalFilename: `${input.marker}-${input.label}.xlsx`,
      size: 128,
      sha256: `${input.marker}-${input.label}`,
      storageKey: `int/${input.marker}-${input.label}.xlsx`,
      bucket: 'autobom',
      sourceType: 'bom',
    },
    overrideAccess: true,
  })
  storedFileIds.push(String(stored.id))

  const bom = await payload.create({
    collection: 'bom-files',
    data: { file: String(stored.id), customer: customerId, versionLabel: `int-wo-${input.marker}-${input.label}`, hash: `${input.marker}-${input.label}`, parseStatus: 'completed' },
    overrideAccess: true,
  })
  const bomFileId = String(bom.id)

  const run = await payload.create({
    collection: 'matching-runs',
    data: { bomFile: bomFileId, customer: customerId, ruleVersion: (await ensureDefaultRuleVersion(payload)).id, status: 'completed', finishedAt: new Date().toISOString() },
    overrideAccess: true,
  })

  let candidateId = ''
  for (const [index, label] of ['r1', 'r2'].entries()) {
    const row = await payload.create({
      collection: 'bom-rows',
      data: { bomFile: bomFileId, customer: customerId, rowNo: index + 1, rawData: { label, marker: input.marker }, description: `INT 占位行 ${input.marker}-${input.label}`, currentStatus: 'matched' },
      overrideAccess: true,
    })
    if (index === 0) {
      const candidate = await payload.create({
        collection: 'matching-candidates',
        data: { matchingRun: String(run.id), bomRow: String(row.id), customer: customerId, material: materialId, rank: 1, score: 90, reviewStatus: 'pending', isSelected: false },
        overrideAccess: true,
      })
      candidateId = String(candidate.id)
    }
  }

  // 把两行都定下来：r1 确认第 1 候选、r2 忽略。走正式的 decideRow，进度同步会自己把复核完成时间记上
  // （手写复核记录不会触发进度同步，审批会被「还有待处理的行」拦下）
  const { rows: bomRows } = await getDbPool().query<{ id: string; row_no: number }>(
    'SELECT id, row_no FROM bom_rows WHERE bom_file_id = $1::uuid ORDER BY row_no',
    [bomFileId],
  )
  const firstRow = bomRows.find((row) => row.row_no === 1)
  for (const row of bomRows) {
    if (row.id === firstRow?.id) {
      await decideRow(payload, { rowId: row.id, user, decision: { action: 'confirm_candidate', candidateId } })
    } else {
      await decideRow(payload, { rowId: row.id, user, decision: { action: 'ignore_row' } })
    }
  }

  return {
    user,
    userId: String(user.id),
    customerId,
    bomFileId,
    materialId,
    candidateId,
    storedFileIds,
    roleIds,
    allUserIds,
    requestApproval: () => requestApproval(payload, { bomFileId, user }),
    decideApproval: (decision, note) => {
      if (!approver) throw new Error('夹具没有准备审批人：requireApproval 要为 true')
      return decideApproval(payload, { bomFileId, user: approver, decision, note })
    },
  }
}
