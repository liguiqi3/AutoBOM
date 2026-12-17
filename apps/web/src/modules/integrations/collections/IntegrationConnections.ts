import type { CollectionConfig } from 'payload'

import { allow } from '@/lib/access/policy'
import { L, N } from '@/lib/payload/labels'

// 外部企业系统连接器配置（Odoo PLM / Jira / Confluence / 通用 ERP）：
// 严禁在数据库里保存明文 Token 或密码——secretEnvKey 仅存环境变量名，运行时从 process.env 读取。
// 默认 mode = 'mock'（离线可演练，不发外网），切换 'live' 时校验目标地址与环境变量凭据完整性。
export const IntegrationConnections: CollectionConfig = {
  slug: 'integration-connections',
  labels: N('外部系统连接', 'Integration connection', 'Integration Connections'),
  defaultSort: '-createdAt',
  admin: {
    useAsTitle: 'name',
    group: L('系统', 'System'),
    listSearchableFields: ['name', 'baseUrl'],
    defaultColumns: ['name', 'type', 'mode', 'baseUrl', 'isActive', 'lastTestedAt', 'lastStatus'],
  },
  access: {
    read: allow('admin.access'),
    create: allow('roles.manage'),
    update: allow('roles.manage'),
    delete: allow('roles.manage'),
  },
  fields: [
    { name: 'name', label: L('连接名称', 'Name'), type: 'text', required: true },
    {
      name: 'type',
      label: L('系统类型', 'System type'),
      type: 'select',
      required: true,
      index: true,
      options: [
        { label: L('Odoo PLM / MRP', 'Odoo PLM / MRP'), value: 'odoo' },
        { label: L('Atlassian Jira', 'Atlassian Jira'), value: 'jira' },
        { label: L('Atlassian Confluence', 'Atlassian Confluence'), value: 'confluence' },
        { label: L('通用 ERP / PLM', 'Generic ERP / PLM'), value: 'generic_erp' },
      ],
    },
    {
      name: 'mode',
      label: L('运行模式', 'Mode'),
      type: 'select',
      defaultValue: 'mock',
      required: true,
      options: [
        { label: L('离线模拟 (Mock)', 'Offline mock'), value: 'mock' },
        { label: L('生产直连 (Live)', 'Live'), value: 'live' },
      ],
    },
    {
      name: 'baseUrl',
      label: L('系统基地址', 'Base URL'),
      type: 'text',
      required: true,
      admin: { description: L('例如 https://odoo.example.com 或 https://company.atlassian.net（Mock 模式可用 mock://odoo）', 'Base URL (or mock://odoo in mock mode)') },
    },
    {
      name: 'secretEnvKey',
      label: L('凭据环境变量名', 'Secret env var name'),
      type: 'text',
      admin: {
        description: L('仅填写环境变量名（如 ODOO_API_KEY / JIRA_API_TOKEN / CONFLUENCE_API_TOKEN），不要填明文密钥', 'Env variable name only — never store plaintext secrets here'),
      },
    },
    {
      name: 'config',
      label: L('连接参数 (JSON)', 'Connector options (JSON)'),
      type: 'json',
      admin: {
        description: L('Odoo: {db, username}; Jira: {email, projectKey, issueType}; Confluence: {email, spaceId, parentPageId}', 'Non-secret connector parameters'),
      },
    },
    {
      name: 'customer',
      label: L('限定客户（留空全局）', 'Customer scope (optional)'),
      type: 'relationship',
      relationTo: 'customers',
      index: true,
    },
    { name: 'isActive', label: L('启用', 'Active'), type: 'checkbox', defaultValue: true, index: true },
    // 转化完成后的自动联动（v0.36.0）：这个连接可见的客户（未绑定客户时是全部客户）的 BOM 一转化完成，
    // 就由系统把结果同步过来。把 BOM 内容自动写到外部系统必须由管理员明确开启，并记下是谁开的——
    // 自动同步以这个账号的身份执行，事后能追溯「谁授权的」
    {
      name: 'autoSyncOnComplete',
      label: L('转化完成后自动同步', 'Auto-sync after conversion'),
      type: 'checkbox',
      defaultValue: false,
      admin: {
        description: L(
          '开启后，该客户范围内每一份 BOM 转化完成时，系统自动把结果同步到这个连接（Odoo 建 / 更新清单、Jira 建单、Confluence 发页面），不需要有人点「一键同步」。只同步已完成转化的 BOM；有待处理行的也会同步，未匹配的行不会写入。关闭开关即停止。',
          'When on, every BOM of this customer scope is synced to this connection automatically as soon as its conversion finishes (Odoo creates or updates the BOM, Jira creates an issue, Confluence publishes a page); nobody has to click "Sync all". Only converted BOMs are synced; BOMs with open rows are synced too and unmatched rows are never written. Turn it off to stop.',
        ),
      },
    },
    {
      name: 'autoSyncEnabledBy',
      label: L('自动同步开启人', 'Auto-sync enabled by'),
      type: 'relationship',
      relationTo: 'users',
      index: true,
      admin: {
        readOnly: true,
        description: L(
          '开启自动同步的账号（开启时自动记录）。自动同步以它的身份执行：它要有「导出转化结果」权限，客户范围也要包含这份 BOM；账号停用或权限收回后，自动同步会失败并通知到它',
          'The account that turned auto-sync on (recorded automatically). Auto-sync runs as this account: it needs the "Export conversion results" permission and a customer scope that covers the BOM; if the account is deactivated or loses the permission, auto-sync fails and the account is notified',
        ),
      },
    },
    {
      name: 'autoSyncEnabledAt',
      label: L('自动同步开启时间', 'Auto-sync enabled at'),
      type: 'date',
      admin: { readOnly: true },
    },
    { name: 'lastTestedAt', label: L('最近连通测试', 'Last tested at'), type: 'date' },
    { name: 'lastStatus', label: L('最近状态', 'Last status'), type: 'text' },
  ],
  hooks: {
    // 开启自动同步时记下是谁、什么时候开的；关闭时一并清掉。只在开关由关变开时记，之后别的管理员改这个连接的其它设置不会覆盖开启人。
    // 没有登录账号的写入（系统调用）记不下开启人，自动同步执行时会报出来
    beforeChange: [
      ({ data, originalDoc, operation, req }) => {
        const wasOn = operation === 'create' ? false : Boolean(originalDoc?.autoSyncOnComplete)
        const willBeOn = data.autoSyncOnComplete === undefined ? wasOn : Boolean(data.autoSyncOnComplete)
        if (willBeOn && !wasOn) {
          data.autoSyncEnabledBy = req.user?.id ? String(req.user.id) : null
          data.autoSyncEnabledAt = new Date().toISOString()
        } else if (!willBeOn) {
          data.autoSyncEnabledBy = null
          data.autoSyncEnabledAt = null
        }
        return data
      },
    ],
  },
}
