import { deniedMessage } from '@/lib/access/policy'
import { PERMISSIONS, permissionCatalog } from '@/lib/access/permissions'
import { DEPENDENT_LABELS } from '@/lib/payload/dependents'
import { L, labelText } from '@/lib/payload/labels'

import { API_MESSAGES_FOUR, API_PATTERN_FOUR } from './apiMessagesFour'
import type { Locale } from './config'
import { translate } from './dictionaries'

// 接口报错本地化：服务端各路由以中文原文调用 jsonError，这里按请求的语言取词。
// 以原文为键而不是错误码，是为了不改动上百个调用点；未收录的文案原样返回。
// 英文写在本文件（下面的 exact 与 patterns），日、法、德、韩在 apiMessagesFour.ts（同样按中文原文与正则查）；
// 某种语言缺译文时退回英文，中文请求保持原文

// 词典里已经有六种语言的拒绝原因：按「中文原文 → 各语言的写法」登记。
// 集合钩子里按请求语言从词典取词（见 i18n/language.ts）；经应用自己的路由调用时，钩子跑在本地调用里、拿到的是默认语言（中文），
// 路由这一层再按请求语言查表——所以登记的键是中文原文
const fromDictionary = new Map<string, (locale: Locale) => string>()
const register = (zhText: string, render: (locale: Locale) => string) => fromDictionary.set(zhText, render)

for (const key of [
  'adm.truth.reason.customerRequired',
  'adm.truth.reason.customerMissingLegacy',
  'adm.truth.reason.refdesRequired',
  'adm.regex.reason.versionLocked',
  'adm.regex.reason.duplicate',
  'adm.rules.reason.versionRequired',
  'adm.rules.reason.rulesLocked',
  'adm.ver.reason.publishPermission',
  'adm.ver.reason.publishedLocked',
  'adm.ver.reason.archivedLocked',
  'adm.ver.reason.lockedNoDelete',
  'adm.users.reason.selfLockout',
  'adm.users.reason.defaultPassword',
  'adm.users.reason.protectedFields',
  'adm.users.reason.hasReviews',
  'adm.users.reason.hasComments',
  'adm.users.reason.hasJobs',
  'adm.users.reason.hasSolderBoards',
  // 企业登录提供方（sso-providers 集合）的表单校验（identity/collections/SsoProviders.ts 的钩子按后台语言取词）。
  // 带参数的两条（端点不合 https、端点缺失，参数是英文的技术名）在下面 patterns 里按结构匹配
  'adm.sso.reason.slugInvalid',
  'adm.sso.reason.slugReserved',
  'adm.sso.reason.slugLocked',
  'adm.sso.reason.kindInvalid',
  'adm.sso.reason.clientIdRequired',
  'adm.sso.reason.secretRequired',
  'adm.sso.reason.hmacSecretRequired',
  'adm.sso.reason.rsaKeyRequired',
  'adm.sso.reason.signatureInvalid',
  'adm.sso.reason.issuerRequired',
  'adm.sso.reason.subjectFieldRequired',
  'ver.problem.not_persisted',
  'ver.problem.legacy_single_file',
  'adm.users.reason.superAdminAccount',
  'adm.users.reason.superAdminRole',
  'adm.users.reason.roleUnavailable',
  'adm.users.reason.roleBeyondOwn',
  'adm.users.reason.roleScopeBeyondOwn',
  'adm.roles.reason.codeLocked',
  'adm.roles.reason.builtInLocked',
  'adm.roles.reason.beyondOwn',
  'adm.roles.reason.scopeBeyondOwn',
  'adm.roles.reason.builtInNoDelete',
  // 导入回滚的拒绝原因（带条数的那一条在下面的 patterns 里）
  'job.rollback.block.unsupported',
  'job.rollback.block.notCompleted',
  'job.rollback.block.inProgress',
  'job.rollback.block.alreadyRolledBack',
  'job.rollback.block.bomLocked',
  'job.rollback.block.versionLocked',
  'job.rollback.block.targetMissing',
  // 复核队列：客户表单里的复核时限校验；BOM 的复核安排只能在复核队列里改（bom-files 的变更钩子）
  'adm.customer.reason.reviewSla',
  'adm.bom.reason.reviewQueueFields',
  // BOM 行引用子 BOM 的核对（bom-rows 的变更钩子，清单第 164 节）
  'adm.bomRows.reason.subBomMissing',
  'adm.bomRows.reason.subBomSelf',
  'adm.bomRows.reason.subBomCustomer',
  'adm.bomRows.reason.subBomCycle',
  'adm.bomRows.reason.subBomTooDeep',
  // 物料类目的上级不能成环（material-categories 的保存前钩子，2026-12-11 起）
  'adm.materialCategories.reason.cycle',
  'adm.ver.gate.missing',
  'adm.ver.gate.missingPreset',
  'adm.ver.gate.baselineChanged',
  'adm.ver.gate.overrideReasonRequired',
]) {
  register(translate('zh', key), (locale) => translate(locale, key))
}
// 发布门槛：「缺某一类规则，不能发布」按三类规则各出一条
for (const family of ['classification', 'package', 'regex']) {
  register(
    translate('zh', 'ver.problem.missing_family').replace('{family}', translate('zh', `ver.family.${family}`)),
    (locale) => translate(locale, 'ver.problem.missing_family').replace('{family}', translate(locale, `ver.family.${family}`)),
  )
}
// 路由因权限点不足而拒绝的说明按权限点生成（lib/access/policy.ts 的 deniedMessage），权限点的叫法与角色表单一致
for (const permission of PERMISSIONS) {
  register(deniedMessage(permission), (locale) =>
    translate(locale, 'api.deniedPermission').replace('{name}', labelText(permissionCatalog[permission].label, locale)),
  )
}
// 复核分派的资格判断点名「人工确认」权限点，叫法同样取自权限点全集（modules/review/services/queue.ts 的 assertAssignable）
register(`只能分派给有「${permissionCatalog['bom.review'].label.zh}」权限的账号。`, (locale) =>
  translate(locale, 'api.assignReviewPermission').replace('{name}', labelText(permissionCatalog['bom.review'].label, locale)),
)

