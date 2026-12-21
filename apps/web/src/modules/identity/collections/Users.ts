import type {
  CollectionAfterLoginHook,
  CollectionAfterLogoutHook,
  CollectionBeforeChangeHook,
  CollectionBeforeLoginHook,
  CollectionBeforeOperationHook,
  CollectionBeforeValidateHook,
  CollectionConfig,
} from 'payload'
import type { Payload } from 'payload'
import { APIError } from 'payload'

import { auditAfterChange, auditAfterDelete, recordAudit } from '@/modules/platform'
import { getDbPool } from '@/lib/db/pool'
import { phoneRegex } from '@/lib/auth/schemas'
import { publishedDefaultPasswordRefused } from '@/lib/auth/defaultAdmin'
import { allow, can } from '@/lib/access/policy'
import { dataScopeOptions, PERMISSIONS, permissionCatalog } from '@/lib/access/permissions'
import { LOCALES, LOCALE_META } from '@/i18n/config'
import { translatorOf } from '@/i18n/language'
import type { User } from '@/payload-types'

import { guardRoleAssignment, guardSuperAdminDelete } from '../services/roleGuards'
import { accountSnapshot, asId, withRolePermissions } from '../services/roleResolution'
import { generatePublicId } from '../services/publicId'
import { avatarFileIdOf, deleteAvatarFile } from '../services/avatar'

// 多选关系字段的值可能是 ID 数组、展开后的对象数组、空串或空值：统一成排好序的 ID 清单再比较
const idList = (value: unknown): string[] => {
  const items = Array.isArray(value) ? value : value === null || value === undefined || value === '' ? [] : [value]
  return items.map(asId).sort()
}

// 登出落一条操作人为本人的「登出」审计（PRD §9.4）。应用页头的登出与 Payload 后台自带的登出走同一个端点，
// 都经过这里。本钩子在 Payload 删除会话记录之前执行，此时没有开着的事务，可以同步写入——
// 与上面的登录钩子不同，不需要异步补记
const recordLogout: CollectionAfterLogoutHook<User> = async ({ req }) => {
  if (!req.user) return

  await recordAudit(req.payload, {
    actor: String(req.user.id),
    module: 'security',
    action: 'logout',
    targetType: 'users',
    targetId: String(req.user.id),
    meta: { auth: true, source: 'payload-hook' },
  })
}

// 登录时统一拦截不可用账号（PRD §7.2）：判断放在集合的登录钩子里，不依赖登录接口自觉检查。
// 现在调 payload.login 的只有应用自己的登录接口（见下面的 guardLoginEntry）。被拦截的尝试记入「安全与权限」审计；
// 错误带 status，接口层按 403 返回可读提示
const blockUnusableAccount: CollectionBeforeLoginHook<User> = async ({ user, req }) => {
  const denied =
    user.status === 'pending_verification'
      ? '邮箱尚未验证：请查收注册验证邮件完成验证后再登录。'
      : user.status === 'disabled' || user.status === 'locked'
        ? '账号已被禁用或锁定，请联系管理员。'
        : null
  if (!denied) return

  await recordAudit(req.payload, {
    module: 'security',
    action: 'login_blocked',
    targetType: 'users',
    targetId: String(user.id),
    afterData: { status: user.status },
    meta: { auth: true, source: 'payload-hook' },
  })
  throw Object.assign(new Error(denied), { status: 403 })
}

// 登录只认应用自己的登录接口（它带着 LOGIN_ROUTE_CONTEXT 调 payload.login，签发会话之后还要过两步验证）。
// Payload 自带的 REST 登录入口（POST /api/users/login，/admin 的登录表单用的就是它，本应用的登录页被统一到工作台之后
// 没有任何页面再用它）拿不到这个标记，在这里拒绝。2026-12-06 生产模式实测：此前开了两步验证的账号只凭邮箱 + 密码
// 调那个入口，就能拿到可用的令牌与 cookie，两步验证被整个绕过。回 404、不落审计：这是一个未登录就能打的入口，
// 落审计等于让任何人都能往审计表里写
const guardLoginEntry: CollectionBeforeOperationHook<'users'> = ({ args, operation, req }) => {
  if (operation === 'login' && req.context?.viaAppLoginRoute !== true) {
    throw new APIError('这个入口不提供登录，请通过登录页登录。', 404)
  }
  return args
}

