import { NextResponse } from 'next/server'

import { layerNumbersOf } from '@autobom/core'

import { getPayloadClient } from '@/lib/payload'
import { rateLimitHeaders } from '@/lib/security/rateLimit'
import { handleRouteError, jsonError } from '@/lib/utils/http'
import { layerEntriesOf, matchesLayerFilter, parseBomLayerFilter } from '@/modules/bom'
import { authenticateV1Request } from '@/modules/platform'

export const dynamic = 'force-dynamic'

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const payload = await getPayloadClient()
    const auth = await authenticateV1Request(payload, request, 'boms:read')
    const { id } = await context.params
    const url = new URL(request.url)
    const page = Math.max(1, Number(url.searchParams.get('page') || 1))
    const limit = Math.max(1, Math.min(200, Number(url.searchParams.get('limit') || 50)))
    // 按贴装层筛行：层号（顶面是 1、底面是 2，层号最多四位数）或 none（没有写层的行）；给了却认不出按参数不合法处理
    const layerParam = url.searchParams.get('layer')
    const layerFilter = parseBomLayerFilter(layerParam)

    const bom = await payload
      .findByID({
        collection: 'bom-files',
        id,
        depth: 1,
        user: auth.actor,
        overrideAccess: false,
      })
      .catch(() => null)
    if (!bom) {
      return jsonError('BOM 不存在或无权访问。', 404, undefined, undefined, { headers: rateLimitHeaders(auth.rateLimit) })
    }
    if (layerParam !== null && layerFilter === '') {
      return jsonError('请求参数不合法。', 422, undefined, undefined, { headers: rateLimitHeaders(auth.rateLimit) })
    }

    // 行：不按层筛时照常让数据库分页。按层筛时层号是从行上的层文字现算的，数据库不能直接筛——先只取每行的编号与层
    // （轻量读取），筛出这一层的行，切出这一页，再按编号取回这些行
    const rows =
      layerFilter === ''
        ? await payload.find({
            collection: 'bom-rows',
            where: { bomFile: { equals: bom.id } },
            page,
            limit,
            sort: 'rowNo',
            depth: 0,
            user: auth.actor,
            overrideAccess: false,
          })
        : await (async () => {
            const light = await payload.find({
              collection: 'bom-rows',
              where: { bomFile: { equals: bom.id } },
              sort: 'rowNo',
              limit: 0,
              depth: 0,
              select: { id: true, rowNo: true, layer: true },
              user: auth.actor,
              overrideAccess: false,
            })
            const entries = layerEntriesOf(light.docs as Array<{ id: string; rowNo: number; layer?: string | null }>).filter((entry) => matchesLayerFilter(entry, layerFilter))
            const slice = entries.slice((page - 1) * limit, page * limit)
            const docs = slice.length
              ? (
                  await payload.find({
                    collection: 'bom-rows',
                    where: { id: { in: slice.map((entry) => entry.id) } },
                    limit: slice.length,
                    sort: 'rowNo',
                    depth: 0,
                    user: auth.actor,
                    overrideAccess: false,
                  })
                ).docs
              : []
            const byId = new Map(docs.map((doc) => [String(doc.id), doc]))
            return {
              docs: slice.map((entry) => byId.get(entry.id)).filter((doc): doc is NonNullable<typeof doc> => Boolean(doc)),
              page,
              limit,
              totalDocs: entries.length,
              totalPages: Math.max(1, Math.ceil(entries.length / limit)),
            }
          })()

    return NextResponse.json(
      {
        success: true,
        data: {
          id: String(bom.id),
          versionLabel: bom.versionLabel,
          parseStatus: bom.parseStatus,
          lifecycleStatus: bom.lifecycleStatus || 'active',
          rowCount: Number(bom.rowCount || 0),
          createdAt: bom.createdAt,
          rows: rows.docs.map((r) => ({
            id: String(r.id),
            rowNo: r.rowNo,
            refdes: r.refdes || '',
            customerPartNumber: r.customerPartNumber || '',
            manufacturerPN: r.manufacturerPN || '',
            description: r.description || '',
            packageRaw: r.packageRaw || '',
            qty: r.qty ?? null,
            // 贴装层：layer 是行上写的原文，layerNos 是归出来的层号（从小到大；没有层是空数组）
            layer: r.layer || '',
            layerNos: layerNumbersOf(r.layer),
            currentStatus: r.currentStatus,
          })),
        },
        pagination: {
          page: rows.page,
          limit: rows.limit,
          totalDocs: rows.totalDocs,
          totalPages: rows.totalPages,
        },
      },
      { headers: rateLimitHeaders(auth.rateLimit) },
    )
  } catch (err) {
    return handleRouteError(err, undefined, request)
  }
}
