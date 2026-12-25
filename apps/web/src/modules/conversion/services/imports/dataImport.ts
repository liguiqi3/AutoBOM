import { APIError } from 'payload'
import type { Payload } from 'payload'

import { isSupportedWorkbookExtension } from '@autobom/importers/shared/workbook-support'

import { can, deniedMessage } from '@/lib/access/policy'
import type { Permission } from '@/lib/access/permissions'
import { runInTransaction } from '@/lib/payload/transaction'
import { enqueueInTransaction, flushOutboxById } from '@/lib/queue/outbox'
import { getImportQueue } from '@/lib/queue/queues'
import { putObject } from '@/lib/storage/objectStorage'
import type { StoredFile, User } from '@/payload-types'

import { ensureStoredFileRecord } from '@/lib/storage/storedFiles'
import { SYSTEM_MATERIAL_LIBRARY_ID, canImportIntoLibrary, resolveMaterialLibrary } from '@/modules/materials'
import type { MaterialLibrary } from '@/payload-types'

// 后台数据导入（PRD §6.2.12）：规则库 JSON、真值表、物料库与价格数据 Excel 上传后入队，由 Worker 导入。
// 接口层只负责解析 multipart，核对、落文件、建任务、入队都在这里

export const DATA_IMPORTS = {
  rule_import: { queue: 'rule-import', sourceType: 'rules', acceptJson: true },
  truth_import: { queue: 'truth-import', sourceType: 'truth', acceptJson: false },
  material_import: { queue: 'material-import', sourceType: 'materials', acceptJson: false },
  // 价格数据（v0.44.0）：价格是敏感数据，除了导入任务的权限点，还要能维护价格
  price_import: { queue: 'price-import', sourceType: 'prices', acceptJson: false, permission: 'prices.manage' },
  // 客户列表导入（v2.35.0）：除了导入任务的权限点，还要能维护客户
  customer_import: { queue: 'customer-import', sourceType: 'customers', acceptJson: false },
} as const
export type DataImportType = keyof typeof DATA_IMPORTS

// 某一类导入除了「导入任务」之外还要的权限点（价格是敏感数据）。上传与重试用同一个口径
export const dataImportPermission = (jobType: string): Permission | null => {
  const config = DATA_IMPORTS[jobType as DataImportType]
  return config && 'permission' in config ? config.permission : null
}

const maxUploadBytes = () => Number(process.env.BOM_UPLOAD_MAX_BYTES || 200 * 1024 * 1024)

export type DataImportInput = {
  jobType: string
  // 上传的文件；没有带文件时为 null（原因由这里报，顺序与原先的接口一致：先权限、再类型、再文件）
  file: File | null
  user: User
  // 物料导入的目标物料库（清单第 205 节）；没有时是系统库。往账号自建的私有库里导入要的是「物料库：自建维护」
  materialLibraryId?: string | null
}

export type DataImportResult = {
  importJobId: string
  storedFileId: string
  status: string
  // 同一个文件在队列保留期内已经提交过：不再重复执行，也不新建任务，返回上一次的那条任务
  duplicate: boolean
}