// 文档里公开的默认口令在对外的部署里不能登录（见登录接口）；那就也不能把它设成口令——设了之后这个账号就进不来了。
// 这里拦下新建与修改（后台建号与改资料、REST、本地调用）：原始口令只在操作最开始还看得到，之后就被换成哈希。
// 找回密码走的是 Payload 的另一步、不经过集合的操作钩子，由找回密码的接口自己拦（见 lib/auth/defaultAdmin.ts）
const refusePublishedDefaultPassword: CollectionBeforeOperationHook<'users'> = ({ args, operation, req }) => {
  if (operation === 'create' || operation === 'update') {
    if (publishedDefaultPasswordRefused((args.data as { password?: unknown } | undefined)?.password)) {
      throw new APIError(translatorOf(req)('adm.users.reason.defaultPassword'), 422)
    }
  }
  return args
}

// 登录成功后的补记：一条操作人为本人的「登录」审计（PRD §9.4）与「最近登录时间」。
// 最近登录时间只改那一列，不能走 payload.update：它会把这个账号在操作开始时读到的会话列表整表写回。
// 补记是异步的——登录返回之后才执行——如果中间另一台设备刚好登进来（比如紧接着的验证码登录），
// 它刚写进去的会话就被这份旧快照冲掉，下一个请求即被判未登录。2026-11-30 集成用例并行执行时抓到：
// 把补记的写入卡在会话写入之间，修复前新会话消失、修复后仍在（tests/int/loginSessions.int.spec.ts）
export const stampLogin = async (payload: Payload, user: User) => {
  const userId = String(user.id)
  await recordAudit(payload, {
    actor: userId,
    module: 'security',
    action: 'login',
    targetType: 'users',
    targetId: userId,
    meta: { auth: true, source: 'payload-hook' },
  })
  await getDbPool().query('UPDATE users SET last_login_at = now(), updated_at = now() WHERE id = $1', [user.id])
}

// 钩子里不能同步等待补记：登录事务此时仍开着，Payload 为写入会话已对用户行做了整行 UPDATE 并持有排他锁，
// 等它写完再返回会与登录事务互相等待导致登录挂起。所以只把补记发出去，等登录事务提交后它自然完成；失败只告警。
// 账号开了两步验证时，应用自己的登录接口在密码验对之后还要过动态码：那一步没过就不算登录，这里不补记，
// 由接口过完两步验证之后自己调 stampLogin（此前密码对了、动态码没过的每一次都会记一条「登录」并刷新最近登录时间）
const stampLastLogin: CollectionAfterLoginHook<User> = ({ user, req }) => {
  if (req.context?.secondFactorPending === true) return
  void stampLogin(req.payload, user).catch((error) => {
    req.payload.logger?.warn({ err: error }, '登记登录审计与最近登录时间失败')
  })
}

// 管理员保存的账号如果是「启用」，邮箱就视为已验证。管理员是替对方建的号或替对方启的用，没有验证邮件可走；
// 不这样做的话，账号显示「启用」却登录不了（Payload 在登录时拦下未验证的邮箱，后台里又改不了这个标记）。
// 管理员明确选了「待验证」「禁用」或「锁定」时不动验证标记——那种情况多半是希望对方自己走完邮箱验证。
// 新建时的状态来自表单默认值（管理员建号默认「启用」）；自助注册与管理员以外的请求不经过这里
const treatActiveAsVerified: CollectionBeforeChangeHook<User> = async ({ data, operation, req }) => {
  if ((operation !== 'create' && operation !== 'update') || !can(req.user, 'users.manage')) return data
  const next = data as Record<string, unknown>
  if (next.status !== 'active') return data
  next._verified = true
  if (!next.emailVerifiedAt) next.emailVerifiedAt = new Date().toISOString()
  return data
}

