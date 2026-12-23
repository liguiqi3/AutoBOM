// @vitest-environment node
import { getPayload, type Payload, type RequiredDataFromCollectionSlug } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import config from '@/payload.config'
import type { User } from '@/payload-types'
import { can, canAccessCustomer, type Actor } from '@/lib/access/policy'
import { type DataScope, PERMISSIONS, type Permission } from '@/lib/access/permissions'
import { getDbPool } from '@/lib/db/pool'
import { transitionBomLifecycle } from '@/modules/bom'
import { BUILT_IN_ROLES, type BuiltinRoleDefinition } from '@/modules/identity'
import { ensureDefaultRuleVersion } from '@/modules/matching'
import { setFeeCodeMap } from '@/modules/processingFee'
import { createBoard, listBoards } from '@/modules/solder'
import { createQuotation, issueQuotation } from '@/modules/quotation'
import { addRowComment, assignReview, claimReview, decideApproval, decideRows, requestApproval, triageReview } from '@/modules/review'
import { transitionRuleVersion } from '@/modules/rules'

import { roleId } from '../helpers/roles'
import { cleanupQuotableBom, emptyQuotableTrack, seedQuotableBom, type QuotableTrack } from '../helpers/seedQuotableBom'

// Local API 的 user 参数要的是完整的用户文档
type Account = User & { collection: 'users' }

// 内置角色的预置数据（与 identity 模块写库时的形状一致），防护用例收尾时用它把被改动的内置角色恢复原样
const roleData = (definition: BuiltinRoleDefinition): RequiredDataFromCollectionSlug<'roles'> => ({
  name: definition.name,
  nameEn: definition.nameEn,
  code: definition.code,
  description: definition.description,
  descriptionEn: definition.descriptionEn,
  permissions: definition.permissions,
  dataScope: definition.dataScope,
  isSystem: true,
  status: 'active',
})

// 权限点矩阵（平台蓝图 3.8 / 清单 N2-04）：每个权限点至少一条允许与一条拒绝的集成用例。
// 做法：现场新建一个「只有这一个权限点」的自定义角色和账号——这同时证明新增角色不需要改代码——
// 让它做一次受访问控制的操作，应当成功；再让只有无关权限点的账号做同一个操作，应当被拒（403）。
// 这里覆盖集合访问控制上的权限点；只存在于路由守卫上的权限点（重试、数据导入、BOM 转化相关）在端到端用例里按真实请求覆盖。
// 用例自建的记录全部按 ID 清理，不碰库里已有的数据

const PASSWORD = 'TestPassword123!'

type Track = {
  users: string[]
  roles: string[]
  customers: string[]
  materials: string[]
  truth: string[]
  profiles: string[]
  versions: string[]
  personalRules: string[]
  jobs: string[]
  // 复核队列用例造的一份 BOM 与它的原始文件记录；行评论用例造的评论
  bomFiles: string[]
  storedFiles: string[]
  comments: string[]
  // 加工费代码映射（权限核对写入的行）；上传权限核对建的一块焊接板
  feeCodeMaps: string[]
  solderBoards: string[]
  // 企业登录提供方（sso.manage 的探针建出来的）
  providers: string[]
  // 物料库（libraries.own 的探针建出来的，里面没有物料）
  libraries: string[]
}
const ROUTE_ONLY = new Set<Permission>([
  'jobs.retry',
  'jobs.rollback',
  'jobs.import',
  'bom.import',
  'bom.review',
  'bom.reparse',
  'bom.export',
  'runs.rerun',
  'exports.read',
])
const emptyTrack = (): Track => ({
  users: [],
  roles: [],
  customers: [],
  materials: [],
  truth: [],
  profiles: [],
  versions: [],
  personalRules: [],
  jobs: [],
  bomFiles: [],
  storedFiles: [],
  comments: [],
  feeCodeMaps: [],
  solderBoards: [],
  providers: [],
  libraries: [],
})

// 一条受访问控制的操作。allow 情形下应当成功；deny 情形下它应当以 403 被拒
type Operation = (actor: Account, fixtures: { customer: string; profile: string; draft: string; bystander: string; plainRole: string; quoteBom: string; quote: string }, track: Track, payload: Payload) => Promise<unknown>
type Probe = {
  permission: Permission
  // 同一个权限点往往守着好几处判断（列出账号与按 ID 读账号是两处），每一处各一条操作；deny 情形下逐条检查
  operations: Operation[]
  // 有的权限点是在另一个权限点之上再加一道门（内部备注是在「人工确认」之上）：allow 情形的账号要连底下的那个一起有
  with?: Permission[]
}

const forbidden = { status: 403 }

