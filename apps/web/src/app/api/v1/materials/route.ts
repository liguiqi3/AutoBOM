import { NextResponse } from 'next/server'
import type { Where } from 'payload'

import { getPayloadClient } from '@/lib/payload'
import { rateLimitHeaders } from '@/lib/security/rateLimit'
import { handleRouteError } from '@/lib/utils/http'
import { resolveMaterialLibrary } from '@/modules/materials'
import { authenticateV1Request } from '@/modules/platform'

export const dynamic = 'force-dynamic'

export async function GET(request: Request) {
  try {
    const payload = await getPayloadClient()
    const auth = await authenticateV1Request(payload, request, 'materials:read')
    const url = new URL(request.url)
    const q = url.searchParams.get('q')?.trim() || ''
    const category = url.searchParams.get('category')?.trim() || ''
    // 物料库（清单第 206 节）：只列这个库里的物料；用不了 403、不存在 422（不给时按账号的读权限范围列）
    const libraryId = url.searchParams.get('libraryId')?.trim() || ''
    const page = Math.max(1, Number(url.searchParams.get('page') || 1))
    const limit = Math.max(1, Math.min(100, Number(url.searchParams.get('limit') || 20)))

    const clauses: Where[] = []
    if (libraryId) {
      const library = await resolveMaterialLibrary(payload, { user: auth.actor, libraryId })
      clauses.push({ library: { equals: String(library.id) } })
    }
    if (category) clauses.push({ category: { equals: category } })
    if (q) {
      clauses.push({
        or: [
          { materialCode: { contains: q } },
          { normalizedName: { contains: q } },
          { manufacturerPN: { contains: q } },
          { manufacturer: { contains: q } },
        ],
      })
    }

    const result = await payload.find({
      collection: 'materials',
      where: clauses.length > 0 ? { and: clauses } : undefined,
      page,
      limit,
      depth: 0,
      sort: 'materialCode',
      // 显式只取对外字段：原编号 legacyCode 不出开放接口（字段级读取本来就只给数据维护，这里再收一道）
      select: {
        materialCode: true,
        normalizedName: true,
        category: true,
        manufacturer: true,
        manufacturerPN: true,
        defaultPackage: true,
        lifecycleStatus: true,
        isActive: true,
        library: true,
      },
      user: auth.actor,
      overrideAccess: false,
    })

    return NextResponse.json(
      {
        success: true,
        data: result.docs.map((m) => ({
          id: String(m.id),
          materialCode: m.materialCode,
          normalizedName: m.normalizedName,
          category: m.category || '',
          manufacturer: m.manufacturer || '',
          manufacturerPN: m.manufacturerPN || '',
          defaultPackage: m.defaultPackage || '',
          lifecycleStatus: m.lifecycleStatus || 'unknown',
          isActive: Boolean(m.isActive),
          libraryId: m.library ? String(m.library) : '',
        })),
        pagination: {
          page: result.page,
          limit: result.limit,
          totalDocs: result.totalDocs,
          totalPages: result.totalPages,
        },
      },
      { headers: rateLimitHeaders(auth.rateLimit) },
    )
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}