const exact: Record<string, string> = {
  // BOM 换版对比结果的导出（modules/bom/services/compareExport.ts）：没有导出权限；发起导出的账号在 Worker 生成文件前被删了
  '当前账号没有「BOM：导出」权限，不能导出对比结果。':
    'This account does not have the "BOM: export" permission, so it cannot export the comparison.',
  '发起导出的账号已不存在。': 'The account that requested this export no longer exists.',
  '请先登录后再导出对比结果。': 'Sign in before exporting the comparison.',
  // 每日转化额度超限（modules/platform/services/apiUsage.ts）：数字在响应体的 details 里，文案里不放
  '这把 API 密钥今天的转化额度已用完，等到下个自然日恢复，或请管理员调整额度。':
    'The daily conversion quota of this API key is used up. It resets at the next calendar day, or ask an administrator to raise it.',
  // 四眼审批（modules/review/services/approval.ts）
  '这个客户没有要求交付前审批，不需要申请。': 'This customer does not require approval before delivery; no request is needed.',
  '这份 BOM 还有待处理的行，复核完成之后才能申请审批。': 'This BOM still has open rows; approval can only be requested once the review is complete.',
  '这份 BOM 已经在等待审批。': 'This BOM is already waiting for approval.',
  '这份 BOM 的审批已经通过；结论改动之后会自动作废，再重新申请。': 'This BOM is already approved; the approval is voided automatically when a decision changes, request again then.',
  '这份 BOM 当前没有等待审批的申请。': 'This BOM has no approval request waiting.',
  '申请审批的人不能自己审批，请由另一位有「复核：四眼审批」权限的人来审批。': 'Whoever requested approval cannot approve it themselves; someone else with the “Review: four-eyes approval” permission has to.',
  '你参与过这份 BOM 的复核，不能审批自己确认过的结论；请由另一位有「复核：四眼审批」权限的人来审批。': 'You took part in reviewing this BOM and cannot approve conclusions you confirmed yourself; someone else with the “Review: four-eyes approval” permission has to.',
  '驳回时要写明原因。': 'State the reason when rejecting.',
  '没有可以审批这份 BOM 的人：需要有「复核：四眼审批」权限、能访问这个客户、并且没有参与过这份 BOM 复核的另一位账号。': 'Nobody can approve this BOM: it takes another account with the “Review: four-eyes approval” permission that can reach this customer and did not take part in its review.',
  '这个客户要求交付前经第二人审批：审批通过之后才能生成导出、下载转化结果。': 'This customer requires a second-person approval before delivery: exports and conversion result downloads are blocked until it is approved.',
  '审批动作只能是 approve 或 reject。': 'The action must be either approve or reject.',
  '审批说明不能超过 2000 个字符。': 'The approval note cannot exceed 2000 characters.',
  // 物料主数据变更申请与重复物料合并（modules/materials/services/changeRequests.ts、governance.ts）。
  // 这一组此前没有英文：英文界面下提交、审批、合并被拒时显示的是中文原因
  '请先登录后再提交物料变更申请。': 'Sign in before submitting a material change request.',
  '请填写变更申请原因。': 'Enter a reason for the change request.',
  '新建物料申请必须填写物料编码与标准名称。': 'A request to create a material needs both a material code and a standard name.',
  '请指定目标物料。': 'Choose the target material.',
  '目标物料不存在。': 'The target material does not exist.',
  '修改申请至少需要提供一个变更字段。': 'An update request needs at least one field that differs from the current value.',
  '合并申请必须指定待合并的重复物料。': 'A merge request needs the duplicate material to merge.',
  '主物料与重复物料不能相同。': 'The primary material and the duplicate cannot be the same.',
  '待合并的重复物料不存在。': 'The duplicate material to merge does not exist.',
  '这个物料已经是停用状态，不用再提停用申请。': 'This material is already deactivated; no deactivation request is needed.',
  '待合并物料已处于停用状态。': 'The duplicate material is already deactivated.',
  '请先登录后再审批物料变更申请。': 'Sign in before deciding on a material change request.',
  '物料变更申请不存在。': 'The material change request does not exist.',
  '该变更申请已处理，不能重复审批。': 'This change request has already been decided and cannot be decided again.',
  '驳回申请时必须填写审批意见。': 'State a decision note when rejecting a request.',
  '不能审批自己提交的物料变更申请，请由其他物料工程师或管理员审批。':
    'You cannot decide on a change request you submitted yourself; another material engineer or an administrator has to.',
  '申请缺少目标物料。': 'The request has no target material.',
  '合并申请缺少主物料或重复物料。': 'The merge request has no primary material or no duplicate material.',
  '拟变更的所属类目不存在。': 'The category node in the proposed change does not exist.',
  '拟变更的制造商主数据不存在。': 'The manufacturer record in the proposed change does not exist.',
  '拟变更的所属类目已不存在，这条申请无法通过；请驳回它。':
    'The category node in the proposed change no longer exists, so this request cannot be approved; reject it.',
  '拟变更的制造商主数据已不存在，这条申请无法通过；请驳回它。':
    'The manufacturer record in the proposed change no longer exists, so this request cannot be approved; reject it.',
  '请先登录后再合并物料。': 'Sign in before merging materials.',
  '请同时指定主物料与待合并的重复物料。': 'Choose both the primary material and the duplicate to merge.',
  '主物料与待合并物料不能是同一条。': 'The primary material and the duplicate cannot be the same.',
  '主物料不存在。': 'The primary material does not exist.',
  // 物料域各接口的「请先登录」
  '请先登录后查看物料变更申请。': 'Sign in before viewing material change requests.',
  '请先登录后查看物料类目。': 'Sign in before viewing material categories.',
  '请先登录后再维护物料类目。': 'Sign in before maintaining material categories.',
  '请先登录后查看物料数据质量报告。': 'Sign in before viewing the material quality report.',
  '请先登录后查看制造商。': 'Sign in before viewing manufacturers.',
  '请先登录后再维护制造商。': 'Sign in before maintaining manufacturers.',
  // 复核队列（modules/review/services/queue.ts）
  '请先登录后再处理复核任务。': 'Please sign in before working on reviews.',
  '请先登录后再查看复核队列。': 'Please sign in before viewing the review queue.',
  '当前账号无权处理该客户的 BOM 复核。': 'Your account cannot handle reviews for this customer’s BOMs.',
  '这份 BOM 的复核已经完成，没有待处理的行。': 'The review of this BOM is already complete; there are no open rows.',
  '这份 BOM 已被别人领取；需要转给你时，请由有「复核：分派」权限的人分派。':
    'This BOM has already been claimed by someone else. To hand it over to you, ask someone with the “Review: assign” permission to assign it.',
  '这份 BOM 刚被别人领取，请刷新后重试。': 'This BOM was just claimed by someone else. Refresh and try again.',
  '只能释放自己领取的复核任务；释放别人领取的需要「复核：分派」权限。':
    'You can only release reviews you claimed yourself; releasing another person’s claim needs the “Review: assign” permission.',
  '复核已经完成的 BOM 不能释放负责人。': 'The assignee of a completed review cannot be released.',
  '只能分派给状态为「启用」的账号。': 'Reviews can only be assigned to accounts whose status is Active.',
  '该账号无权访问这个客户，不能把复核分派给他。': 'That account cannot access this customer, so the review cannot be assigned to it.',
  '复核优先级只能是普通、高或紧急。': 'The review priority must be normal, high or urgent.',
  '复核截止时间必须是带时区的时间，例如 2026-11-30T09:00:00Z。':
    'The review due date must be a time with a time zone, for example 2026-11-30T09:00:00Z.',
  '释放与分派不能同时指定。': 'Release and assign cannot be requested together.',
  // 站内通知（app/api/notifications）
  '请先登录后再查看通知。': 'Please sign in before viewing notifications.',
  '请先登录后再处理通知。': 'Please sign in before handling notifications.',
  'BOM 不存在。': 'BOM not found.',
  'BOM 行不存在。': 'BOM row not found.',
  '上传文件为空。': 'The uploaded file is empty.',
  '不支持的导入类型。': 'Unsupported import type.',
  '不能通过该接口修改自己的账号（避免自锁）。': 'You cannot modify your own account here (to avoid locking yourself out).',
  '仅失败或已取消的 BOM 转化任务可以重试。': 'Only failed or cancelled BOM conversion jobs can be retried.',
  '仅失败或已取消的任务可以重试。': 'Only failed or cancelled jobs can be retried.',
  '仅支持 .xlsx / .xlsm 文件。': 'Only .xlsx / .xlsm files are supported.',
  '任务缺少来源文件，无法重试。': 'The job has no source file and cannot be retried.',
  '候选记录不存在。': 'Candidate not found.',
  '候选记录不属于该 BOM 行。': 'The candidate does not belong to this BOM row.',
  '导入任务不存在。': 'Import job not found.',
  '请先登录后再回滚导入任务。': 'Please sign in before rolling back an import job.',
  '当前账号无权回滚该客户的导入任务。': 'Your account cannot roll back import jobs for this customer.',
  '当前账号无权重试该客户的导入任务。': 'Your account cannot retry import jobs for this customer.',
  '匹配只能使用已发布的规则版本。': 'Matching can only use a published rule version.',
  '匹配运行不存在。': 'Matching run not found.',
  '匹配运行缺少 BOM 或客户关联，无法重跑。': 'The matching run has no linked BOM or customer and cannot be re-run.',
  '当前账号不能上传 BOM。': 'This account cannot upload BOMs.',
  '当前账号不能执行人工确认。': 'This account cannot perform manual review.',
  '当前账号不能重跑匹配。': 'This account cannot re-run matching.',
  '当前账号不能重新解析 BOM。': 'This account cannot re-parse BOMs.',
  '当前账号不能导出 BOM。': 'This account cannot export BOMs.',
  '客户不存在。': 'Customer not found.',
  '客户列表必须是字符串数组。': 'The customer list must be an array of strings.',
  '客户数据应由客户迁移步骤处理。': 'Customer data must be handled by the customer migration step.',
  '导出任务不存在或已过期。': 'The export job does not exist or has expired.',
  '已归档版本不可恢复或编辑：请复制为新草稿版本。': 'An archived version cannot be restored or edited. Copy it as a new draft.',
  '当前仅支持 BOM 转化任务重试。': 'Only BOM conversion jobs can be retried.',
  '当前账号无客户访问范围，不能触发匹配。': 'Your account has no customer scope and cannot trigger matching.',
  '当前账号无权下载该文件。': 'Your account cannot download this file.',
  '文件的内容已经不在对象存储里了（文件库里的记录还在）。请联系管理员做一次存储对账。':
    'The file content is no longer in object storage (its file library record still exists). Ask an administrator to run a storage reconciliation.',
  '当前账号无权为该客户转化 BOM。': 'Your account cannot convert BOMs for this customer.',
  '当前账号无权导出该客户的 BOM。': 'Your account cannot export this customer’s BOM.',
  '当前账号无权查看该客户的 BOM。': 'Your account cannot view this customer’s BOM.',
  // 物料复用统计（清单第 196 节）：物料使用记录、复用统计与 BOM 复用率三个接口的登录提示，与管理员手动触发同步的两个提示
  '请先登录后查看物料使用记录。': 'Sign in before viewing the usage records of a material.',
  '请先登录后查看物料复用统计。': 'Sign in before viewing material reuse statistics.',
  '请先登录后查看 BOM 复用率。': 'Sign in before viewing the reuse rate of a BOM.',
  '请先登录后再触发物料使用同步。': 'Sign in before triggering a material usage sync.',
  '物料复用统计已有一轮同步在跑，请稍后再试。': 'A material usage sync is already running; try again later.',
  '当前账号无权确认该客户的 BOM 行。': 'Your account cannot review BOM rows for this customer.',
  '当前账号无权重析该客户的 BOM。': 'Your account cannot re-parse this customer’s BOM.',
  '当前账号无权重跑该客户的匹配。': 'Your account cannot re-run matching for this customer.',
  '手工绑定时必须提供 materialId 或 materialCode。': 'Manual binding requires a materialId or a materialCode.',
  '手机号密码登录已预留，请先绑定邮箱。': 'Phone password sign-in is reserved. Please link an email first.',
  '手机号注册已预留，请先使用邮箱注册。': 'Phone sign-up is reserved. Please register with an email.',
  '旧客户列表没有可迁移的客户。': 'The legacy customer list has no customers to migrate.',
  '未从物料库文件中识别到任何数据行，请检查表头（物料编号/物料名称列）。':
    'No data rows were recognized in the material library file. Check the headers (material code / material name columns).',
  // 导入器读工作簿那一步给的提示（packages/importers 的 readWorkbook）：文件打不开时给调用方看的就是这一句
  '工作簿读不出来：文件可能不是有效的 Excel 工作簿（.xlsx 或 .xlsm），或者已经损坏。':
    'The workbook cannot be read: the file may not be a valid Excel workbook (.xlsx or .xlsm), or it may be damaged.',
  '来源规则版本不存在。': 'Source rule version not found.',
  '没有可更新的字段。': 'There are no fields to update.',
  '版本号不能以 legacy- 开头：该前缀保留给旧规则文件导入。': 'Version codes cannot start with legacy-: that prefix is reserved for legacy rule imports.',
  '物料不存在。': 'Material not found.',
  '用户不存在。': 'User not found.',
  '角色不存在。': 'Role not found.',
  '登录失败：未生成会话令牌': 'Sign-in failed: no session token was generated.',
  '真值条目不存在。': 'Truth entry not found.',
  '确认候选时必须提供 candidateId。': 'Confirming a candidate requires a candidateId.',
  '示例文件不存在，或者这个部署没有配置示例 BOM。': 'The sample file does not exist, or this deployment has no sample BOMs configured.',
  '算子不存在。': 'Operator not found.',
  '规则导入仅支持 .json 文件。': 'Rule imports only support .json files.',
  '规则来源缺少分类、封装或参数算子，不能形成完整规则包。': 'The rule sources lack classification, package or parameter operators and cannot form a complete rule package.',
  '规则版本不存在。': 'Rule version not found.',
  '该 BOM 尚无匹配运行记录，无法导出。': 'This BOM has no matching run yet and cannot be exported.',
  '该 BOM 尚无匹配运行记录，无法执行人工确认。': 'This BOM has no matching run yet; manual review is not available.',
  '该 BOM 正在解析或匹配中，请稍后再试。': 'This BOM is being parsed or matched. Please try again later.',
  '该 BOM 缺少原始文件，无法重新解析。': 'This BOM has no source file and cannot be re-parsed.',
  '该手机号未注册或未绑定邮箱账号。': 'This phone number is not registered or not linked to an email account.',
  '该条目缺少客户归属（历史导入数据）：请删除后按客户重新创建。':
    'This entry has no customer (legacy imported data). Delete it and recreate it under a customer.',
  '手机号格式不正确': 'Invalid phone number.',
  '手机号已被使用。': 'This phone number is already in use.',
  // 个人资料、头像与物料收藏（资料这一轮）
  '请先登录后再收藏物料。': 'Sign in before favoriting materials.',
  '物料不存在或已下架，不能收藏。': 'The material does not exist or has been delisted; it cannot be favorited.',
  '请选择头像图片文件。': 'Choose an avatar image file (PNG, JPEG or WebP).',
  '头像文件超过限制（512 KB）。': 'The avatar file exceeds the limit (512 KB).',
  '头像只支持 PNG、JPEG 或 WebP 图片。': 'Avatars must be PNG, JPEG or WebP images.',
  '头像不存在。': 'The avatar does not exist.',
  '显示名不能超过 40 个字符。': 'The display name cannot exceed 40 characters.',
  '职位不能超过 80 个字符。': 'The job title cannot exceed 80 characters.',
  '单位不能超过 120 个字符。': 'The organization cannot exceed 120 characters.',
  // 注册（资料这一轮）：邀请码与联系方式
  '注册邀请码不正确，请核对后重试。': 'The registration invite code is not correct. Check it and try again.',
  '邮箱和手机号至少填写一个': 'Fill in an email address or a phone number.',
  '正则 flags 只能包含 d g i m s u v y。': 'Flags may only contain d g i m s u v y.',
  '正则表达式无法编译，请检查语法。': 'The pattern does not compile. Check the syntax.',
  '正则执行过久，存在严重回溯，请简化表达式。': 'The pattern runs too long and backtracks heavily. Simplify it.',
  '当前账号不能维护个人规则。': 'This account cannot maintain personal rules.',
  '规则不存在，或无权维护。': 'The rule does not exist, or you are not allowed to maintain it.',
  '只能维护自己的规则。': 'You can only maintain your own rules.',
  '只能选择自己客户范围内的客户。': 'You can only pick customers within your own customer scope.',
  '请先登录。': 'Please sign in first.',
  '请先登录后下载示例 BOM。': 'Please sign in before downloading a sample BOM.',
  '请先登录后再下载文件。': 'Please sign in before downloading files.',
  '请先登录后再导出结果。': 'Please sign in before exporting results.',
  '请先登录后再执行人工确认。': 'Please sign in before performing manual review.',
  '请先登录后查看示例 BOM。': 'Please sign in before listing the sample BOMs.',
  '请先登录后再转化 BOM。': 'Please sign in before converting BOMs.',
  '请先登录后再重新解析。': 'Please sign in before re-parsing.',
  '请先登录后再重试导入任务。': 'Please sign in before retrying import jobs.',
  '请先登录后再重跑匹配。': 'Please sign in before re-running matching.',
  '请求参数不合法': 'Invalid request parameters.',
  '请求参数不合法。': 'Invalid request parameters.',
  '资源不存在': 'Resource not found.',
  '服务处理失败': 'Request processing failed.',
  '请选择 BOM 文件。': 'Please choose a BOM file.',
  '请选择客户。': 'Please choose a customer.',
  '请选择导入文件。': 'Please choose a file to import.',
  '账号不存在。': 'Account not found.',
  '账号尚未完成验证，请先查收验证邮件激活。': 'This account is not verified yet. Please activate it from the verification email.',
  '账号已被禁用或锁定，请联系管理员。': 'This account is disabled or locked. Contact an administrator.',
  '邮箱尚未验证：请查收注册验证邮件完成验证后再登录。': 'Email not verified. Complete verification from the registration email before signing in.',
  '邮箱或密码不正确。': 'The email or password is incorrect.',
  '这个口令是文档里公开的默认口令，对外的部署不允许用它登录。管理员请用环境变量 AUTOBOM_ADMIN_PASSWORD 设置新的口令，再执行一次 pnpm seed:dev；其它账号请换一个口令。':
    'This is the default password published in the documentation, and it cannot be used to sign in to an outward-facing deployment. The administrator should set a new password with the AUTOBOM_ADMIN_PASSWORD environment variable and run pnpm seed:dev once more; other accounts should switch to a different password.',
  '短信服务没有配置，暂时不能发送短信验证码。': 'The SMS service is not configured, so text message codes cannot be sent for now.',
  '邮件服务没有配置，暂时不能发送验证邮件。': 'The email service is not configured, so verification emails cannot be sent for now.',
  '邮件服务没有配置，暂时不能自助注册（注册后要通过邮件验证邮箱）。请联系管理员开通账号。':
    'The email service is not configured, so self-registration is unavailable for now (registration verifies the address by email). Ask an administrator to create the account.',
  '验证码无效或已过期': 'The verification code is invalid or has expired.',
  '验证码已过期，请重新获取': 'The verification code has expired. Request a new one.',
  '验证码输错次数过多，请 10 分钟后再试或重新获取验证码。': 'Too many wrong codes. Try again in 10 minutes or request a new code.',
  // 两步验证（密码登录与短信验证码登录共用这几句）
  '该账号已开启双因素认证，请输入 6 位动态码或备用恢复码。': 'This account has two-factor authentication. Enter the 6-digit code or a backup code.',
  '双因素验证码无效，请重试。': 'The two-factor code is invalid. Try again.',
  '两步验证已超时，请重新获取验证码登录。': 'The two-factor step has expired. Request a new code and sign in again.',
  // 人工确认的结论：批量与撤销（阶段 3-3，文案在 modules/review/services/decisions.ts 里）；单行确认的几条上面已有
  '当前账号无权确认该客户的 BOM。': "This account is not allowed to review this customer's BOM.",
  '这一行还在待处理中，没有可以重新打开的结论。': 'This row is still open; there is no decision to reopen.',
  '这份 BOM 正在重新匹配，等匹配完成后再处理。': 'This BOM is being re-matched. Wait for matching to finish.',
  '没有选中任何行。': 'No rows were selected.',
  '有选中的行不在这份 BOM 里。': 'Some of the selected rows do not belong to this BOM.',
  '没有指定要撤销的批次。': 'The batch to undo was not specified.',
  '这一批不存在，或者已经被处理过。': 'This batch does not exist, or it has already been processed.',
  '「重新打开」的那一批不能撤销；要恢复结论请重新做一次。': 'A "Reopen" batch cannot be undone; make the decision again instead.',
  // 成本与报价（阶段 9，文案在 modules/quotation/services 里与 api/quotations 的路由里）
  '请指定要报价的 BOM。': 'Specify a BOM to quote.',
  'bomFileId 与 bomFileIds 只能指定一个。': 'Specify either bomFileId or bomFileIds, not both.',
  '没有选择要报价的 BOM。': 'No BOMs were selected to quote.',
  '有的 BOM 不存在。': 'Some of the BOMs do not exist.',
  '有的 BOM 不在你的客户范围内。': 'Some of the BOMs are outside your customer scope.',
  '这份 BOM 还没有完成匹配，不能报价。': 'This BOM has not finished matching yet and cannot be quoted.',
  '报价单不存在。': 'The quotation does not exist.',
  '报价单不存在，或不在你的客户范围内。': 'The quotation does not exist, or it is outside your customer scope.',
  '报价单已发布，不能重新计价。': 'The quotation has been issued and cannot be repriced.',
  '只有草稿可以发布。': 'Only a draft can be issued.',
  '缺少 jobId。': 'jobId is missing.',
  '批量报价任务不存在。': 'The quotation run does not exist.',
  '队列不可用，批量报价没有发起。请确认 Worker 与 Redis 在运行。': 'The queue is unavailable, so the batch was not started. Check that the Worker and Redis are running.',
  '队列不可用，导出没有发起。请确认 Worker 与 Redis 在运行。': 'The queue is unavailable, so the export was not started. Check that the Worker and Redis are running.',
  'PDF 只能导出客户版。': 'PDF is available for the customer version only.',
  '生成 PDF 需要的字体文件读不到，请确认部署里带着 assets/fonts 目录。': 'The font files needed to generate the PDF cannot be read. Check that the deployment includes the assets/fonts directory.',
  '要对比的两次计价不能是同一次。': 'The two pricing runs to compare must be different.',
  '这一次计价之前没有更早的计价，不能对比。': 'There is no earlier pricing run before this one, so there is nothing to compare.',
  '计价差异带着成本，只能导出内部版的 Excel。': 'Pricing differences include costs and can only be exported as the internal Excel workbook.',
  // 导出模板（v0.17.0）
  '请先登录后再操作导出模板。': 'Please sign in before managing export templates.',
  '当前账号没有「规则：编辑」权限，不能维护导出模板。': 'Your account lacks the "Rules: edit" permission to manage export templates.',
  '当前账号无权维护该客户的导出模板。': 'Your account does not have access to manage export templates for this customer.',
  '只有具备全部数据范围的账号才能维护全局导出模板。': 'Only accounts with full data scope can manage global export templates.',
  '导出模板不存在。': 'The export template does not exist.',
  '模板编码已存在，请换一个编码。': 'A template with this code already exists; choose a different code.',
  '所选导出模板不属于这份 BOM 的客户。': 'The selected export template does not belong to this BOM customer.',
  '所选导出模板已归档，不能用于导出。': 'The selected export template is archived and cannot be used for export.',
  '当前账号无权预览该客户的 BOM。': 'Your account does not have access to preview BOMs for this customer.',
  '所选 BOM 不存在。': 'The selected BOM does not exist.',
  '所选客户不存在。': 'The selected customer does not exist.',
  // 复核：客户要求替代料重点复核时，确认替代料要写依据（原文在 modules/review/services/decisions.ts，按原文查表）。
  // 复核台的对话框会在前端先拦住空白；这条给接口调用方，以及页面打开之后客户才改了偏好的情形
  '这个客户要求替代料重点复核：确认替代料时请写明核验依据。':
    'This customer requires review attention for substitutes: state what you checked before you confirm a substitute.',
  // 2026-12-08 补齐：路由里写死、此前只有中文的原因（英文界面下这些接口报错时露出的是中文）。
  // apiMessages.test.ts 按源码逐条核对：新写一句 jsonError('中文') 而忘了在这里收录时会报出来
  '请先登录后再查看系统诊断。': 'Please sign in before viewing system diagnostics.',
  '这个导入类型没有模板。': 'This import type has no template.',
  '请先登录后再查看数据维护。': 'Please sign in before viewing data maintenance.',
  '请先登录后再发起数据维护。': 'Please sign in before starting data maintenance.',
  '回收孤儿对象不可恢复，请确认后再提交。': 'Reclaiming orphaned objects cannot be undone. Confirm before submitting.',
  '请先登录后再查看队列监控。': 'Please sign in before viewing queue monitoring.',
  '请先登录后再操作队列任务。': 'Please sign in before operating on queue jobs.',
  '系统已关闭自助注册，请联系管理员开通账号。': 'Self-registration is turned off. Ask an administrator to create an account.',
  '不能使用文档里公开的默认口令：对外的部署不允许用它登录，请换一个口令。':
    'The default password published in the documentation cannot be used: an outward-facing deployment does not allow signing in with it. Choose another password.',
  '请先登录后再进行 BOM 换版对比。': 'Please sign in before comparing BOM versions.',
  '请通过 query 参数 base 与 target 指定两份 BOM。': 'Specify the two BOMs with the base and target query parameters.',
  '请先登录后再预览 BOM。': 'Please sign in before previewing a BOM.',
  '导入规格不是合法的 JSON。': 'The import spec is not valid JSON.',
  '所选项目不存在。': 'The selected project does not exist.',
  // 物料库（清单第 205 节）：我的物料库的新建、改名、删除，匹配与导入时选的库
  '所选物料库不存在，请重新选择。': 'The selected material library does not exist. Choose it again.',
  '当前账号无权使用该物料库。': 'This account may not use this material library.',
  '请填写物料库名称。': 'Enter a name for the material library.',
  '物料库名称不能超过 60 个字符。': 'The library name cannot exceed 60 characters.',
  '已经有一个同名的物料库，请换一个名称。': 'A material library with this name already exists. Choose another name.',
  '每个账号最多建立 20 个物料库，请先删除不用的库。': 'Each account can have at most 20 material libraries. Delete the ones you no longer use first.',
  '系统物料库不能删除。': 'The system material library cannot be deleted.',
  '这个物料库里的物料已经被匹配候选、复核结论、价格或真值记录引用，不能删除；可以改名，或者另建一个库导入。': 'Materials in this library are referenced by matching candidates, review decisions, price data or truth records, so it cannot be deleted. Rename it, or create a new library and import there.',
  '物料不能在物料库之间移动：要放到另一个库里，请在那个库里新建。': 'Materials cannot move between libraries. To put one in another library, create it there.',
  '当前账号没有查看物料库的权限。': 'This account may not view material libraries.',
  '当前账号不能导入物料库。': 'This account cannot import a material library.',
  '示例表不存在。': 'The example workbook is not available.',
  '物料库的建立人与类型不能修改。': 'The owner and kind of a material library cannot be changed.',
  '所选项目不属于当前客户。': 'The selected project does not belong to this customer.',
  '当前账号没有「人工确认」权限，不能在上传时自动沿用旧版结论。':
    'This account does not hold the “BOM: manual review” permission and cannot carry over earlier decisions automatically when uploading.',
  '系统设置里已关闭「上传 BOM 时自动沿用旧版结论」，请在复核台里手工沿用。':
    'The system setting “Allow automatic carry-over on BOM upload” is turned off. Carry decisions over by hand in the review workbench.',
  '所选基准 BOM 不存在。': 'The selected base BOM does not exist.',
  '所选基准 BOM 不属于当前客户。': 'The selected base BOM does not belong to this customer.',
  '请先登录后再合并 BOM。': 'Please sign in before merging BOMs.',
  '沿用结论的请求参数不合法。': 'Invalid request parameters for carrying over decisions.',
  '请先登录后再查看 BOM 状态。': 'Please sign in before viewing the BOM status.',
  '请先登录后再操作 BOM 状态。': 'Please sign in before changing the BOM status.',
  '合并或拆分生成的 BOM 不能重新解析原始文件。': 'A BOM created by a merge or a split cannot re-parse its original file.',
  '请先登录后再拆分 BOM。': 'Please sign in before splitting a BOM.',
  '客户偏好参数不合法。': 'Invalid customer preference parameters.',
  '请选择要试跑的 BOM。': 'Choose a BOM for the trial run.',
  '这份 BOM 正在执行另一个后台任务，请稍后再试。': 'Another background job is running on this BOM. Try again later.',
  '请先登录，或带上有效的指标抓取令牌。': 'Please sign in, or send a valid metrics token.',
  '请先登录后再查看通知渠道状态。': 'Please sign in before viewing the notification channel status.',
  '请先登录后再测试即时通讯渠道。': 'Please sign in before testing the instant-message channel.',
  '当前未启用即时通讯渠道（im.provider = none）。': 'The instant-message channel is not enabled (im.provider = none).',
  '项目参数不合法。': 'Invalid project parameters.',
  '请先登录后查看定时报表。': 'Please sign in before viewing scheduled reports.',
  '请先登录后创建定时报表。': 'Please sign in before creating a scheduled report.',
  // 发布前仿真（modules/rules/services/simulations/simulation.ts）
  '请先登录后再执行仿真。': 'Sign in before running a simulation.',
  '只有草稿版本可以仿真。': 'Only a draft version can be simulated.',
  '对比基线规则版本不存在。': 'The baseline rule version does not exist.',
  '指定的对比 BOM 不存在或无权访问。': 'The BOM to compare does not exist or cannot be accessed.',
  '没有可比较的 BOM：还没有解析完成的 BOM。': 'No BOM to compare: no BOM has finished parsing yet.',
  '固定样本清单里的 BOM 都不可用（不存在或没有解析完成）。': 'No BOM in the fixed sample list is usable (missing or not finished parsing).',
  '未配置企业单点登录（OIDC_ISSUER_URL / OIDC_CLIENT_ID / OIDC_CLIENT_SECRET）。': 'Enterprise single sign-on (OIDC) is not configured (OIDC_ISSUER_URL / OIDC_CLIENT_ID / OIDC_CLIENT_SECRET).',
  '未启用 OIDC 单点登录。': 'OIDC single sign-on is not enabled.',
  'OIDC 回调缺少 code 或 state 参数。': 'The OIDC callback is missing the code or state parameter.',
  'OIDC state 校验失败或已过期，请重新发起登录。': 'The OIDC state is invalid or has expired. Start the sign-in again.',
  // 连接器与开放接口的转化（2026-12-11 补：此前守护只认 jsonError 的调用形式，new APIError 的这些原因一直没有译文）
  '请先认证后再调用转化接口。': 'Authenticate before calling the conversion API.',
  '请先认证。': 'Authenticate first.',
  'rows 不能为空，请至少提供 1 行 BOM 明细。': 'rows must not be empty. Provide at least 1 BOM line.',
  'rows 里的每一行都缺少可匹配字段（manufacturerPN、customerPartNumber、description 至少给一个）。': 'Every row in rows lacks a field that can be matched (give at least one of manufacturerPN, customerPartNumber, description).',
  'Idempotency-Key 不能超过 200 个字符。': 'Idempotency-Key cannot exceed 200 characters.',
  '当前账号没有「人工确认」权限，不能在转化时自动沿用旧版结论。': 'This account does not hold the “BOM: manual review” permission and cannot carry over earlier decisions automatically when converting.',
  '系统设置里已关闭「上传 BOM 时自动沿用旧版结论」，无法自动沿用。': 'The system setting “Allow automatic carry-over on BOM upload” is turned off, so decisions cannot be carried over automatically.',
  '指定的外部系统连接不存在。': 'The specified external connection does not exist.',
  'Odoo 连接缺少 config.db 或 config.username。': 'The Odoo connection lacks config.db or config.username.',
  'Odoo 认证失败，请检查 db/username 与 API Key。': 'Odoo authentication failed. Check db/username and the API key.',
  'Odoo 认证失败。': 'Odoo authentication failed.',
  '这份 BOM 没有产品编码，无法对应到 Odoo 的成品。': 'This BOM has no product code, so it cannot be mapped to a finished product in Odoo.',
  '开启 pushBack 时必须提供 connectionId。': 'connectionId is required when pushBack is enabled.',
  '所选 Odoo 连接限定了其它客户，不能用于当前客户。': 'The selected Odoo connection is restricted to other customers and cannot be used for this customer.',
  'Jira Webhook 签名或令牌校验失败。': 'Jira webhook signature or token verification failed.',
  'Jira Webhook 载荷不是有效的 JSON。': 'The Jira webhook payload is not valid JSON.',
  '缺少 issue.key。': 'issue.key is missing.',
  '指定的客户不存在（请提供有效的 customerId 或 customerCode）。': 'The specified customer does not exist (provide a valid customerId or customerCode).',
  '当前账号或 API 密钥无权访问该客户。': 'Your account or API key cannot access this customer.',
  '同步 JSON 转化单次最多支持 500 行；行数更多时请用异步接口：JSON 行走 POST /api/v1/convert/async，Excel 文件走 POST /api/v1/boms/import。': 'Synchronous JSON conversion supports at most 500 rows per call. For more rows use the asynchronous API: JSON rows via POST /api/v1/convert/async, Excel files via POST /api/v1/boms/import.',
  'items 不能为空。': 'items must not be empty.',
  '单次最多查询 100 条元器件。': 'At most 100 components can be looked up per call.',
  'BOM 不存在或无权访问。': 'The BOM does not exist or cannot be accessed.',
  '任务不存在或无权查看。': 'The job does not exist or cannot be viewed.',
  // 开放接口的大文件导入与请求体（POST /api/v1/boms/import、两个异步入口）：此前是自己拼的响应，没有按语言取词
  '缺少 file 字段（请使用 multipart/form-data 上传 Excel BOM）。': 'The file field is missing (upload the Excel BOM as multipart/form-data).',
  '缺少 file 字段（请使用 multipart/form-data 上传 Excel 物料表）。': 'The file field is missing (upload the Excel material sheet as multipart/form-data).',
  '请使用 multipart/form-data 上传物料表（字段 file）。': 'Upload the material sheet as multipart/form-data (field file).',
  '物料库不存在。': 'Material library not found.',
  // 两个文件的直接对比经开放接口（POST /api/v1/boms/compare/files）：字段是 left 与 right，不用导入路由那句旧的
  '缺少 left / right 字段（请使用 multipart/form-data 上传两个 Excel BOM）。':
    'The left / right fields are missing (upload the two Excel BOMs as multipart/form-data).',
  '请提供 customerId 或 customerCode。': 'Provide customerId or customerCode.',
  '指定的客户不存在。': 'The specified customer does not exist.',
  'versionLabel 不能超过 200 个字符。': 'versionLabel cannot exceed 200 characters.',
  '请求体不是合法的 JSON。': 'The request body is not valid JSON.',
  // 自动联动的重试
  '请先认证后再重试自动联动。': 'Authenticate before retrying auto-sync.',
  '只有已完成的导入任务才能重试自动联动。': 'Only completed import jobs can retry auto-sync.',
  '该任务尚未生成关联 BOM，无法重试自动联动。': 'The job has not produced its linked BOM yet, so auto-sync cannot be retried.',
  '关联 BOM 不存在或无权访问。': 'The linked BOM does not exist or cannot be accessed.',
  '该任务没有失败的自动联动记录需要重试。': 'The job has no failed auto-sync records to retry.',
  '所选连接里没有需要重试的失败记录。': 'The selected connections have no failed records to retry.',
  // API 密钥（平台域 services/apiKeys.ts 与开放接口的用量接口）
  '请先登录后再创建 API 密钥。': 'Please sign in before creating an API key.',
  'API 密钥名称不能为空。': 'The API key name cannot be empty.',
  '请至少选择一个 API 密钥作用域。': 'Select at least one API key scope.',
  '指定的绑定账号不存在。': 'The specified bound account does not exist.',
  '请先登录后再吊销 API 密钥。': 'Please sign in before revoking an API key.',
  'API 密钥不存在。': 'The API key does not exist.',
  '请先登录后再调整 API 密钥额度。': 'Please sign in before adjusting an API key quota.',
  'API 密钥无效。': 'The API key is invalid.',
  'API 密钥已吊销。': 'The API key has been revoked.',
  'API 密钥已过期。': 'The API key has expired.',
  'API 密钥绑定的账号不可用或已停用。': 'The account bound to this API key is unavailable or deactivated.',
  '请提供有效的 API 密钥或先登录。': 'Provide a valid API key, or sign in first.',
  // 出站 Webhook 的订阅、测试推送与重放（services/webhooks.ts）
  'Webhook 地址格式无效。': 'The webhook URL is not a valid URL.',
  'Webhook 目标地址必须使用 https://（离线演练可使用 mock://）。': 'The webhook target URL must use https:// (mock:// is allowed for offline drills).',
  '出于 SSRF 防护，禁止推送至内网或本机地址。': 'To protect against SSRF, pushes to intranet or local addresses are not allowed.',
  '请先登录后再测试推送。': 'Please sign in before testing a push.',
  'Webhook 订阅不存在。': 'The webhook subscription does not exist.',
  '这个 Webhook 订阅已停用：先启用，再测试推送。': 'This webhook subscription is disabled. Enable it before testing a push.',
  '请先登录后再重放 Webhook。': 'Please sign in before replaying a webhook.',
  'Webhook 投递记录不存在。': 'The webhook delivery record does not exist.',
  '这条投递正在由队列处理，请稍后刷新查看结果。': 'This delivery is still being processed by the queue. Refresh later to see the result.',
  '对应的 Webhook 订阅已被删除。': 'The webhook subscription for this delivery has been deleted.',
  // 队列监控里重试与清理任务的原因（lib/queue/monitor.ts）
  '未知的队列名称。': 'Unknown queue name.',
  '缺少任务 ID。': 'The job ID is missing.',
  '队列任务不存在或已被清理。': 'The queue job does not exist or has already been cleaned up.',
  '只有已失败的任务可以重试。': 'Only failed jobs can be retried.',
  '运行中的任务不能清理，请等它结束或失败后再处理。': 'A running job cannot be cleaned up. Wait until it finishes or fails.',
  // 账号：双因素认证、会话与企业单点登录（identity/services/security.ts）；Payload 自带的登录入口
  '请先登录后再配置双因素认证。': 'Please sign in before setting up two-factor authentication.',
  '请先生成双因素认证密钥后再启用。': 'Generate the two-factor secret before enabling it.',
  '6 位动态验证码无效，请核对手机时钟后重试。': "The 6-digit two-factor code is invalid. Check your phone's clock and try again.",
  '停用双因素认证需要有效的动态码或备用恢复码。': 'Disabling two-factor authentication requires a valid code or backup code.',
  '指定会话不存在或已失效。': 'The specified session does not exist or has expired.',
  '账号处于禁用、锁定或未激活状态，无法通过 OIDC 登录。': 'The account is deactivated, locked or not activated, so it cannot sign in with OIDC.',
  '该企业单点登录账号尚未在 AutoBOM 注册，请联系管理员开通。': 'This enterprise single sign-on account is not registered in AutoBOM yet. Ask an administrator to set it up.',
  // 企业登录的协议层失败与邮箱归属（2026-12-19 起：ID Token 强制验签、未验证的邮箱不能按邮箱关联）。
  // 协议层失败的那一句是 lib/security/oidcProtocol.ts 的常量，经 jsonError(plan) 渲染时在这里取词
  '企业登录暂时不可用，请联系管理员。': 'Enterprise single sign-on is temporarily unavailable. Contact an administrator.',
  // 对「有账号但邮箱未验证、不能关联」与「没有账号」两种情况回同一句，不透露邮箱有没有注册过
  '企业账号的邮箱没有通过验证，暂时不能登录，请联系管理员。':
    'The email of the enterprise account has not been verified, so signing in is not possible for now. Contact an administrator.',
  '企业登录没有返回可用的邮箱地址，暂时不能登录，请联系管理员。':
    'Enterprise single sign-on did not return a usable email address, so signing in is not possible for now. Contact an administrator.',
  // 后台配置的那几家（sso-providers / sso-identities，2026-12-19 起）：发起、回调、关联与解绑的可读原因
  '未启用这家企业登录提供方，或提供方不存在。': 'This enterprise sign-in provider is not enabled, or does not exist.',
  '企业登录回调缺少参数，请重新发起登录。': 'The enterprise sign-in callback is missing parameters. Start the sign-in again.',
  '企业登录 state 校验失败或已过期，请重新发起登录。': 'The enterprise sign-in state is invalid or has expired. Start the sign-in again.',
  '企业登录回调与发起时的会话对不上，请重新发起登录。': 'The enterprise sign-in callback does not match the session that started it. Start again.',
  '企业登录回调与发起时的会话对不上，请重新发起关联。': 'The enterprise sign-in callback does not match the session that started it. Link again.',
  '内置的企业登录不支持在这里关联：请直接用它登录，登录时会自动关联。':
    'The built-in enterprise sign-on cannot be linked here: sign in with it and the link happens during sign-in.',
  '账号处于禁用、锁定或未激活状态，无法通过企业登录进入。': 'The account is deactivated, locked or not activated, so it cannot sign in with enterprise sign-on.',
  '这个账号只剩这一种登录方式，解除关联前请先设置密码或其他登录方式。':
    'This account has no other sign-in method. Set a password or add another sign-in method before unlinking.',
  '外部身份关联不存在。': 'The external identity link does not exist.',
  '这个企业账号已经关联到别的账号，不能重复关联。': 'This enterprise account is already linked to another account and cannot be linked again.',
  '这个入口不提供登录，请通过登录页登录。': 'This endpoint does not offer sign-in. Sign in from the sign-in page.',
  // 项目、导入配置、转化方案与匹配方案的表单校验（customers/services/projects.ts 等）
  '请选择所属客户。': 'Select the customer.',
  '请填写项目名称。': 'Enter the project name.',
  '项目名称最多 100 个字符。': 'The project name can be at most 100 characters.',
  '项目状态无效。': 'The project status is invalid.',
  '该项目下已有 BOM，不能更换所属客户。': 'This project already has BOMs, so its customer cannot be changed.',
  '单个优选品牌名称最多 60 个字符。': 'A preferred brand name can be at most 60 characters.',
  '优选品牌最多配置 20 项。': 'At most 20 preferred brands can be configured.',
  '复核时限必须是正数或留空。': 'The review time limit must be a positive number or left empty.',
  '替代料策略无效。': 'The substitute policy is invalid.',
  '请填写配置名称。': 'Enter the profile name.',
  '请填写方案名称。': 'Enter the profile name.',
  '所选转化方案不属于这个客户。': 'The selected conversion profile does not belong to this customer.',
  '请同时指定基准版本与目标版本。': 'Specify both the baseline version and the target version.',
  // 统计报表、定时报表与交付包
  '请先登录后再查看统计报表。': 'Please sign in before viewing statistics reports.',
  '当前账号无权查看该客户的统计报表。': 'Your account cannot view this customer’s statistics reports.',
  '请先登录后再运行定时报表。': 'Please sign in before running a scheduled report.',
  '定时报表配置不存在。': 'The scheduled report configuration does not exist.',
  '请先登录后再生成交付包。': 'Please sign in before generating a delivery package.',
  '当前账号无权导出该客户的交付包。': 'Your account cannot export this customer’s delivery packages.',
  '请先登录后再查看交付台账。': 'Please sign in before viewing the delivery ledger.',
  '当前账号无权查看该客户的交付台账。': 'Your account cannot view this customer’s delivery ledger.',
  // 复核、评论与仿真
  '评论不存在。': 'The comment does not exist.',
  '所选项目不属于该 BOM 所属客户。': 'The selected project does not belong to the customer of this BOM.',
  '目标规则版本不存在。': 'The target rule version does not exist.',
  // 多级 BOM（清单第 164 节）：工作台上设置子 BOM 的入口
  '请先登录后再设置子 BOM。': 'Please sign in before setting a sub-BOM.',
  // BOM 的写锁：已归档、已交付、已冻结（modules/bom/services/lifecycle.ts 的 BOM_LOCK_MESSAGES，复核那一头是同样三句）。
  // 设置子 BOM（清单第 164 节）、重新解析、重跑匹配与复核的写操作会把它们回给调用方；2026-12-13 之前没有译文，中文以外的请求看到的仍是中文
  '这份 BOM 已归档，不能修改；请先取消归档。': 'This BOM is archived and cannot be changed; unarchive it first.',
  '这份 BOM 已交付，不能修改；如需调整请先撤回交付或上传新版。': 'This BOM is delivered and cannot be changed; to adjust it, reopen the delivery first or upload a new revision.',
  '这份 BOM 已冻结，不能修改；请先解冻后再操作。': 'This BOM is frozen and cannot be changed; unfreeze it first.',
  // BOM 的状态流转与冻结（清单第 166 节）：modules/bom/services/lifecycle.ts 的 LIFECYCLE_MESSAGES，经 api/bom/[id]/lifecycle 回给调用方。
  // 2026-12-13 之前只有「BOM 不存在。」与两句「请先登录」有译文，中文以外的请求看到的仍是中文。
  // 「当前账号无权操作该客户的 BOM。」也是设置子 BOM 的那一句（modules/bom/services/subBom.ts）。
  // 原因里点名的权限点按后台叫法表里的英文名写（BOM: lifecycle & freeze）；动作的名字与 BOM 详情生命周期栏的按钮一致
  '当前账号没有「BOM：状态流转与冻结」权限。': 'This account does not hold the “BOM: lifecycle & freeze” permission.',
  '当前账号无权操作该客户的 BOM。': 'Your account cannot change the status of this customer’s BOM.',
  '不支持的状态流转动作。': 'Unsupported status transition action.',
  '这份 BOM 已经是已交付状态。': 'This BOM is already marked delivered.',
  '这份 BOM 已经是已归档状态。': 'This BOM is already archived.',
  '这份 BOM 已经处于冻结状态。': 'This BOM is already frozen.',
  '这份 BOM 当前未冻结，无需解冻。': 'This BOM is not frozen, so there is nothing to unfreeze.',
  '只有已交付的 BOM 才能撤回交付。': 'Only a delivered BOM can have its delivery reopened.',
  '只有已归档的 BOM 才能取消归档。': 'Only an archived BOM can be unarchived.',
  '这份 BOM 正在解析或匹配中，请等待完成后再操作。': 'This BOM is being parsed or matched. Wait until that has finished.',
  '只有匹配完成的 BOM 才能标记已交付。': 'Only a BOM whose matching has finished can be marked delivered.',
  '仍有未完成人工复核的行，全部复核完成后才能标记已交付。': 'Some rows have not finished manual review; the BOM can be marked delivered only after all rows are reviewed.',
  '该客户要求交付前完成四眼审批，审批通过后才能标记已交付。': 'This customer requires four-eyes approval before delivery; the BOM can be marked delivered only after the approval has been granted.',
  '已归档的 BOM 不能执行此操作，请先取消归档。': 'An archived BOM cannot do this; unarchive it first.',
  '撤回交付必须填写原因说明。': 'Reopening delivery requires a note stating the reason.',
  // 两个上传文件的对比（清单第 188 节）：校验、对比与导出
  "请先登录后再对比 BOM 文件。": "Please sign in before comparing BOM files.",
  "请选择左右两个 BOM 文件。": "Please choose both the left and the right BOM file.",
  "这个文件不像 BOM：没有找到表头（要有位号列，以及描述列或原厂料号列）。": "This file does not look like a BOM: no header row was found (it needs a refdes column plus a description or manufacturer part number column).",
  "这个文件里没有可对比的数据行。": "This file has no data rows to compare.",
  "这个文件打不开，请确认是有效的 Excel 文件。": "This file cannot be opened. Make sure it is a valid Excel file.",
  "还有差异没定：每一处先选「保留左侧」或「采用右侧」再导出。": "Some differences are still undecided: choose \"Keep left\" or \"Take right\" for each one before exporting.",
  "取舍数据不合法，请刷新页面重新选择。": "The choices are not valid. Please refresh the page and choose again.",
    // 对比记录与逐行的取舍（清单第 191 节）：打开、取舍、撤销、定稿与导出的原因
    "对比记录不存在或无权访问。": "The compare record does not exist or cannot be accessed.",
    "取舍数据不合法：请刷新页面重试。": "The decision is not valid. Please refresh the page and try again.",
    "这份对比记录已经定稿，不能再改动。": "This compare record is finalized and can no longer be changed.",
    "这份对比记录引用的 BOM 已经不在了，只能查看。": "The BOM this compare record refers to no longer exists; the record can only be viewed.",
    "这一行不需要取舍。": "This row needs no decision.",
    "旧版这一行还没有结论，没有可以沿用的。": "The old version has no decision on this row, so there is nothing to carry over.",
    "这一行没有沿用成：旧版确认的物料在新版里对不上，或新版这一行已经有了结论；请到复核页处理。": "This row could not be carried over: the material confirmed in the old version has no match in the new version, or the new version already has a decision on this row; handle it on the review page.",
    "新版这一行已经有结论；要按旧版来，先在复核页重新打开。": "The new version already has a decision on this row; to follow the old version, reopen it on the review page first.",
    "新版这一行没有候选，请到复核页手工绑定物料。": "The new version has no candidate on this row; bind a material by hand on the review page.",
    "这一行没有候选：保留原厂可以直接取舍，换料请到复核页手工绑定。": "This row has no candidate: keeping the original part can be decided here; to swap the part, bind a material by hand on the review page.",
    "这一行的首选是并列的，请先在复核页挑一只。": "The top candidates of this row are tied; pick one on the review page first.",
    "这一处之后已经有了新的取舍，不能撤销这一条。": "A newer decision has been made on this difference since; this one can no longer be undone.",
    "只有两个上传文件的对比记录能导出合并结果。": "Only a compare record of two uploaded files can export a merged result.",
    "这份对比记录引用的文件已经不在对象存储里，导出不了。": "The files this compare record refers to are no longer in the object storage; export is not possible.",
  // 加工费规则库（modules/processingFee/services/library.ts）
  '加工费规则库的版本不存在。': 'The fee library version does not exist.',
  '只有草稿版本的规则库可以发布。': 'Only a draft of the fee library can be published.',
  '只有草稿可以修改；发布之后不可改，要从它改就先复制一份新草稿。': 'Only drafts can be edited; a published version is locked. Copy it into a new draft to make changes.',
  '这份记录缺版本号，不能当规则版本用。': 'This record has no version code and cannot be used as a fee library version.',
  '还没有现行版本，没有可复制的规则。先用 seed:demo 或在后台建一份并发布。': 'There is no active fee library yet, so there is nothing to copy. Generate one with seed:demo or create and publish one in the admin panel.',
  '这份规则一条基线都没有，不能发布。先补上至少一条基线，再发布。': 'This fee library has no base rules and cannot be published. Add at least one base rule, then publish.',
  '上调金额要是 0 或正数（元/件）。': 'The uplift must be 0 or a positive number (CNY per piece).',
  '上调要写明原因。': 'State the reason for the uplift.',
  '加工费代码不能是空的。': 'The fee code cannot be empty.',
  '基线至少要有一条规则。': 'The base fees need at least one rule.',
  // BOM焊接（清单第 194 节）：上传与删除的读得懂的原因（解析侧的结构化错误按中文原文登记，
  // 带参数的几条在下面的 patterns 里）
  '请先登录后再使用 BOM焊接。': 'Sign in before using the solder view.',
  // 开放接口建板子的请求体不是表单
  '请使用 multipart/form-data 上传焊接板的文件。': 'Upload the solder board files as multipart/form-data.',
  '焊接板不存在或无权访问。': 'The solder board does not exist or is not accessible.',
  '只能删除自己建立的焊接板。': 'You can only delete solder boards you created yourself.',
  '贴装坐标里没有读到任何位号。': 'No reference designators were found in the pick-and-place files.',
  '请上传贴装坐标文件（顶面，可选底面），或直接上传 InteractiveHtmlBom 导出的网页。': 'Upload a pick-and-place file (top side; bottom optional), or an InteractiveHtmlBom export page.',
  '位号总数超过上限（20,000 个），请拆分板子后再上传。': 'The total number of reference designators exceeds the limit of 20,000. Split the board before uploading.',
  '这块板子的 pcbdata 文件已经不在存储里，请重新上传。': 'The pcbdata file of this board is no longer in storage; upload the board again.',
  '请求参数不合法：done 应当是位号数组。': 'Invalid request parameter: "done" must be an array of reference designators.',
  '从这个文件里取不出 InteractiveHtmlBom 的板子数据：它可能不是 ibom 导出的网页，或导出时开了压缩（压缩版不支持提取）；请用不勾压缩的导出再试。':
    'No InteractiveHtmlBom board data could be taken from this file: it is either not an ibom export page, or the export used compression (compressed pages are not supported). Export again without compression and retry.',
  '没有元器件坐标，也没有板框图元，生成不了 pcbdata': 'There are no component positions and no outline drawings, so the pcbdata cannot be built.',
  '找不到贴片坐标表头：文件里需要同时有位号与 X、Y 列（表头列名认 Designator / RefDes / 位号 等，Mid X / Center-X / X 等）':
    'The pick-and-place header row was not found: the file needs a reference designator column plus X and Y columns (headers like Designator / RefDes / 位号 and Mid X / Center-X / X are recognized).',
  '贴片坐标表头不完整：位号列与中心 X、Y 列都要有': 'The pick-and-place header is incomplete: the designator column and the center X / Y columns are all required.',
  '找不到焊接 BOM 表头：文件里需要有一列位号（表头列名认 Designator / RefDes / Ref / 位号 等）':
    'The BOM header row was not found: the file needs a reference designator column (headers like Designator / RefDes / Ref / 位号 are recognized).',
  'DXF 读不出来：组码 / 值不成对（文件可能不是有效的 DXF 文本）': 'The DXF cannot be read: group codes and values do not pair up (the file may not be valid DXF text).',
  '暂不支持二进制 DXF：请从导出设置里选择 ASCII DXF': 'Binary DXF is not supported yet: choose ASCII DXF in the export settings.',
  'DXF 读不出来：文件里没有 SECTION 段（文件可能不是有效的 DXF）': 'The DXF cannot be read: the file has no SECTION section (it may not be a valid DXF).',
  'DXF 的 ENTITIES 段里没有可用的板框图元（认 LINE / CIRCLE / ARC / LWPOLYLINE / POLYLINE / ELLIPSE）':
    'The ENTITIES section of the DXF has no usable outline entities (LINE / CIRCLE / ARC / LWPOLYLINE / POLYLINE / ELLIPSE are recognized).',
  '工作簿里没有工作表': 'The workbook has no worksheets.',
  '第一个工作表里找不到贴片坐标表头（需要同时有位号与 X、Y 列）': 'The pick-and-place header row was not found on the first worksheet (it needs a designator column plus X and Y columns).',
  '找不到贴片坐标表头（需要同时有位号与 X、Y 列）': 'The pick-and-place header row was not found (it needs a designator column plus X and Y columns).',
  '文件读不出来：内容不是有效的表格': 'The file cannot be read: its content is not a valid table.',
    // 开放接口的两个缺口与文件库（清单第 194 节）：按批撤销时一批里没有可撤销的取舍；转换对比的记录没有 Excel 导出；
    // 文件库查不到或看不到的一律按不存在回（对象已经不在存储里的那一句与 /api/stored-files/[id]/download 共用，上文已收录）
    "这一批里没有可撤销的取舍：批次号不存在，或这一批已经撤销过。": "Nothing in this batch can be undone: the batch id does not exist, or the batch has already been undone.",
    "转换对比的记录没有 Excel 导出。": "A conversion-compare record has no Excel export.",
    "文件不存在或无权访问。": "The file does not exist or cannot be accessed.",
  // 物料库成员共享与修订历史（清单第 207 节）与项目、客户写入经服务抛出的原因
  '系统物料库对所有账号可用，不需要添加成员。': 'The system material library is available to every account; no members can be added.',
  '成员角色只能是 viewer、importer 或 manager。': 'The member role must be viewer, importer or manager.',
  '找不到这个账号，请确认邮箱是否正确。': 'Account not found. Check that the email address is correct.',
  '建立人不需要加为成员。': 'The owner does not need to be added as a member.',
  '这个账号已停用，不能加为成员。': 'This account is deactivated and cannot be added as a member.',
  '每个物料库最多共享给 50 个成员。': 'A material library can be shared with at most 50 members.',
  '这个账号不是该物料库的成员。': 'This account is not a member of the material library.',
  '没有这个修订版本。': 'That revision does not exist.',
  '已经是当前修订，不需要回滚。': 'This is already the current revision; there is nothing to restore.',
  '请填写成员的邮箱。': 'Enter the email address of the member.',
  '请提供成员的 email 或 userId。': 'Provide an email or userId for the member.',
  '当前账号没有「客户：查看」权限。': 'This account does not hold the “Customers: view” permission.',
  '当前账号没有「客户：编辑」权限。': 'This account does not hold the “Customers: edit” permission.',
  '当前账号无权维护该客户的项目或偏好。': 'This account cannot maintain projects or preferences of this customer.',
  '项目不存在。': 'Project not found.',
  '请先登录后再操作项目与客户偏好。': 'Please sign in before managing projects and customer preferences.',
  '请先登录后操作客户列表。': 'Please sign in before managing the customer list.',
  '请填写客户名称。': 'Enter the customer name.',
  '客户名称不能超过 200 个字符。': 'The customer name can be at most 200 characters.',
  '客户编码不能超过 60 个字符。': 'The customer code can be at most 60 characters.',
  '客户状态只能是启用或停用。': 'The customer status must be active or inactive.',
  '单个客户别名不能超过 200 个字符。': 'A customer alias can be at most 200 characters.',
  '客户别名最多 50 个。': 'A customer can have at most 50 aliases.',
  '联系人不能超过 200 个字符。': 'The contact person can be at most 200 characters.',
  '电话不能超过 60 个字符。': 'The phone number can be at most 60 characters.',
  '邮箱不能超过 200 个字符。': 'The email address can be at most 200 characters.',
  '邮箱格式不正确。': 'The email address format is invalid.',
  '备注不能超过 2000 个字符。': 'The notes can be at most 2000 characters.',
  '请使用 multipart/form-data 上传客户表（字段 file）。': 'Upload the customer sheet as multipart/form-data (field file).',
  '缺少 file 字段（请使用 multipart/form-data 上传客户表）。': 'The file field is missing (upload the customer sheet as multipart/form-data).',
  '备份文件格式不对：不是 AutoBOM 物料库备份（format / version / libraries 不匹配）。': 'The backup file format is invalid: it is not an AutoBOM material library backup (format / version / libraries do not match).',
  '备份文件过大：最多 50 个物料库、每个库 20,000 只物料，文件不超过 20 MB。': 'The backup is too large: at most 50 material libraries, 20,000 materials per library, and a file of at most 20 MB.',
  '请使用 multipart/form-data 上传备份文件（字段 file）。': 'Upload the backup file as multipart/form-data (field file).',
  '缺少 file 字段（请使用 multipart/form-data 上传备份文件）。': 'The file field is missing (upload the backup file as multipart/form-data).',
}

