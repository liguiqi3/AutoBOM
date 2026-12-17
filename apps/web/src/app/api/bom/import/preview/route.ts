import { headers as getHeaders } from 'next/headers'
import { mkdtemp, rm, writeFile } from 'fs/promises'
import os from 'os'
import path from 'path'

import { previewBomFile } from '@autobom/importers'
import { importSpecSchema, type ImportSpec } from '@autobom/importers/shared'
import { isSupportedWorkbookExtension, workbookExtensionLabel } from '@autobom/importers/shared/workbook-support'

import { can, canAccessCustomer } from '@/lib/access/policy'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk } from '@/lib/utils/http'

export const runtime = 'nodejs'
export const maxDuration = 60

const maxPreviewBytes = Number(process.env.BOM_UPLOAD_MAX_BYTES || 50 * 1024 * 1024)

// 上传前实时解析预览（v0.18.0）：文件只在临时目录里解析，不进对象存储、不建任务。
// 解析与标准化直接调 bomImporter 的实现，预览看到的就是 Worker 将来导入的。需要「上传 BOM」权限点；
// 带 customerId 时按数据范围校验（客户只用来给出默认配置的建议）
export const POST = async (request: Request) => {
  let tempDir = ''
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录后再预览 BOM。', 401)
    // 与上传接口同一口径：先判权限点再看内容
    if (!can(auth.user, 'bom.import')) return jsonError('当前账号不能上传 BOM。', 403)

    const formData = await request.formData()
    const file = formData.get('file')
    if (!(file instanceof File)) return jsonError('请选择 BOM 文件。', 422)
    if (!isSupportedWorkbookExtension(file.name)) return jsonError(`仅支持 ${workbookExtensionLabel} BOM 文件。`, 422)
    if (file.size <= 0) return jsonError('上传文件为空。', 422)
    if (file.size > maxPreviewBytes) return jsonError(`文件超过大小限制：${Math.round(maxPreviewBytes / 1024 / 1024)} MB。`, 413)

    const customerId = String(formData.get('customerId') || '')
    if (customerId && !canAccessCustomer(auth.user, customerId)) return jsonError('当前账号无权为该客户转化 BOM。', 403)

    const arrangement = String(formData.get('arrangement') || '列')
    const specText = String(formData.get('spec') || '')
    let spec: ImportSpec | undefined
    if (specText) {
      // 规格不合法时按 422 带出第一条原因，设计器按它定位
      let parsedJson: unknown
      try {
        parsedJson = JSON.parse(specText)
      } catch {
        return jsonError('导入规格不是合法的 JSON。', 422)
      }
      const parsedSpec = importSpecSchema.safeParse(parsedJson)
      if (!parsedSpec.success) return jsonError(`导入规格不合法：${parsedSpec.error.issues[0]?.message ?? ''}`, 422)
      spec = parsedSpec.data
    }

    tempDir = await mkdtemp(path.join(os.tmpdir(), 'autobom-preview-'))
    // 临时文件名只保留安全的字符（与上传接口清洗文件名的做法一致，避免平台差异）
    const safeName = path.basename(file.name).replace(/[^\w.\-]/g, '_') || 'bom.xlsx'
    const tempFile = path.join(tempDir, safeName)
    await writeFile(tempFile, Buffer.from(await file.arrayBuffer()))

    const preview = await previewBomFile(tempFile, { arrangement: arrangement as never, spec, limit: 30 })
    return jsonOk({ preview })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  } finally {
    if (tempDir) await rm(tempDir, { recursive: true, force: true }).catch(() => undefined)
  }
}