export const requestDataImport = async (payload: Payload, { jobType, file, user, materialLibraryId }: DataImportInput): Promise<DataImportResult> => {
  const type = jobType as DataImportType
  const config = DATA_IMPORTS[type]
  if (!config) throw new APIError('不支持的导入类型。', 422)
  const permission = dataImportPermission(type)
  if (permission && !can(user, permission)) throw new APIError(deniedMessage(permission), 403)
  // 物料导入的权限还可能是共享来的角色（没有「数据导入」、也没有「物料库：自建维护」但被共享为 importer / manager），
  // 留到目标库核对时一起判；别的导入类型一律要「数据导入」
  if (type !== 'material_import' && !can(user, 'jobs.import')) throw new APIError(deniedMessage('jobs.import'), 403)
  if (type === 'customer_import' && !can(user, 'customers.write')) throw new APIError(deniedMessage('customers.write'), 403)
  if (!file) throw new APIError('请选择导入文件。', 422)
  if (file.size <= 0) throw new APIError('上传文件为空。', 422)
  const max = maxUploadBytes()
  if (file.size > max) throw new APIError(`文件超过大小限制：${Math.round(max / 1024 / 1024)} MB。`, 413)
  if (config.acceptJson) {
    if (!file.name.toLowerCase().endsWith('.json')) throw new APIError('规则导入仅支持 .json 文件。', 422)
  } else if (!isSupportedWorkbookExtension(file.name)) {
    throw new APIError('仅支持 .xlsx / .xlsm 文件。', 422)
  }

  // 物料导入的目标库与权限：给了就核对用得了（系统库、自己的私有库或共享给自己的库），没给是系统库。
  // 能不能往这个库里导由 canImportIntoLibrary 判定（系统库要「数据导入」；私有库还认建立人、importer / manager 成员）。
  // 别的导入类型要「数据导入」
  let library: MaterialLibrary | null = null
  if (type === 'material_import') {
    library = await resolveMaterialLibrary(payload, { user, libraryId: materialLibraryId })
    if (!(await canImportIntoLibrary(payload, user, library))) throw new APIError(deniedMessage('jobs.import'), 403)
  }

  const buffer = Buffer.from(await file.arrayBuffer())
  const stored = await putObject({ type: config.sourceType, originalFilename: file.name, buffer, contentType: file.type })
  // 同日重传同文件复用既有 stored-files 记录（storageKey 唯一）
  const storedFile = (await ensureStoredFileRecord(payload, {
    storageKey: stored.storageKey,
    filename: stored.filename,
    originalFilename: file.name,
    mimeType: file.type || 'application/octet-stream',
    size: stored.size,
    sha256: stored.sha256,
    bucket: stored.bucket,
    uploadedBy: String(user.id),
    sourceType: config.sourceType,
  })) as StoredFile

  const queue = getImportQueue()
  // 队列任务的 ID 由「导入类型 + 文件哈希」构成：同一个文件在队列保留期内只执行一次。
  // 已经在队列里时不能再建一条任务记录——那条记录没有人处理，会永远停在「排队中」
  // 同一个文件可以导进不同的私有库：任务编号把库也带上。系统库（与别的导入类型）的编号与以前相同
  const libraryScope = library && String(library.id) !== SYSTEM_MATERIAL_LIBRARY_ID ? `${library.id}-` : ''
  const jobId = `${config.queue}-${libraryScope}${stored.sha256}`
  const existing = await queue.getJob(jobId).catch(() => null)
  const previousImportJobId = existing ? (existing.data as { importJobId?: unknown } | undefined)?.importJobId : undefined
  if (typeof previousImportJobId === 'string') {
    const previous = await payload.findByID({ collection: 'import-jobs', id: previousImportJobId, depth: 0, overrideAccess: true }).catch(() => null)
    if (previous) return { importJobId: previous.id, storedFileId: storedFile.id, status: previous.status, duplicate: true }
  }

  const { importJob, outboxId } = await runInTransaction(payload, async (req) => {
    const createdJob = await payload.create({
      collection: 'import-jobs',
      data: {
        jobType: type,
        sourceFile: storedFile.id,
        sourceHash: stored.sha256,
        status: 'queued',
        retryCount: 0,
        triggeredBy: user.id,
        ...(library ? { library: String(library.id) } : {}),
      },
      user,
      req,
      overrideAccess: true,
    })
    const queuedOutboxId = await enqueueInTransaction(payload, req, {
      queue: 'import-queue',
      jobName: config.queue,
      jobId,
      data: { importJobId: createdJob.id, storedFileId: storedFile.id, triggeredBy: String(user.id), ...(library ? { libraryId: String(library.id) } : {}) },
    })
    return { importJob: createdJob, outboxId: queuedOutboxId }
  })
  await flushOutboxById(outboxId)
  return { importJobId: importJob.id, storedFileId: storedFile.id, status: 'queued', duplicate: false }
}
