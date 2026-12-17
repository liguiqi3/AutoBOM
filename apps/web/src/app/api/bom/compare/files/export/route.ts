import { headers as getHeaders } from 'next/headers'
import { mkdtemp, rm, writeFile } from 'fs/promises'
import os from 'os'
import path from 'path'
import { z } from 'zod'

import { isSupportedWorkbookExtension, workbookExtensionLabel } from '@autobom/importers/shared/workbook-support'

import { localeOfRequest } from '@/i18n/server'
import { can, deniedMessage } from '@/lib/access/policy'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, parseRequestJSON } from '@/lib/utils/http'
import { PublicError } from '@/lib/utils/errors'
import { recordAudit } from '@/modules/platform'
import { CompareFileError, createCompareFilesWorkbook, diffCompareFiles, exportFilesSession, parseCompareFile } from '@/modules/bom'

export const runtime = 'nodejs'
export const maxDuration = 60

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const maxBytes = Number(process.env.BOM_UPLOAD_MAX_BYTES || 50 * 1024 * 1024)
const BAD_CHOICES = '取舍数据不合法，请刷新页面重新选择。'
const sessionIdSchema = z.object({ sessionId: z.string().min(1) })

// 两个上传文件对比之后的合并结果导出（清单第 188 节）：POST /api/bom/compare/files/export，两种请求：
//   JSON { sessionId }（清单第 191 节）：按对比记录里保存的两个文件与取舍合并；
//   multipart：还是那两个文件（left、right）加上页面上定好的取舍（decisions，JSON：行标识 → base 保留左侧 / target 采用右侧）。
// 服务器把两个文件再解析一遍、用核心包的同一个函数合并，所以导出的就是页面上算的那一份；还有没定的差异时拒绝
export const POST = async (request: Request) => {
  let tempDir = ''
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录后再导出对比结果。', 401)
    if (!can(auth.user, 'bom.import')) return jsonError(deniedMessage('bom.import'), 403)
    if (!can(auth.user, 'bom.export')) return jsonError(deniedMessage('bom.export'), 403)

    if ((request.headers.get('content-type') || '').includes('application/json')) {
      const parsed = sessionIdSchema.safeParse(await parseRequestJSON(request))
      if (!parsed.success) return jsonError('请求参数不合法。', 422, parsed.error.flatten())
      const exported = await exportFilesSession(payload, { sessionId: parsed.data.sessionId, user: auth.user, locale: await localeOfRequest(request) })
      await recordAudit(payload, {
        actor: String(auth.user.id),
        module: 'export',
        action: 'export_bom_compare_files',
        targetType: 'compare-sessions',
        targetId: parsed.data.sessionId,
        afterData: {
          leftFile: exported.leftName,
          rightFile: exported.rightName,
          leftRows: exported.leftRows,
          rightRows: exported.rightRows,
          differences: exported.differences,
          filename: exported.filename,
        },
      })
      return new Response(new Uint8Array(exported.buffer), {
        status: 200,
        headers: {
          'Content-Type': XLSX,
          'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(exported.filename)}`,
          'Cache-Control': 'no-store',
        },
      })
    }

    const formData = await request.formData()
    const left = formData.get('left')
    const right = formData.get('right')
    if (!(left instanceof File) || !(right instanceof File)) return jsonError('请选择左右两个 BOM 文件。', 422)
    for (const file of [left, right]) {
      if (!isSupportedWorkbookExtension(file.name)) return jsonError(`仅支持 ${workbookExtensionLabel} BOM 文件。`, 422)
      if (file.size <= 0) return jsonError('上传文件为空。', 422)
      if (file.size > maxBytes) return jsonError(`文件超过大小限制：${Math.round(maxBytes / 1024 / 1024)} MB。`, 413)
    }
    const choices = readChoices(String(formData.get('decisions') || ''))

    tempDir = await mkdtemp(path.join(os.tmpdir(), 'autobom-compare-export-'))
    const tempPath = async (file: File, side: 'left' | 'right') => {
      const safeName = path.basename(file.name).replace(/[^\w.\-]/g, '_') || 'bom.xlsx'
      const target = path.join(tempDir, `${side}-${safeName}`)
      await writeFile(target, Buffer.from(await file.arrayBuffer()))
      return target
    }
    const parsedLeft = await parseCompareFile(await tempPath(left, 'left'), 'left', left.name)
    const parsedRight = await parseCompareFile(await tempPath(right, 'right'), 'right', right.name)
    const diff = diffCompareFiles(parsedLeft, parsedRight)
    const { buffer, filename } = await createCompareFilesWorkbook({
      left: parsedLeft,
      right: parsedRight,
      diff,
      choices,
      locale: await localeOfRequest(request),
    })
    await recordAudit(payload, {
      actor: String(auth.user.id),
      module: 'export',
      action: 'export_bom_compare_files',
      targetType: 'bom-compare-files',
      targetId: 'files',
      afterData: {
        leftFile: left.name,
        rightFile: right.name,
        leftRows: parsedLeft.rowCount,
        rightRows: parsedRight.rowCount,
        differences: diff.summary.changed + diff.summary.refdesMoved + diff.summary.added + diff.summary.removed,
        filename,
      },
    })
    return new Response(new Uint8Array(buffer), {
      status: 200,
      headers: {
        'Content-Type': XLSX,
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
        'Cache-Control': 'no-store',
      },
    })
  } catch (error) {
    if (error instanceof CompareFileError) return jsonError(error.message, error.status, undefined, undefined, { extra: { side: error.side } })
    return handleRouteError(error, undefined, request)
  } finally {
    if (tempDir) await rm(tempDir, { recursive: true, force: true }).catch(() => undefined)
  }
}

// 取舍：对象，键是行标识，值只有 base / target 两种；别的写法一律按不合法处理
const readChoices = (raw: string): Record<string, 'base' | 'target'> => {
  let parsed: unknown
  try {
    parsed = raw ? JSON.parse(raw) : {}
  } catch {
    throw new PublicError(BAD_CHOICES, 422)
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new PublicError(BAD_CHOICES, 422)
  const out: Record<string, 'base' | 'target'> = {}
  for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (value !== 'base' && value !== 'target') throw new PublicError(BAD_CHOICES, 422)
    out[key] = value
  }
  return out
}