// 用户 ID（publicId）在建号时统一生成：自助注册、管理员建号、企业登录自动建号都经过这里，谁都不会漏。
// 生成之后查一次重；撞上（同一个瞬间生成的概率极低，唯一索引兜底）换一个再试，最多三次。生成之后不可改
const assignPublicId: CollectionBeforeChangeHook<User> = async ({ data, operation, req }) => {
  if (operation !== 'create') return data
  const next = data as Record<string, unknown>
  if (typeof next.publicId === 'string' && next.publicId) return data
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const candidate = generatePublicId()
    const clash = await req.payload.find({
      collection: 'users',
      where: { publicId: { equals: candidate } },
      limit: 1,
      overrideAccess: true,
    })
    if (!clash.docs[0]) {
      next.publicId = candidate
      return data
    }
  }
  // 三次都撞上：让这次建号失败并给出可读原因。库里亿万分之一规模的巧合不值得再赌
  throw new APIError(translatorOf(req)('adm.users.reason.publicIdExhausted'), 500)
}

// 账号不能改自己的角色、不能停用自己：一旦保存成功，下一个请求就没有原来的权限了，没有人能再改回来。
// 这条对所有人成立（有「管理用户」权限的人才改得了这两项）。只看本次请求是否真的改了「角色」或「账号状态」——
// 改自己的资料（用户名、手机号、密码）与登录后的时间戳更新都不碰这两项，照常放行
const preventSelfLockout: CollectionBeforeChangeHook<User> = async ({ data, operation, originalDoc, req }) => {
  if (operation !== 'update' || !req.user || !originalDoc) return data
  if (String(req.user.id) !== String(originalDoc.id)) return data
  const changesRole = data.role !== undefined && asId(data.role) !== asId(originalDoc.role)
  const disablesSelf = data.status !== undefined && data.status !== 'active'
  if (changesRole || disablesSelf) {
    // 用带状态码的错误：后台表单与 REST 会把原因原样显示出来（普通 Error 只会变成 500）；原因按后台界面的语言取词
    throw new APIError(translatorOf(req)('adm.users.reason.selfLockout'), 422)
  }
  return data
}

// 角色、账号状态、客户范围只有具备「管理用户」权限的人能改（字段级写权限）。Payload 对没有写权限的字段是悄悄丢掉的：
// 请求照样成功、字段保持原值——本人改资料时带上这几项，看到的是「保存成功」却什么都没变，也没人告诉他原因。
// 下面两个钩子把这件事改成明说：本次请求确实要改这几项时直接拒绝并说明原因。
//
// 要在操作一开始就记下原始提交：集合的 beforeValidate 拿到的 data 已经是字段级 beforeValidate 处理过的，
// 没有写权限的字段在那里被悄悄换回原值，分不清「提交的就是原值」还是「改了但被丢掉」
const noteProtectedFields: CollectionBeforeOperationHook<'users'> = ({ args, operation, req }) => {
  if (operation !== 'update') return args
  const data = (args.data ?? {}) as Record<string, unknown>
  ;(req.context as { accountFieldsSubmitted?: Record<string, unknown> }).accountFieldsSubmitted = {
    role: data.role,
    status: data.status,
    accessibleCustomers: data.accessibleCustomers,
  }
  return args
}

