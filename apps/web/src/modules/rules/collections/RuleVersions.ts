import type { CollectionConfig } from 'payload'
import { APIError } from 'payload'

import { auditAfterChange, auditAfterDelete } from '@/modules/platform'
import { allow } from '@/lib/access/policy'
import { deleteWhere } from '@/lib/payload/bulk'
import { DEPENDENT_LABELS, requireNoDependents } from '@/lib/payload/dependents'
import { translatorOf } from '@/i18n/language'
import { RULE_COLLECTIONS } from '@/modules/matching'

import { updateDraftOnly } from '../services/versions/access'
import { enforceVersionLifecycle, withVersionStats } from '../services/versions/hooks'
import { deleteSimulationsOfDraft } from '../services/simulations/simulation'

import { L, N } from '@/lib/payload/labels'

// 规则版本：草稿 → 发布 → 归档单向流转；已发布、已归档的版本不可原地修改，调整规则一律从复制草稿开始。
// 版本只由导入、复制/合并产生，不在后台手工新建（规则 Hash 由这两条路径计算）。
// 仿真门槛打开后，发布依据的那份仿真、有没有越过门槛、越过的原因记在版本上（发布时由集合钩子写入，之后只读）
export const RuleVersions: CollectionConfig = {
  slug: 'rule-versions',
  labels: N('规则版本', 'Rule version', 'Rule Versions'),
  defaultSort: '-createdAt',
  admin: {
    listSearchableFields: ['versionCode', 'description'],
    useAsTitle: 'versionCode',
    group: L('规则', 'Rules'),
    defaultColumns: ['versionCode', 'status', 'classificationCount', 'packageCount', 'regexCount', 'publishedAt'],
    components: {
      edit: {
        // 文档操作按钮旁边：处境说明、三类规则条数与发布/归档/复制/合并
        beforeDocumentControls: ['/components/admin/RuleVersionLifecycle#RuleVersionLifecycle'],
      },
    },
  },
  access: {
    // 版本只能由导入、复制/合并（走系统调用）产生；后台不出现「新建」，也不能经 REST 直接造出版本
    create: () => false,
    read: allow('rules.read'),
    // 只有草稿版本可改：已发布、已归档的版本在后台整份表单都是只读（不出现保存按钮）。
    // 发布、归档走专门的流转接口（transitionRuleVersion），在那里以系统身份写入，规则由集合钩子把关
    update: updateDraftOnly,
    delete: allow('rules.write'),
  },
  fields: [
    {
      name: 'versionCode',
      label: L('版本号', 'Version code'),
      type: 'text',
      required: true,
      unique: true,
      index: true,
      admin: {
        description: L('草稿可以改版本号；发布后锁定', 'A draft can change its version code; publishing locks it'),
      },
    },
    {
      name: 'status',
      label: L('状态', 'Status'),
      type: 'select',
      admin: {
        // 状态只通过生命周期条上的发布、归档操作流转，不在表单里直接选
        readOnly: true,
        components: { Cell: '/components/admin/RuleVersionCells#RuleStatusCell' },
        description: L('通过页面右上角的发布、归档操作流转', 'Changed with the publish and archive actions at the top right of the page'),
      },
      defaultValue: 'draft',
      options: [
        { label: L('草稿', 'Draft'), value: 'draft' },
        { label: L('已发布', 'Published'), value: 'published' },
        { label: L('已归档', 'Archived'), value: 'archived' },
      ],
      index: true,
    },
    {
      name: 'description',
      label: L('描述', 'Description'),
      type: 'textarea',
    },
    // 规则 Hash 由导入与复制/合并计算，是追溯用的内部字段
    { name: 'hash', label: L('规则 Hash', 'Rules hash'), type: 'text', required: true, index: true, admin: { hidden: true } },
    { name: 'publishedAt', label: L('发布时间', 'Published at'), type: 'date', admin: { readOnly: true } },
    { name: 'createdBy', label: L('创建人', 'Created by'), type: 'relationship', relationTo: 'users', admin: { readOnly: true } },
    { name: 'sourceImportJob', label: L('来源导入任务', 'Source import job'), type: 'relationship', relationTo: 'import-jobs', admin: { readOnly: true } },
    // 发布时仿真门槛的结论（清单第 139 节）：发布依据的仿真、是否越过、越过的原因。越过的那条审计里另有一份
    {
      name: 'publishSimulation',
      label: L('发布依据的仿真', 'Publishing simulation'),
      type: 'relationship',
      relationTo: 'rule-simulations',
      admin: { readOnly: true, disableListColumn: true, disableListFilter: true },
    },
    {
      name: 'publishGateOverridden',
      label: L('发布时越过了门槛', 'Gate overridden at publish'),
      type: 'checkbox',
      defaultValue: false,
      admin: { readOnly: true },
    },
    { name: 'publishGateReason', label: L('越过门槛的原因', 'Gate override reason'), type: 'textarea', admin: { readOnly: true } },
    // 以下五个是不落库的字段，读的时候由集合钩子算出来（见 services/versions/hooks.ts）
    {
      name: 'classificationCount',
      label: L('分类规则数', 'Classification rules'),
      type: 'number',
      virtual: true,
      admin: { position: 'sidebar' },
    },
    {
      name: 'packageCount',
      label: L('封装规则数', 'Package rules'),
      type: 'number',
      virtual: true,
      admin: { position: 'sidebar' },
    },
    {
      name: 'regexCount',
      label: L('算子数', 'Regex operators'),
      type: 'number',
      virtual: true,
      admin: { position: 'sidebar' },
    },
    {
      name: 'isActive',
      label: L('运行采用', 'In service'),
      type: 'checkbox',
      virtual: true,
      admin: {
        position: 'sidebar',
        description: L('已发布版本里发布时间最新的一个才是匹配采用的版本', 'Among published versions, only the most recently published one is used for matching'),
      },
    },
    {
      name: 'stateNote',
      label: L('状态说明', 'Status note'),
      type: 'text',
      virtual: true,
      admin: {
        position: 'sidebar',
        // 说明已经显示在状态列的徽标下面，不再单列一栏
        disableListColumn: true,
        disableListFilter: true,
      },
    },
  ],
  hooks: {
    beforeChange: [enforceVersionLifecycle],
    afterRead: [withVersionStats],
    afterChange: [auditAfterChange('rules', 'rule-versions')],
    beforeDelete: [
      // 已被匹配运行引用的版本承载追溯，不可删除
      requireNoDependents([{ collection: 'matching-runs', field: 'ruleVersion', label: DEPENDENT_LABELS.matchingRuns }]),
      async ({ id, req }) => {
        // 已发布/已归档版本不可删除；下线一律走归档
        const version = await req.payload.findByID({ collection: 'rule-versions', id, overrideAccess: true })
        if (version.status && version.status !== 'draft') {
          throw new APIError(translatorOf(req)('adm.ver.reason.lockedNoDelete'), 422)
        }
        // 规则表外键为 SET NULL 但 rule_version_id 非空：必须先显式删除版本内规则，否则数据库拒绝删除版本。
        // 带上 req：调用方在事务里时（导入回滚），规则与版本在同一次提交里删除
        for (const collection of RULE_COLLECTIONS) {
          await deleteWhere(req.payload, collection, { ruleVersion: { equals: String(id) } }, req)
        }
      },
      // 草稿的仿真记录与逐行差异随之删掉：记录只对这份草稿有意义。仿真记录指向草稿的关系不允许留空，不先删会删不掉版本
      async ({ id, req }) => {
        await deleteSimulationsOfDraft(req.payload, String(id), req)
      },
    ],
    afterDelete: [auditAfterDelete('rules', 'rule-versions')],
  },
}
