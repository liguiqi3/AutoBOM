import type { CollectionConfig } from 'payload'

import { allow } from '@/lib/access/policy'

import { L, N } from '@/lib/payload/labels'

export const VerificationTokens: CollectionConfig = {
  slug: 'verification-tokens',
  labels: N('验证令牌', 'Verification token', 'Verification Tokens'),
  admin: {
    // 内部集合：后台导航里不显示，按地址仍可打开
    hidden: true,
    useAsTitle: 'target',
    group: L('系统', 'System'),
  },
  access: {
    create: () => false,
    read: allow('users.manage'),
    update: () => false,
    delete: allow('users.manage'),
  },
  fields: [
    {
      name: 'channel',
      label: L('通道', 'Channel'),
      type: 'select',
      required: true,
      options: [
        { label: L('邮箱', 'Email'), value: 'email' },
        { label: L('短信', 'SMS'), value: 'sms' },
      ],
      index: true,
    },
    { name: 'target', label: L('目标地址', 'Target'), type: 'text', required: true, index: true },
    {
      name: 'purpose',
      label: L('用途', 'Purpose'),
      type: 'select',
      required: true,
      options: [
        { label: L('注册', 'Registration'), value: 'register' },
        { label: L('登录', 'Sign-in'), value: 'login' },
        { label: L('重置密码', 'Password reset'), value: 'reset-password' },
        { label: L('验证', 'Verification'), value: 'verify' },
      ],
      index: true,
    },
    { name: 'tokenHash', label: L('令牌 Hash', 'Token hash'), type: 'text', required: true },
    { name: 'expiresAt', label: L('过期时间', 'Expires at'), type: 'date', required: true, index: true },
    { name: 'consumedAt', label: L('消费时间', 'Consumed at'), type: 'date' },
    {
      name: 'status',
      label: L('状态', 'Status'),
      type: 'select',
      defaultValue: 'active',
      options: [
        { label: L('有效', 'Valid'), value: 'active' },
        { label: L('已消费', 'Consumed'), value: 'consumed' },
        { label: L('已过期', 'Expired'), value: 'expired' },
      ],
      index: true,
    },
    { name: 'providerPayload', label: L('服务商响应', 'Provider response'), type: 'json' },
  ],
}