describe('权限点矩阵', () => {
  let payload: Payload
  const marker = `ip-${Date.now().toString(36)}`
  const track: Track = emptyTrack()
  // 报价用例的夹具（一份可以报价的 BOM 与它上面的一份草稿）单独记，收尾时用它自己的清理函数
  const quoteTrack: QuotableTrack = emptyQuotableTrack()
  const fixtures = { customer: '', profile: '', draft: '', bystander: '', plainRole: '', queueBom: '', commentRow: '', quoteBom: '', quote: '', approvalBom: '', lifecycleBom: '' }
  let counter = 0

  const doc = async (id: string) =>
    ({ ...(await payload.findByID({ collection: 'users', id, depth: 0, overrideAccess: true })), collection: 'users' as const }) as Account

  // 新建一个角色和一个账号：角色只有给定的权限点与数据范围。账号的权限在每次读取时按角色补出来，不需要重启或清缓存
  const account = async (permissions: Permission[], dataScope: DataScope = 'all', accessibleCustomers: string[] = []) => {
    counter += 1
    const role = await payload.create({
      collection: 'roles',
      data: { name: `权限核对 ${counter}`, code: `${marker}-${counter}`, permissions, dataScope, isSystem: false, status: 'active' },
      overrideAccess: true,
    })
    track.roles.push(String(role.id))
    const user = await payload.create({
      collection: 'users',
      data: {
        email: `perm-${marker}-${counter}@autobom.test`,
        password: PASSWORD,
        role: role.id,
        status: 'active',
        _verified: true,
        accessibleCustomers,
      },
      overrideAccess: true,
    })
    track.users.push(String(user.id))
    return doc(String(user.id))
  }

  // 与被测权限点无关的一个权限点（被测的恰好是它时换一个）
  const unrelated = (permission: Permission): Permission => (permission === 'materials.read' ? 'audit.read' : 'materials.read')

  beforeAll(async () => {
    payload = await getPayload({ config })
    const customer = await payload.create({
      collection: 'customers',
      data: { name: `${marker}-A`, code: `${marker}-A`, status: 'active' },
      overrideAccess: true,
    })
    track.customers.push(String(customer.id))
    fixtures.customer = String(customer.id)
    const profile = await payload.create({
      collection: 'bom-import-profiles',
      data: { customer: customer.id, profileName: `${marker}-profile` } as never,
      overrideAccess: true,
    })
    track.profiles.push(String(profile.id))
    fixtures.profile = String(profile.id)
    // 一个用内置「普通用户」角色的旁观账号：给「按 ID 读 / 改 / 删别人的账号」的用例当对象（系统调用建号，记下来收尾时清）
    fixtures.plainRole = await roleId(payload, 'user')
    const bystander = await payload.create({
      collection: 'users',
      data: { email: `perm-${marker}-bystander@autobom.test`, password: PASSWORD, role: fixtures.plainRole, status: 'active', _verified: true },
      overrideAccess: true,
    })
    track.users.push(String(bystander.id))
    fixtures.bystander = String(bystander.id)
    // 复核队列用的一份 BOM：匹配已完成、还有一条待处理行（队列里的一行的样子）
    const storedFile = await payload.create({
      collection: 'stored-files',
      data: { filename: `${marker}-queue.xlsx`, originalFilename: `${marker}-queue.xlsx`, size: 128, sha256: `${marker}-queue`, storageKey: `int/${marker}-queue.xlsx`, bucket: 'autobom', sourceType: 'bom' } as never,
      overrideAccess: true,
    })
    track.storedFiles.push(String(storedFile.id))
    const queueBom = await payload.create({
      collection: 'bom-files',
      data: { file: storedFile.id, customer: customer.id, versionLabel: `e2e-bom-${marker}-queue`, hash: `${marker}-queue`, parseStatus: 'completed' } as never,
      overrideAccess: true,
    })
    track.bomFiles.push(String(queueBom.id))
    fixtures.queueBom = String(queueBom.id)
    const queueRow = await payload.create({
      collection: 'bom-rows',
      data: { bomFile: queueBom.id, customer: customer.id, rowNo: 1, rawData: { marker }, description: `权限核对占位行 ${marker}`, currentStatus: 'matched' } as never,
      overrideAccess: true,
    })
    fixtures.commentRow = String(queueRow.id)
    // 报价用例的夹具：一份可以报价的 BOM。待确认的那一行先经真实复核确认掉，再以「只有生成权限」的账号建好一份草稿
    const quotable = await seedQuotableBom(payload, {
      marker: `${marker}-q`,
      reviewedBy: fixtures.bystander,
      ruleVersionId: String((await ensureDefaultRuleVersion(payload)).id),
      customerId: fixtures.customer,
    })
    for (const key of Object.keys(quoteTrack) as Array<keyof QuotableTrack>) quoteTrack[key].push(...quotable.track[key])
    fixtures.quoteBom = quotable.seed.bomFileId
    await decideRows(payload, { bomFileId: fixtures.quoteBom, user: await account(['bom.review']), action: 'confirm_top', rowIds: [quotable.seed.rowIds.open] })
    fixtures.quote = (await createQuotation(payload, { bomFileId: fixtures.quoteBom, user: await account(['quotes.create']) })).id
    quoteTrack.quotations.push(fixtures.quote)

    // 四眼审批的夹具：一个要求交付前审批的客户，名下一份复核已完成（没有行）的 BOM，申请已经提出。
    // 申请人是另一个只有「人工确认」的账号；allow 情形的账号来审批，deny 情形的账号在权限点那一步就被拒
    const approvalCustomer = await payload.create({
      collection: 'customers',
      data: { name: `权限核对 审批 ${marker}`, code: `${marker}-apv`, status: 'active', reviewApprovalRequired: true } as never,
      overrideAccess: true,
    })
    track.customers.push(String(approvalCustomer.id))
    const approvalStored = await payload.create({
      collection: 'stored-files',
      data: { filename: `${marker}-apv.xlsx`, originalFilename: `${marker}-apv.xlsx`, size: 128, sha256: `${marker}-apv`, storageKey: `int/${marker}-apv.xlsx`, bucket: 'autobom', sourceType: 'bom' } as never,
      overrideAccess: true,
    })
    track.storedFiles.push(String(approvalStored.id))
    const approvalBom = await payload.create({
      collection: 'bom-files',
      data: { file: approvalStored.id, customer: approvalCustomer.id, versionLabel: `e2e-bom-${marker}-apv`, hash: `${marker}-apv`, parseStatus: 'completed' } as never,
      overrideAccess: true,
    })
    track.bomFiles.push(String(approvalBom.id))
    fixtures.approvalBom = String(approvalBom.id)
    await getDbPool().query('UPDATE bom_files SET review_completed_at = now() WHERE id = $1', [approvalBom.id])
    // 空库上可能还没有任何带「四眼审批」权限点的存量账号，先建一个候选审批人让 requestApproval 在空库上也能自给自足
    await account(['review.approve'])
    await requestApproval(payload, { bomFileId: fixtures.approvalBom, user: await account(['bom.review']) })

    // 生命周期与冻结的夹具：单独一份已完成的 BOM，避免冻结影响其他复核队列用例
    const lifecycleBom = await payload.create({
      collection: 'bom-files',
      data: { file: storedFile.id, customer: customer.id, versionLabel: `e2e-bom-${marker}-lc`, hash: `${marker}-lc`, parseStatus: 'completed' } as never,
      overrideAccess: true,
    })
    track.bomFiles.push(String(lifecycleBom.id))
    fixtures.lifecycleBom = String(lifecycleBom.id)
  })

  afterAll(async () => {
    // 报价夹具先清（报价单引用着它的 BOM 与物料）
    await cleanupQuotableBom(getDbPool(), quoteTrack)
    // 只清理本用例创建的数据，按记下来的 ID 删：先删审计（操作人外键指向账号），再删业务记录、账号、角色
    const pool = getDbPool()
    const targets = [
      ...track.users,
      ...track.roles,
      ...track.customers,
      ...track.materials,
      ...track.truth,
      ...track.profiles,
      ...track.versions,
      ...track.personalRules,
    ]
    await pool.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($2::text[])', [track.users, [...targets, ...track.bomFiles, ...track.storedFiles, ...track.comments, ...track.libraries]])
    await pool.query('DELETE FROM notifications WHERE recipient_id = ANY($1::uuid[])', [track.users])
    await pool.query('DELETE FROM bom_row_comments WHERE id = ANY($1::uuid[])', [track.comments])
    await pool.query('DELETE FROM processing_fee_code_maps WHERE id = ANY($1::uuid[])', [track.feeCodeMaps])
    await pool.query('DELETE FROM user_regex_rules WHERE id = ANY($1::uuid[])', [track.personalRules])
    await pool.query('DELETE FROM truth_records WHERE id = ANY($1::uuid[])', [track.truth])
    await pool.query('DELETE FROM bom_import_profiles WHERE id = ANY($1::uuid[])', [track.profiles])
    await pool.query('DELETE FROM bom_status_transitions WHERE bom_file_id = ANY($1::uuid[])', [track.bomFiles])
    await pool.query('DELETE FROM bom_rows WHERE bom_file_id = ANY($1::uuid[])', [track.bomFiles])
    await pool.query('DELETE FROM bom_files WHERE id = ANY($1::uuid[])', [track.bomFiles])
    // 焊接板按 ID 删在账号之前（板子的建立人不允许为空）：先进度与原始文件的关系表，再板子；板子的文件库记录已在 storedFiles 里
    await pool.query('DELETE FROM solder_progress WHERE board_id = ANY($1::uuid[])', [track.solderBoards])
    await pool.query('DELETE FROM solder_boards_rels WHERE parent_id = ANY($1::uuid[])', [track.solderBoards])
    await pool.query('DELETE FROM solder_boards WHERE id = ANY($1::uuid[])', [track.solderBoards])
    await pool.query('DELETE FROM stored_files WHERE id = ANY($1::uuid[])', [track.storedFiles])
    await pool.query('DELETE FROM materials WHERE id = ANY($1::uuid[])', [track.materials])
    // 物料库在物料与账号之前删（物料带着库、库带着建立人）
    await pool.query('DELETE FROM material_libraries WHERE id = ANY($1::uuid[])', [track.libraries])
    await pool.query('DELETE FROM rule_versions WHERE id = ANY($1::uuid[])', [track.versions])
    // 企业登录提供方在角色之前删（default_role 外键指向角色）
    await pool.query('DELETE FROM sso_providers WHERE id = ANY($1::uuid[])', [track.providers])
    await pool.query('DELETE FROM customers WHERE id = ANY($1::uuid[])', [track.customers])
    await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [track.users])
    await pool.query('DELETE FROM roles WHERE id = ANY($1::uuid[])', [track.roles])
  })

  // 草稿版本：给「规则版本流转」的用例用（归档一份草稿不需要通过发布门槛）。每人一份，归档后不能经接口删除，由收尾按 ID 清
  const freshDraft = async () => {
    counter += 1
    const version = await payload.create({
      collection: 'rule-versions',
      data: { versionCode: `${marker}-draft-${counter}`, status: 'draft', hash: `${marker}-draft-${counter}` },
      overrideAccess: true,
    })
    track.versions.push(String(version.id))
    return String(version.id)
  }

  const probes: Probe[] = [
    {
      permission: 'admin.access',
      operations: [
        async (actor) => {
          expect(can(actor, 'admin.access')).toBe(true)
        },
      ],
    },
    {
      permission: 'users.read',
      // 列出全部账号；按 ID 读别人的账号（本人读自己不受这个权限点限制，见「角色与账号的防护」）
      operations: [
        (actor) => payload.find({ collection: 'users', limit: 1, depth: 0, user: actor, overrideAccess: false }),
        (actor, fixtures) => payload.findByID({ collection: 'users', id: fixtures.bystander, depth: 0, user: actor, overrideAccess: false }),
      ],
    },
    {
      permission: 'users.manage',
      operations: [
        // 新建账号。分派的角色不能权限超过自己（另有防护用例），所以这里分派的是账号自己的角色
        async (actor, _fixtures, track, payload) => {
          const created = await payload.create({
            collection: 'users',
            data: { email: `${marker}-member-${counter}@autobom.test`, password: PASSWORD, role: (actor as { role?: unknown }).role, status: 'active', _verified: true } as never,
            user: actor,
            overrideAccess: false,
          })
          track.users.push(String(created.id))
        },
        // 改别人的账号
        (actor, fixtures) =>
          payload.update({ collection: 'users', id: fixtures.bystander, data: { username: `${marker}-renamed-${counter}` }, user: actor, overrideAccess: false }),
        // 删别人的账号：每次现建一个一次性的账号来删（建出来的账号记下来；万一删不成，收尾时一并清掉）
        async (actor, fixtures, track, payload) => {
          counter += 1
          const disposable = await payload.create({
            collection: 'users',
            data: { email: `${marker}-doomed-${counter}@autobom.test`, password: PASSWORD, role: fixtures.plainRole, status: 'active', _verified: true },
            overrideAccess: true,
          })
          track.users.push(String(disposable.id))
          await payload.delete({ collection: 'users', id: disposable.id, user: actor, overrideAccess: false })
        },
      ],
    },
    { permission: 'roles.read', operations: [(actor) => payload.find({ collection: 'roles', limit: 1, depth: 0, user: actor, overrideAccess: false })] },
    {
      permission: 'roles.manage',
      operations: [
        (actor) =>
          payload.update({ collection: 'roles', id: (actor as { role?: unknown }).role as string, data: { description: `${marker} 改说明` }, user: actor, overrideAccess: false }),
      ],
    },
    { permission: 'rules.read', operations: [(actor) => payload.find({ collection: 'truth-records', limit: 1, depth: 0, user: actor, overrideAccess: false })] },
    {
      permission: 'rules.write',
      operations: [
        async (actor, fixtures, track) => {
          const created = await payload.create({
            collection: 'truth-records',
            data: { customer: fixtures.customer, refdesPattern: `^PERM${counter}`, category: '权限核对', package: '0402' } as never,
            user: actor,
            overrideAccess: false,
          })
          track.truth.push(String(created.id))
        },
      ],
    },
    {
      permission: 'rules.publish',
      operations: [
        async (actor) => {
          await transitionRuleVersion(payload, { id: await freshDraft(), status: 'archived', user: actor })
        },
      ],
    },
    // 复核队列的三个权限点只守在 review 模块的服务上（领取、分派、分诊），没有集合访问控制
    {
      permission: 'review.claim',
      operations: [async (actor) => claimReview(payload, { id: fixtures.queueBom, user: actor })],
    },
    {
      permission: 'review.assign',
      operations: [
        // 分派给一个能做人工确认、看得到全部数据的账号（现场建，收尾时清）
        async (actor, _fixtures, track, payload) => {
          const assignee = await account(['bom.review'], 'all')
          await assignReview(payload, { id: fixtures.queueBom, user: actor, assigneeId: String(assignee.id) })
        },
      ],
    },
    {
      permission: 'review.triage',
      operations: [async (actor) => triageReview(payload, { id: fixtures.queueBom, user: actor, input: { priority: 'high' } })],
    },
    // 四眼审批只守在 review 模块的 decideApproval 上；allow 情形的账号审批掉这份待审批的 BOM，deny 情形在权限点那一步被拒
    {
      permission: 'review.approve',
      operations: [async (actor) => decideApproval(payload, { bomFileId: fixtures.approvalBom, user: actor, decision: 'approve' })],
    },
    // 内部备注只守在 review 模块的 addRowComment 上（集合对 Payload REST 与后台表单不开放写入）；对客户的提问不受这个权限点约束。
    // 它是「人工确认」之上的一道门：allow 情形的账号两个都要有；只有「人工确认」而没有它的账号被拒，另见 rowComments.int.spec
    {
      permission: 'review.note',
      with: ['bom.review'],
      operations: [
        async (actor, _fixtures, track) => {
          const created = await addRowComment(payload, { rowId: fixtures.commentRow, user: actor, comment: { body: '权限核对的内部备注', kind: 'internal' } })
          track.comments.push(created.id)
        },
      ],
    },
    {
      permission: 'rules.personal',
      operations: [
        async (actor, _fixtures, track) => {
          const created = await payload.create({
            collection: 'user-regex-rules',
            data: { name: `权限核对 ${counter}`, pattern: `PERM${counter}`, flags: 'i' } as never,
            user: actor,
            overrideAccess: false,
          })
          track.personalRules.push(String(created.id))
        },
      ],
    },
    { permission: 'jobs.read', operations: [(actor) => payload.find({ collection: 'import-jobs', limit: 1, depth: 0, user: actor, overrideAccess: false })] },
    { permission: 'files.read', operations: [(actor) => payload.find({ collection: 'stored-files', limit: 1, depth: 0, user: actor, overrideAccess: false })] },
    { permission: 'bom.read', operations: [(actor) => payload.find({ collection: 'bom-files', limit: 1, depth: 0, user: actor, overrideAccess: false })] },
    {
      permission: 'bom.lifecycle',
      operations: [async (actor) => transitionBomLifecycle(payload, { bomFileId: fixtures.lifecycleBom, user: actor, action: 'freeze' })],
    },
    { permission: 'audit.read', operations: [(actor) => payload.find({ collection: 'audit-logs', limit: 1, depth: 0, user: actor, overrideAccess: false })] },
    {
      permission: 'data.maintain',
      operations: [
        (actor, fixtures) =>
          payload.update({ collection: 'bom-import-profiles', id: fixtures.profile, data: { profileName: `${marker}-profile-${counter}` } as never, user: actor, overrideAccess: false }),
      ],
    },
    { permission: 'customers.read', operations: [(actor) => payload.find({ collection: 'customers', limit: 1, depth: 0, user: actor, overrideAccess: false })] },
    {
      permission: 'customers.write',
      operations: [
        async (actor, _fixtures, track) => {
          const created = await payload.create({
            collection: 'customers',
            data: { name: `${marker}-C-${counter}`, status: 'active' } as never,
            user: actor,
            overrideAccess: false,
          })
          track.customers.push(String(created.id))
        },
      ],
    },
    { permission: 'materials.read', operations: [(actor) => payload.find({ collection: 'materials', limit: 1, depth: 0, user: actor, overrideAccess: false })] },
    {
      permission: 'materials.write',
      operations: [
        async (actor, _fixtures, track) => {
          const created = await payload.create({
            collection: 'materials',
            data: { materialCode: `${marker}-M-${counter}`, normalizedName: `${marker}-M-${counter}` } as never,
            user: actor,
            overrideAccess: false,
          })
          track.materials.push(String(created.id))
        },
      ],
    },
    {
      permission: 'libraries.own',
      operations: [
        // 新建自己的物料库（名称唯一的是建立人 + 名称，库是空的，收尾按 ID 删）
        async (actor, _fixtures, track) => {
          const created = await payload.create({
            collection: 'material-libraries',
            data: { name: `矩阵核对 ${counter}` } as never,
            user: actor,
            overrideAccess: false,
          })
          track.libraries.push(String(created.id))
        },
      ],
    },
    { permission: 'prices.read', operations: [(actor) => payload.find({ collection: 'price-lists', limit: 1, depth: 0, user: actor, overrideAccess: false })] },
    {
      permission: 'prices.manage',
      operations: [
        async (actor) => {
          const created = await payload.create({
            collection: 'price-lists',
            data: { code: `${marker}-PL-${counter}`, name: `权限核对 ${counter}`, kind: 'supplier', currency: 'CNY', status: 'active', effectiveFrom: '2020-01-01' } as never,
            user: actor,
            overrideAccess: false,
          })
          quoteTrack.priceLists.push(String(created.id))
        },
      ],
    },
    // 报价单带着成本与毛利：读它是一个权限点；生成与计价、发布与结论各是一个
    { permission: 'quotes.read', operations: [(actor) => payload.find({ collection: 'quotations', limit: 1, depth: 0, user: actor, overrideAccess: false })] },
    { permission: 'quotes.create', operations: [(actor, fixtures) => createQuotation(payload, { bomFileId: fixtures.quoteBom, user: actor })] },
    { permission: 'quotes.issue', operations: [(actor, fixtures) => issueQuotation(payload, { id: fixtures.quote, user: actor, allowUnpriced: true })] },
    // 加工费规则库（清单第 197 节）：看版本与映射是一个权限点，建草稿 / 上调 / 发布 / 映射是另一个（映射是最轻的一个写动作）
    { permission: 'fees.read', operations: [(actor) => payload.find({ collection: 'processing-fee-lists', limit: 1, depth: 0, user: actor, overrideAccess: false })] },
    {
      permission: 'fees.manage',
      operations: [
        async (actor, _fixtures, track) => {
          const saved = await setFeeCodeMap(payload, { key: `${marker}-FEECODE-${counter}`, ruleId: '', note: '权限核对', user: actor })
          track.feeCodeMaps.push(saved.id)
        },
      ],
    },
    // 焊接（清单第 198 节）：看列表是一个权限点，传板是另一个。传板只要有上传权限——只有上传、没有查看的账号传得了、看不到（见焊接板的用例）
    { permission: 'solder.read', operations: [(actor) => listBoards(payload, { user: actor })] },
    {
      permission: 'solder.upload',
      operations: [
        async (actor, _fixtures, track) => {
          // 文件名是 .txt、内容是逗号分隔的（导入器按 CSV 再读一遍）；板子与它的文件库记录记下来收尾时清
          const board = await createBoard(payload, {
            user: actor,
            title: '权限核对 焊接板',
            placementFiles: [{ buffer: Buffer.from('Designator,Mid X,Mid Y,Layer\nR1,10,0,Top\nC1,20,5,Bottom\n', 'utf8'), fileName: 'perm.txt', mimeType: 'text/plain' }],
          })
          track.solderBoards.push(board.id)
          const record = await payload.findByID({ collection: 'solder-boards', id: board.id, depth: 0, overrideAccess: true })
          const raw = record as unknown as { pcbdataFile?: unknown; inputFiles?: unknown }
          const ids = [raw.pcbdataFile, ...(Array.isArray(raw.inputFiles) ? raw.inputFiles : [raw.inputFiles])]
            .map((value) => (typeof value === "object" && value !== null ? String((value as { id: unknown }).id) : String(value ?? "")))
            .filter((id) => /^[0-9a-f-]{36}$/i.test(id))
          expect(ids.length).toBeGreaterThan(1)
          track.storedFiles.push(...ids)
        },
      ],
    },
    // 企业登录：管理（2026-12-19）：后台配一家企业登录。探针走外部提交路径（提交明文密钥、不带内部写入标记，
    // 与后台表单 / REST 相同）——权限点与集合的密钥钩子一起被盖住
    {
      permission: 'sso.manage',
      operations: [
        async (actor, _fixtures, probeTrack, payloadClient) => {
          counter += 1
          const created = await payloadClient.create({
            collection: 'sso-providers',
            data: {
              name: `矩阵核对 ${counter}`,
              slug: `probe-${marker}-${counter}`,
              kind: 'oauth2',
              clientId: 'probe-client',
              clientSecret: `probe-secret-${counter}`,
              authorizationEndpoint: 'https://sso.probe.example/authorize',
              tokenEndpoint: 'https://sso.probe.example/token',
              userinfoEndpoint: 'https://sso.probe.example/userinfo',
              subjectField: 'sub',
            } as never,
            user: actor,
            overrideAccess: false,
          })
          probeTrack.providers.push(String(created.id))
          return created
        },
      ],
    },
  ]

  it('每个不在路由上单独守卫的权限点都在这张表里，表里没有多余的', () => {
    const covered = probes.map((probe) => probe.permission).sort()
    expect(covered).toEqual(PERMISSIONS.filter((permission) => !ROUTE_ONLY.has(permission)).sort())
    expect(new Set(covered).size).toBe(covered.length)
  })

  for (const probe of probes) {
    it(`${probe.permission}：有它的账号可以做，只有无关权限点的账号被拒`, async () => {
      const allowed = await account([probe.permission, ...(probe.with ?? [])])
      for (const operation of probe.operations) await operation(allowed, fixtures, track, payload)

      const denied = await account([unrelated(probe.permission)])
      if (probe.permission === 'admin.access') {
        expect(can(denied, 'admin.access')).toBe(false)
        return
      }
      // 每一条操作都要单独被拒：同一个权限点守着好几处判断时，前一条被拒不说明后一条也被拒
      // （2026-11-27 反向验证时「按 ID 读别人的账号」被改成对所有人放行，只查「列出账号」的用例照样全绿）
      for (const operation of probe.operations) await expect(operation(denied, fixtures, track, payload)).rejects.toMatchObject(forbidden)
    })
  }

  it('没有任何权限点的角色不存在（权限点至少选一个），但角色停用后账号就什么都不能做', async () => {
    const actor = await account(['rules.read', 'materials.read'])
    // 系统调用停用角色：停用立即生效，账号读不到任何规则
    await payload.update({ collection: 'roles', id: (actor as { role?: unknown }).role as string, data: { status: 'inactive' }, overrideAccess: true })
    const after = await doc(String(actor.id))
    expect(can(after, 'rules.read')).toBe(false)
    expect(after.permissions).toEqual([])
    await expect(payload.find({ collection: 'truth-records', limit: 1, depth: 0, user: after, overrideAccess: false })).rejects.toMatchObject(forbidden)
    // 自己分不清「角色停用」和「没有登录」时都不能放行：这个账号连个人规则也建不了
    await expect(
      payload.create({ collection: 'user-regex-rules', data: { name: '停用后', pattern: 'x', flags: 'i' } as never, user: after, overrideAccess: false }),
    ).rejects.toMatchObject(forbidden)
  })
})