// 客户偏好的两项字段（modules/customers/collections/Customers.ts 的 checks）：原因里点名的是它们，按语言换成后台字段叫法表里的写法
const PREFERENCE_FIELDS = [L('首选导出模板', 'Preferred export template'), L('首选匹配方案', 'Preferred matching profile')]
const preferenceName = (name: string, locale: Locale): string => {
  const known = PREFERENCE_FIELDS.find((field) => field.zh === name)
  return known ? labelText(known, locale) : name
}

// 带动态参数的文案：按前缀/结构匹配，{0}{1} 对应捕获组；英文也可以是一个函数（拿到捕获组，返回整句）
const patterns: Array<{ pattern: RegExp; text: string | ((groups: string[], locale: Locale) => string) }> = [
  // 认证接口的限流与两步验证（2026-12-06 起）：按来源 IP 或按账号计数，超过后告知多少秒后重来
  { pattern: /^登录尝试过于频繁，请在 (\d+) 秒后重试。$/, text: 'Too many sign-in attempts. Try again in {0} second{+s}.' },
  { pattern: /^验证码登录尝试过于频繁，请在 (\d+) 秒后重试。$/, text: 'Too many code sign-in attempts. Try again in {0} second{+s}.' },
  { pattern: /^验证码发送过于频繁，请在 (\d+) 秒后重试。$/, text: 'Codes are being sent too often. Try again in {0} second{+s}.' },
  { pattern: /^注册尝试过于频繁，请在 (\d+) 秒后重试。$/, text: 'Too many registration attempts. Try again in {0} second{+s}.' },
  { pattern: /^找回密码的请求过于频繁，请在 (\d+) 秒后重试。$/, text: 'Too many password reset requests. Try again in {0} second{+s}.' },
  { pattern: /^重置密码尝试过于频繁，请在 (\d+) 秒后重试。$/, text: 'Too many password reset attempts. Try again in {0} second{+s}.' },
  { pattern: /^尝试次数过多，请在 (\d+) 秒后重试。$/, text: 'Too many attempts. Try again in {0} second{+s}.' },
  { pattern: /^动态码尝试次数过多，请在 (\d+) 秒后重试。$/, text: 'Too many two-factor code attempts. Try again in {0} second{+s}.' },
  // 企业单点登录的两个路由（发起 / 回调）的限流（2026-12-19 起；文案在 lib/security/rateLimit.ts 的 AUTH_LIMIT_MESSAGES）
  { pattern: /^企业登录发起过于频繁，请在 (\d+) 秒后重试。$/, text: 'Too many enterprise SSO attempts. Try again in {0} second{+s}.' },
  { pattern: /^企业登录回调过于频繁，请在 (\d+) 秒后重试。$/, text: 'Too many enterprise SSO callbacks. Try again in {0} second{+s}.' },
  // 企业登录提供方（sso-providers 集合）的端点校验：参数是英文的技术名（authorization endpoint 这类，见 ssoProviderConfig.ts），原样带过去
  { pattern: /^(.+?) 必须使用 https。$/, text: ([field], locale) => translate(locale, 'adm.sso.reason.endpointInsecure').replace('{field}', field) },
  { pattern: /^请填写([a-zA-Z ]+)。$/, text: ([field], locale) => translate(locale, 'adm.sso.reason.endpointRequired').replace('{field}', field) },
  // 账号因连续输错被临时锁定（2026-12-06 起；Payload 自带的登录锁定，此前被包在 401 里）
  { pattern: /^登录失败次数过多，账号已临时锁定，请在 (\d+) 秒后重试。$/, text: 'Too many failed sign-in attempts. The account is temporarily locked. Try again in {0} second{+s}.' },
  {
    pattern: /^这次导入生成的 BOM 已有 (\d+) 条人工确认记录，不能回滚：回滚会把这些确认一并删掉。$/,
    text: 'The BOM created by this import already has {0} manual review records and cannot be rolled back: a rollback would delete those reviews as well.',
  },
  {
    // 删除守卫的原因：依赖项的名称在本地调用里是中文（钩子拿不到请求语言），按集中定义的双语名称换成英文
    pattern: /^该记录仍被 (\d+) 条「(.+)」引用，为保证追溯不可删除；请先处理这些关联记录。$/,
    text: ([count, label], locale) => {
      const known = Object.values(DEPENDENT_LABELS).find((item) => item.zh === label)
      return translate(locale, 'adm.common.reason.dependents').replace('{n}', count).replace('{label}', known ? labelText(known, locale) : label)
    },
  },
  { pattern: /^不支持的文件类型：(.+)$/, text: 'Unsupported file type: {0}.' },
  { pattern: /^不支持的版本流转：(\S+) → (\S+)$/, text: 'Unsupported version transition: {0} → {1}.' },
  { pattern: /^仅支持 (.+?) BOM 文件。$/, text: 'Only {0} BOM files are supported.' },
  { pattern: /^客户已存在：(.+)$/, text: 'Customer already exists: {0}.' },
  { pattern: /^已有相同签名的条目：(.+)$/, text: 'An entry with the same signature already exists: {0}.' },
  { pattern: /^文件超过大小限制：(\d+) MB。$/, text: 'File exceeds the size limit: {0} MB.' },
  { pattern: /^算子名称不能为空，且不超过 (\d+) 个字符。$/, text: 'The operator name must not be empty and at most {0} characters.' },
  { pattern: /^项目 \/ 机型的名称不能超过 (\d+) 个字符。$/, text: 'The project / model name must not exceed {0} characters.' },
  { pattern: /^正则表达式不能为空，且不超过 (\d+) 个字符。$/, text: 'The pattern must not be empty and at most {0} characters.' },
  { pattern: /^每个用户最多维护 (\d+) 条规则。$/, text: 'A user can keep at most {0} rules.' },
  { pattern: /^正则表达式非法：([\s\S]+)$/, text: 'Invalid regular expression: {0}' },
  {
    pattern: /^已发布版本只能归档（当前状态不支持：(\S+)）；如需调整规则，请复制为新草稿版本。$/,
    text: 'A published version can only be archived (requested: {0}). To change rules, copy it as a new draft.',
  },
  { pattern: /^物料编码不存在：(.+)$/, text: 'Material code not found: {0}.' },
  // 人工绑定传编号：原编号对上不止一只物料（原编号不设唯一，清单第 194 节），这一句只在多于一只时出现
  {
    pattern: /^物料编码 (\S+) 对应 (\d+) 只物料，分不出是哪一只：请改用 materialId 或它的物料编码（AB 编号）。$/,
    text: 'Material code {0} matches {1} material{+s}, so which one is meant cannot be told: pass materialId or its AB material code instead.',
  },
  // 物料变更申请：提交时与审批时各有一句（审批时的那句要说明申请批不掉、请驳回），前缀不同，不会互相误配
  { pattern: /^物料编码已存在：(.+)。$/, text: 'Material code already exists: {0}.' },
  { pattern: /^物料编码已经被占用：(.+)，这条申请无法通过；请驳回它。$/, text: 'Material code {0} is already in use, so this request cannot be approved; reject it.' },
  { pattern: /^拟变更内容的字段 (\S+) 取值不合法。$/, text: 'Invalid value for the proposed change field {0}.' },
  { pattern: /^一次最多处理 (\d+) 行，请分批操作。$/, text: 'At most {0} rows per batch. Process them in several batches.' },
  // 成本与报价（阶段 9）
  { pattern: /^这份 BOM 还有 (\d+) 行没有匹配结果，完成复核并重新计价之后才能发布。$/, text: '{0} row{+s} of this BOM {have|has} no matched material yet. Finish the review and reprice before issuing.' },
  { pattern: /^有 (\d+) 行没有价格。补上价格后重新计价，或确认带着缺价发布。$/, text: '{0} row{+s} {have|has} no price. Add prices and reprice, or confirm issuing with unpriced rows.' },
  { pattern: /^一次最多报价 (\d+) 份 BOM，请分批操作。$/, text: 'Quote at most {0} BOMs per batch. Process them in several batches.' },
  { pattern: /^报价单现在是「(\S+)」，不能改成「(\S+)」。$/, text: 'This quotation is currently "{0}" and cannot be changed to "{1}".' },
  {
    pattern: /^缺少汇率：(.+)（(\d{4}-\d{2}-\d{2}) 当天或之前没有记录），请先在后台录入汇率。$/,
    text: 'Missing exchange rates for {0} (no entry on or before {1}). Enter the rates in the admin panel first.',
  },
  { pattern: /^该真值条目已存在：(.+)$/, text: 'This truth entry already exists: {0}.' },
  { pattern: /^邮箱已被使用：(.+)$/, text: 'Email already in use: {0}.' },
  { pattern: /^版本号已存在：(.+)$/, text: 'Version code already exists: {0}.' },
  { pattern: /^规则来源版本不可追溯：(.+)$/, text: 'Rule source version is not traceable: {0}.' },
  { pattern: /^规则来源任务未完成或 Hash 不符：(.+)$/, text: 'The rule source job is incomplete or its hash does not match: {0}.' },
  { pattern: /^一次最多选 (\d+) 份 BOM。$/, text: 'Choose at most {0} BOMs.' },
  { pattern: /^仿真显示匹配率下降：基线 ([\d.]+)% → 草稿 ([\d.]+)%（下降 ([\d.]+) 个百分点，超过允许的 (\d+) 个百分点）；丢失命中 (\d+) 行、首选变化 (\d+) 行，详见仿真记录。$/, text: 'The simulation shows the match rate dropping: baseline {0}% → draft {1}% (percentage-point drop: {2}; allowed at most: {3}); hits lost: {4}, top picks changed: {5}. See the simulation record.' },
  // 连接器与即时通讯 Webhook 带参数的原因（上游系统的状态码与它回的话留在文案里）
  { pattern: /^请求外部系统时没有应答（(.+)）$/, text: 'No response from the external system ({0}).' },
  { pattern: /^外部连接「(.+)」已停用。$/, text: 'The external connection "{0}" is disabled.' },
  { pattern: /^连接类型不匹配：需要 (\S+)，实际为 (\S+)。$/, text: 'Connection type mismatch: {0} is required but the connection is {1}.' },
  { pattern: /^连接「(.+)」处于生产直连模式，但未配置凭据环境变量名（secretEnvKey）。$/, text: 'The connection "{0}" is in production direct mode, but the name of the environment variable holding its credentials (secretEnvKey) is not configured.' },
  { pattern: /^环境变量 (\S+) 未设置，无法连接「(.+)」。$/, text: 'The environment variable {0} is not set, so the connection "{1}" cannot be used.' },
  { pattern: /^Odoo JSON-RPC 请求失败（HTTP (\d+)）。$/, text: 'The Odoo JSON-RPC request failed (HTTP {0}).' },
  { pattern: /^Odoo 返回错误：([\s\S]+)$/, text: 'Odoo returned an error: {0}' },
  { pattern: /^Jira 连通性检测失败（HTTP (\d+)）。$/, text: 'The Jira connectivity check failed (HTTP {0}).' },
  { pattern: /^Confluence 连通性检测失败（HTTP (\d+)）。$/, text: 'The Confluence connectivity check failed (HTTP {0}).' },
  { pattern: /^同步转化单次最多 (\d+) 行；行数更多时请用异步接口 POST \/api\/v1\/integrations\/odoo\/convert-bom\/async。$/, text: 'Synchronous conversion takes at most {0} rows per call. For more rows use the asynchronous API POST /api/v1/integrations/odoo/convert-bom/async.' },
  { pattern: /^Jira 更新工单失败（HTTP (\d+)）：([\s\S]+)$/, text: 'Updating the Jira issue failed (HTTP {0}): {1}' },
  { pattern: /^Jira 建单失败（HTTP (\d+)）：([\s\S]+)$/, text: 'Creating the Jira issue failed (HTTP {0}): {1}' },
  { pattern: /^Confluence 更新页面失败（HTTP (\d+)）。$/, text: 'Updating the Confluence page failed (HTTP {0}).' },
  { pattern: /^Confluence 创建页面失败（HTTP (\d+)）。$/, text: 'Creating the Confluence page failed (HTTP {0}).' },
  { pattern: /^即时通讯 Webhook 没有应答（(.+)）$/, text: 'The instant-message webhook did not respond ({0}).' },
  { pattern: /^即时通讯 Webhook 返回 HTTP (\d+)$/, text: 'The instant-message webhook returned HTTP {0}.' },
  { pattern: /^即时通讯 Webhook 拒绝（errcode=(-?\d+)：(.*)）$/, text: 'The instant-message webhook rejected the message (errcode={0}: {1}).' },
  { pattern: /^飞书 Webhook 拒绝（code=(-?\d+)：(.*)）$/, text: 'The Feishu webhook rejected the message (code={0}: {1}).' },
  // 开放接口的转化带参数的原因；行号重复的那一句分「带 等」与「不带 等」两条，带 等 的在前
  { pattern: /^转化方案不存在（(\S+)）。$/, text: 'The conversion profile does not exist ({0}).' },
  { pattern: /^匹配方案不存在（(\S+)）。$/, text: 'The matching profile does not exist ({0}).' },
  { pattern: /^导出模板不存在（(\S+)）。$/, text: 'The export template does not exist ({0}).' },
  { pattern: /^异步转化单次最多 (\d+) 行，请拆分后分批提交。$/, text: 'Asynchronous conversion takes at most {0} rows per request. Split the rows and submit them in batches.' },
  { pattern: /^请求体超过限制（(\d+) MB）。$/, text: 'The request body exceeds the limit ({0} MB).' },
  { pattern: /^rows 里的行号（rowNo）不能重复：(.+) 等。没给 rowNo 的行按顺序从 1 开始编号，与显式给的行号相同也算重复。$/, text: 'Row numbers (rowNo) in rows must be unique: {0} etc. Rows without rowNo are numbered from 1 in order; such a row also conflicts when its number equals an explicit rowNo.' },
  { pattern: /^rows 里的行号（rowNo）不能重复：(.+)。没给 rowNo 的行按顺序从 1 开始编号，与显式给的行号相同也算重复。$/, text: 'Row numbers (rowNo) in rows must be unique: {0}. Rows without rowNo are numbered from 1 in order; such a row also conflicts when its number equals an explicit rowNo.' },
  { pattern: /^仅支持 (.+?) 格式文件。$/, text: 'Only {0} files are supported.' },
  { pattern: /^文件超过限制（(\d+) MB）。$/, text: 'The file exceeds the limit ({0} MB).' },
  // API 密钥带参数的原因（额度的上限、缺少的作用域）
  { pattern: /^每日转化额度必须是 1 到 (\d+) 之间的整数，留空表示不限制。$/, text: 'The daily conversion quota must be an integer from 1 to {0}. Leave it empty for no limit.' },
  { pattern: /^该 API 密钥缺少「(\S+)」作用域。$/, text: 'This API key lacks the "{0}" scope.' },
  // 别处带参数的原因：导入规格、价格工作簿的工作表、审批说明的长度、同一客户下重复的项目编码
  { pattern: /^导入规格不合法：([\s\S]*)$/, text: 'The import specification is invalid: {0}' },
  { pattern: /^文件里没有认识的工作表：至少要有「(.+)」「(.+)」「(.+)」中的一张，第一行是表头（可以先用「下载模板」拿一份）。$/, text: 'The workbook has no recognized worksheet. Provide at least one of "{0}", "{1}" or "{2}", with the headers in the first row (use "Download template" to get one).' },
  { pattern: /^审批说明不能超过 (\d+) 个字符。$/, text: 'The approval note cannot exceed {0} characters.' },
  // BOM 状态流转的说明（清单第 166 节）：上限是 lifecycle.ts 里的常量（2000），不会是 1，所以不带单复数标记
  { pattern: /^流转说明不能超过 (\d+) 个字符。$/, text: 'The lifecycle note cannot exceed {0} characters.' },
  { pattern: /^该客户下已存在编码为「(.+)」的项目。$/, text: 'A project with the code "{0}" already exists under this customer.' },
  // 客户表单里校验偏好的三句（modules/customers/collections/Customers.ts）：钩子在后台里按后台语言取词（词典键 adm.customer.reason.preference*）；
  // 经应用自己的路由时钩子拿到的是中文，这里按中文原文再换一次，点名的字段按它的叫法换（首选导出模板 / 首选匹配方案）。
  // 捕获组是整个点名：认得的字段换叫法，认不得的原样留着
  {
    pattern: /^(.+?)不存在。$/,
    text: ([name], locale) => translate(locale, 'adm.customer.reason.preferenceMissing').replace('{name}', preferenceName(name, locale)),
  },
  {
    pattern: /^(.+?)已归档，不能设为客户偏好。$/,
    text: ([name], locale) => translate(locale, 'adm.customer.reason.preferenceArchived').replace('{name}', preferenceName(name, locale)),
  },
  {
    pattern: /^(.+?)属于其他客户，不能设为当前客户偏好。$/,
    text: ([name], locale) => translate(locale, 'adm.customer.reason.preferenceOtherCustomer').replace('{name}', preferenceName(name, locale)),
  },
  // 通知渠道没配齐时缺的是哪几项（lib/messaging 的 smtp.ts、aliyunSms.ts、imWebhook.ts；由 notifications/channels 与 test-im 两个接口按请求的语言取词）。带括号说明的三条排在只写「环境变量 名字」的那条前面
  { pattern: /^环境变量 (.+?)（需为 https:\/\/ 开头的企业微信 Webhook 地址）$/, text: 'Environment variable {0} (it must be a WeCom webhook URL starting with https://)' },
  { pattern: /^环境变量 (.+?)（需为 https:\/\/ 开头的钉钉 Webhook 地址）$/, text: 'Environment variable {0} (it must be a DingTalk webhook URL starting with https://)' },
  { pattern: /^环境变量 (.+?)（需为 https:\/\/ 开头的飞书 Webhook 地址）$/, text: 'Environment variable {0} (it must be a Feishu webhook URL starting with https://)' },
  { pattern: /^即时通讯提供方为 (.+)$/, text: 'The instant-messaging provider is {0}' },
  { pattern: /^环境变量 (.+)$/, text: 'Environment variable {0}' },
  // 测试消息没发出去时「即时通讯未配置完整：缺 …」的那一句（lib/messaging/index.ts 的 sendImMessage）：缺的几项在中文原文里用「、」连着，
  // 逐项按上面几条换掉，再按语言重新连接（词典键 api.im.notConfigured）
  {
    pattern: /^即时通讯未配置完整：缺 (.+)$/,
    text: ([items], locale) =>
      translate(locale, 'api.im.notConfigured').replace(
        '{items}',
        items
          .split('、')
          .map((item) => localizeApiMessage(item, locale).text)
          .join(locale === 'ja' ? '、' : ', '),
      ),
  },
  // 导入回滚的拒绝原因里带数量的三句（job.rollback.block.hasComments / hasQuotations / hasSubBomReferences）：经应用自己的回滚接口时钩子与服务拿到的是中文，路由那一层按中文原文再换一次；数量是 1 时英文、法文、德文用单数（标记见 localizeApiMessage 上面的说明）
  { pattern: /^这次导入生成的 BOM 的行下已有 (\d+) 条评论，不能回滚：回滚会把这份 BOM 连同行一起删掉。$/, text: 'The rows of the BOM created by this import already have {0} comment{+s} and cannot be rolled back: a rollback deletes this BOM together with its rows.' },
  { pattern: /^这次导入生成的 BOM 已经有 (\d+) 份报价单，不能回滚：报价单是发给客户的依据。$/, text: 'The BOM created by this import already has {0} quotation{+s} and cannot be rolled back: quotations are sent to customers.' },
  { pattern: /^这次导入生成的 BOM 已经被 (\d+) 行引用作子 BOM，不能回滚：回滚会把这些行上的引用一并清掉。$/, text: 'The BOM created by this import is already referenced as a sub-BOM by {0} row{+s} and cannot be rolled back: a rollback would clear {those references|that reference}.' },
  { pattern: /^没有第 (\d+) 次计价记录。$/, text: 'This quotation has no pricing run {0}.' },
  // 加工费规则库：版本号撞车与映射指向的规则不存在
  { pattern: /^版本号「(.+)」已经用过了。$/, text: 'The version code "{0}" is already in use.' },
  { pattern: /^现行版本里没有 id 为「(.+)」的基线规则，映射不上去。$/, text: 'The active version has no base rule with id "{0}"; the mapping cannot be saved.' },
  // 加工费草稿校验的问题清单（modules/processingFee/services/feeModel.ts 的 validateDraftContent）：每条问题先按单条登记，
  // 服务把几条连成一句带回时由最后那条按句拆开逐条取词再连回去（中文与日文直接连，其余语言词间补一个空格）
  { pattern: /^基线第 (\d+) 条缺少 id。$/, text: 'Base fee row {0} must have an id.' },
  { pattern: /^基线第 (\d+) 条的 id「(.+)」重复了。$/, text: 'Base fee row {0} must use a unique id; "{1}" is already taken.' },
  { pattern: /^基线第 (\d+) 条的单件加工费要是 0 或正数。$/, text: 'The per-piece fee of base fee row {0} must be 0 or a positive number.' },
  { pattern: /^基线第 (\d+) 条的工序认不出来（贴片、机插、径向插件、轴向插件、铆钉、其它六种之一）。$/, text: 'The process of base fee row {0} cannot be recognized (one of the six: SMT, machine insertion, radial insertion, axial insertion, rivet, other).' },
  { pattern: /^检查项第 (\d+) 条缺少 id。$/, text: 'Check row {0} must have an id.' },
  { pattern: /^检查项第 (\d+) 条的 id「(.+)」重复了。$/, text: 'Check row {0} must use a unique id; "{1}" is already taken.' },
  { pattern: /^检查项第 (\d+) 条缺少标题。$/, text: 'Check row {0} must have a title.' },
  { pattern: /^检查项第 (\d+) 条缺少提示。$/, text: 'Check row {0} must have a hint.' },
  { pattern: /^检查项第 (\d+) 条的每件调整额要是 0 或正数。$/, text: 'The per-piece adjustment of check row {0} must be 0 or a positive number.' },
  { pattern: /^统一上调的金额不能是负数。$/, text: 'The uniform uplift cannot be negative.' },
  {
    pattern: /^((?:基线第|检查项第)[^。]*。|统一上调的金额不能是负数。)+$/,
    text: (groups, locale) =>
      groups[0]
        .split(/(?=基线第|检查项第|统一上调)/)
        .map((part) => localizeApiMessage(part, locale).text)
        .join(locale === 'ja' ? '' : ' '),
  },
  // 多级 BOM（清单第 164 节）：子 BOM 还不能报价的四种原因
  { pattern: /^子 BOM「(.+)」还没有完成匹配，不能报价。$/, text: 'Sub-BOM “{0}” has not finished matching, so it cannot be quoted.' },
  { pattern: /^子 BOM「(.+)」不属于这个客户，不能报价。$/, text: 'Sub-BOM “{0}” does not belong to this customer, so it cannot be quoted.' },
  { pattern: /^子 BOM 的引用形成了循环（(.+)），不能报价。$/, text: 'The sub-BOM references form a cycle ({0}), so the quotation cannot be built.' },
  { pattern: /^子 BOM 的层级超过 (\d+) 层，不能报价。$/, text: 'Sub-BOMs are nested more than {0} level{+s} deep, so the quotation cannot be built.' },
  // 对比记录定稿时还有没定的（清单第 191 节）：处数与行数
  { pattern: /^还有 (\d+) 处没定，不能定稿。$/, text: '{0} difference{+s} left to decide; the record cannot be finalized yet.' },
  { pattern: /^这份 BOM 还有 (\d+) 行待定，不能定稿。$/, text: '{0} row{+s} of this BOM still open; the record cannot be finalized yet.' },
  // BOM焊接（清单第 194 节）：上传与删除的读得懂的原因；文件名带在文案里的两条
  { pattern: /^不支持的贴片坐标文件扩展名：(.+)（认 \.csv \/ \.txt \/ \.xlsx \/ \.xlsm）$/, text: 'Unsupported pick-and-place file extension "{0}" (.csv / .txt / .xlsx / .xlsm are recognized).' },
  { pattern: /^不支持的焊接 BOM 文件扩展名：(.+)（认 \.csv \/ \.txt \/ \.xlsx \/ \.xlsm）$/, text: 'Unsupported solder BOM file extension "{0}" (.csv / .txt / .xlsx / .xlsm are recognized).' },
  { pattern: /^文件超过大小限制（(\d+) MB）：(.+)。$/, text: 'The file exceeds the {0} MB size limit: {1}.' },
  { pattern: /^已经有一块内容相同的焊接板「(.+)」，同一份文件不再重复建板：请打开已有的板子继续，或先删除它再重新上传。$/, text: 'A solder board with the same content already exists ("{0}"); the same files do not create a second board. Open the existing board to continue, or delete it first and upload again.' },
  { pattern: /^请求参数不合法：(.+)$/, text: 'Invalid request parameter: {0}' },
  // 客户新建时重名（modules/customers/services/customerCode.ts 的 prepareCustomer）：钩子在后台按词典取词，经接口时按原文再取一次
  { pattern: /^客户已存在：(.+)$/, text: ([name], locale) => translate(locale, 'adm.customer.reason.duplicate').replace('{name}', name) },
]

