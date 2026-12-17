import type { Payload } from 'payload'

// 用例里按编码取角色记录的 ID：账号关联的是角色记录，不再是编码。
// 内置的四个角色由迁移写入（全新数据库上 pnpm migrate 之后就有），用例不自己造角色
export const roleId = async (payload: Payload, code: string): Promise<string> => {
  const { docs } = await payload.find({ collection: 'roles', where: { code: { equals: code } }, limit: 1, depth: 0, overrideAccess: true })
  if (!docs[0]) throw new Error(`内置角色不存在：${code}（先执行 pnpm migrate）`)
  return String(docs[0].id)
}
