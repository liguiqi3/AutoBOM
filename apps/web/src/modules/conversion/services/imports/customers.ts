import { readFile } from 'node:fs/promises'

import type { Job } from 'bullmq'
import type { Payload } from 'payload'

import { getPayloadClient } from '@/lib/payload'
import { parseCustomerWorkbookBuffer } from '@/modules/customers'
import { recordAudit } from '@/modules/platform'

import type { AdminImportJobData } from './rules'
import { markImportCompleted, markImportFailed, markImportRunning, materializeStoredFile } from './shared'

// 客户列表导入（v2.35.0）：工作簿先按解析器逐行读成原始与标准化数据，全部进暂存（staging-customer-records），
// 校验通过的再写客户主档——按客户编码（有给时）或客户名称（不分大小写）认已有的客户，有就更新、没有就新建。
// 空的可选单元格在更新时表示不动已有值；同一个文件里重复的客户名或编码、或编码与名称分别对上两个不同客户，都按不合法行留在暂存里。
// 同一个文件队列保留期内重复提交不重复执行（requestDataImport 的队列任务编号按文件哈希定）；重跑同一个任务按名称 / 编码更新，不产生重复客户

type RawCustomer = Record<string, unknown>

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}

const relationId = (value: unknown): string => {
  if (!value) return ''
  if (typeof value === 'object') return String((value as { id?: unknown }).id ?? '')
  return String(value)
}

type ImportPlan = {
  rowNo: number
  raw: Record<string, string>
  normalized: Record<string, unknown>
  errors: Array<{ field?: string; message: string }>
  action: 'create' | 'update'
  targetId?: string
  data: Record<string, unknown>
  dedupeKey: string
}