describe('数据范围', () => {
  let payload: Payload
  const marker = `sc-${Date.now().toString(36)}`
  const track: Track = emptyTrack()
  const ids = { customerA: '', customerB: '' }
  let counter = 0

  const doc = async (id: string) =>
    ({ ...(await payload.findByID({ collection: 'users', id, depth: 0, overrideAccess: true })), collection: 'users' as const }) as Account

  const account = async (permissions: Permission[], dataScope: DataScope, accessibleCustomers: string[] = []) => {
    counter += 1
    const role = await payload.create({
      collection: 'roles',
      data: { name: `范围核对 ${counter}`, code: `${marker}-${counter}`, permissions, dataScope, status: 'active' },
      overrideAccess: true,
    })
    track.roles.push(String(role.id))
    const user = await payload.create({
      collection: 'users',
      data: { email: `scope-${marker}-${counter}@autobom.test`, password: PASSWORD, role: role.id, status: 'active', _verified: true, accessibleCustomers },
      overrideAccess: true,
    })
    track.users.push(String(user.id))
    return { actor: await doc(String(user.id)), id: String(user.id) }
  }

  beforeAll(async () => {
    payload = await getPayload({ config })
    for (const key of ['customerA', 'customerB'] as const) {
      const customer = await payload.create({
        collection: 'customers',
        data: { name: `${marker}-${key}`, code: `${marker}-${key}`, status: 'active' },
        overrideAccess: true,
      })
      track.customers.push(String(customer.id))
      ids[key] = String(customer.id)
    }
  })

  afterAll(async () => {
    const pool = getDbPool()
    const targets = [...track.users, ...track.roles, ...track.customers]
    await pool.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($2::text[])', [track.users, [...targets, ...track.jobs]])
    await pool.query('DELETE FROM import_jobs WHERE id = ANY($1::uuid[])', [track.jobs])
    await pool.query('DELETE FROM customers WHERE id = ANY($1::uuid[])', [track.customers])
    await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [track.users])
    await pool.query('DELETE FROM roles WHERE id = ANY($1::uuid[])', [track.roles])
  })

  // 范围约束算出来是「不给看」时，Payload 直接抛 403；对调用方来说就是什么都看不到
  const customerNames = async (actor: Actor) =>
    (
      await payload.find({ collection: 'customers', where: { name: { like: `${marker}-` } }, limit: 100, depth: 0, user: actor, overrideAccess: false }).catch((error: unknown) => {
        if (error && typeof error === 'object' && 'status' in error && error.status === 403) return { docs: [] }
        throw error
      })
    ).docs
      .map((doc) => String(doc.name))
      .sort()

  it('范围「全部」：不受客户清单限制', async () => {
    const { actor } = await account(['customers.read'], 'all', [])
    expect(await customerNames(actor)).toEqual([`${marker}-customerA`, `${marker}-customerB`])
  })

  it('范围「客户」：只看得到授权客户；一个客户都没授权时什么都看不到', async () => {
    const scoped = await account(['customers.read'], 'customers', [ids.customerA])
    expect(await customerNames(scoped.actor)).toEqual([`${marker}-customerA`])
    // 能否触达某个客户，逐条判断时也是同一个结论（客户集合自身的关系字段名是 id）
    expect(canAccessCustomer(scoped.actor, ids.customerA)).toBe(true)
    expect(canAccessCustomer(scoped.actor, ids.customerB)).toBe(false)
    const none = await account(['customers.read'], 'customers', [])
    expect(await customerNames(none.actor)).toEqual([])
    expect(canAccessCustomer(none.actor, ids.customerA)).toBe(false)
  })

  it('范围「客户」：没有客户归属的记录只看自己的（导入任务）', async () => {
    const mine = await account(['jobs.read'], 'customers', [ids.customerA])
    const theirs = await account(['jobs.read'], 'customers', [ids.customerB])
    // 两个账号各触发一条导入任务；系统调用建任务（任务只由上传接口在系统层面创建）
    const job = async (sourceHash: string, owner: string | null) => {
      const created = await payload.create({
        collection: 'import-jobs',
        data: { jobType: 'bom_import', status: 'completed', sourceHash, triggeredBy: owner } as never,
        overrideAccess: true,
      })
      track.jobs.push(String(created.id))
    }
    await job(`${marker}-${mine.id}`, mine.id)
    await job(`${marker}-${theirs.id}`, theirs.id)
    const visible = async (actor: Actor) =>
      (await payload.find({ collection: 'import-jobs', where: { sourceHash: { like: `${marker}-` } }, limit: 100, depth: 0, user: actor, overrideAccess: false })).docs.length
    expect(await visible(mine.actor)).toBe(1)
    expect(await visible(theirs.actor)).toBe(1)
    const everyone = await account(['jobs.read'], 'all')
    expect(await visible(everyone.actor)).toBe(2)
  })

  it('范围「本人」：只看自己触发的导入任务；没有归属字段的集合不给看', async () => {
    const owner = await account(['jobs.read', 'customers.read'], 'own')
    const job = async (sourceHash: string, triggeredBy: string | null) => {
      const created = await payload.create({
        collection: 'import-jobs',
        data: { jobType: 'bom_import', status: 'completed', sourceHash, triggeredBy } as never,
        overrideAccess: true,
      })
      track.jobs.push(String(created.id))
    }
    // 用例自建的任务用带序号的关键字，避免与上一条用例的记录混在一起
    const key = `own-${counter}`
    await job(`${key}-mine`, owner.id)
    await job(`${key}-foreign`, null)
    const jobs = await payload.find({ collection: 'import-jobs', where: { sourceHash: { like: `${key}-` } }, limit: 100, depth: 0, user: owner.actor, overrideAccess: false })
    expect(jobs.docs.map((doc) => String(doc.sourceHash))).toEqual([`${key}-mine`])
    // 客户集合没有「归属人」字段：范围是「本人」的账号一个客户也看不到
    expect(await customerNames(owner.actor)).toEqual([])
  })
})

