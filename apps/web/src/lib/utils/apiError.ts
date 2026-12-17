// 从接口返回的报错体里取出给人看的原因。
// 应用自己的接口是 { success, message }；Payload 的 REST 把校验与钩子给出的原因放在 errors 里，取第一条。
// 两边的页面都可能用到，所以这里不依赖任何服务端模块
export const apiErrorMessage = (body: unknown, fallback: string): string => {
  if (body && typeof body === 'object') {
    const errors = 'errors' in body ? body.errors : undefined
    if (Array.isArray(errors)) {
      const first = errors.find((item) => item && typeof item === 'object' && typeof item.message === 'string' && item.message)
      if (first) return first.message
    }
    if ('message' in body && typeof body.message === 'string' && body.message) return body.message
  }
  return fallback
}