// 提交原样的值（后台表单保存时会带上全部字段）不算修改
const explainProtectedFields: CollectionBeforeValidateHook<User> = ({ operation, originalDoc, req }) => {
  if (operation !== 'update' || !originalDoc || !req.user || can(req.user, 'users.manage')) return
  const submitted = (req.context as { accountFieldsSubmitted?: Record<string, unknown> }).accountFieldsSubmitted
  if (!submitted) return
  const before = originalDoc as unknown as Record<string, unknown>
  const changesRole = submitted.role !== undefined && asId(submitted.role) !== asId(before.role)
  const changesStatus = submitted.status !== undefined && submitted.status !== before.status
  const changesCustomers = submitted.accessibleCustomers !== undefined && JSON.stringify(idList(submitted.accessibleCustomers)) !== JSON.stringify(idList(before.accessibleCustomers))
  if (changesRole || changesStatus || changesCustomers) {
    throw new APIError(translatorOf(req)('adm.users.reason.protectedFields'), 403)
  }
}

import { L, N } from '@/lib/payload/labels'

const isSelf = (req: { user?: User | null }, id: number | string | unknown) => Boolean(req.user) && String(req.user?.id) === String(id)
const canReadUser = ({ req, id }: { req: { user?: User | null }; id: number | string }) => isSelf(req, id) || can(req.user, 'users.read', 'users.manage')
const canUpdateUser = ({ req, id }: { req: { user?: User | null }; id: number | string }) => isSelf(req, id) || can(req.user, 'users.manage')

