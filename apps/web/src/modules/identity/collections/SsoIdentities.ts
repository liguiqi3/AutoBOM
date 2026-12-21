import type { CollectionConfig } from 'payload'

import { allow } from '@/lib/access/policy'
import { L, N } from '@/lib/payload/labels'

import { SSO_SLUG_PATTERN } from '../services/ssoProviderConfig'

// 外部身份与账号的关联（sso-identities，产品需求 A.5 R7③）：
// 除内置那一家（slug oidc，继续用 users.oidcSubject，存量绑定不动）之外的每一家企业登录提供方，
// 用这张表记录「外部身份 (providerSlug, subject) ↔ 平台账号」的对应：
//   linkedAt    什么时候关联上的（目前只有两种：本人登录自动补绑 / 本人在账号安全页发起——
//               管理员经后台关联的入口还没有，见 linkedBy 字段）
//   lastLoginAt 最近一次经这个外部身份登录的时间
// (providerSlug, subject) 的唯一性由迁移里的唯一索引保证（字段级的 unique 是两个单列索引，不是这里要的语义：
// 同一个 subject 在两家不同的提供方下是两个不同的外部身份，必须都允许）。
// 写入只经身份域的服务（登录补绑、账号安全页关联、解绑），集合的 create / update / delete 一律关闭；
// 读只给本人与有「查看用户」的人。账号被删除时，它的外部身份由用户集合删除前的钩子连带删除（见 Users.ts）。

export const SSO_IDENTITY_LINKED_BY = ['self_login', 'self_link', 'admin'] as const
export type SsoIdentityLinkedBy = (typeof SSO_IDENTITY_LINKED_BY)[number]

export const SsoIdentities: CollectionConfig = {
  slug: 'sso-identities',
  labels: N('外部身份关联', 'External identity', 'External identities'),
  defaultSort: '-createdAt',
  admin: {
    // 内部集合：后台导航里不显示（账号的关联在账号安全页看，解绑也在那里）
    hidden: true,
    useAsTitle: 'subject',
    group: L('组织', 'Organization'),
    defaultColumns: ['user', 'providerSlug', 'subject', 'linkedAt', 'lastLoginAt'],
  },
  access: {
    create: () => false,
    // 读只给「查看用户」的人（本人经账号安全页的服务读，服务带 overrideAccess）
    read: allow('users.read'),
    update: () => false,
    delete: () => false,
  },
  fields: [
    {
      name: 'user',
      label: L('用户', 'User'),
      type: 'relationship',
      relationTo: 'users',
      required: true,
      index: true,
    },
    {
      name: 'providerSlug',
      label: L('提供方', 'Identity provider'),
      type: 'text',
      required: true,
      index: true,
      // 内置那一家不走这张表；slug 的写法与 sso-providers 的规则一致
      validate: (value: unknown) => {
        const text = value === null || value === undefined ? '' : String(value).trim()
        if (text === 'oidc') return '内置的企业登录（oidc）不用这张表'
        return text === '' || SSO_SLUG_PATTERN.test(text) || '提供方标识的写法不正确'
      },
    },
    {
      name: 'subject',
      label: L('外部身份标识', 'Subject'),
      type: 'text',
      required: true,
      index: true,
      admin: { description: L('提供方用户信息里唯一标识这个外部身份的值', 'The user-info value that uniquely identifies this external identity') },
    },
    {
      name: 'linkedAt',
      label: L('关联时间', 'Linked at'),
      type: 'date',
      required: true,
      defaultValue: () => new Date(),
      index: true,
    },
    {
      name: 'linkedBy',
      label: L('关联方式', 'Linked by'),
      type: 'select',
      required: true,
      defaultValue: 'self_login',
      index: true,
      options: [
        { label: L('本人登录时自动关联', 'Automatically on sign-in'), value: 'self_login' },
        { label: L('本人在账号安全页关联', 'Linked by the person on the account security page'), value: 'self_link' },
        // 「管理员经后台关联」的入口还没有（服务层只写上面两个取值）：取值留在枚举里（迁移已把它建进数据库的
        // 枚举类型，PostgreSQL 删不掉枚举值），入口补上之后再启用
        { label: L('管理员', 'Administrator'), value: 'admin' },
      ],
    },
    {
      name: 'lastLoginAt',
      label: L('最近登录时间', 'Last login'),
      type: 'date',
      index: true,
      admin: { readOnly: true },
    },
  ],
}

// 「关联方式」的取值给审计与服务用
export const SSO_LINKED_BY_VALUES = SSO_IDENTITY_LINKED_BY
