import { headers as getHeaders } from 'next/headers'
import { mkdtemp, rm, writeFile } from 'fs/promises'
import os from 'os'
import path from 'path'

import { isSupportedWorkbookExtension, workbookExtensionLabel } from '@autobom/importers/shared/workbook-support'

import { can, deniedMessage } from '@/lib/access/policy'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk } from '@/lib/utils/http'
import { CompareFileError, compareFileResponse, createFilesSession, diffCompareFiles, parseCompareFile } from '@/modules/bom'

export const runtime = 'nodejs'
export const maxDuration = 60

const maxBytes = Number(process.env.BOM_UPLOAD_MAX_BYTES || 50 * 1024 * 1024)

// 两个上传文件的对比（清单第 188 节）：POST /api/bom/compare/files，multipart 的 left（旧 / 原始）与 right（新 / 转换后）。
// 先校验是不是 BOM，再对比。不带 save 时文件只在临时目录里解析，不进对象存储、不建任务；
// 带 save=1 时（清单第 191 节）另建一条对比记录：两个文件存进对象存储、结果与之后的取舍都保存，响应里带 sessionId 与 session。
// 与上传预览同一口径：要「BOM：上传转化」权限点（bom.import），先判权限再看内容。校验没过时响应里带 side，说明是哪一侧的文件
export const POST = async (request: Request) => {
  let tempDir = ''
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录后再对比 BOM 文件。', 401)
    if (!can(auth.user, 'bom.import')) return jsonError(deniedMessage('bom.import'), 403)

    const formData = await request.formData()
    const left = formData.get('left')
    const right = formData.get('right')
    const save = formData.get('save') === '1'
    if (!(left instanceof File) || !(right instanceof File)) return jsonError('请选择左右两个 BOM 文件。', 422)
    for (const file of [left, right]) {
      if (!isSupportedWorkbookExtension(file.name)) return jsonError(`仅支持 ${workbookExtensionLabel} BOM 文件。`, 422)
      if (file.size <= 0) return jsonError('上传文件为空。', 422)
      if (file.size > maxBytes) return jsonError(`文件超过大小限制：${Math.round(maxBytes / 1024 / 1024)} MB。`, 413)
    }

    tempDir = await mkdtemp(path.join(os.tmpdir(), 'autobom-compare-'))
    // 临时文件名只保留安全的字符（与上传接口清洗文件名的做法一致，避免平台差异）；前面加上左右，两个文件同名时也不会互相覆盖
    const tempPath = async (file: File, side: 'left' | 'right') => {
      const buffer = Buffer.from(await file.arrayBuffer())
      const safeName = path.basename(file.name).replace(/[^\w.\-]/g, '_') || 'bom.xlsx'
      const target = path.join(tempDir, `${side}-${safeName}`)
      await writeFile(target, buffer)
      return { target, buffer }
    }
    // 左侧先校验：两侧都有问题时先说左侧
    const leftFile = await tempPath(left, 'left')
    const rightFile = await tempPath(right, 'right')
    const parsedLeft = await parseCompareFile(leftFile.target, 'left', left.name)
    const parsedRight = await parseCompareFile(rightFile.target, 'right', right.name)
    const diff = diffCompareFiles(parsedLeft, parsedRight)
    if (!save) return jsonOk(compareFileResponse(parsedLeft, parsedRight, diff))
    const session = await createFilesSession(payload, {
      left: { ...parsedLeft, buffer: leftFile.buffer },
      right: { ...parsedRight, buffer: rightFile.buffer },
      diff,
      user: auth.user,
    })
    return jsonOk({ ...compareFileResponse(parsedLeft, parsedRight, diff), sessionId: session.id, session })
  } catch (error) {
    if (error instanceof CompareFileError) return jsonError(error.message, error.status, undefined, undefined, { extra: { side: error.side } })
    return handleRouteError(error, undefined, request)
  } finally {
    if (tempDir) await rm(tempDir, { recursive: true, force: true }).catch(() => undefined)
  }
}
