import { NextResponse } from 'next/server'

import { buildOpenApiSpec } from '@/lib/openapi/spec'
import { handleRouteError } from '@/lib/utils/http'

export const dynamic = 'force-dynamic'

export async function GET(request: Request) {
  try {
    const spec = buildOpenApiSpec(process.env.PAYLOAD_SERVER_URL)
    return NextResponse.json(spec, {
      headers: { 'Cache-Control': 'public, max-age=60' },
    })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
