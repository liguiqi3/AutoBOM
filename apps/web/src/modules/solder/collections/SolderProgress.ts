import type { CollectionConfig, Where } from 'payload'

import { can, type Actor } from '@/lib/access/policy'
import { L, N } from '@/lib/payload/labels'

// 焊接进度（清单第 194 节，BOM焊接）：每个账号对每块板子的已焊位号，一行一个人一块板（board + user）。
// 进度不是业务凭证：不需要留历史，勾了就是勾了——所以整行更新（done 整个数组覆盖），不按「不覆盖历史」
// 的口径追加记录；删板子时随板子一起删（见 boards.ts 的 deleteBoard）。
// 写入经 modules/solder/services/progress.ts：先查 (board, user) 的行，有就 update、没有就 create（幂等）；
// REST 与后台表单只读，避免绕过「只写自己的进度」这条规则
export const SolderProgress: CollectionConfig = {
  slug: 'solder-progress',
  labels: N('焊接进度', 'Solder progress', 'Solder progress'),
  defaultSort: '-updatedAt',
  admin: {
    useAsTitle: 'board',
    group: L('转化', 'Conversion'),
    defaultColumns: ['board', 'user', 'updatedAt'],
    hidden: ({ user }) => !can(user, 'solder.read'),
  },
  access: {
    // 只看自己的进度（别人的进度是别人的工作记录）；板子本身能不能看由 solder-boards 那边把守
    read: ({ req }: { req: { user?: Actor } }): Where | boolean => {
      const user = req.user
      if (!user || !can(user, 'solder.read') || user.id === undefined) return false
      return { user: { equals: user.id } }
    },
    create: () => false,
    update: () => false,
    delete: () => false,
  },
  fields: [
    { name: 'board', label: L('焊接板', 'Solder board'), type: 'relationship', relationTo: 'solder-boards', required: true, index: true },
    { name: 'user', label: L('账号', 'User'), type: 'relationship', relationTo: 'users', required: true, index: true },
    // 已焊位号清单（字符串数组）。board + user 唯一由服务保证（先查后写）；并发下最坏是写出两行，下次保存会合并回去
    { name: 'done', label: L('已焊位号', 'Done refs'), type: 'json' },
  ],
}
