import type { CollectionConfig, PayloadRequest } from 'payload'

import { auditAfterChange, auditAfterDelete } from '@/modules/platform'
import { allow } from '@/lib/access/policy'
import { dataScopeOptions, PERMISSIONS, permissionCatalog } from '@/lib/access/permissions'
import { translatorOf } from '@/i18n/language'
import { L, N, statusField } from '@/lib/payload/labels'

import { protectRole, protectRoleFromDelete } from '../services/roleGuards'

// 角色：保存权限点集合与数据范围（平台蓝图 3.8）。内置的四个角色是预置数据，管理员可以在后台调整或新增角色。
// 账号关联到角色；判断权限只看角色上的权限点与数据范围（lib/access/policy.ts），所以新增一个角色不需要改代码
export const Roles: CollectionConfig = {
  slug: 'roles',
  labels: N('角色', 'Role', 'Roles'),
  defaultSort: '-createdAt',
  admin: {
    defaultColumns: ['name', 'code', 'permissions', 'dataScope', 'isSystem', 'status', 'updatedAt'],
    listSearchableFields: ['name', 'code'],
    useAsTitle: 'name',
    group: L('组织', 'Organization'),
    description: L(
      '角色决定账号能做什么、能看到哪些数据。给账号分派角色时，不能分派权限超过自己的角色。',
      'A role decides what its accounts can do and which data they see. Accounts can only be assigned a role whose permissions do not exceed your own.',
    ),
  },
  access: {
    create: allow('roles.manage'),
    read: allow('roles.read'),
    update: allow('roles.manage'),
    delete: allow('roles.manage'),
  },
  fields: [
    {
      name: 'name',
      label: L('角色名称', 'Role name'),
      type: 'text',
      required: true,
      // 列表里按后台语言显示名称（英文名称取自 nameEn）
      admin: { components: { Cell: '/components/admin/RoleCells#RoleNameCell' } },
    },
    {
      name: 'nameEn',
      label: L('英文名称', 'English name'),
      type: 'text',
      admin: { description: L('后台是英文界面时显示', 'Shown when the admin language is English') },
    },
    {
      name: 'code',
      label: L('角色编码', 'Role code'),
      type: 'text',
      required: true,
      unique: true,
      index: true,
      validate: (value: unknown, options: { req?: PayloadRequest } | undefined) =>
        typeof value === 'string' && /^[a-z][a-z0-9_-]{1,31}$/.test(value) ? true : translatorOf(options?.req)('adm.roles.reason.codeFormat'),
      admin: { description: L('创建后不能修改', 'Cannot be changed after creation') },
    },
    { name: 'description', label: L('说明', 'Description'), type: 'textarea' },
    {
      name: 'descriptionEn',
      label: L('英文说明', 'English description'),
      type: 'textarea',
      admin: { description: L('后台是英文界面时显示', 'Shown when the admin language is English') },
    },
    {
      name: 'permissions',
      label: L('权限点', 'Permissions'),
      type: 'select',
      hasMany: true,
      required: true,
      // 选项就是权限点全集（lib/access/permissions.ts）。表单里渲染成按域分组的勾选清单，而不是默认的标签式输入框
      options: PERMISSIONS.map((permission) => ({ label: permissionCatalog[permission].label, value: permission })),
      admin: {
        components: { Cell: '/components/admin/RoleCells#PermissionsCell', Field: '/components/admin/PermissionsField#PermissionsField' },
      },
    },
    {
      name: 'dataScope',
      label: L('数据范围', 'Data scope'),
      type: 'select',
      required: true,
      defaultValue: 'customers',
      options: dataScopeOptions,
      admin: {
        description: L('「客户」与「本人」两种范围，还要看账号自己的授权客户清单', 'The "customers" and "own" scopes also depend on the customers assigned to each account'),
        components: { Cell: '/components/admin/RoleCells#DataScopeCell' },
      },
    },
    {
      name: 'isSystem',
      label: L('内置角色', 'Built-in role'),
      type: 'checkbox',
      defaultValue: false,
      admin: {
        components: { Cell: '/components/admin/RoleCells#BuiltInCell' },
        description: L('内置角色不能删除，编码不能修改', 'Built-in roles cannot be deleted and their code cannot change'),
      },
    },
    statusField(
      [
        { label: L('启用', 'Active'), value: 'active' },
        { label: L('停用', 'Inactive'), value: 'inactive' },
      ],
      'active',
    ),
  ],
  hooks: {
    beforeChange: [protectRole],
    beforeDelete: [protectRoleFromDelete],
    afterChange: [auditAfterChange('security', 'roles')],
    afterDelete: [auditAfterDelete('security', 'roles')],
  },
}