describe('角色与账号的防护', () => {
  let payload: Payload
  const marker = `gd-${Date.now().toString(36)}`
  const track: Track = emptyTrack()
  const ids = { adminRole: '', userRole: '', engineerRole: '', manager: '', limitedRole: '' }
  let counter = 0

  const doc = async (id: string) =>
    ({ ...(await payload.findByID({ collection: 'users', id, depth: 0, overrideAccess: true })), collection: 'users' as const }) as Account

  const role = async (permissions: Permission[], dataScope: DataScope = 'all') => {
    counter += 1
    const created = await payload.create({
      collection: 'roles',
      data: { name: `防护核对 ${counter}`, code: `${marker}-${counter}`, permissions, dataScope, status: 'active' },
      overrideAccess: true,
    })
    track.roles.push(String(created.id))
    return created
  }
  const account = async (roleIdValue: string) => {
    counter += 1
    const user = await payload.create({
      collection: 'users',
      data: { email: `guard-${marker}-${counter}@autobom.test`, password: PASSWORD, role: roleIdValue, status: 'active', _verified: true },
      overrideAccess: true,
    })
    track.users.push(String(user.id))
    return doc(String(user.id))
  }

  beforeAll(async () => {
    payload = await getPayload({ config })
    ids.adminRole = await roleId(payload, 'admin')
    ids.userRole = await roleId(payload, 'user')
    ids.engineerRole = await roleId(payload, 'engineer')
  })

  // 收尾：按 ID 清掉本组建的账号、角色和它们的审计行，然后把内置角色恢复成预置定义。
  // 这一组用例会对真实的内置角色做「本应被拒绝」的操作（改编码、删、削弱）；防护被改坏时（例如做反向验证）这些操作会真的成功，
  // 所以收尾要把内置角色恢复原样，不能指望它们从没被动过
  afterAll(async () => {
    const pool = getDbPool()
    const targets = [...track.users, ...track.roles, ...track.customers]
    await pool.query('DELETE FROM audit_logs WHERE actor_id = ANY($1::uuid[]) OR target_id = ANY($2::text[])', [track.users, targets])
    await pool.query('DELETE FROM user_regex_rules WHERE owner_id = ANY($1::uuid[])', [track.users])
    await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [track.users])
    await pool.query('DELETE FROM roles WHERE id = ANY($1::uuid[])', [track.roles])
    await pool.query('DELETE FROM customers WHERE id = ANY($1::uuid[])', [track.customers])

    for (const definition of BUILT_IN_ROLES) {
      const {
        docs: [current],
      } = await payload.find({ collection: 'roles', where: { code: { equals: definition.code } }, limit: 1, depth: 0, overrideAccess: true })
      if (!current) throw new Error(`内置角色 ${definition.code} 不见了：防护用例删掉了它，需要重新执行迁移或种子`)
      const same =
        current.name === definition.name &&
        current.nameEn === definition.nameEn &&
        current.description === definition.description &&
        current.descriptionEn === definition.descriptionEn &&
        current.dataScope === definition.dataScope &&
        Boolean(current.isSystem) === true &&
        current.status === 'active' &&
        definition.permissions.length === current.permissions.length &&
        definition.permissions.every((permission) => current.permissions.includes(permission))
      if (!same) {
        console.warn(`[permissions] 内置角色 ${definition.code} 在用例中被改动，按预置定义恢复`)
        await payload.update({ collection: 'roles', id: current.id, data: roleData(definition), overrideAccess: true })
      }
    }
  })

  // 做一次「本应被拒绝」的操作并断言状态码。万一它成功了（防护被改坏时），把建出来或删掉的记录记下来，收尾时一并处理
  const refused = async (expected: { status: number }, run: () => Promise<unknown>) => {
    const outcome = await run().then(
      (doc) => doc,
      (error: unknown) => error,
    )
    if (outcome && typeof outcome === 'object' && 'id' in outcome) track.users.push(String((outcome as { id: unknown }).id))
    expect(outcome).toMatchObject(expected)
  }

  it('角色的编码与「内置」标记创建后不能改；内置角色不能删除；还有账号在用的角色不能删除', async () => {
    const superAdmin = await account(ids.adminRole)
    const custom = await role(['rules.read'])
    const member = await account(String(custom.id))

    await expect(payload.update({ collection: 'roles', id: custom.id, data: { code: `${custom.code}-x` }, user: superAdmin, overrideAccess: false })).rejects.toMatchObject({ status: 422 })
    await expect(
      payload.update({ collection: 'roles', id: ids.userRole, data: { isSystem: false }, user: superAdmin, overrideAccess: false }),
    ).rejects.toMatchObject({ status: 422 })
    await expect(payload.delete({ collection: 'roles', id: ids.userRole, user: superAdmin, overrideAccess: false })).rejects.toMatchObject({ status: 422 })
    // 有账号在用：先给账号换角色，再删就成功了。删掉的角色仍留在清单里：它的审计行要由收尾一并清掉
    await expect(payload.delete({ collection: 'roles', id: custom.id, user: superAdmin, overrideAccess: false })).rejects.toMatchObject({ status: 422 })
    await payload.update({ collection: 'users', id: member.id, data: { role: ids.userRole }, user: superAdmin, overrideAccess: false })
    await payload.delete({ collection: 'roles', id: custom.id, user: superAdmin, overrideAccess: false })
  })

  it('系统管理员角色不能被削弱或停用：提交了别的权限、范围或状态也按原样写回', async () => {
    const superAdmin = await account(ids.adminRole)
    await payload.update({
      collection: 'roles',
      id: ids.adminRole,
      data: { permissions: ['materials.read'], dataScope: 'own', status: 'inactive' },
      user: superAdmin,
      overrideAccess: false,
    })
    const after = await payload.findByID({ collection: 'roles', id: ids.adminRole, depth: 0, overrideAccess: true })
    expect(after.permissions).toContain('users.manage')
    expect(after.dataScope).toBe('all')
    expect(after.status).toBe('active')
  })

  it('没有「管理角色」权限的账号不能改角色；有的也不能给出比自己更多的权限或更大的范围', async () => {
    const outsider = await account(ids.engineerRole)
    await expect(payload.update({ collection: 'roles', id: ids.userRole, data: { description: '越权' }, user: outsider, overrideAccess: false })).rejects.toMatchObject(forbidden)

    // 一个「只能管角色」的自定义角色：权限只有 roles.manage，范围是「客户」
    const limited = await role(['roles.manage'], 'customers')
    const manager = await account(String(limited.id))
    const target = await role(['rules.read'], 'customers')
    // 给出自己没有的权限点 → 422
    await expect(payload.update({ collection: 'roles', id: target.id, data: { permissions: ['rules.publish'] }, user: manager, overrideAccess: false })).rejects.toMatchObject({ status: 422 })
    // 把范围放大到「全部」→ 422
    await expect(payload.update({ collection: 'roles', id: target.id, data: { dataScope: 'all' }, user: manager, overrideAccess: false })).rejects.toMatchObject({ status: 422 })
    // 自己有的权限点、不超出自己的范围 → 可以
    await payload.update({ collection: 'roles', id: target.id, data: { permissions: ['roles.manage'], dataScope: 'customers' }, user: manager, overrideAccess: false })
    const after = await payload.findByID({ collection: 'roles', id: target.id, depth: 0, overrideAccess: true })
    expect(after.permissions).toEqual(['roles.manage'])
  })

  it('只有系统管理员能分派系统管理员角色、能改动系统管理员的账号；不能分派权限超过自己的角色', async () => {
    // 一个「只能管账号」的自定义角色（权限只有 users.manage，范围是「客户」）
    const limited = await role(['users.manage'], 'customers')
    const manager = await account(String(limited.id))
    ids.manager = String(manager.id)
    ids.limitedRole = String(limited.id)

    // 分派系统管理员角色 → 403
    await refused(forbidden, () =>
      payload.create({ collection: 'users', data: { email: `${marker}-x@autobom.test`, password: PASSWORD, role: ids.adminRole } as never, user: manager, overrideAccess: false }),
    )
    // 改系统管理员的账号（哪怕不改角色）→ 403
    const superAdmin = await account(ids.adminRole)
    await expect(
      payload.update({ collection: 'users', id: superAdmin.id, data: { username: `taken-${marker}` }, user: manager, overrideAccess: false }),
    ).rejects.toMatchObject(forbidden)
    // 删除系统管理员的账号 → 403
    await expect(payload.delete({ collection: 'users', id: superAdmin.id, user: manager, overrideAccess: false })).rejects.toMatchObject(forbidden)
    // 分派权限超过自己的角色（物料工程师）→ 422
    await refused({ status: 422 }, () =>
      payload.create({ collection: 'users', data: { email: `${marker}-y@autobom.test`, password: PASSWORD, role: ids.engineerRole } as never, user: manager, overrideAccess: false }),
    )
    // 分派一个权限不超过自己的角色 → 可以
    const member = await payload.create({
      collection: 'users',
      data: { email: `${marker}-z@autobom.test`, password: PASSWORD, role: limited.id } as never,
      user: manager,
      overrideAccess: false,
    })
    track.users.push(String(member.id))
    expect(String(member.role)).toBe(String(limited.id))
  })

  it('有「管理用户」权限的账号不能改自己的角色、不能停用自己', async () => {
    const manager = await doc(ids.manager)
    await expect(payload.update({ collection: 'users', id: ids.manager, data: { role: ids.userRole }, user: manager, overrideAccess: false })).rejects.toMatchObject({ status: 422 })
    // 换成一个权限与范围都不超过自己的角色（按分派规则他给得了别人）也不行：单独一条判断，不靠「不能分派超过自己的角色」兜着
    const twin = await role(['users.manage'], 'customers')
    await expect(payload.update({ collection: 'users', id: ids.manager, data: { role: twin.id }, user: manager, overrideAccess: false })).rejects.toMatchObject({ status: 422 })
    expect(String((await payload.findByID({ collection: 'users', id: ids.manager, depth: 0, overrideAccess: true })).role)).toBe(ids.limitedRole)
    await expect(payload.update({ collection: 'users', id: ids.manager, data: { status: 'disabled' }, user: manager, overrideAccess: false })).rejects.toMatchObject({ status: 422 })
  })

  it('账号读得到、改得了自己的资料；想借改资料换角色、停用自己或扩大客户范围：被拒并说明原因，什么都不会变', async () => {
    const ids2 = { customerA: '', customerB: '' }
    for (const key of Object.keys(ids2) as Array<keyof typeof ids2>) {
      const customer = await payload.create({
        collection: 'customers',
        data: { name: `${marker}-${key}`, code: `${marker}-${key}`, status: 'active' },
        overrideAccess: true,
      })
      track.customers.push(String(customer.id))
      ids2[key] = String(customer.id)
    }
    // 一个普通用户，已经授权了一个客户
    counter += 1
    const scoped = await payload.create({
      collection: 'users',
      data: { email: `guard-${marker}-${counter}@autobom.test`, password: PASSWORD, role: ids.userRole, status: 'active', _verified: true, accessibleCustomers: [ids2.customerA] },
      overrideAccess: true,
    })
    track.users.push(String(scoped.id))
    const member = await doc(String(scoped.id))
    const other = await account(ids.userRole)
    const update = (data: Record<string, unknown>) => payload.update({ collection: 'users', id: member.id, data: data as never, user: member, overrideAccess: false })

    // 本人：按 ID 读得到自己、读不到别人；用户名改得了
    expect(String((await payload.findByID({ collection: 'users', id: member.id, depth: 0, user: member, overrideAccess: false })).id)).toBe(String(member.id))
    await expect(payload.findByID({ collection: 'users', id: other.id, depth: 0, user: member, overrideAccess: false })).rejects.toMatchObject(forbidden)
    await update({ username: `self-${marker}` })

    // 后台表单保存时会带上全部字段：提交原样的角色、状态与客户范围不算修改
    await update({ role: ids.userRole, status: 'active', accessibleCustomers: [ids2.customerA] })
    // 换角色、停用自己、扩大客户范围：字段级写权限不让他改，这里再明说原因（否则请求成功、字段却没变）
    for (const data of [{ role: ids.engineerRole }, { status: 'disabled' }, { accessibleCustomers: [ids2.customerA, ids2.customerB] }]) {
      await expect(update(data)).rejects.toMatchObject(forbidden)
    }
    const after = await payload.findByID({ collection: 'users', id: member.id, depth: 0, overrideAccess: true })
    expect(String(after.role)).toBe(ids.userRole)
    expect(after.status).toBe('active')
    expect((after.accessibleCustomers ?? []).map((item) => String(typeof item === 'object' ? item.id : item))).toEqual([ids2.customerA])
  })

  it('账号管理的审计：一次操作只记一条，快照里的角色记编码；管理员删别人的账号记 admin_delete_user', async () => {
    const limited = await role(['users.manage', 'rules.read'])
    const manager = await account(String(limited.id))
    // 一个权限不超过他自己的角色（只有「规则：查看」）：他分派得了
    const target = await role(['rules.read'])
    const member = await account(ids.userRole)
    const audits = async (id: string) =>
      (await payload.find({ collection: 'audit-logs', where: { targetId: { equals: id } }, sort: 'createdAt', depth: 0, overrideAccess: true })).docs

    // 改别人的角色：一条 admin_update_user，变更前后的快照里角色是编码（变更前的文档没经过读取钩子，靠快照整理函数按 ID 换算）
    await payload.update({ collection: 'users', id: member.id, data: { role: target.id }, user: manager, overrideAccess: false })
    const changed = await audits(member.id)
    expect(changed.at(-1)).toMatchObject({ module: 'users', action: 'admin_update_user' })
    expect((changed.at(-1)?.beforeData as { role?: string }).role).toBe('user')
    expect((changed.at(-1)?.afterData as { role?: string }).role).toBe(target.code)

    // 删别人的账号：admin_delete_user，归「用户」模块
    await payload.delete({ collection: 'users', id: member.id, user: manager, overrideAccess: false })
    const removed = (await audits(member.id)).at(-1)
    expect(removed).toMatchObject({ module: 'users', action: 'admin_delete_user' })
    expect((removed?.beforeData as { role?: string }).role).toBe(target.code)

    // 本人改自己的资料：不算账号管理，记普通的 update，归「安全与权限」
    await payload.update({ collection: 'users', id: manager.id, data: { username: `manager-${marker}` }, user: manager, overrideAccess: false })
    expect((await audits(manager.id)).at(-1)).toMatchObject({ module: 'security', action: 'update' })
  })
})
