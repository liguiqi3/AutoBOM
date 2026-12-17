import type { Payload } from 'payload'

import type { StoredFile } from '@/payload-types'

export type EnsureStoredFileInput = {
  storageKey: string
  filename: string
  originalFilename: string
  mimeType: string
  size: number
  sha256: string
  bucket: string
  uploadedBy?: string
  sourceType: StoredFile['sourceType']
}

// 文件库（stored-files）的登记入口：写进对象存储的每个对象都在这里登记一条记录，别的记录只引用文件库、不直接认对象。
// 放在平台层是因为各业务模块都要用（BOM 的转化导出、报价导出、交付包、各类导入），它们之间不能互相引用。
//
// 对象存储 key 由 sha256 + 文件名 + 日期决定，而 storageKey 唯一：同一天写入内容与文件名都相同的对象会命中同一个 key。
// 导出就是这种情况——生成的工作簿里带着创建时间（精确到秒），同一秒内、内容相同的两次导出字节完全相同；
// 导入任务在提交之后被队列重跑时，自动导出正好落在这一秒里。所以先按 key 查已有记录，有就复用，没有才新建。
// 复用意味着一条记录可能被多处引用：要删记录的地方得先确认没有别人还在用（导入回滚见 conversion/services/jobs/rollback.ts）
export const ensureStoredFileRecord = async (payload: Payload, input: EnsureStoredFileInput): Promise<StoredFile> => {
  const existing = await payload.find({
    collection: 'stored-files',
    where: { storageKey: { equals: input.storageKey } },
    limit: 1,
    overrideAccess: true,
  })
  if (existing.docs[0]) return existing.docs[0]
  try {
    return await payload.create({ collection: 'stored-files', data: input, overrideAccess: true })
  } catch (error) {
    // 两处同时登记同一个 key 时，后到的会撞上唯一约束：把先到的那条取回来，调用方照常继续
    const raced = await payload
      .find({ collection: 'stored-files', where: { storageKey: { equals: input.storageKey } }, limit: 1, overrideAccess: true })
      .catch(() => null)
    if (raced?.docs[0]) return raced.docs[0]
    throw error
  }
}
