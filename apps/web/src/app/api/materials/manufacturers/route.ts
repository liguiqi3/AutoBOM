import { headers as getHeaders } from 'next/headers'
import type { Where } from 'payload'
import { z } from 'zod'

import { can, deniedMessage } from '@/lib/access/policy'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk } from '@/lib/utils/http'

export const runtime = 'nodejs'

const createManufacturerSchema = z.object({
  code: z.string().trim().min(1).max(80),
  name: z.string().trim().min(1).max(160),
  aliases: z.array(z.string().trim().min(1)).optional(),
  country: z.string().trim().max(80).optional(),
  website: z.string().trim().max(240).optional(),
  tier: z.enum(['preferred', 'standard', 'restricted']).optional(),
  notes: z.string().max(1000).optional(),
})

export const GET = async (request: Request) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录后查看制造商。', 401)
    if (!can(auth.user, 'materials.read')) return jsonError(deniedMessage('materials.read'), 403)
    const url = new URL(request.url)
    const q = url.searchParams.get('q')?.trim() || ''
    const tier = url.searchParams.get('tier')?.trim() || ''
    const clauses: Where[] = []
    if (tier && ['preferred', 'standard', 'restricted'].includes(tier)) clauses.push({ tier: { equals: tier } })
    if (q) clauses.push({ or: [{ name: { contains: q } }, { code: { contains: q } }] })
    const res = await payload.find({
      collection: 'manufacturers',
      where: clauses.length > 0 ? { and: clauses } : undefined,
      sort: 'name',
      limit: 200,
      user: auth.user,
      overrideAccess: false,
    })
    return jsonOk({ manufacturers: res.docs, total: res.totalDocs })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}

export const POST = async (request: Request) => {
  try {
    const payload = await getPayloadClient()
    const auth = await payload.auth({ headers: await getHeaders() })
    if (!auth.user) return jsonError('请先登录后再维护制造商。', 401)
    if (!can(auth.user, 'materials.write')) return jsonError(deniedMessage('materials.write'), 403)
    const body = createManufacturerSchema.parse(await request.json().catch(() => ({})))
    const created = await payload.create({
      collection: 'manufacturers',
      data: {
        code: body.code,
        name: body.name,
        aliases: body.aliases ?? [],
        country: body.country,
        website: body.website,
        tier: body.tier ?? 'standard',
        isActive: true,
        notes: body.notes,
      },
      user: auth.user,
      overrideAccess: false,
    })
    return jsonOk({ manufacturer: created }, { status: 201 })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
