import type { CollectionConfig } from 'payload'

import { allow } from '@/lib/access/policy'
import { L, N } from '@/lib/payload/labels'

// 开放 API Key（平台蓝图 3.7 / N8-01）：
// 仅存前缀（keyPrefix）与 SHA-256 哈希（keyHash，对外永不回读），完整明文密钥只在签发响应里返回一次。
// 写入统一经 modules/platform/services/apiKeys.ts 落库并留审计。
export const API_KEY_SCOPE_OPTIONS = [
  { label: L('BOM：读取', 'BOMs: read'), value: 'boms:read' },
  { label: L('BOM：写入', 'BOMs: write'), value: 'boms:write' },
  // 换版对比的取舍、沿用结论与对比记录经开放接口调用（清单第 192 节）：对应「BOM：人工确认」权限点
  { label: L('复核：取舍', 'Reviews: write'), value: 'reviews:write' },
  { label: L('物料：读取', 'Materials: read'), value: 'materials:read' },
  { label: L('物料：写入', 'Materials: write'), value: 'materials:write' },
  { label: L('交付台账：读取', 'Deliveries: read'), value: 'deliveries:read' },
  { label: L('交付包：生成', 'Deliveries: write'), value: 'deliveries:write' },
  { label: L('统计报表：读取', 'Reports: read'), value: 'reports:read' },
  { label: L('Webhook：管理', 'Webhooks: manage'), value: 'webhooks:manage' },
  // 文件管理经开放接口删除文件库里的记录（清单第 194 节）：对应「数据：维护」权限点，与应用里删文件库的权限一致；
  // 查看与下载走 boms:read（文件按 BOM 的客户范围与对比记录的可见范围算）
  { label: L('文件：管理', 'Files: manage'), value: 'files:write' },
  // BOM焊接经开放接口开放（清单第 194 节）：读对应「BOM焊接：查看」，写（建板与删除）对应「BOM焊接：上传与删除」；
  // 进度的读与写、取嵌入令牌都算读（进度本来就是「查看」权限点里的工作记录）
  { label: L('焊接：读取', 'Soldering: read'), value: 'solder:read' },
  { label: L('焊接：写入', 'Soldering: write'), value: 'solder:write' },
  // 物料库与客户列表经开放接口开放（清单第 206 节）：读物料库对应「物料：查看」，维护自己的物料库对应「物料库：自建维护」，
  // 看客户列表对应「客户：查看」
  { label: L('物料库：读取', 'Libraries: read'), value: 'libraries:read' },
  { label: L('物料库：维护', 'Libraries: write'), value: 'libraries:write' },
  { label: L('客户：读取', 'Customers: read'), value: 'customers:read' },
  // 物料库的成员、修订历史与导出，客户的新建 / 修改，项目的列表与新建（清单第 207 节）
  { label: L('客户：写入', 'Customers: write'), value: 'customers:write' },
  { label: L('项目：读取', 'Projects: read'), value: 'projects:read' },
  { label: L('项目：写入', 'Projects: write'), value: 'projects:write' },
] as const

export type ApiKeyScope = (typeof API_KEY_SCOPE_OPTIONS)[number]['value']

export const ApiKeys: CollectionConfig = {
  slug: 'api-keys',
  labels: N('API 密钥', 'API key', 'API Keys'),
  defaultSort: '-createdAt',
  admin: {
    useAsTitle: 'name',
    group: L('系统', 'System'),
    listSearchableFields: ['name', 'keyPrefix'],
    defaultColumns: ['name', 'keyPrefix', 'owner', 'isActive', 'rateLimitPerMinute', 'lastUsedAt', 'expiresAt'],
  },
  access: {
    read: allow('admin.access'),
    create: () => false,
    update: () => false,
    delete: () => false,
  },
  fields: [
    { name: 'name', label: L('名称', 'Name'), type: 'text', required: true },
    { name: 'keyPrefix', label: L('密钥前缀', 'Key prefix'), type: 'text', required: true, index: true },
    {
      name: 'keyHash',
      label: L('密钥哈希', 'Key hash'),
      type: 'text',
      required: true,
      unique: true,
      index: true,
      access: { read: () => false },
      admin: { hidden: true },
    },
    {
      name: 'scopes',
      label: L('作用域', 'Scopes'),
      type: 'select',
      hasMany: true,
      required: true,
      options: [...API_KEY_SCOPE_OPTIONS],
    },
    {
      name: 'owner',
      label: L('绑定账号', 'Owner'),
      type: 'relationship',
      relationTo: 'users',
      required: true,
      index: true,
      admin: { description: L('API Key 继承该账号的角色权限与客户范围', 'Inherits this user role permissions and customer scope') },
    },
    {
      name: 'allowedCustomers',
      label: L('额外客户范围限制', 'Restricted customers'),
      type: 'relationship',
      relationTo: 'customers',
      hasMany: true,
      admin: { description: L('留空沿用绑定账号范围；填写则与账号范围取交集', 'Leave empty to inherit owner scope; otherwise intersected') },
    },
    {
      name: 'rateLimitPerMinute',
      label: L('每分钟限流次数', 'Rate limit / min'),
      type: 'number',
      defaultValue: 120,
      min: 10,
      max: 10000,
      required: true,
    },
    {
      name: 'dailyConversionQuota',
      label: L('每日转化额度', 'Daily conversion quota'),
      type: 'number',
      min: 1,
      max: 1000000,
      admin: {
        description: L('每天最多受理多少次 BOM 转化（自然日按 API_USAGE_TIMEZONE，默认 Asia/Shanghai）；留空表示不限制', 'How many BOM conversions this key may start per day (calendar day in API_USAGE_TIMEZONE, Asia/Shanghai by default); leave empty for unlimited'),
      },
    },
    { name: 'isActive', label: L('启用', 'Active'), type: 'checkbox', defaultValue: true, index: true },
    { name: 'expiresAt', label: L('过期时间', 'Expires at'), type: 'date' },
    { name: 'lastUsedAt', label: L('最近使用', 'Last used at'), type: 'date' },
    { name: 'lastUsedIp', label: L('最近来源 IP', 'Last used IP'), type: 'text' },
  ],
}