export const Users: CollectionConfig = {
  slug: 'users',
  labels: N('用户', 'User', 'Users'),
  defaultSort: '-createdAt',
  admin: {
    defaultColumns: ['email', 'role', 'status', 'lastLoginAt', 'updatedAt'],
    listSearchableFields: ['email', 'username', 'phone'],
    group: L('组织', 'Organization'),
    useAsTitle: 'email',
  },
  access: {
    admin: ({ req }) => Boolean(req.user),
    create: allow('users.manage'),
    // 按 ID 读：本人，或有「查看用户」或「管理用户」权限；列出全部账号要有「查看用户」
    read: ({ req, id }) => (id ? canReadUser({ req, id }) : can(req.user, 'users.read')),
    // 按 ID 改：本人改自己的资料（角色、状态、客户范围另有字段级权限），或有「管理用户」权限
    update: ({ req, id }) => (id ? canUpdateUser({ req, id }) : can(req.user, 'users.manage')),
    delete: allow('users.manage'),
  },
  auth: {
    verify: true,
    forgotPassword: {
      expiration: 1000 * 60 * 60,
    },
    tokenExpiration: 60 * 60 * 8,
    useAPIKey: false,
  },
  fields: [
    {
      type: 'tabs',
      tabs: [
        {
          label: L('账号', 'Account'),
          fields: [
            {
              // 显示名：页头账号区与菜单上显示它，没有就退回用户名 / 邮箱。本人改自己的，40 字以内
              name: 'displayName',
              label: L('显示名', 'Display name'),
              type: 'text',
              maxLength: 40,
            },
            {
              // 用户 ID：建号时由 assignPublicId 钩子生成（U + 8 位 base32），唯一、不可改。个人资料页与「我的 API 用量」上显示、可复制
              name: 'publicId',
              label: L('用户 ID', 'User ID'),
              type: 'text',
              unique: true,
              index: true,
              admin: {
                readOnly: true,
                description: L('建号时生成，唯一且不可改；分享给协作者用它，不必透露邮箱', 'Generated at sign-up, unique and immutable; share this instead of your email'),
              },
              access: {
                update: () => false,
              },
            },
            {
              name: 'jobTitle',
              label: L('职位', 'Job title'),
              type: 'text',
              maxLength: 80,
            },
            {
              // 单位：可空。个人资料页上本人维护
              name: 'organization',
              label: L('单位', 'Organization'),
              type: 'text',
              maxLength: 120,
            },
            {
              name: 'username',
              label: L('用户名', 'Username'),
              type: 'text',
              unique: true,
              index: true,
            },
            {
              name: 'phone',
              label: L('手机号', 'Phone'),
              type: 'text',
              unique: true,
              index: true,
              // 与注册、验证码登录共用同一个大陆手机号规则；留空表示不登记
              validate: (value: unknown) => {
                const text = value === null || value === undefined ? '' : String(value).trim()
                return !text || phoneRegex.test(text) || '手机号格式不正确'
              },
            },
            {
              // 通知语言（清单第 159 节）：发给这个账号的通知邮件按它取词，留空按系统默认语言（中文）。
              // 界面语言在 cookie 里、每个浏览器各不相同，服务端发邮件时拿不到，所以账号上另记一份。
              // 本人可以在账号安全页改（接口 api/auth/notification-locale，不走这个表单）；选项写每种语言自己的名字
              name: 'notificationLocale',
              label: L('通知语言', 'Notification language'),
              type: 'select',
              options: LOCALES.map((code) => ({ label: LOCALE_META[code].label, value: code })),
              admin: {
                description: L(
                  '发给这个账号的通知邮件用这种语言写；不选时用系统默认语言（中文）',
                  'Notification emails sent to this account are written in this language; when it is not set the system default (Chinese) is used',
                ),
              },
            },
            {
              // 账号关联到角色。能做什么、能看哪些数据都由角色决定（lib/access/policy.ts）
              name: 'role',
              label: L('角色', 'Role'),
              type: 'relationship',
              relationTo: 'roles',
              required: true,
              index: true,
              // 表单里用自定义下拉：角色名称按后台语言显示（Payload 默认的关系下拉只显示记录的标题字段）
              admin: {
                components: { Cell: '/components/admin/RoleCells#UserRoleCell', Field: '/components/admin/RoleSelectField#RoleSelectField' },
              },
              access: {
                update: allow('users.manage'),
              },
            },
            {
              name: 'status',
              label: L('账号状态', 'Account status'),
              type: 'select',
              admin: { components: { Cell: '/components/admin/StatusCell#StatusCell' } },
              // 自助注册出来的是「待验证」；有「管理用户」权限的人在后台新建时表单默认给「启用」（建出来的账号直接可用，
              // 需要对方走邮箱验证时再手动改成「待验证」）
              defaultValue: ({ user }) => (can(user, 'users.manage') ? 'active' : 'pending_verification'),
              required: true,
              options: [
                { label: L('启用', 'Active'), value: 'active' },
                { label: L('待验证', 'Pending verification'), value: 'pending_verification' },
                { label: L('禁用', 'Disabled'), value: 'disabled' },
                { label: L('锁定', 'Locked'), value: 'locked' },
              ],
              access: {
                update: allow('users.manage'),
              },
            },
            {
              name: 'accessibleCustomers',
              label: L('客户范围', 'Customer scope'),
              type: 'relationship',
              relationTo: 'customers',
              hasMany: true,
              admin: {
                description: L('账号的可访问客户。角色的数据范围是「客户」或「本人」时受它限制；范围是「全部」的角色不受限', 'The customers an account can access. It limits roles whose data scope is "customers" or "own"; roles with the "all" scope are not limited'),
              },
              access: {
                update: allow('users.manage'),
              },
            },
            {
              // 头像：指向文件库（stored-files，来源类型 avatar）里那份 384×384 的方形 WebP 正本。
              // 指针只由 api/account/avatar 接口写（上传 / 删除），表单里不显示；读取接口按它取对象、按尺寸现裁
              name: 'avatarStoredFile',
              label: L('头像文件', 'Avatar file'),
              type: 'relationship',
              relationTo: 'stored-files',
              admin: { hidden: true },
            },
            {
              // 头像更新时间：读取地址带它当版本号（?v=…），换头像之后缓存立即失效
              name: 'avatarUpdatedAt',
              label: L('头像更新时间', 'Avatar updated at'),
              type: 'date',
              admin: { readOnly: true },
            },
            {
              // 自助注册时勾选「同意条款」的时间（资料这一轮）：注册接口在勾选时写入，后台只读。
              // 管理员建号没有勾选动作，不写这个字段
              name: 'termsAcceptedAt',
              label: L('条款同意时间', 'Terms accepted at'),
              type: 'date',
              admin: { readOnly: true },
            },
            {
              // 勾选时的条款版本（lib/settings 的 REGISTER_TERMS_VERSION）：条款更新后能看出每个账号同意的是哪一版
              name: 'termsVersion',
              label: L('条款版本', 'Terms version'),
              type: 'text',
              admin: { readOnly: true },
            },
          ],
        },
        {
          label: L('登录与验证', 'Sign-in and verification'),
          fields: [
            {
              name: 'emailVerifiedAt',
              label: L('邮箱验证时间', 'Email verified at'),
              type: 'date',
              admin: {
                readOnly: true,
              },
            },
            {
              name: 'phoneVerifiedAt',
              label: L('手机验证时间', 'Phone verified at'),
              type: 'date',
              admin: {
                readOnly: true,
              },
            },
            {
              name: 'lastLoginAt',
              label: L('最近登录时间', 'Last login'),
              type: 'date',
              admin: {
                readOnly: true,
              },
            },
            {
              name: 'authMethods',
              label: L('认证方式', 'Auth methods'),
              type: 'select',
              hasMany: true,
              defaultValue: ['email_password'],
              options: [
                { label: L('邮箱密码', 'Email and password'), value: 'email_password' },
                { label: L('手机密码', 'Phone and password'), value: 'phone_password' },
                { label: L('短信验证码', 'SMS code'), value: 'sms_code' },
                { label: L('邮箱验证码', 'Email code'), value: 'email_code' },
                { label: L('企业单点登录 (OIDC)', 'Enterprise SSO (OIDC)'), value: 'oidc' },
              ],
            },
            {
              name: 'totpEnabled',
              label: L('已启用双因素认证 (2FA)', '2FA enabled'),
              type: 'checkbox',
              defaultValue: false,
              admin: { readOnly: true },
            },
            {
              name: 'totpSecretEncrypted',
              label: L('2FA 加密密钥', 'Encrypted TOTP secret'),
              type: 'text',
              access: { read: () => false, update: () => false },
              admin: { hidden: true },
            },
            {
              name: 'totpBackupCodes',
              label: L('2FA 备用恢复码哈希', 'Backup code hashes'),
              type: 'json',
              access: { read: () => false, update: () => false },
              admin: { hidden: true },
            },
            {
              name: 'totpVerifiedAt',
              label: L('2FA 启用时间', '2FA verified at'),
              type: 'date',
              admin: { readOnly: true },
            },
            {
              name: 'oidcSubject',
              label: L('OIDC 身份标识', 'OIDC subject'),
              type: 'text',
              unique: true,
              index: true,
              admin: { readOnly: true },
            },
          ],
        },
      ],
    },
    // 以下是不落库的字段，读的时候由读取钩子按角色补出来（见 services/roleResolution.ts）：
    // roleCode、permissions、dataScope 给访问策略用，roleName / roleNameEn 给界面显示角色名
    { name: 'roleCode', type: 'text', virtual: true, admin: { hidden: true } },
    { name: 'roleName', type: 'text', virtual: true, admin: { hidden: true } },
    { name: 'roleNameEn', type: 'text', virtual: true, admin: { hidden: true } },
    {
      name: 'permissions',
      type: 'select',
      hasMany: true,
      virtual: true,
      options: PERMISSIONS.map((permission) => ({ label: permissionCatalog[permission].label, value: permission })),
      admin: { hidden: true },
    },
    { name: 'dataScope', type: 'select', virtual: true, options: dataScopeOptions, admin: { hidden: true } },
  ],
  hooks: {
    beforeValidate: [explainProtectedFields],
    beforeChange: [treatActiveAsVerified, preventSelfLockout, guardRoleAssignment, assignPublicId],
    afterRead: [withRolePermissions],
    beforeOperation: [noteProtectedFields, guardLoginEntry, refusePublishedDefaultPassword],
    // 有业务记录（人工确认/触发任务/上传文件等）的用户删除会破坏审计链路或触发非空约束：
    // 拒绝删除并给出可读提示，正确做法是禁用账号（保留历史归属）
    beforeDelete: [
      async ({ id, req }) => {
        // 系统管理员的账号只有系统管理员能删
        await guardSuperAdminDelete({ id, req })
        const reviews = await req.payload.count({
          collection: 'bom-row-reviews',
          where: { reviewedBy: { equals: id } },
          overrideAccess: true,
        })
        if (reviews.totalDocs > 0) {
          throw new APIError(translatorOf(req)('adm.users.reason.hasReviews'), 422)
        }
        // 行评论同理（阶段 3-4）：作者或标已解决的人要留得住
        const comments = await req.payload.count({
          collection: 'bom-row-comments',
          where: { or: [{ author: { equals: id } }, { resolvedBy: { equals: id } }] },
          overrideAccess: true,
        })
        if (comments.totalDocs > 0) {
          throw new APIError(translatorOf(req)('adm.users.reason.hasComments'), 422)
        }
        const jobs = await req.payload.count({
          collection: 'import-jobs',
          where: { triggeredBy: { equals: id } },
          overrideAccess: true,
        })
        if (jobs.totalDocs > 0) {
          throw new APIError(translatorOf(req)('adm.users.reason.hasJobs'), 422)
        }
        // 建立过的焊接板同理：板子的建立人列不允许为空，删账号会被数据库挡下（报错读不懂）
        const boards = await req.payload.count({
          collection: 'solder-boards',
          where: { createdBy: { equals: id } },
          overrideAccess: true,
        })
        if (boards.totalDocs > 0) {
          throw new APIError(translatorOf(req)('adm.users.reason.hasSolderBoards'), 422)
        }
        // 个人正则规则的归属列不允许为空：删除账号前先删掉他的个人规则（逐条经钩子留审计）。
        // 规则是账号私有的配置，不属于需要保留的历史业务数据
        await req.payload.delete({
          collection: 'user-regex-rules',
          where: { owner: { equals: id } },
          user: req.user,
          overrideAccess: true,
        })
        // 焊接进度（每人在每块板上的已焊位号）同样是账号私有的工作状态：账号删了就没有意义，随账号一起删
        await req.payload.delete({
          collection: 'solder-progress',
          where: { user: { equals: id } },
          req,
          user: req.user,
          overrideAccess: true,
        })
        // 物料收藏同理（资料这一轮）：账号私有的偏好记录，随账号一起删；物料的删除在物料集合的删除钩子里清收藏
        await req.payload.delete({
          collection: 'material-favorites',
          where: { user: { equals: id } },
          user: req.user,
          overrideAccess: true,
        })
        // 外部身份关联（企业登录）是账号私有的凭据，不属于要保留的历史业务数据：
        // 账号删除后 (providerSlug, subject) 会被同一个人在新账号上重新关联，留着旧关联反而挡路
        await req.payload.delete({
          collection: 'sso-identities',
          where: { user: { equals: id } },
          user: req.user,
          overrideAccess: true,
        })
        // 头像文件：账号没了头像也没了意义。先删文件库记录（指针马上就要消失，不会有人再引用它），再删对象
        const avatarFileId = avatarFileIdOf(await req.payload.findByID({ collection: 'users', id: String(id), depth: 0, overrideAccess: true }))
        if (avatarFileId) await deleteAvatarFile(req.payload, avatarFileId)
      },
    ],
    // 审计快照里的角色记编码而不是角色记录的 ID（accountSnapshot）
    afterChange: [auditAfterChange('security', 'users', accountSnapshot)],
    afterDelete: [auditAfterDelete('security', 'users', accountSnapshot)],
    beforeLogin: [blockUnusableAccount],
    afterLogin: [stampLastLogin],
    afterLogout: [recordLogout],
  },
}
