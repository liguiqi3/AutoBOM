import { headers as getHeaders } from 'next/headers'

import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk } from '@/lib/utils/http'
import {
  LIBRARY_BACKUP_INVALID,
  LIBRARY_BACKUP_MAX_BYTES,
  LIBRARY_BACKUP_TOO_LARGE,
  exportLibrariesBackup,
  restoreLibrariesBackup,
} from '@/modules/materials'

export const runtime = 'nodejs'

// 物料库的备份与恢复（清单第 208 节，数据自服务）：
//   GET  把当前账号自己建立的私有物料库整体导出成一份 JSON 备份（名称、说明与每只物料的完整数据）；
//   POST 上传一份 JSON 备份（请求体直接是备份 JSON，或 multipart 字段 file），恢复成新的私有库；同名内容不同的加序号，
//        同一份备份再恢复一次跳过（幂等）。系统库与共享给自己的库不在备份里。要「物料库：自建维护」
export const GET = async (request: Request) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录。', 401)
    const { backup, filename } = await exportLibrariesBackup(payload, { user: auth.user })
    return new Response(JSON.stringify(backup, null, 2), {
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="material-libraries-backup.json"; filename*=UTF-8''${encodeURIComponent(filename)}`,
        'Cache-Control': 'private, no-store',
      },
    })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}

export const POST = async (request: Request) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录。', 401)
    let text = ''
    let filename = 'material-libraries-backup.json'
    const contentType = request.headers.get('content-type') || ''
    if (contentType.includes('multipart/form-data')) {
      let formData: FormData
      try {
        formData = await request.formData()
      } catch {
        return jsonError('请使用 multipart/form-data 上传备份文件（字段 file）。', 422)
      }
      const file = formData.get('file')
      if (!(file instanceof File)) return jsonError('缺少 file 字段（请使用 multipart/form-data 上传备份文件）。', 422)
      if (file.size > LIBRARY_BACKUP_MAX_BYTES) return jsonError(LIBRARY_BACKUP_TOO_LARGE, 413)
      filename = file.name || filename
      text = await file.text()
    } else {
      text = await request.text()
      if (Buffer.byteLength(text, 'utf8') > LIBRARY_BACKUP_MAX_BYTES) return jsonError(LIBRARY_BACKUP_TOO_LARGE, 413)
    }
    let backup: unknown
    try {
      backup = JSON.parse(text)
    } catch {
      return jsonError(LIBRARY_BACKUP_INVALID, 422)
    }
    return jsonOk(await restoreLibrariesBackup(payload, { user: auth.user, backup, filename }))
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