export const processCustomerImport = async (job: Job<AdminImportJobData>) => {
  const payload: Payload = await getPayloadClient()
  const { importJobId, storedFileId } = job.data
  try {
    await markImportRunning(importJobId)
    const materialized = await materializeStoredFile(payload, storedFileId)
    try {
      const buffer = await readFile(materialized.tempFile)
      const records = await parseCustomerWorkbookBuffer(buffer)

      // 重跑同一个任务先清掉上一次的暂存行（幂等）；已经写进客户主档的客户按名称 / 编码匹配后更新，不会重复新建
      await payload.delete({ collection: 'staging-customer-records', where: { importJob: { equals: importJobId } }, overrideAccess: true })

      const existing = await payload.find({ collection: 'customers', pagination: false, depth: 0, overrideAccess: true })
      const existingDocs = existing.docs as unknown as RawCustomer[]
      const byName = new Map<string, RawCustomer>()
      const byCode = new Map<string, RawCustomer>()
      for (const doc of existingDocs) {
        const name = String(doc.name ?? '').trim().toLowerCase()
        const code = String(doc.code ?? '').trim().toLowerCase()
        if (name) byName.set(name, doc)
        if (code) byCode.set(code, doc)
      }

      const seenNames = new Set<string>()
      const seenCodes = new Set<string>()
      const plans: ImportPlan[] = records.map((record) => {
        const errors = [...record.errors]
        const row = record.normalized
        const nameKey = row.name.toLowerCase()
        const codeKey = (row.code ?? '').toLowerCase()

        if (errors.length === 0) {
          if (seenNames.has(nameKey)) errors.push({ field: 'name', message: '同一文件内客户名称重复。' })
          else if (codeKey && seenCodes.has(codeKey)) errors.push({ field: 'code', message: '同一文件内客户编码重复。' })
        }
        const byCodeDoc = codeKey ? byCode.get(codeKey) : undefined
        const byNameDoc = byName.get(nameKey)
        if (errors.length === 0 && byCodeDoc && byNameDoc && String(byCodeDoc.id) !== String(byNameDoc.id)) {
          errors.push({ field: 'code', message: '客户编码与客户名称分别对应两个已有客户，无法合并。' })
        }
        const matched = byCodeDoc ?? byNameDoc

        const data: Record<string, unknown> = { name: row.name }
        if (row.code !== undefined) data.code = row.code
        if (row.status !== undefined) data.status = row.status
        if (row.aliases !== undefined) data.aliases = row.aliases.map((value) => ({ value }))
        if (row.notes !== undefined) data.notes = row.notes
        const contactProvided = row.contact !== undefined || row.phone !== undefined || row.email !== undefined
        if (contactProvided) {
          const previous = asRecord(matched?.contactInfo)
          data.contactInfo = {
            ...previous,
            ...(row.contact !== undefined ? { contact: row.contact } : {}),
            ...(row.phone !== undefined ? { phone: row.phone } : {}),
            ...(row.email !== undefined ? { email: row.email } : {}),
          }
        }
        if (!matched && row.status === undefined) data.status = 'active'

        if (errors.length === 0) {
          seenNames.add(nameKey)
          if (codeKey) seenCodes.add(codeKey)
        }
        return {
          rowNo: record.rowNo,
          raw: record.raw,
          normalized: { ...row, ...(matched ? { action: 'update', targetId: String(matched.id) } : { action: 'create' }) },
          errors,
          action: matched ? 'update' : 'create',
          targetId: matched ? String(matched.id) : undefined,
          data,
          dedupeKey: codeKey || nameKey,
        }
      })

      const stagingIds = new Map<number, string | number>()
      for (const plan of plans) {
        const staging = await payload.create({
          collection: 'staging-customer-records',
          data: {
            importJob: importJobId,
            sourceFile: storedFileId,
            rowNo: plan.rowNo,
            rawPayload: plan.raw,
            normalizedPayload: plan.normalized,
            validationStatus: plan.errors.length > 0 ? 'invalid' : 'valid',
            validationErrors: plan.errors,
            dedupeKey: plan.dedupeKey,
          },
          overrideAccess: true,
        })
        stagingIds.set(plan.rowNo, staging.id)
      }

      let created = 0
      let updated = 0
      const issues: Array<{ rowNo: number; message: string }> = []
      for (const plan of plans) {
        if (plan.errors.length > 0) {
          for (const error of plan.errors) issues.push({ rowNo: plan.rowNo, message: error.message })
          continue
        }
        try {
          if (plan.action === 'update' && plan.targetId) {
            await payload.update({ collection: 'customers', id: plan.targetId, data: plan.data as never, overrideAccess: true })
            updated += 1
          } else {
            await payload.create({ collection: 'customers', data: plan.data as never, overrideAccess: true })
            created += 1
          }
          const stagingId = stagingIds.get(plan.rowNo)
          if (stagingId !== undefined) {
            await payload.update({ collection: 'staging-customer-records', id: stagingId, data: { validationStatus: 'committed' }, overrideAccess: true })
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          issues.push({ rowNo: plan.rowNo, message })
          const stagingId = stagingIds.get(plan.rowNo)
          if (stagingId !== undefined) {
            await payload
              .update({
                collection: 'staging-customer-records',
                id: stagingId,
                data: { validationStatus: 'invalid', validationErrors: [...plan.errors, { message }] },
                overrideAccess: true,
              })
              .catch(() => undefined)
          }
        }
      }

      const invalid = records.length - created - updated
      const finalStats = {
        total: records.length,
        created,
        updated,
        committed: created + updated,
        invalid,
        issues: issues.slice(0, 50),
      }
      await markImportCompleted(importJobId, finalStats)
      if (created + updated > 0) {
        await recordAudit(payload, {
          actor: relationId(job.data.triggeredBy) || String(job.data.triggeredBy ?? ''),
          module: 'master-data',
          action: 'import_customers',
          targetType: 'customers',
          targetId: importJobId,
          afterData: { total: finalStats.total, created, updated, invalid },
        }).catch(() => undefined)
      }
      return finalStats
    } finally {
      await materialized.cleanup()
    }
  } catch (error) {
    await markImportFailed(importJobId, error, job.attemptsMade + 1)
    throw error
  }
}
