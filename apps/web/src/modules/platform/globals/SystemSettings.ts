import type { GlobalConfig } from 'payload'

import { allow } from '@/lib/access/policy'
import { L } from '@/lib/payload/labels'
import { invalidateSystemSettings, pickSystemSettings, SYSTEM_SETTINGS_SLUG } from '@/lib/settings'

import { recordAudit } from '../services/audit/record'

// 系统设置（平台蓝图 4.10 / N6-02）：全局配置、保留策略与功能开关。
// 读取需 admin.access（管理员、物料工程师、审计员可见），修改需 roles.manage（仅系统管理员），
// 每次变更通过 afterChange 钩子写入操作审计（与保存共用同一数据库事务）。各开关在哪里生效见 lib/settings.ts。
export const SystemSettings: GlobalConfig = {
  slug: SYSTEM_SETTINGS_SLUG,
  label: L('系统设置', 'System settings'),
  admin: {
    group: L('系统', 'System'),
    description: L('全局站点参数、数据保留策略与功能开关，每次修改自动记入审计日志。', 'Global platform parameters, retention policies and feature toggles; every change is audited.'),
  },
  access: {
    read: allow('admin.access'),
    update: allow('roles.manage'),
  },
  fields: [
    {
      name: 'siteName',
      label: L('站点名称', 'Site name'),
      type: 'text',
      maxLength: 60,
      defaultValue: 'AutoBOM',
      admin: {
        description: L('显示在工作台页头的品牌名称。', 'Brand name shown in the workbench header.'),
      },
    },
    {
      name: 'defaultReviewSlaHours',
      label: L('默认复核时限（小时）', 'Default review SLA (hours)'),
      type: 'number',
      min: 0,
      max: 720,
      defaultValue: 0,
      admin: {
        description: L(
        '客户没有配置复核时限时，按它计算进入复核队列的截止时间，并触发到期提醒；0 = 不设默认，这些 BOM 没有截止时间。',
        'Used for BOMs whose customer has no review SLA: sets the review deadline and enables due reminders. 0 = no default, no deadline.',
      ),
      },
    },
    {
      name: 'notificationRetentionDays',
      label: L('已读通知保留天数', 'Read notification retention (days)'),
      type: 'number',
      min: 7,
      max: 365,
      defaultValue: 90,
    },
    {
      name: 'enableSelfRegistration',
      label: L('允许自助注册账号', 'Allow self-registration'),
      type: 'checkbox',
      defaultValue: true,
      admin: {
        description: L(
          '关闭后注册页与注册接口一并关闭，账号只能由管理员创建。邮件服务没有配置时入口同样收起：注册后要通过邮件验证邮箱。',
          'When off, the sign-up page and API are closed; accounts are created by administrators only. The entry is also hidden while the email service is not configured, because registration verifies the address by email.',
        ),
      },
    },
    {
      name: 'enableAutoCarryOver',
      label: L('允许上传 BOM 时自动沿用旧版结论', 'Allow automatic carry-over on BOM upload'),
      type: 'checkbox',
      defaultValue: true,
      admin: {
        description: L('关闭后上传页不再提供「自动沿用」，带沿用参数的上传会被拒绝；复核台里手工发起的沿用不受影响。', 'When off, the upload page hides automatic carry-over and uploads carrying carry-over parameters are rejected. Manual carry-over from the review workbench is unaffected.'),
      },
    },
    {
      name: 'enableImNotifications',
      label: L('启用即时通讯渠道推送', 'Enable IM webhook notifications'),
      type: 'checkbox',
      defaultValue: true,
      admin: {
        description: L('业务事件是否推送到企业微信 / 钉钉 / 飞书群机器人；关闭后站内通知与邮件照常，渠道连通性测试仍可执行。', 'Whether business events are pushed to WeCom / DingTalk / Feishu group bots. In-app notifications and email are unaffected; channel connectivity tests still run.'),
      },
    },
    {
      name: 'maintenanceNotice',
      label: L('系统维护公告（留空则不显示）', 'Maintenance notice (blank to hide)'),
      type: 'textarea',
      maxLength: 300,
    },
    // 数据维护（v0.43.0，平台蓝图 4.10）：存储对账的宽限期、自动回收与运行记录的保留期。生效位置见 /admin/maintenance
    {
      name: 'orphanObjectGraceDays',
      label: L('孤儿对象宽限天数', 'Orphan object grace period (days)'),
      type: 'number',
      min: 1,
      max: 365,
      defaultValue: 7,
      admin: {
        description: L(
          '对象写进存储之后这么久之内，即使文件库里没有它的记录也不回收：正在上传的文件先写对象、后登记记录。',
          'Objects written less than this many days ago are never reclaimed, even when no stored file references them: uploads write the object before its record.',
        ),
      },
    },
    {
      name: 'autoReclaimOrphanObjects',
      label: L('每日维护时自动回收孤儿对象', 'Reclaim orphan objects automatically'),
      type: 'checkbox',
      defaultValue: false,
      admin: {
        description: L(
          '开启后每日维护扫描完就把过了宽限期的孤儿对象删掉；关闭时只扫描、报告，由人在「数据维护」页确认后回收。',
          'When on, the daily maintenance run deletes orphans past the grace period; when off it only scans and reports, and an operator reclaims them from Data maintenance.',
        ),
      },
    },
    {
      name: 'jobOutboxRetentionDays',
      label: L('已派发任务外箱保留天数', 'Dispatched job outbox retention (days)'),
      type: 'number',
      min: 0,
      max: 3650,
      defaultValue: 30,
      admin: {
        description: L('只清理已经派发到队列的记录；待派发与派发失败的留着。0 = 一直保留。', 'Only rows already dispatched to a queue are pruned; pending and failed rows stay. 0 = keep forever.'),
      },
    },
    {
      name: 'webhookDeliveryRetentionDays',
      label: L('已送达投递日志保留天数', 'Delivered webhook log retention (days)'),
      type: 'number',
      min: 0,
      max: 3650,
      defaultValue: 90,
      admin: {
        description: L('只清理已送达的 Webhook 投递日志；失败与待发送的留着供排查和重放。0 = 一直保留。', 'Only delivered webhook logs are pruned; failed and pending ones stay for investigation and replay. 0 = keep forever.'),
      },
    },
    // 规则发布的仿真门槛（清单第 139 节）：门槛开关、允许的匹配率下降、固定的仿真样本清单。
    // 生效位置：rules 模块的 services/simulations（发起仿真、发布时的门槛判定）
    {
      name: 'ruleSimulationGateEnabled',
      label: L('发布规则版本前检查仿真门槛', 'Check the simulation gate before publishing a rule version'),
      type: 'checkbox',
      defaultValue: false,
      admin: {
        description: L(
          '打开之后，草稿要有一份覆盖当前规则内容的仿真、匹配率下降不超过上限才能发布；确有把握可以写明原因越过，原因进审计日志。',
          'When on, a draft can be published only after a simulation that still matches its rules shows no match rate drop above the limit. A reason is required to publish anyway, and it is written to the audit log.',
        ),
      },
    },
    {
      name: 'ruleSimulationMaxRateDrop',
      label: L('允许的匹配率下降（百分点）', 'Maximum allowed match rate drop (percentage points)'),
      type: 'number',
      min: 0,
      max: 100,
      defaultValue: 0,
      admin: {
        description: L(
          '门槛打开时，匹配率下降超过这么多百分点就拒绝发布；0 = 只要下降就拒绝。',
          'Match rate drop above this many percentage points blocks publishing while the gate is on. 0 = any drop blocks.',
        ),
      },
    },
    {
      name: 'ruleSimulationSampleBomFiles',
      label: L('发布前仿真的固定样本清单', 'Fixed sample BOMs for pre-publish simulations'),
      type: 'relationship',
      relationTo: 'bom-files',
      hasMany: true,
      admin: {
        description: L(
          '每次发布前仿真默认用这份清单里的 BOM（至多 20 份），发布门槛也只认用这份清单做的仿真。留空：默认取最近 3 份，任何仿真都算数。',
          'BOMs used by every pre-publish simulation and by the publish gate, at most 20. Empty: the latest 3 BOMs, and any simulation counts for the gate.',
        ),
      },
    },
    {
      // 注册邀请码（资料这一轮）：留空不需要；填了之后自助注册必须带对它（表单里才显示输入框）。
      // 值按去掉首尾空白后的原文比较（大小写有区分），避免看着一致却过不了的困扰
      name: 'registrationInviteCode',
      label: L('注册邀请码（留空则不需要）', 'Registration invite code (blank to disable)'),
      type: 'text',
      maxLength: 64,
      admin: {
        description: L(
          '填了之后，自助注册必须带对它才能建号；注册表单只在填了邀请码时显示输入框。留空表示不需要邀请码。',
          'When set, self-registration requires this code and the sign-up form shows the field only then. Leave it empty to accept everyone.',
        ),
      },
    },
    {
      type: 'row',
      fields: [
        {
          name: 'capacityAlertWarnPct',
          label: L('容量告警阈值：警告（%）', 'Capacity alert: warn (%)'),
          type: 'number',
          min: 1,
          max: 100,
          defaultValue: 80,
          admin: {
            description: L(
              '连接占用达到这个百分比，运维台的容量趋势标成警告；默认 80。',
              'Connection usage reaching this percentage marks the capacity trend as a warning; default 80.',
            ),
          },
        },
        {
          name: 'capacityAlertCriticalPct',
          label: L('容量告警阈值：严重（%）', 'Capacity alert: critical (%)'),
          type: 'number',
          min: 1,
          max: 100,
          defaultValue: 95,
          admin: {
            description: L(
              '连接占用达到这个百分比，运维台的容量趋势标成严重；默认 95。',
              'Connection usage reaching this percentage marks the capacity trend as critical; default 95.',
            ),
          },
        },
      ],
    },
  ],
  hooks: {
    afterChange: [
      async ({ doc, previousDoc, req }) => {
        // 保存后清掉读取缓存，同进程里立即生效
        invalidateSystemSettings()
        if (req.context?.skipAudit) return doc
        const actor = req.user ? String(req.user.id) : undefined
        await recordAudit(
          req.payload,
          {
            actor,
            module: 'system',
            action: 'update_system_settings',
            targetType: SYSTEM_SETTINGS_SLUG,
            targetId: SYSTEM_SETTINGS_SLUG,
            afterData: pickSystemSettings(doc as unknown as Record<string, unknown>),
            meta: { source: 'global-hook', previous: pickSystemSettings(previousDoc as unknown as Record<string, unknown> | null) },
          },
          { req },
        )
        return doc
      },
    ],
  },
}
