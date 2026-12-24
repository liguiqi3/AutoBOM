import type { CollectionConfig } from 'payload'

import { allow } from '@/lib/access/policy'
import { L, N } from '@/lib/payload/labels'

import { LIBRARY_MEMBER_ROLES } from '../services/libraries'

// 私有物料库的成员（清单第 207 节）：库的建立人可以把库按成员共享出去，三种角色——
//   viewer   只能看与用它匹配（默认）
//   importer 还能往库里导入物料表
//   manager  还能改名改说明、管理成员
// 建立人始终是库的管理者（不写成员行）；系统库不共享（所有人都能用）。成员与角色的判定在 services/libraryMembers.ts，
// 后台里只用来查看，写入统一经服务并留审计
export const MaterialLibraryMembers: CollectionConfig = {
  slug: 'material-library-members',
  labels: N('物料库成员', 'Material library member', 'Material library members'),
  defaultSort: '-createdAt',
  admin: {
    useAsTitle: 'id',
    group: L('主数据', 'Master data'),
    defaultColumns: ['library', 'user', 'role', 'addedBy', 'createdAt'],
    description: L('私有物料库共享给哪些账号、各是什么角色。由库的建立人或管理者在「我的物料库」与接口里维护。', 'Which accounts a private material library is shared with and with what role. Maintained by the library owner or a manager in "My material libraries" and through the API.'),
  },
  indexes: [{ fields: ['library', 'user'], unique: true }],
  access: {
    read: allow('admin.access'),
    create: () => false,
    update: () => false,
    delete: () => false,
  },
  fields: [
    { name: 'library', label: L('物料库', 'Material library'), type: 'relationship', relationTo: 'material-libraries', required: true, index: true },
    { name: 'user', label: L('成员', 'Member'), type: 'relationship', relationTo: 'users', required: true, index: true },
    {
      name: 'role',
      label: L('角色', 'Role'),
      type: 'select',
      required: true,
      defaultValue: 'viewer',
      index: true,
      options: LIBRARY_MEMBER_ROLES.map((role) => ({ label: L(role.labelZh, role.labelEn), value: role.value })),
    },
    { name: 'addedBy', label: L('添加人', 'Added by'), type: 'relationship', relationTo: 'users', index: true },
  ],
}
