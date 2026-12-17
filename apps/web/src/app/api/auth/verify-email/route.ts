import { z } from 'zod'

import { consumeEmailVerificationCode } from '@/lib/auth/verificationCode'
import { getPayloadClient } from '@/lib/payload'
import { handleRouteError, jsonError, jsonOk, parseRequestJSON } from '@/lib/utils/http'

export const runtime = 'nodejs'

const verifyEmailSchema = z.object({
  email: z.string().email('邮箱格式不正确'),
  code: z.string().length(6, '验证码为 6 位'),
})

// P0-03：邮箱验证激活（PRD §7.2 第 4-5 步）——验证通过后激活账号
export const POST = async (request: Request) => {
  try {
    const data = verifyEmailSchema.parse(await parseRequestJSON(request))
    const payload = await getPayloadClient()

    const found = await payload.find({
      collection: 'users',
      where: { email: { equals: data.email } },
      limit: 1,
      overrideAccess: true,
    })
    const user = found.docs[0]
    if (!user) return jsonError('账号不存在。', 404)
    if (user.emailVerifiedAt) return jsonOk({ alreadyVerified: true })

    const consumed = await consumeEmailVerificationCode(payload, {
      email: data.email,
      code: data.code,
      purpose: 'register',
    })
    if (!consumed.ok) return jsonError(consumed.message, 422)

    await payload.update({
      collection: 'users',
      id: user.id,
      data: {
        emailVerifiedAt: new Date().toISOString(),
        ...(user.status === 'pending_verification' ? { status: 'active' } : {}),
      },
      overrideAccess: true,
    })

    return jsonOk({ verified: true })
  } catch (error) {
    return handleRouteError(error, undefined, request)
  }
}