const isChinese = (message: string) => /[\u3400-\u9fff]/.test(message)

export type LocalizedMessage = { text: string; localized: boolean }

type FourLanguage = Exclude<Locale, 'zh' | 'en'>

// 四种语言的译文：apiMessagesFour.ts 里按中文原文（或正则）查；没有时退回英文
const four = (table: Record<string, Partial<Record<FourLanguage, string>>>, key: string, locale: Locale): string | undefined =>
  isFourLanguage(locale) ? table[key]?.[locale] : undefined
const isFourLanguage = (locale: Locale): locale is FourLanguage => locale === 'ja' || locale === 'fr' || locale === 'de' || locale === 'ko'

// 带参数的条目里的单复数标记（英文、法文、德文用；中日韩的名词不随数量变）。数量是 1 时取单数，其余数量取复数：
//   {+尾巴}      复数时留下这段尾巴，单数时去掉        second{+s} → 1 second / 30 seconds；Zeile{+en} → 1 Zeile / 3 Zeilen
//   {复数|单数}  两种写法里挑一个                      {have|has} → 2 rows have / 1 row has
// 数量看第一个捕获组是不是 1，所以写正则时把决定单复数的数量放在第一个捕获组
const resolvePlural = (text: string, singular: boolean): string => {
  if (!/\{\+[a-zA-Z]+\}|\{[^{}|+]+\|[^{}|+]+\}/.test(text)) return text
  return text
    .replace(/\{([^{}|+]+)\|([^{}|+]+)\}/g, (_match, plural: string, only: string) => (singular ? only : plural))
    .replace(/\{\+([a-zA-Z]+)\}/g, (_match, suffix: string) => (singular ? '' : suffix))
}

// 中文请求保持原文；其它语言查表：先是词典里有的拒绝原因，再是固定条目与带参数的条目；都没收录的文案原样返回
export const localizeApiMessage = (message: string, locale: Locale): LocalizedMessage => {
  if (locale === 'zh' || !isChinese(message)) return { text: message, localized: false }
  const fromDict = fromDictionary.get(message)
  if (fromDict) return { text: fromDict(locale), localized: true }
  const hit = exact[message]
  if (hit) return { text: four(API_MESSAGES_FOUR, message, locale) ?? hit, localized: true }
  for (const { pattern, text } of patterns) {
    const match = message.match(pattern)
    if (!match) continue
    const groups = match.slice(1)
    const template = typeof text === 'function' ? text(groups, locale) : (four(API_PATTERN_FOUR, pattern.source, locale) ?? text)
    const localized = groups.reduce((acc, group, index) => acc.split(`{${index}}`).join(group), template)
    return { text: resolvePlural(localized, groups[0] === '1'), localized: true }
  }
  return { text: message, localized: false }
}
