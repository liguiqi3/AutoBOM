import { mkdtemp, rm, writeFile } from 'fs/promises'
import os from 'os'
import path from 'path'

import { NextResponse } from 'next/server'
import { z } from 'zod'

import { isSupportedWorkbookExtension, workbookExtensionLabel } from '@autobom/importers/shared/workbook-support'

import { localeOfRequest } from '@/i18n/server'
import { getPayloadClient } from '@/lib/payload'
import { rateLimitHeaders } from '@/lib/security/rateLimit'
import { handleRouteError, jsonError } from '@/lib/utils/http'
import { CompareFileError, compareFileResponse, createCompareFilesWorkbook, createFilesSession, diffCompareFiles, parseCompareChoices, parseCompareFile } from '@/modules/bom'
import { authenticateV1Request, recordAudit } from '@/modules/platform'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const maxUploadBytes = Number(process.env.BOM_UPLOAD_MAX_BYTES || 50 * 1024 * 1024)

const formatSchema = z.object({ format: z.enum(['json', 'xlsx']).default('json') })

// 两个上传文件的对比（清单第 194 节）：POST /api/v1/boms/compare/files，multipart/form-data，
// left（旧 / 原始）与 right（新 / 转换后）两个文件，选项与应用里「两个文件对比」一致：
//   save=1        另建一条对比记录（两个文件存进对象存储、结果与之后的取舍都保存），响应里带 sessionId 与 session；
//   format=xlsx   （或 Accept 头要 xlsx）回合并结果的 Excel：decisions 里带页面上定好的取舍
//                 （JSON：行标识 → base 保留左侧 / target 采用右侧），还有没定的差异时 422。
// 校验与解析走 bomImporter 同一条路径，与应用接口回的结构一致（left / right 的元信息加 diff，统计在 diff.summary）。
// 作用域：JSON 要 boms:write（与应用同一口径：要「BOM：上传转化」权限点，先判权限再看内容）；Excel 另需
// deliveries:write（「BOM：导出」）。校验没过时响应里带 side，说明是哪一侧的文件
export async function POST(request: Request) {
  let tempDir = ''
  // 限流头提到 try 外声明：catch 里给带 side 的 422 也要带上（鉴权之后才有值，CompareFileError 只会在这之后抛出）
  let headers: Record<string, string> | undefined
  try {
    const payload = await getPayloadClient()
    const url = new URL(request.url)
    const { format } = formatSchema.parse({ format: url.searchParams.get('format') || undefined })
    const accept = request.headers.get('accept') || ''
    const asExcel = format === 'xlsx' || accept.includes(XLSX)
    const auth = await authenticateV1Request(payload, request, asExcel ? ['boms:write', 'deliveries:write'] : 'boms:write')
    headers = rateLimitHeaders(auth.rateLimit)

    // 请求体不是 multipart/form-data（例如直接发了 JSON）时读不出表单：按 422 回一句读得懂的，不让它变成 500
    // （这里是 left / right 两个字段，不用导入路由「缺少 file 字段」那句旧文案）
    let formData: FormData
    try {
      formData = await request.formData()
    } catch {
      return jsonError('缺少 left / right 字段（请使用 multipart/form-data 上传两个 Excel BOM）。', 422, undefined, undefined, { headers })
    }
    const left = formData.get('left')
    const right = formData.get('right')
    const save = formData.get('save') === '1'
    if (!(left instanceof File) || !(right instanceof File)) {
      return jsonError('请选择左右两个 BOM 文件。', 422, undefined, undefined, { headers })
    }
    for (const file of [left, right]) {
      if (!isSupportedWorkbookExtension(file.name)) return jsonError(`仅支持 ${workbookExtensionLabel} BOM 文件。`, 422, undefined, undefined, { headers })
      if (file.size <= 0) return jsonError('上传文件为空。', 422, undefined, undefined, { headers })
      if (file.size > maxUploadBytes) return jsonError(`文件超过大小限制：${Math.round(maxUploadBytes / 1024 / 1024)} MB。`, 413, undefined, undefined, { headers })
    }

    tempDir = await mkdtemp(path.join(os.tmpdir(), 'autobom-compare-v1-'))
    // 临时文件名只保留安全的字符（与上传接口清洗文件名的做法一致）；前面加上左右，两个文件同名时也不会互相覆盖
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

    if (asExcel) {
      const choices = parseCompareChoices(String(formData.get('decisions') || ''))
      const workbook = await createCompareFilesWorkbook({
        left: parsedLeft,
        right: parsedRight,
        diff,
        choices,
        locale: await localeOfRequest(request),
      })
      await recordAudit(payload, {
        actor: auth.actor.id ? String(auth.actor.id) : null,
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
          filename: workbook.filename,
        },
      })
      return new Response(new Uint8Array(workbook.buffer), {
        status: 200,
        headers: {
          ...headers,
          'Content-Type': XLSX,
          'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(workbook.filename)}`,
          'Cache-Control': 'no-store',
        },
      })
    }

    if (!save) {
      return NextResponse.json({ success: true, data: compareFileResponse(parsedLeft, parsedRight, diff) }, { headers })
    }
    const session = await createFilesSession(payload, {
      left: { ...parsedLeft, buffer: leftFile.buffer },
      right: { ...parsedRight, buffer: rightFile.buffer },
      diff,
      user: auth.actor,
    })
    return NextResponse.json(
      { success: true, data: { ...compareFileResponse(parsedLeft, parsedRight, diff), sessionId: session.id, session } },
      { headers },
    )
  } catch (error) {
    // 校验没过：响应里带 side，说明是哪一侧的文件（与应用接口一致）
    if (error instanceof CompareFileError) return jsonError(error.message, error.status, undefined, undefined, { headers, extra: { side: error.side } })
    return handleRouteError(error, undefined, request)
  } finally {
    if (tempDir) await rm(tempDir, { recursive: true, force: true }).catch(() => undefined)
  }
}
