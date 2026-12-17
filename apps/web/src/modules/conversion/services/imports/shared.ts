import { mkdtemp, rm, writeFile } from 'fs/promises'
import os from 'os'
import path from 'path'

import type { Payload } from 'payload'

import { getPayloadClient } from '@/lib/payload'
import { getObjectBuffer } from '@/lib/storage/objectStorage'

// P1-04 非 BOM 导入（rule/truth/material）共用：从对象存储取文件落临时盘
// cleanup：调用方在 finally 中执行，避免临时目录堆积（P2-04）
export const materializeStoredFile = async (
  payload: Payload,
  storedFileId: string,
): Promise<{
  tempFile: string
  sha256: string
  originalFilename: string
  cleanup: () => Promise<void>
}> => {
  const storedFile = await payload.findByID({ collection: 'stored-files', id: storedFileId, overrideAccess: true })
  const buffer = await getObjectBuffer(storedFile.bucket, storedFile.storageKey)
  const tempDir = await mkdtemp(path.join(os.tmpdir(), 'autobom-import-'))
  const tempFile = path.join(tempDir, storedFile.originalFilename)
  await writeFile(tempFile, buffer)
  return {
    tempFile,
    sha256: storedFile.sha256,
    originalFilename: storedFile.originalFilename,
    cleanup: () => rm(tempDir, { recursive: true, force: true }).catch(() => undefined),
  }
}

// 限并发写入在平台层（lib/db/boundedWrites.ts）：价格数据导入（报价模块）也要用它。这里原样转出，已有的引用不用改
export { mapInChunks, MAX_PARALLEL_WRITES } from '@/lib/db/boundedWrites'

export const markImportRunning = async (importJobId: string) => {
  const payload = await getPayloadClient()
  await payload.update({ collection: 'import-jobs', id: importJobId, data: { status: 'running' }, overrideAccess: true })
}

// extra：随完成一起写进任务的字段。规则导入用它写 rollbackable——能不能回滚要到这一步才知道
// （同文件重复导入会复用已有的版本，没有新建任何东西，也就没有可撤销的）
export const markImportCompleted = async (importJobId: string, finalStats: Record<string, unknown>, extra: { rollbackable?: boolean } = {}) => {
  const payload = await getPayloadClient()
  await payload.update({
    collection: 'import-jobs',
    id: importJobId,
    data: { status: 'completed', finalStats, ...extra },
    overrideAccess: true,
  })
}

// 失败回写：追加 errorDetails，不掩盖原始异常
export const markImportFailed = async (importJobId: string, error: unknown, attempt?: number) => {
  const payload = await getPayloadClient()
  const err = error instanceof Error ? error : new Error(String(error))
  const previous = await payload
    .findByID({ collection: 'import-jobs', id: importJobId, overrideAccess: true })
    .catch(() => null)
  const previousErrors = Array.isArray(previous?.errorDetails) ? previous.errorDetails : []
  await payload
    .update({
      collection: 'import-jobs',
      id: importJobId,
      data: {
        status: 'failed',
        errorDetails: [
          ...previousErrors,
          { message: err.message, name: err.name, stack: err.stack?.slice(0, 2000), attempt, at: new Date().toISOString() },
        ],
      },
      overrideAccess: true,
    })
    .catch(() => undefined)
}

// 结构化 JSON 来源的 BOM（Headless API 的落库与异步转化）在 stored-files 里的 MIME。
// 导入 Worker 按它分流：JSON 不解析表格，行已经在文件里，直接进入与 Excel 相同的后续流水线（v0.34.0）
export const JSON_BOM_SOURCE_MIME = 'application/json'
