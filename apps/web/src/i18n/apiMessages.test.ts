import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'

import ts from 'typescript'
import { describe, expect, it } from 'vitest'

import { deniedMessage } from '@/lib/access/policy'
import { PERMISSIONS, permissionCatalog } from '@/lib/access/permissions'
import { SECOND_FACTOR_MESSAGES } from '@/lib/auth/secondFactor'
import { L, labelText } from '@/lib/payload/labels'
import { AUTH_LIMIT_MESSAGES } from '@/lib/security/rateLimit'
import {
  BOM_LOCK_MESSAGES,
  COMPARE_FILE_MESSAGES,
  COMPARE_SESSION_MESSAGES,
  FILE_LIBRARY_MESSAGES,
  LIFECYCLE_MESSAGES,
  LIFECYCLE_NOTE_MAX,
} from '@/modules/bom'

import { localizeApiMessage } from './apiMessages'
import { API_MESSAGES_FOUR, API_PATTERN_FOUR } from './apiMessagesFour'
import { translate } from './dictionaries'

// 英文表里的固定条目与带参数的条目，各一张「中文原文（或正则的 source）→ 英文」的表
const englishTables = (): { english: Map<string, string>; patternEnglish: Map<string, string> } => {
  const source = readFileSync(path.join(process.cwd(), 'src/i18n/apiMessages.ts'), 'utf8')
  const english = new Map<string, string>()
  const patternEnglish = new Map<string, string>()
  const sf = ts.createSourceFile('apiMessages.ts', source, ts.ScriptTarget.Latest, true)
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === 'exact' && node.initializer && ts.isObjectLiteralExpression(node.initializer)) {
      for (const property of node.initializer.properties) {
        if (ts.isPropertyAssignment(property) && ts.isStringLiteralLike(property.name) && ts.isStringLiteralLike(property.initializer)) english.set(property.name.text, property.initializer.text)
      }
    }
    if (ts.isObjectLiteralExpression(node)) {
      const member = (name: string) => node.properties.find((property) => ts.isPropertyAssignment(property) && property.name.getText(sf) === name) as ts.PropertyAssignment | undefined
      const pattern = member('pattern')
      const text = member('text')
      if (pattern && text && ts.isRegularExpressionLiteral(pattern.initializer) && ts.isStringLiteralLike(text.initializer)) {
        patternEnglish.set(pattern.initializer.text.replace(/^\//, '').replace(/\/[a-z]*$/, ''), text.initializer.text)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return { english, patternEnglish }
}

// 「回给调用方的原因」怎么认（与 handleRouteError 的三类一致，见 lib/utils/http.ts；说明见下面那一组用例）
const THROWERS = new Set(['jsonError', 'APIError', 'PublicError'])
// 抛出去的原因会回给调用方、但不是上面三种写法的小函数：lib/messaging/imWebhook.ts 的 fail 抛 ProviderDeliveryError，
// 经「测试推送」接口（api/notifications/test-im）带着 code 回给管理员；
// processingFee 模块的 ProcessingFeeError 的 4xx 原因经加工费页面的 Server Actions 回给操作人
// （actions.ts 的 failureOf 按语言取词），按文件点名
const NAMED_THROWERS: Record<string, string[]> = {
  'src/lib/messaging/imWebhook.ts': ['fail'],
  'src/modules/processingFee/services/library.ts': ['ProcessingFeeError'],
}
// 失败响应只从这里出去：jsonError 与 internalErrorResponse 自己拼响应是应当的，别的文件不行
const UNIFIED_EXIT = 'src/lib/utils/http.ts'
const SKIPPED_SOURCES = /\.test\.tsx?$|payload-types\.ts$|dictionaries\.ts$|helpContent\.ts$|userGuide[A-Z][a-z]\.ts$|apiMessages(Four)?\.ts$|labelTranslations\.ts$/

// 这一处抛出去的原因会不会回给调用方：jsonError 的每一次调用都是；APIError / PublicError 看 (…) 里的状态码——
// 写死的 4xx 是，PublicError 的 5xx 带了 code 也是，状态码是变量时认不出、按会是算；不给状态码时 PublicError 是 400、APIError 是 500
const reachesCaller = (args: readonly ts.Expression[], name: string): boolean => {
  if (name === 'jsonError') return true
  const status = args[1]
  if (!status) return name === 'PublicError'
  if (!ts.isNumericLiteral(status)) return true
  const code = Number(status.text)
  if (code < 500) return code >= 400
  const options = args[2]
  return !!options && ts.isObjectLiteralExpression(options) && options.properties.some((property) => property.name?.getText() === 'code')
}

describe('接口报错本地化', () => {
  it('中文请求保持原文，非中文内容原样透传', () => {
    expect(localizeApiMessage('请先登录。', 'zh')).toEqual({ text: '请先登录。', localized: false })
    expect(localizeApiMessage('Not authorized', 'en')).toEqual({ text: 'Not authorized', localized: false })
  })

  it('已收录的静态文案按语言取词，未收录的原文返回', () => {
    expect(localizeApiMessage('请先登录。', 'en').text).toBe('Please sign in first.')
    // 日、法、德、韩各有自己的译文，不再退回英文
    expect(localizeApiMessage('规则版本不存在。', 'ja').text).toBe('ルールバージョンが見つかりません。')
    expect(localizeApiMessage('规则版本不存在。', 'fr').text).toBe('Version de règles introuvable.')
    expect(localizeApiMessage('规则版本不存在。', 'de').text).toBe('Regelversion nicht gefunden.')
    expect(localizeApiMessage('规则版本不存在。', 'ko').text).toBe('규칙 버전을 찾을 수 없습니다.')
    expect(localizeApiMessage('这是一条未收录的中文报错', 'en')).toEqual({ text: '这是一条未收录的中文报错', localized: false })
    expect(localizeApiMessage('这是一条未收录的中文报错', 'de')).toEqual({ text: '这是一条未收录的中文报错', localized: false })
  })

  it('带参数的文案按捕获组填充', () => {
    expect(localizeApiMessage('物料编码不存在：ABC-123', 'en').text).toBe('Material code not found: ABC-123.')
    expect(localizeApiMessage('不支持的版本流转：published → draft', 'en').text).toBe(
      'Unsupported version transition: published → draft.',
    )
    expect(localizeApiMessage('文件超过大小限制：50 MB。', 'en').text).toBe('File exceeds the size limit: 50 MB.')
  })

  // 这些原因在集合钩子里按请求语言从词典取词；经应用路由调用时钩子抛出的是中文，这里要能按中文原文查到同一条英文
  it('集合钩子里按词典取词的拒绝原因，按中文原文能查到词典里的英文', () => {
    expect(localizeApiMessage('当前账号没有「规则版本：复制合并、发布、归档」权限，不能发布或归档规则版本。', 'en').text).toBe(
      'This account does not hold the “Rule versions: copy, merge, publish, archive” permission and cannot publish or archive rule versions.',
    )
    expect(localizeApiMessage('已发布规则版本不可原地覆盖，只能归档；请复制为新草稿版本后发布。', 'en').text).toBe(
      'A published rule version can only be archived. Copy it as a new draft and publish that instead.',
    )
    expect(localizeApiMessage('该用户触发过导入任务，删除会破坏任务追溯；请改用“禁用”保留历史归属。', 'en').text).toBe(
      'This user has triggered import jobs; deleting would break traceability. Use “Disable” to keep attribution.',
    )
    // BOM 行引用子 BOM 的核对（bom-rows 的变更钩子，清单第 164 节）：经设置子 BOM 的接口时钩子抛出的是中文
    expect(localizeApiMessage('这样引用会形成循环：这份子 BOM 往下展开会回到当前的 BOM。', 'en').text).toBe(
      'This reference would form a cycle: expanding this sub-BOM leads back to the current BOM.',
    )
    expect(localizeApiMessage('子 BOM 最多嵌套 10 层。', 'de').text).toBe('Unter-BOMs dürfen höchstens 10 Ebenen tief verschachtelt sein.')
  })

  it('发布门槛：缺哪一类规则、不能发布，三类各一条', () => {
    const cases: Array<[string, string]> = [
      ['缺分类规则，不能发布。', 'Missing classification rules; cannot be published.'],
      ['缺封装规则，不能发布。', 'Missing package rules; cannot be published.'],
      ['缺参数算子，不能发布。', 'Missing parameter operators; cannot be published.'],
    ]
    for (const [zh, en] of cases) {
      expect(localizeApiMessage(zh, 'en').text).toBe(en)
      expect(localizeApiMessage(zh, 'zh').text).toBe(zh)
    }
  })

  // 复核：客户要求替代料重点复核时，确认替代料不写依据的拒绝原因。原文在 decisions.ts 里，服务层那份不方便在单元用例里引入，
  // 这里按原文核对；decisions.ts 改了这句话的话，词典这一条与端到端的英文断言要跟着改
  it('替代料写依据的拒绝原因有英文', () => {
    const zh = '这个客户要求替代料重点复核：确认替代料时请写明核验依据。'
    expect(localizeApiMessage(zh, 'en'), 'SUBSTITUTE_REASON_EN').toEqual({
      text: 'This customer requires review attention for substitutes: state what you checked before you confirm a substitute.',
      localized: true,
    })
    expect(localizeApiMessage(zh, 'zh').text).toBe(zh)
  })

  // 路由因权限点不足而拒绝的说明点名缺的权限点，叫法与角色表单一致；中文与英文出自同一个权限点全集
  it('权限点不足的拒绝原因：每个权限点都有中英两份，点名的权限点与角色表单里的叫法一致', () => {
    expect(localizeApiMessage(deniedMessage('jobs.import'), 'zh').text).toBe('当前账号没有「数据导入」权限。')
    expect(localizeApiMessage(deniedMessage('jobs.import'), 'en').text).toBe('This account does not hold the “Data import” permission.')
    expect(localizeApiMessage(deniedMessage('users.manage'), 'en').text).toBe('This account does not hold the “Users: manage” permission.')
    for (const permission of PERMISSIONS) {
      const zh = deniedMessage(permission)
      const label = permissionCatalog[permission].label.zh
      expect(zh).toBe(`当前账号没有「${label}」权限。`)
      expect(localizeApiMessage(zh, 'en')).toEqual({
        text: `This account does not hold the “${permissionCatalog[permission].label.en}” permission.`,
        localized: true,
      })
    }
  })

  // 日、法、德、韩：模板在词典里，点名的权限点取后台叫法表里那一种语言的写法，结果里不留中文
  it('权限点不足的拒绝原因在日、法、德、韩里点名的权限点与角色表单一致', () => {
    for (const permission of PERMISSIONS) {
      const zh = deniedMessage(permission)
      for (const locale of ['ja', 'fr', 'de', 'ko'] as const) {
        const result = localizeApiMessage(zh, locale)
        expect(result.localized, `${locale} ${permission}`).toBe(true)
        expect(result.text).toContain(labelText(permissionCatalog[permission].label, locale))
        // 结果是那一种语言：日文里本来就有汉字，所以对它只核对没有留着中文的半句
        expect(result.text, `${locale} ${permission}`).not.toContain('当前账号没有')
        if (locale !== 'ja') expect(result.text, `${locale} ${permission}`).not.toMatch(/[\u3400-\u9fff]/)
      }
    }
  })

  // 物料变更申请与重复物料合并：这一组的英文是 2026-12-07 补的（此前英文界面下提交、审批、合并被拒时显示的是中文原因）。
  // 三句带参数的（物料编码、字段名）在这里按原句核对；写死的那些由下面按源码逐条核对的守护守着
  it('物料变更申请与合并里带参数的拒绝原因有英文', () => {
    expect(localizeApiMessage('物料编码已存在：RC0603。', 'en'), 'CODE_EXISTS').toEqual({
      text: 'Material code already exists: RC0603.',
      localized: true,
    })
    expect(localizeApiMessage('物料编码已经被占用：RC0603，这条申请无法通过；请驳回它。', 'en'), 'CODE_TAKEN_AT_APPROVAL').toEqual({
      text: 'Material code RC0603 is already in use, so this request cannot be approved; reject it.',
      localized: true,
    })
    expect(localizeApiMessage('拟变更内容的字段 lifecycleStatus 取值不合法。', 'en'), 'INVALID_FIELD').toEqual({
      text: 'Invalid value for the proposed change field lifecycleStatus.',
      localized: true,
    })
    // 中文请求保持原文
    expect(localizeApiMessage('物料编码已经被占用：RC0603，这条申请无法通过；请驳回它。', 'zh').localized, 'ZH_UNTOUCHED').toBe(false)
  })

  // 2026-12-11 补的带参数的原因（连接器、开放接口的转化、API 密钥、审批说明、后台表单的五句校验）：每一条取一句真实的写法核对英文，
  // 日、法、德、韩都取得到，译文里不残留占位；带中文数据的几条（点名的连接名、工作表名）在后面标出来，其余的法、德、韩译文里不应有汉字
  it('连接器、开放接口与后台表单里带参数的原因：每条一句真实写法', () => {
    const cases: Array<[string, string, boolean?]> = [
      ['导入规格不合法：Required', 'The import specification is invalid: Required'],
      [
        '文件里没有认识的工作表：至少要有「价格表」「价格条目」「汇率」中的一张，第一行是表头（可以先用「下载模板」拿一份）。',
        'The workbook has no recognized worksheet. Provide at least one of "价格表", "价格条目" or "汇率", with the headers in the first row (use "Download template" to get one).',
        true,
      ],
      ['该客户下已存在编码为「ABC-1」的项目。', 'A project with the code "ABC-1" already exists under this customer.'],
      ['异步转化单次最多 10000 行，请拆分后分批提交。', 'Asynchronous conversion takes at most 10000 rows per request. Split the rows and submit them in batches.'],
      ['请求体超过限制（1 MB）。', 'The request body exceeds the limit (1 MB).'],
      [
        'rows 里的行号（rowNo）不能重复：1、2、3 等。没给 rowNo 的行按顺序从 1 开始编号，与显式给的行号相同也算重复。',
        'Row numbers (rowNo) in rows must be unique: 1、2、3 etc. Rows without rowNo are numbered from 1 in order; such a row also conflicts when its number equals an explicit rowNo.',
      ],
      [
        'rows 里的行号（rowNo）不能重复：1、2。没给 rowNo 的行按顺序从 1 开始编号，与显式给的行号相同也算重复。',
        'Row numbers (rowNo) in rows must be unique: 1、2. Rows without rowNo are numbered from 1 in order; such a row also conflicts when its number equals an explicit rowNo.',
      ],
      ['仅支持 .xlsx / .xlsm 格式文件。', 'Only .xlsx / .xlsm files are supported.'],
      ['文件超过限制（50 MB）。', 'The file exceeds the limit (50 MB).'],
      ['每日转化额度必须是 1 到 1000000 之间的整数，留空表示不限制。', 'The daily conversion quota must be an integer from 1 to 1000000. Leave it empty for no limit.'],
      ['该 API 密钥缺少「boms:write」作用域。', 'This API key lacks the "boms:write" scope.'],
      ['审批说明不能超过 2000 个字符。', 'The approval note cannot exceed 2000 characters.'],
      ['请求外部系统时没有应答（fetch failed）', 'No response from the external system (fetch failed).'],
      ['外部连接「车间 Odoo」已停用。', 'The external connection "车间 Odoo" is disabled.', true],
      ['连接类型不匹配：需要 odoo，实际为 jira。', 'Connection type mismatch: odoo is required but the connection is jira.'],
      [
        '连接「车间 Odoo」处于生产直连模式，但未配置凭据环境变量名（secretEnvKey）。',
        'The connection "车间 Odoo" is in production direct mode, but the name of the environment variable holding its credentials (secretEnvKey) is not configured.',
        true,
      ],
      ['环境变量 ODOO_API_KEY_1 未设置，无法连接「车间 Odoo」。', 'The environment variable ODOO_API_KEY_1 is not set, so the connection "车间 Odoo" cannot be used.', true],
      ['Odoo JSON-RPC 请求失败（HTTP 502）。', 'The Odoo JSON-RPC request failed (HTTP 502).'],
      ['Odoo 返回错误：Access Denied', 'Odoo returned an error: Access Denied'],
      ['Jira 连通性检测失败（HTTP 401）。', 'The Jira connectivity check failed (HTTP 401).'],
      ['Confluence 连通性检测失败（HTTP 403）。', 'The Confluence connectivity check failed (HTTP 403).'],
      [
        '同步转化单次最多 500 行；行数更多时请用异步接口 POST /api/v1/integrations/odoo/convert-bom/async。',
        'Synchronous conversion takes at most 500 rows per call. For more rows use the asynchronous API POST /api/v1/integrations/odoo/convert-bom/async.',
      ],
      ['Jira 更新工单失败（HTTP 400）：Bad Request', 'Updating the Jira issue failed (HTTP 400): Bad Request'],
      ['Jira 建单失败（HTTP 400）：Bad Request', 'Creating the Jira issue failed (HTTP 400): Bad Request'],
      ['Confluence 更新页面失败（HTTP 500）。', 'Updating the Confluence page failed (HTTP 500).'],
      ['Confluence 创建页面失败（HTTP 500）。', 'Creating the Confluence page failed (HTTP 500).'],
      ['即时通讯 Webhook 没有应答（fetch failed）', 'The instant-message webhook did not respond (fetch failed).'],
      ['即时通讯 Webhook 返回 HTTP 500', 'The instant-message webhook returned HTTP 500.'],
      ['即时通讯 Webhook 拒绝（errcode=93000：invalid webhook url）', 'The instant-message webhook rejected the message (errcode=93000: invalid webhook url).'],
      ['飞书 Webhook 拒绝（code=19001：param invalid）', 'The Feishu webhook rejected the message (code=19001: param invalid).'],
      // 后台表单的五句校验（钩子按后台语言取词；经应用自己的路由时钩子拿到的是中文，在这里再换一次）
      ['首选导出模板不存在。', 'Preferred export template does not exist.'],
      ['首选匹配方案已归档，不能设为客户偏好。', 'Preferred matching profile is archived and cannot be set as a customer preference.'],
      ['首选导出模板属于其他客户，不能设为当前客户偏好。', 'Preferred export template belongs to another customer and cannot be set as a preference of this customer.'],
      ['上级类目不能指向自身或下级类目（会形成循环）。', 'The parent category cannot point to itself or to one of its descendants (that would form a cycle).'],
    ]
    const problems: string[] = []
    for (const [message, english, carriesData] of cases) {
      const en = localizeApiMessage(message, 'en')
      if (en.text !== english || !en.localized) problems.push(`en  ${message}\n      得到 ${en.text}`)
      for (const locale of ['ja', 'fr', 'de', 'ko'] as const) {
        const result = localizeApiMessage(message, locale)
        if (!result.localized || result.text === message) problems.push(`${locale} 没有取到  ${message}`)
        if (/\{\d+\}/.test(result.text)) problems.push(`${locale} 残留占位  ${message}`)
        // 带中文数据的几条，汉字来自数据（连接名、工作表名）；其余的法、德、韩译文里不应有汉字
        if (!carriesData && locale !== 'ja' && /[\u3400-\u9fff]/.test(result.text)) problems.push(`${locale} 译文里有汉字  ${message}\n      ${result.text}`)
      }
    }
    expect(problems, 'PARAMETERIZED_2026_12_11').toEqual([])
  })

  // 后台表单的五句校验原因：钩子按后台语言从词典取词（adm.customer.reason.preference*、adm.projects.reason.codeExists、
  // adm.materialCategories.reason.cycle）。这里核对词典里的五种译文与「按中文原文再换一次」的那条路给出的是同一句——两条路走的是同一份译文
  it('后台表单的五句校验原因：按中文原文查表得到的与词典里的是同一句', () => {
    // 与 modules/customers/collections/Customers.ts 的 checks、apiMessages.ts 的 PREFERENCE_FIELDS 是同样的两项
    const PREFERENCE_FIELDS = [L('首选导出模板', 'Preferred export template'), L('首选匹配方案', 'Preferred matching profile')]
    const keys = [
      ['adm.customer.reason.preferenceMissing', '不存在。'],
      ['adm.customer.reason.preferenceArchived', '已归档，不能设为客户偏好。'],
      ['adm.customer.reason.preferenceOtherCustomer', '属于其他客户，不能设为当前客户偏好。'],
    ] as const
    const problems: string[] = []
    for (const locale of ['en', 'ja', 'fr', 'de', 'ko'] as const) {
      for (const [key, suffix] of keys) {
        for (const field of PREFERENCE_FIELDS) {
          const message = `${field.zh}${suffix}`
          const expected = translate(locale, key).replace('{name}', labelText(field, locale))
          const result = localizeApiMessage(message, locale)
          if (result.text !== expected || !result.localized) problems.push(`${locale} ${message}\n      得到 ${result.text}\n      应为 ${expected}`)
        }
      }
      const code = translate(locale, 'adm.projects.reason.codeExists').replace('{code}', 'ABC-1')
      if (localizeApiMessage('该客户下已存在编码为「ABC-1」的项目。', locale).text !== code) problems.push(`${locale} 项目编码重复`)
      const cycle = localizeApiMessage(translate('zh', 'adm.materialCategories.reason.cycle'), locale)
      if (cycle.text !== translate(locale, 'adm.materialCategories.reason.cycle') || !cycle.localized) problems.push(`${locale} 类目循环`)
      // 词典里的占位在每种语言里都在
      for (const key of ['adm.customer.reason.preferenceMissing', 'adm.customer.reason.preferenceArchived', 'adm.customer.reason.preferenceOtherCustomer', 'adm.projects.reason.codeExists']) {
        if (!/\{(?:name|code)\}/.test(translate(locale, key))) problems.push(`${locale} ${key} 缺占位`)
      }
    }
    expect(problems, 'HOOK_REASONS_2026_12_11').toEqual([])
  })

  // 通知渠道的缺项说明（GET /api/notifications/channels 的 missing）与测试消息没发出去的那一句（POST /api/notifications/test-im）：
  // lib/messaging 里是中文原文，两个接口按请求的语言取词。这里核对每一条按真实写法都取得到、缺的几项逐项取词后按语言重新连接，
  // 并核对写法没变——lib/messaging 改了措辞而没跟着改正则时这里会报出来
  it('通知渠道的缺项说明与没配齐的那一句：五种语言各一句真实写法，写法与 lib/messaging 里的一致', () => {
    const wecom = '环境变量 IM_WECOM_WEBHOOK_URL（需为 https:// 开头的企业微信 Webhook 地址）'
    const wecomEnglish = 'Environment variable IM_WECOM_WEBHOOK_URL (it must be a WeCom webhook URL starting with https://)'
    const problems: string[] = []
    for (const [message, english] of [
      [wecom, wecomEnglish],
      ['环境变量 IM_DINGTALK_WEBHOOK_URL（需为 https:// 开头的钉钉 Webhook 地址）', 'Environment variable IM_DINGTALK_WEBHOOK_URL (it must be a DingTalk webhook URL starting with https://)'],
      ['环境变量 IM_FEISHU_WEBHOOK_URL（需为 https:// 开头的飞书 Webhook 地址）', 'Environment variable IM_FEISHU_WEBHOOK_URL (it must be a Feishu webhook URL starting with https://)'],
      ['环境变量 SMTP_PASSWORD', 'Environment variable SMTP_PASSWORD'],
      ['即时通讯提供方为 slack', 'The instant-messaging provider is slack'],
      [`即时通讯未配置完整：缺 ${wecom}`, `Instant messaging is not fully configured. Missing: ${wecomEnglish}`],
    ] as const) {
      const en = localizeApiMessage(message, 'en')
      if (en.text !== english || !en.localized) problems.push(`en  ${message}\n      得到 ${en.text}`)
      for (const locale of ['ja', 'fr', 'de', 'ko'] as const) {
        const result = localizeApiMessage(message, locale)
        if (!result.localized || result.text === message) problems.push(`${locale} 没有取到  ${message}`)
        if (/\{\d+\}/.test(result.text)) problems.push(`${locale} 残留占位  ${message}`)
        if (locale !== 'ja' && /[\u3400-\u9fff]/.test(result.text)) problems.push(`${locale} 译文里有汉字  ${message}\n      ${result.text}`)
      }
    }
    // 配置文件里的键名没有中文，原样返回
    expect(localizeApiMessage('sms.aliyun.signName', 'en')).toEqual({ localized: false, text: 'sms.aliyun.signName' })
    // 缺多项时逐项取词，再按语言重新连接（日语仍用「、」）
    const twoItems = '即时通讯未配置完整：缺 即时通讯提供方为 slack、sms.aliyun.signName'
    expect(localizeApiMessage(twoItems, 'ja').text).toBe('インスタントメッセージが完全に設定されていません。不足している項目：インスタントメッセージのプロバイダーは slack です、sms.aliyun.signName')
    expect(localizeApiMessage(twoItems, 'de').text).toBe('Instant Messaging ist nicht vollständig konfiguriert. Es fehlt: Der Instant-Messaging-Anbieter ist slack, sms.aliyun.signName')
    // 词典里的占位在每种语言里都在
    for (const locale of ['zh', 'en', 'ja', 'fr', 'de', 'ko'] as const) {
      if (!translate(locale, 'api.im.notConfigured').includes('{items}')) problems.push(`${locale} api.im.notConfigured 缺占位`)
    }
    // 写法与 lib/messaging 里的一致
    const read = (file: string) => readFileSync(path.join(process.cwd(), 'src/lib/messaging', file), 'utf8')
    const imWebhook = read('imWebhook.ts')
    const index = read('index.ts')
    for (const fragment of ['（需为 https:// 开头的企业微信 Webhook 地址）', '（需为 https:// 开头的钉钉 Webhook 地址）', '（需为 https:// 开头的飞书 Webhook 地址）', '即时通讯提供方为 ']) {
      if (!imWebhook.includes(fragment)) problems.push(`imWebhook.ts 里找不到  ${fragment}`)
    }
    if (!read('smtp.ts').includes('环境变量 ') || !read('aliyunSms.ts').includes('环境变量 ')) problems.push('smtp.ts 或 aliyunSms.ts 里找不到「环境变量 」')
    // 缺的几项在中文原文里用「、」连着，取词时按「、」拆开（看的是那一句所在的行）
    const sentence = index.split('\n').find((line) => line.includes('即时通讯未配置完整：缺 '))
    if (!sentence || !sentence.includes("join('、')")) problems.push('index.ts 里「即时通讯未配置完整：缺 …」的写法变了，或缺项不再用「、」连接')
    expect(problems, 'CHANNEL_MISSING_2026_12_11').toEqual([])
  })

  // 带参数的条目里「数量 + 复数」的句子：英文、法文、德文的译文里用单复数标记（second{+s}、{have|has}），
  // 数量是 1 时取单数（localizeApiMessage）。写死的上限（字数、每批的行数这些不少于两位数的常量）不随数量变，不要求标记。
  // 新写一条带数量的条目时，把决定单复数的数量放在第一个捕获组，并给三种语言的译文加上标记。
  // 正则碰巧撞上的（占位后面是 is 这类动词）按正则的 source 登记在下面，各写明理由；那条正则没了或写法变了这里会报出来
  const API_PLURAL_EXEMPT: Record<string, string> = {
    '^物料编码已经被占用：(.+)，这条申请无法通过；请驳回它。$': 'is 是动词',
    '^连接类型不匹配：需要 (\\S+)，实际为 (\\S+)。$': 'is 是动词',
    '^环境变量 (\\S+) 未设置，无法连接「(.+)」。$': 'is 是动词',
  }
  const API_PLURAL_MARKER = /\{\+[a-zA-Z]+\}|\{[^{}|+]+\|[^{}|+]+\}/
  // 带了标记的译文按复数那一半还原之后再找「数量 + 复数名词」
  const pluralForm = (text: string) => text.replace(/\{([^{}|+]+)\|([^{}|+]+)\}/g, '$1').replace(/\{\+([a-zA-Z]+)\}/g, '$1')
  it('带参数的条目里「数量 + 复数」的句子用了单复数标记，或者是写死的上限', () => {
    const countNoun = /\{\d+\} (?:[a-z]+ )?[a-z]+s\b/
    const fixedCap = (text: string) =>
      /(?:at most|must not exceed|cannot exceed) \{\d+\} (?:characters|rules|rows|BOMs)\b/i.test(text) || /^Only \{\d+\} files are supported\.$/.test(text)
    const problems: string[] = []
    let marked = 0
    let caps = 0
    const matched = new Set<string>()
    for (const [source, text] of englishTables().patternEnglish) {
      if (!countNoun.test(pluralForm(text))) continue
      matched.add(source)
      if (fixedCap(text)) caps += 1
      else if (API_PLURAL_MARKER.test(text)) marked += 1
      else if (!(source in API_PLURAL_EXEMPT)) problems.push(`没有单复数标记，也不是写死的上限  ${source}\n      ${text}`)
    }
    for (const source of Object.keys(API_PLURAL_EXEMPT)) {
      if (!matched.has(source)) problems.push(`登记的理由用不上了（正则没了、写法变了或者已经有了标记），从清单里删掉  ${source}`)
    }
    expect(problems, 'API_PLURAL_MARKERS').toEqual([])
    // 守护自己不空转：带标记的与写死上限的都还有一批
    expect(marked).toBeGreaterThan(10)
    expect(caps).toBeGreaterThan(8)
  })

  // 每条一句真实写法：数量是 1 与不是 1 时各取一遍，译文不残留标记
  it('带数量的原因：数量是 1 时英文、法文、德文用单数', () => {
    const cases: Array<[string, Record<'en' | 'fr' | 'de', string>]> = [
      [
        '登录尝试过于频繁，请在 1 秒后重试。',
        {
          en: 'Too many sign-in attempts. Try again in 1 second.',
          fr: 'Trop de tentatives de connexion. Réessayez dans 1 seconde.',
          de: 'Zu viele Anmeldeversuche. Versuchen Sie es in 1 Sekunde erneut.',
        },
      ],
      [
        '登录失败次数过多，账号已临时锁定，请在 30 秒后重试。',
        {
          en: 'Too many failed sign-in attempts. The account is temporarily locked. Try again in 30 seconds.',
          fr: "Trop d'échecs de connexion. Le compte est temporairement verrouillé. Réessayez dans 30 secondes.",
          de: 'Zu viele fehlgeschlagene Anmeldeversuche. Das Konto ist vorübergehend gesperrt. Versuchen Sie es in 30 Sekunden erneut.',
        },
      ],
      [
        '这份 BOM 还有 1 行没有匹配结果，完成复核并重新计价之后才能发布。',
        {
          en: '1 row of this BOM has no matched material yet. Finish the review and reprice before issuing.',
          fr: "1 ligne de ce BOM n'a pas encore de composant apparié. Terminez la revue et recalculez les prix avant d'émettre.",
          de: '1 Zeile dieser BOM hat noch kein zugeordnetes Material. Schließen Sie vor dem Ausstellen die Prüfung ab und kalkulieren Sie neu.',
        },
      ],
      [
        '这份 BOM 还有 2 行没有匹配结果，完成复核并重新计价之后才能发布。',
        {
          en: '2 rows of this BOM have no matched material yet. Finish the review and reprice before issuing.',
          fr: "2 lignes de ce BOM n'ont pas encore de composant apparié. Terminez la revue et recalculez les prix avant d'émettre.",
          de: '2 Zeilen dieser BOM haben noch kein zugeordnetes Material. Schließen Sie vor dem Ausstellen die Prüfung ab und kalkulieren Sie neu.',
        },
      ],
      [
        '有 1 行没有价格。补上价格后重新计价，或确认带着缺价发布。',
        {
          en: '1 row has no price. Add prices and reprice, or confirm issuing with unpriced rows.',
          fr: "1 ligne n'a pas de prix. Ajoutez les prix et recalculez, ou confirmez l'émission avec des lignes sans prix.",
          de: '1 Zeile hat keinen Preis. Ergänzen Sie Preise und kalkulieren Sie neu, oder bestätigen Sie das Ausstellen mit Positionen ohne Preis.',
        },
      ],
      [
        '有 3 行没有价格。补上价格后重新计价，或确认带着缺价发布。',
        {
          en: '3 rows have no price. Add prices and reprice, or confirm issuing with unpriced rows.',
          fr: "3 lignes n'ont pas de prix. Ajoutez les prix et recalculez, ou confirmez l'émission avec des lignes sans prix.",
          de: '3 Zeilen haben keinen Preis. Ergänzen Sie Preise und kalkulieren Sie neu, oder bestätigen Sie das Ausstellen mit Positionen ohne Preis.',
        },
      ],
      [
        '这次导入生成的 BOM 的行下已有 1 条评论，不能回滚：回滚会把这份 BOM 连同行一起删掉。',
        {
          en: 'The rows of the BOM created by this import already have 1 comment and cannot be rolled back: a rollback deletes this BOM together with its rows.',
          fr: "Le BOM créé par cet import a des lignes comportant déjà 1 commentaire et ne peut pas faire l'objet d'un retour arrière : le retour arrière supprime ce BOM avec ses lignes.",
          de: 'Die Zeilen der durch diesen Import erstellten BOM haben bereits 1 Kommentar und können nicht zurückgerollt werden: Ein Rollback löscht diese BOM zusammen mit ihren Zeilen.',
        },
      ],
      [
        '这次导入生成的 BOM 已经有 1 份报价单，不能回滚：报价单是发给客户的依据。',
        {
          en: 'The BOM created by this import already has 1 quotation and cannot be rolled back: quotations are sent to customers.',
          fr: "Le BOM créé par cet import comporte déjà 1 devis et ne peut pas faire l'objet d'un retour arrière : les devis sont envoyés aux clients.",
          de: 'Die durch diesen Import erstellte BOM hat bereits 1 Angebot und kann nicht zurückgerollt werden: Angebote werden an Kunden gesendet.',
        },
      ],
      [
        '这次导入生成的 BOM 已经有 2 份报价单，不能回滚：报价单是发给客户的依据。',
        {
          en: 'The BOM created by this import already has 2 quotations and cannot be rolled back: quotations are sent to customers.',
          fr: "Le BOM créé par cet import comporte déjà 2 devis et ne peut pas faire l'objet d'un retour arrière : les devis sont envoyés aux clients.",
          de: 'Die durch diesen Import erstellte BOM hat bereits 2 Angebote und kann nicht zurückgerollt werden: Angebote werden an Kunden gesendet.',
        },
      ],
      [
        '这次导入生成的 BOM 已经被 1 行引用作子 BOM，不能回滚：回滚会把这些行上的引用一并清掉。',
        {
          en: 'The BOM created by this import is already referenced as a sub-BOM by 1 row and cannot be rolled back: a rollback would clear that reference.',
          fr: "Le BOM créé par cet import est déjà référencé comme sous-BOM par 1 ligne et ne peut pas faire l'objet d'un retour arrière : le retour arrière effacerait cette référence.",
          de: 'Die durch diesen Import erstellte BOM wird bereits von 1 Zeile als Unter-BOM referenziert und kann nicht zurückgerollt werden: Ein Rollback würde diesen Verweis löschen.',
        },
      ],
      [
        '这次导入生成的 BOM 已经被 2 行引用作子 BOM，不能回滚：回滚会把这些行上的引用一并清掉。',
        {
          en: 'The BOM created by this import is already referenced as a sub-BOM by 2 rows and cannot be rolled back: a rollback would clear those references.',
          fr: "Le BOM créé par cet import est déjà référencé comme sous-BOM par 2 lignes et ne peut pas faire l'objet d'un retour arrière : le retour arrière effacerait ces références.",
          de: 'Die durch diesen Import erstellte BOM wird bereits von 2 Zeilen als Unter-BOM referenziert und kann nicht zurückgerollt werden: Ein Rollback würde diese Verweise löschen.',
        },
      ],
      [
        '子 BOM 的层级超过 1 层，不能报价。',
        {
          en: 'Sub-BOMs are nested more than 1 level deep, so the quotation cannot be built.',
          fr: "Les sous-BOM sont imbriquées sur plus de 1 niveau ; le devis ne peut pas être créé.",
          de: 'Die Unter-BOMs sind mehr als 1 Ebene tief verschachtelt ; das Angebot kann nicht erstellt werden.',
        },
      ],
      [
        '子 BOM 的层级超过 10 层，不能报价。',
        {
          en: 'Sub-BOMs are nested more than 10 levels deep, so the quotation cannot be built.',
          fr: "Les sous-BOM sont imbriquées sur plus de 10 niveaux ; le devis ne peut pas être créé.",
          de: 'Die Unter-BOMs sind mehr als 10 Ebenen tief verschachtelt ; das Angebot kann nicht erstellt werden.',
        },
      ],
    ]
    const problems: string[] = []
    for (const [message, expected] of cases) {
      for (const locale of ['en', 'fr', 'de'] as const) {
        const result = localizeApiMessage(message, locale)
        if (!result.localized || result.text !== expected[locale]) problems.push(`${locale}  ${message}\n      得到 ${result.text}\n      应为 ${expected[locale]}`)
        if (API_PLURAL_MARKER.test(result.text)) problems.push(`${locale} 残留标记  ${message}\n      ${result.text}`)
      }
      // 中文、日文、韩文的名词不随数量变：照原词条取，译文里没有标记
      for (const locale of ['ja', 'ko'] as const) {
        const result = localizeApiMessage(message, locale)
        if (!result.localized || /\{[^{}]*\}/.test(result.text)) problems.push(`${locale}  ${message}\n      ${result.text}`)
      }
    }
    expect(problems, 'API_PLURAL_SAMPLES').toEqual([])
  })

  // 按源码逐条核对：物料域的服务与接口里写死（不带参数）的拒绝原因，每一句都要有英文。
  // 新写一句 APIError('…') / jsonError('…') 而忘了在 apiMessages 里收录时，这里会报出那一句
  it('物料域的服务与接口里写死的拒绝原因都有英文', async () => {
    const { readdirSync, readFileSync } = await import('node:fs')
    const path = await import('node:path')

    const routeFiles = (directory: string): string[] =>
      readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
        const full = path.join(directory, entry.name)
        return entry.isDirectory() ? routeFiles(full) : entry.name === 'route.ts' ? [full] : []
      })
    const files = [
      'src/modules/materials/services/changeRequests.ts',
      'src/modules/materials/services/governance.ts',
      ...routeFiles('src/app/api/materials'),
    ]

    const literals = new Set<string>()
    for (const file of files) {
      const source = readFileSync(path.join(process.cwd(), file), 'utf8')
      // 只取用单引号写死的整句；模板字符串里带参数的另行按原句核对（见上一条用例）
      for (const match of source.matchAll(/(?:APIError|jsonError)\('([^'\n]+)'/g)) {
        if (/[\u3400-\u9fff]/.test(match[1])) literals.add(match[1])
      }
    }
    expect(literals.size, 'MATERIAL_MESSAGES_FOUND').toBeGreaterThan(20)
    const missing = [...literals].filter((text) => !localizeApiMessage(text, 'en').localized)
    expect(missing, 'MATERIAL_MESSAGES_EN').toEqual([])
  })

  // 同样的核对推到全部路由与服务，并且按「会不会回给调用方」来认（与 handleRouteError 的三类一致，见 lib/utils/http.ts）：
  //   jsonError 的每一次调用；APIError / PublicError 带了 4xx 状态码（写死的数字，或是变量——认不出时按会回给调用方算）；
  //   PublicError 的 5xx 带了 code（上游系统不可用这类，文案要回给管理员看）；自己拼的失败响应
  //   （Response.json({ success: false, message: '…' }, { status: 4xx })）；自己包的小函数把第一个参数原样交给
  //   APIError / PublicError 抛出去的，按它算（连接器的 upstreamError）；lib/messaging/imWebhook.ts 的 fail 抛的
  //   ProviderDeliveryError 经「测试推送」接口回给管理员，按文件点名
  // 没有状态码的 new Error('…')、new APIError('…') 在路由里按意外错误处理、不回原文，不在核对之列。
  // call 与 new 都认，字面量与模板字符串都认（带参数的把每个占位换成数字样例之后查词典）。
  // 2026-12-11 之前只认 jsonError('…') 这一种调用形式、只查字面量：new APIError('…', 422) 的一百多处原因从没被查过，
  // API 密钥、Webhook、开放接口的转化、项目、双因素认证、企业单点登录、自动联动在英文（以及日、法、德、韩）下报错时露出的都是中文。
  // 新写一句而忘了在 apiMessages 里收录时，这里会报出那一句
  describe('回给调用方的原因', () => {
    // 不按数字样例查的模板，原因写在后面；那一处不在了的时候用例会报出来，免得留下过期的豁免
    const EXEMPT_TEMPLATES: Record<string, string> = {
      "`只能分派给有「${permissionCatalog['bom.review'].label.zh}」权限的账号。`":
        '点名权限点的那一句按真实的权限点叫法登记（apiMessages.ts 里 register 的那一条），数字样例对不上；按原句核对的用例在下面「豁免的那两处按真实写法核对」里',
      '`${label}不存在（${id}）。`':
        '异步转化受理时点名的文档只有转化方案、匹配方案、导出模板三种，各有一条按名称写死的条目；数字样例对不上，按三种真实写法核对的用例在下面「豁免的那两处按真实写法核对」里',
    }

    it('豁免的那两处按真实写法核对', () => {
      const en: Record<string, string> = {
        转化方案: 'The conversion profile does not exist',
        匹配方案: 'The matching profile does not exist',
        导出模板: 'The export template does not exist',
      }
      for (const [name, text] of Object.entries(en)) {
        expect(localizeApiMessage(`${name}不存在（abc123）。`, 'en'), name).toEqual({ text: `${text} (abc123).`, localized: true })
        for (const locale of ['ja', 'fr', 'de', 'ko'] as const) expect(localizeApiMessage(`${name}不存在（abc123）。`, locale), `${name} ${locale}`).toMatchObject({ localized: true })
      }
      const message = `只能分派给有「${permissionCatalog['bom.review'].label.zh}」权限的账号。`
      for (const locale of ['en', 'ja', 'fr', 'de', 'ko'] as const) {
        const result = localizeApiMessage(message, locale)
        expect(result.localized, locale).toBe(true)
        expect(result.text, locale).toContain(labelText(permissionCatalog['bom.review'].label, locale))
      }
    })

    const passthroughThrowers = (sf: ts.SourceFile): Map<string, boolean> => {
      const found = new Map<string, boolean>()
      const visit = (node: ts.Node): void => {
        if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && ts.isArrowFunction(node.initializer)) {
          const { body, parameters } = node.initializer
          const first = parameters[0]
          if (first && ts.isIdentifier(first.name) && ts.isNewExpression(body) && ts.isIdentifier(body.expression) && THROWERS.has(body.expression.text)) {
            const arg = body.arguments?.[0]
            if (arg && ts.isIdentifier(arg) && arg.text === first.name.text) found.set(node.name.text, reachesCaller(body.arguments ?? [], body.expression.text))
          }
        }
        ts.forEachChild(node, visit)
      }
      visit(sf)
      return found
    }
    const sampleOf = (template: ts.TemplateExpression): string => template.templateSpans.reduce((text, span) => `${text}123${span.literal.text}`, template.head.text)
    // 自己拼的失败响应：Response.json({ success: false, … }, { status }) 里状态码是写死的失败码，或是变量 / 简写（认不出时按失败算）。
    // 文案取自哪里都算——取自常量的那几处（认证限流、两步验证）此前就是因为这样写，词典里的译文运行时取不到
    const isHandBuiltFailure = (node: ts.Node, sf: ts.SourceFile): node is ts.CallExpression => {
      if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression) || node.expression.name.text !== 'json' || !/^(Next)?Response$/.test(node.expression.expression.getText(sf))) return false
      const [body, init] = node.arguments
      if (!body || !ts.isObjectLiteralExpression(body) || !init) return false
      const success = body.properties.find((property) => ts.isPropertyAssignment(property) && property.name?.getText(sf) === 'success')
      if (!success || !ts.isPropertyAssignment(success) || success.initializer.kind !== ts.SyntaxKind.FalseKeyword) return false
      if (!ts.isObjectLiteralExpression(init)) return true
      const status = init.properties.find((property) => property.name?.getText(sf) === 'status')
      if (!status) return false
      if (!ts.isPropertyAssignment(status) || !ts.isNumericLiteral(status.initializer)) return true
      return Number(status.initializer.text) >= 400
    }

    // direct：自己拼的失败响应（Response.json({ success: false, … }, { status: 4xx })）。词典里有没有这一句都没用——
    // 运行时取词的只有 jsonError，所以除了统一出口（lib/utils/http.ts）一律报出来
    type ReasonSite = { text: string; template: string; where: string; direct?: true }
    // 一个源文件里会回给调用方的中文原因：字面量记原句；模板字符串记「每个占位换成数字样例」之后的那一句，另记模板原文。
    // 扫描与下面「认法」的用例走的是同一段代码
    const collect = (sf: ts.SourceFile, rel: string): ReasonSite[] => {
      const sites: ReasonSite[] = []
      const aliases = passthroughThrowers(sf)
      const named = NAMED_THROWERS[rel] ?? []
      const where = (node: ts.Node) => `${rel}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1}`
      const record = (node: ts.Node, first: ts.Expression): void => {
        let text = ''
        let template = ''
        if (ts.isStringLiteralLike(first)) text = first.text
        else if (ts.isTemplateExpression(first)) {
          text = sampleOf(first)
          template = first.getText(sf)
        }
        if (text && /[\u3400-\u9fff]/.test(text)) sites.push({ text, template, where: where(node) })
      }
      const visit = (node: ts.Node): void => {
        if (rel !== UNIFIED_EXIT && isHandBuiltFailure(node, sf)) {
          // 自己拼的失败响应：文案是字面量或模板时记文字，取自常量或变量时记表达式（只是为了报出来是哪一处）
          const [body] = node.arguments
          const message = (body as ts.ObjectLiteralExpression).properties.find((property) => ts.isPropertyAssignment(property) && property.name.getText(sf) === 'message')
          const value = message && ts.isPropertyAssignment(message) ? message.initializer : undefined
          const literal = value && (ts.isStringLiteralLike(value) || ts.isTemplateExpression(value)) ? value : undefined
          sites.push({
            text: literal ? (ts.isStringLiteralLike(literal) ? literal.text : sampleOf(literal)) : `<${value ? value.getText(sf) : '没有 message'}>`,
            template: literal && ts.isTemplateExpression(literal) ? literal.getText(sf) : '',
            where: where(node),
            direct: true,
          })
        }
        if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
          const args = node.arguments ?? []
          const first = args[0]
          if (node.expression && ts.isIdentifier(node.expression) && first) {
            const name = node.expression.text
            if (THROWERS.has(name)) {
              if (reachesCaller(args, name)) record(node, first)
            } else if (named.includes(name) || aliases.get(name) === true) record(node, first)
          }
        }
        ts.forEachChild(node, visit)
      }
      visit(sf)
      return sites
    }
    const scan = (): ReasonSite[] => {
      const sites: ReasonSite[] = []
      const walk = (directory: string): void => {
        for (const entry of readdirSync(directory, { withFileTypes: true })) {
          const full = path.join(directory, entry.name)
          if (entry.isDirectory()) {
            walk(full)
            continue
          }
          if (!/\.(ts|tsx)$/.test(entry.name) || SKIPPED_SOURCES.test(entry.name)) continue
          const source = readFileSync(full, 'utf8')
          // 没有这几个名字就不进 TypeScript 语法树解析，避免在覆盖率插桩 + 并行负载下超过默认超时
          if (!/\b(?:jsonError|APIError|PublicError)\s*\(|\b(?:Next)?Response\.json\s*\(|\bfail\s*\(|\bProcessingFeeError\s*\(/.test(source)) continue
          const rel = path.relative(process.cwd(), full).split(path.sep).join('/')
          sites.push(...collect(ts.createSourceFile(full, source, ts.ScriptTarget.Latest, true), rel))
        }
      }
      walk(path.join(process.cwd(), 'src'))
      return sites
    }
    let cached: ReasonSite[] | undefined
    const reasons = (): ReasonSite[] => (cached ??= scan())

    it('写死的整句都有英文', () => {
      const literals = new Map<string, string>()
      for (const site of reasons()) if (!site.template && !site.direct && !literals.has(site.text)) literals.set(site.text, site.where)
      expect(literals.size, 'CHINESE_REASONS_FOUND').toBeGreaterThan(250)
      const missing = [...literals].filter(([text]) => !localizeApiMessage(text, 'en').localized).map(([text, where]) => `${where}  ${text}`)
      expect(missing, 'CHINESE_REASONS_EN').toEqual([])
    }, 30_000)

    it('带参数的也都有英文（每个占位换成数字样例之后查）', () => {
      const templates = new Map<string, ReasonSite>()
      for (const site of reasons()) if (site.template && !site.direct && !templates.has(site.template)) templates.set(site.template, site)
      for (const [template, reason] of Object.entries(EXEMPT_TEMPLATES)) {
        expect(templates.has(template), `豁免的那一处已经不在了：${template}（${reason}）`).toBe(true)
        templates.delete(template)
      }
      expect(templates.size, 'CHINESE_TEMPLATES_FOUND').toBeGreaterThan(40)
      const missing = [...templates].filter(([, site]) => !localizeApiMessage(site.text, 'en').localized).map(([, site]) => `${site.where}  ${site.template}`)
      expect(missing, 'CHINESE_TEMPLATES_EN').toEqual([])
    }, 30_000)

    // 自己拼的失败响应在运行时不会取词（取词的只有 jsonError），词典里收不收录都没用，所以除了统一出口一律不许有。
    // 2026-12-11 之前是这样写的：登录接口 4 处（尝试过于频繁、公开的默认口令、账号临时锁定、要动态码）与验证码登录 1 处（要动态码时带凭据）、
    // 认证限流与两步验证两个共用的小函数（6 个认证接口与两条登录路径在用）、发码与找回密码各自的验证码限流、
    // 两个异步入口读请求体的两句话、开放接口的大文件导入 8 句、自动联动重试 1 句、BOM 与任务查询各 1 句——
    // 词典里早收了其中十来句的译文，运行时取不到
    it('没有自己拼的失败响应：回给调用方的原因都从 jsonError 出去', () => {
      const direct = reasons().filter((site) => site.direct).map((site) => `${site.where}  ${site.template || site.text}`)
      expect(direct, 'HAND_BUILT_FAILURE_RESPONSES').toEqual([])
    }, 30_000)

    // 认法本身也要有人守：下面几条对着临时的源码跑扫描用的同一段代码，确认该查的查了、不该查的没查
    it('认法：4xx 与给了 code 的 5xx 才算回给调用方，call 与 new、字面量与模板、自己拼的响应都认', () => {
      const probe = (source: string, rel = 'probe.ts'): string[] =>
        collect(ts.createSourceFile(rel, source, ts.ScriptTarget.Latest, true), rel).map((site) => site.text)
      expect(probe("a('中文一', 422)"), '不在名单里的函数名不查').toEqual([])
      expect(probe("new APIError('中文二', 422)"), 'new 也认').toEqual(['中文二'])
      expect(probe("new APIError('中文三', 500)"), '没给 code 的 5xx 不回原文').toEqual([])
      expect(probe("new APIError('中文四')"), '不给状态码的 APIError 是 500').toEqual([])
      expect(probe("new PublicError('中文五')"), '不给状态码的 PublicError 是 400').toEqual(['中文五'])
      expect(probe("new PublicError('中文六', 502, { code: 'upstream_error' })"), '给了 code 的 5xx 回文案').toEqual(['中文六'])
      expect(probe("new PublicError('中文七', 502)"), '没给 code 的 5xx 不回文案').toEqual([])
      expect(probe("new APIError('中文八', status)"), '状态码是变量时按会回给调用方算').toEqual(['中文八'])
      expect(probe("jsonError(`带参数的${code}原因`, 422)"), '模板字符串：占位换成数字样例').toEqual(['带参数的123原因'])
      expect(probe("const upstreamError = (message: string) => new PublicError(message, 502, { code: 'upstream_error' })\nupstreamError('中文九')"), '自己包的小函数按它抛出去的那种算').toEqual(['中文九'])
      expect(probe("const logOnly = (message: string) => new Error(message)\nlogOnly('中文十')"), '包的是普通 Error 的小函数不查').toEqual([])
      expect(probe("throw new Error('中文十一')"), '没有状态码的普通 Error 不回原文').toEqual([])
      expect(probe("NextResponse.json({ success: false, message: '中文十二' }, { status: 422, headers })"), '自己拼的失败响应认').toEqual(['中文十二'])
      expect(probe("return Response.json({ success: false, message: `带参数的${code}原因` }, { status: 413 })"), '自己拼的失败响应：模板字符串也认').toEqual(['带参数的123原因'])
      expect(probe("return Response.json({ success: false, requires2FA: true, message: SECOND_FACTOR_MESSAGES.required }, { status: 401, headers })"), '自己拼的失败响应：文案取自常量也认').toEqual(['<SECOND_FACTOR_MESSAGES.required>'])
      expect(probe("Response.json({ success: true, data: [] }, { status: 200 })"), '成功响应不查').toEqual([])
      expect(probe("Response.json({ success: false, message: '中文十三' }, { status: 200 })"), '状态码不是失败的不查').toEqual([])
      expect(probe("Response.json({ success: false, message: '中文十三' })"), '不带状态码的是 200，不查').toEqual([])
      expect(probe("Response.json({ success: false, message: '中文十四' }, { status })"), '自己拼的失败响应：状态码是变量时按失败算').toEqual(['中文十四'])
      expect(probe("Response.json({ success: false, code: 'x' }, { status: err.status })"), '自己拼的失败响应：没有 message、状态码取自变量也认').toEqual(['<没有 message>'])
      expect(probe("Response.json({ ...body, code: 'x' }, { status, headers })"), '展开出来的正文不查（统一出口合并 code 的写法）').toEqual([])
      expect(probe("return Response.json({ success: false, message }, { status: 500, headers })", UNIFIED_EXIT), '统一出口自己拼响应是应当的').toEqual([])
      expect(probe("fail('中文十五')", 'src/lib/messaging/imWebhook.ts'), '按文件点名的小函数认').toEqual(['中文十五'])
      expect(probe("fail('中文十六')", 'src/lib/samples/samplePack/selfCheck.ts'), '别的文件里同名的小函数不查').toEqual([])
    })
  })

  // 取自常量的认证文案（守护按字面量与模板扫源码，这几句看不到，所以在这里逐句核对）：
  // 认证限流的七句（lib/security/rateLimit.ts 的 AUTH_LIMIT_MESSAGES）、两步验证的三句（lib/auth/secondFactor.ts）、
  // 登录接口的账号临时锁定与公开的默认口令（app/api/auth/login/route.ts）。
  // 2026-12-11 之前这些地方自己拼响应，词典里收了译文、运行时取不到；现在都从 jsonError 出去
  it('认证限流、两步验证与登录接口取自常量的那句：五种语言都取得到', () => {
    const seconds = (template: string) => template.replace('{sec}', '30')
    const cases: Array<[string, string]> = [
      // 与 AUTH_LIMIT_MESSAGES 的七条一一对应（顺序也一致）
      [seconds(AUTH_LIMIT_MESSAGES.login), 'Too many sign-in attempts. Try again in 30 seconds.'],
      [seconds(AUTH_LIMIT_MESSAGES['login-code']), 'Too many code sign-in attempts. Try again in 30 seconds.'],
      [seconds(AUTH_LIMIT_MESSAGES['send-code']), 'Codes are being sent too often. Try again in 30 seconds.'],
      [seconds(AUTH_LIMIT_MESSAGES.register), 'Too many registration attempts. Try again in 30 seconds.'],
      [seconds(AUTH_LIMIT_MESSAGES['forgot-password']), 'Too many password reset requests. Try again in 30 seconds.'],
      [seconds(AUTH_LIMIT_MESSAGES['reset-password']), 'Too many password reset attempts. Try again in 30 seconds.'],
      [seconds(AUTH_LIMIT_MESSAGES['verify-code']), 'Too many attempts. Try again in 30 seconds.'],
      [SECOND_FACTOR_MESSAGES.required, 'This account has two-factor authentication. Enter the 6-digit code or a backup code.'],
      [SECOND_FACTOR_MESSAGES.wrong, 'The two-factor code is invalid. Try again.'],
      [seconds(SECOND_FACTOR_MESSAGES.tooMany), 'Too many two-factor code attempts. Try again in 30 seconds.'],
      [
        '登录失败次数过多，账号已临时锁定，请在 30 秒后重试。',
        'Too many failed sign-in attempts. The account is temporarily locked. Try again in 30 seconds.',
      ],
      [
        '这个口令是文档里公开的默认口令，对外的部署不允许用它登录。管理员请用环境变量 AUTOBOM_ADMIN_PASSWORD 设置新的口令，再执行一次 pnpm seed:dev；其它账号请换一个口令。',
        'This is the default password published in the documentation, and it cannot be used to sign in to an outward-facing deployment. The administrator should set a new password with the AUTOBOM_ADMIN_PASSWORD environment variable and run pnpm seed:dev once more; other accounts should switch to a different password.',
      ],
    ]
    expect(cases.length).toBe(12)
    const problems: string[] = []
    for (const [message, english] of cases) {
      const en = localizeApiMessage(message, 'en')
      if (!en.localized || en.text !== english) problems.push(`en  ${message}\n      得到 ${en.text}`)
      for (const locale of ['ja', 'fr', 'de', 'ko'] as const) {
        const result = localizeApiMessage(message, locale)
        if (!result.localized || result.text === message) problems.push(`${locale} 没有取到  ${message}`)
        // 带秒数的那几句：译文里要把秒数换进去，不残留 {sec}
        if (message.includes('30 秒') && (!result.text.includes('30') || /\{sec\}/.test(result.text))) problems.push(`${locale} 秒数没有换进去  ${result.text}`)
        if (locale !== 'ja' && /[\u3400-\u9fff]/.test(result.text)) problems.push(`${locale} 译文里有汉字  ${message}\n      ${result.text}`)
      }
    }
    expect(problems, 'AUTH_MESSAGES_2026_12_11').toEqual([])
  })

  // 两个上传文件的对比（清单第 188 节）：modules/bom/services/fileCompare.ts 的 COMPARE_FILE_MESSAGES 经 api/bom/compare/files
  // 与它的导出回给调用方，另有登录、选文件与取舍不合法三句。守护按字面量扫源码时看不到常量里的句子
  it('两个上传文件对比的原因：五种语言都取得到', () => {
    const english: Record<keyof typeof COMPARE_FILE_MESSAGES, string> = {
      NOT_BOM: 'This file does not look like a BOM: no header row was found (it needs a refdes column plus a description or manufacturer part number column).',
      NO_ROWS: 'This file has no data rows to compare.',
      UNREADABLE: 'This file cannot be opened. Make sure it is a valid Excel file.',
      UNDECIDED:
        'Some differences are still undecided: choose "Keep left" or "Take right" for each one before exporting.',
    }
    // 常量里的每一种原因都在上面的表里（新增一种原因时这里先报出来）
    expect(Object.keys(COMPARE_FILE_MESSAGES).sort()).toEqual(Object.keys(english).sort())
    const cases: Array<[string, string]> = [
      ['请先登录后再对比 BOM 文件。', 'Please sign in before comparing BOM files.'],
      ['请选择左右两个 BOM 文件。', 'Please choose both the left and the right BOM file.'],
      ['取舍数据不合法，请刷新页面重新选择。', 'The choices are not valid. Please refresh the page and choose again.'],
      ...(Object.keys(english) as Array<keyof typeof english>).map((code): [string, string] => [COMPARE_FILE_MESSAGES[code], english[code]]),
    ]
    expect(cases.length).toBe(7)
    const problems: string[] = []
    for (const [message, expected] of cases) {
      if (localizeApiMessage(message, 'zh').text !== message) problems.push(`zh 原文变了  ${message}`)
      const en = localizeApiMessage(message, 'en')
      if (!en.localized || en.text !== expected) problems.push(`en  ${message}
      得到 ${en.text}`)
      for (const locale of ['ja', 'fr', 'de', 'ko'] as const) {
        const result = localizeApiMessage(message, locale)
        if (!result.localized || result.text === message) problems.push(`${locale} 没有取到  ${message}`)
        if (locale !== 'ja' && /[\u3400-\u9fff]/.test(result.text)) problems.push(`${locale} 译文里有汉字  ${message}
      ${result.text}`)
      }
    }
    expect(problems, 'COMPARE_FILE_MESSAGES').toEqual([])
  })

  // 对比记录与逐行的取舍（清单第 191 节）：modules/bom/services/compareSessions.ts 的 COMPARE_SESSION_MESSAGES 经
  // api/bom/compare/sessions 下的八个接口回给调用方。带数量的两句（还有几处没定、几行待定）按正则登记，数量是 1 时英、法、德取单数
  it('对比记录的原因：五种语言都取得到，带数量的两句在数量是 1 时取单数', () => {
    const english: Record<keyof typeof COMPARE_SESSION_MESSAGES, string> = {
      SIGN_IN_REQUIRED: 'Please sign in first.',
      READ_DENIED: 'This account does not hold the “BOM: view” permission.',
      NOT_FOUND: 'The compare record does not exist or cannot be accessed.',
      BAD_INPUT: 'The decision is not valid. Please refresh the page and try again.',
      FINALIZED: 'This compare record is finalized and can no longer be changed.',
      BOM_MISSING: 'The BOM this compare record refers to no longer exists; the record can only be viewed.',
      UNDECIDED_LEFT: '{n} difference{s} left to decide; the record cannot be finalized yet.',
      ROW_OPEN_LEFT: '{n} row{s} of this BOM still open; the record cannot be finalized yet.',
      ROW_NOT_DECIDABLE: 'This row needs no decision.',
      BASE_UNDECIDED: 'The old version has no decision on this row, so there is nothing to carry over.',
      CARRY_FAILED:
        'This row could not be carried over: the material confirmed in the old version has no match in the new version, or the new version already has a decision on this row; handle it on the review page.',
      TARGET_DECIDED: 'The new version already has a decision on this row; to follow the old version, reopen it on the review page first.',
      NO_CANDIDATE: 'The new version has no candidate on this row; bind a material by hand on the review page.',
      NO_CANDIDATE_CONVERSION:
        'This row has no candidate: keeping the original part can be decided here; to swap the part, bind a material by hand on the review page.',
      TIED: 'The top candidates of this row are tied; pick one on the review page first.',
      NOT_CURRENT: 'A newer decision has been made on this difference since; this one can no longer be undone.',
      NOT_FILES: 'Only a compare record of two uploaded files can export a merged result.',
      FILE_MISSING: 'The files this compare record refers to are no longer in the object storage; export is not possible.',
      // 开放接口的两个缺口（清单第 194 节）：按批撤销时一批里没有可撤销的取舍；转换对比的记录没有 Excel 导出
      NOTHING_TO_REVOKE: 'Nothing in this batch can be undone: the batch id does not exist, or the batch has already been undone.',
      CONVERSION_NOT_EXPORTABLE: 'A conversion-compare record has no Excel export.',
    }
    // 常量里的每一种原因都在上面的表里（新增一种原因时这里先报出来）
    expect(Object.keys(COMPARE_SESSION_MESSAGES).sort()).toEqual(Object.keys(english).sort())
    // 带数量的两句：数量是 1 与 3 时各语言的整句（法文、德文连动词或名词的词尾也跟着变）
    const counted: Partial<Record<keyof typeof COMPARE_SESSION_MESSAGES, Record<'ja' | 'en' | 'fr' | 'de' | 'ko', [string, string]>>> = {
      UNDECIDED_LEFT: {
        ja: ['未判断の差分が 1 件あるため、確定できません。', '未判断の差分が 3 件あるため、確定できません。'],
        en: ['1 difference left to decide; the record cannot be finalized yet.', '3 differences left to decide; the record cannot be finalized yet.'],
        fr: ["1 différence reste à décider ; l'enregistrement ne peut pas encore être finalisé.", "3 différences restent à décider ; l'enregistrement ne peut pas encore être finalisé."],
        de: ['Noch 1 Stelle offen; der Eintrag kann noch nicht finalisiert werden.', 'Noch 3 Stellen offen; der Eintrag kann noch nicht finalisiert werden.'],
        ko: ['결정하지 않은 차이가 1건 있어 확정할 수 없습니다.', '결정하지 않은 차이가 3건 있어 확정할 수 없습니다.'],
      },
      ROW_OPEN_LEFT: {
        ja: ['この BOM には未判断の行が 1 行あるため、確定できません。', 'この BOM には未判断の行が 3 行あるため、確定できません。'],
        en: ['1 row of this BOM still open; the record cannot be finalized yet.', '3 rows of this BOM still open; the record cannot be finalized yet.'],
        fr: ["1 ligne de ce BOM reste ouverte ; l'enregistrement ne peut pas encore être finalisé.", "3 lignes de ce BOM restent ouvertes ; l'enregistrement ne peut pas encore être finalisé."],
        de: ['1 Zeile dieses BOM ist noch offen; der Eintrag kann noch nicht finalisiert werden.', '3 Zeilen dieses BOM sind noch offen; der Eintrag kann noch nicht finalisiert werden.'],
        ko: ['이 BOM에 미정 행이 1개 있어 확정할 수 없습니다.', '이 BOM에 미정 행이 3개 있어 확정할 수 없습니다.'],
      },
    }
    const problems: string[] = []
    for (const [code, message] of Object.entries(COMPARE_SESSION_MESSAGES) as Array<[keyof typeof COMPARE_SESSION_MESSAGES, string]>) {
      const oneAndMany = counted[code]
      if (oneAndMany) {
        for (const [locale, [one, many]] of Object.entries(oneAndMany) as Array<[keyof typeof oneAndMany, [string, string]]>) {
          expect(localizeApiMessage(message.replace('{n}', '1'), locale).text, `${code} ${locale} 数量 1`).toBe(one)
          expect(localizeApiMessage(message.replace('{n}', '3'), locale).text, `${code} ${locale} 数量 3`).toBe(many)
        }
        continue
      }
      if (localizeApiMessage(message, 'zh').text !== message) problems.push(`zh 原文变了  ${message}`)
      const en = localizeApiMessage(message, 'en')
      if (!en.localized || en.text !== english[code]) problems.push(`en  ${message}
      得到 ${en.text}`)
      for (const locale of ['ja', 'fr', 'de', 'ko'] as const) {
        const result = localizeApiMessage(message, locale)
        if (!result.localized || result.text === message) problems.push(`${locale} 没有取到  ${message}`)
        if (locale !== 'ja' && /[\u3400-\u9fff]/.test(result.text)) problems.push(`${locale} 译文里有汉字  ${message}
      ${result.text}`)
      }
    }
    expect(problems, 'COMPARE_SESSION_MESSAGES').toEqual([])
  })

  // 文件管理经开放接口（清单第 194 节）：modules/bom/services/apiFileLibrary.ts 的 FILE_LIBRARY_MESSAGES
  // 经 /api/v1/files 下的四个接口回给调用方（不存在或不在可见范围；对象已不在对象存储）。OBJECT_MISSING
  // 复用已收录的既有句；守护按字面量扫源码时看不到常量里的句子，这里对账
  it('文件管理的原因：五种语言都取得到', () => {
    const english: Record<keyof typeof FILE_LIBRARY_MESSAGES, string> = {
      NOT_FOUND: 'The file does not exist or cannot be accessed.',
      OBJECT_MISSING:
        'The file content is no longer in object storage (its file library record still exists). Ask an administrator to run a storage reconciliation.',
    }
    // 常量里的每一种原因都在上面的表里（新增一种原因时这里先报出来）
    expect(Object.keys(FILE_LIBRARY_MESSAGES).sort()).toEqual(Object.keys(english).sort())
    const problems: string[] = []
    for (const [code, message] of Object.entries(FILE_LIBRARY_MESSAGES) as Array<[keyof typeof FILE_LIBRARY_MESSAGES, string]>) {
      if (localizeApiMessage(message, 'zh').text !== message) problems.push(`zh 原文变了  ${message}`)
      const en = localizeApiMessage(message, 'en')
      if (!en.localized || en.text !== english[code]) problems.push(`en  ${message}
      得到 ${en.text}`)
      for (const locale of ['ja', 'fr', 'de', 'ko'] as const) {
        const result = localizeApiMessage(message, locale)
        if (!result.localized || result.text === message) problems.push(`${locale} 没有取到  ${message}`)
        if (locale !== 'ja' && /[\u3400-\u9fff]/.test(result.text)) problems.push(`${locale} 译文里有汉字  ${message}
      ${result.text}`)
      }
    }
    expect(problems, 'FILE_LIBRARY_MESSAGES').toEqual([])
  })

  // 多级 BOM（清单第 164 节）：设置子 BOM 的入口、子 BOM 还不能报价的四种原因，与取自常量的 BOM 写锁三句
  // （modules/bom/services/lifecycle.ts 的 BOM_LOCK_MESSAGES；守护按字面量扫源码时看不到常量里的句子）
  it('子 BOM 的设置入口、不能报价的原因与 BOM 的写锁：五种语言都取得到', () => {
    const cases: Array<[string, string]> = [
      ['请先登录后再设置子 BOM。', 'Please sign in before setting a sub-BOM.'],
      ['子 BOM「Controller board V3」还没有完成匹配，不能报价。', 'Sub-BOM “Controller board V3” has not finished matching, so it cannot be quoted.'],
      ['子 BOM「Controller board V3」不属于这个客户，不能报价。', 'Sub-BOM “Controller board V3” does not belong to this customer, so it cannot be quoted.'],
      ['子 BOM 的引用形成了循环（Power board R2），不能报价。', 'The sub-BOM references form a cycle (Power board R2), so the quotation cannot be built.'],
      // 与 BOM_LOCK_MESSAGES 一一对应（顺序也一致）
      [BOM_LOCK_MESSAGES.archived, 'This BOM is archived and cannot be changed; unarchive it first.'],
      [BOM_LOCK_MESSAGES.delivered, 'This BOM is delivered and cannot be changed; to adjust it, reopen the delivery first or upload a new revision.'],
      [BOM_LOCK_MESSAGES.frozen, 'This BOM is frozen and cannot be changed; unfreeze it first.'],
    ]
    expect(cases.length).toBe(7)
    const problems: string[] = []
    for (const [message, english] of cases) {
      const en = localizeApiMessage(message, 'en')
      if (!en.localized || en.text !== english) problems.push(`en  ${message}\n      得到 ${en.text}`)
      for (const locale of ['ja', 'fr', 'de', 'ko'] as const) {
        const result = localizeApiMessage(message, locale)
        if (!result.localized || result.text === message) problems.push(`${locale} 没有取到  ${message}`)
        // 点名子 BOM 的那几句：译文里要把名字换进去，不残留花括号
        if (message.includes('「') && (!result.text.includes('Controller board V3') || /\{[^{}]*\}/.test(result.text))) problems.push(`${locale} 名字没有换进去  ${result.text}`)
        if (locale !== 'ja' && /[\u3400-\u9fff]/.test(result.text)) problems.push(`${locale} 译文里有汉字  ${message}\n      ${result.text}`)
      }
    }
    expect(problems, 'SUB_BOM_MESSAGES').toEqual([])
  })

  // BOM 的状态流转与冻结（清单第 166 节）：modules/bom/services/lifecycle.ts 的 LIFECYCLE_MESSAGES 经 api/bom/[id]/lifecycle 回给调用方。
  // 2026-12-13 之前只有「BOM 不存在。」与两句「请先登录」有译文，其余五种语言下看到的仍是中文；写锁三句见上一组
  it('BOM 状态流转与冻结的原因：五种语言都取得到', () => {
    const english: Record<keyof typeof LIFECYCLE_MESSAGES.BLOCK_MESSAGES, string> = {
      already_delivered: 'This BOM is already marked delivered.',
      already_archived: 'This BOM is already archived.',
      already_frozen: 'This BOM is already frozen.',
      not_frozen: 'This BOM is not frozen, so there is nothing to unfreeze.',
      not_delivered: 'Only a delivered BOM can have its delivery reopened.',
      not_archived: 'Only an archived BOM can be unarchived.',
      converting: 'This BOM is being parsed or matched. Wait until that has finished.',
      not_completed: 'Only a BOM whose matching has finished can be marked delivered.',
      open_rows_remaining: 'Some rows have not finished manual review; the BOM can be marked delivered only after all rows are reviewed.',
      approval_pending: 'This customer requires four-eyes approval before delivery; the BOM can be marked delivered only after the approval has been granted.',
      archived_locked: 'An archived BOM cannot do this; unarchive it first.',
      note_required: 'Reopening delivery requires a note stating the reason.',
    }
    // 状态机的每一种拒绝原因都在上面的表里（核心包新增一种原因时这里先报出来）
    expect(Object.keys(LIFECYCLE_MESSAGES.BLOCK_MESSAGES).sort()).toEqual(Object.keys(english).sort())
    const cases: Array<[string, string]> = [
      [LIFECYCLE_MESSAGES.LIFECYCLE_DENIED, 'This account does not hold the “BOM: lifecycle & freeze” permission.'],
      [LIFECYCLE_MESSAGES.SCOPE_DENIED, 'Your account cannot change the status of this customer’s BOM.'],
      [LIFECYCLE_MESSAGES.INVALID_ACTION, 'Unsupported status transition action.'],
      [`流转说明不能超过 ${LIFECYCLE_NOTE_MAX} 个字符。`, 'The lifecycle note cannot exceed 2000 characters.'],
      ...(Object.keys(english) as Array<keyof typeof english>).map((code): [string, string] => [LIFECYCLE_MESSAGES.BLOCK_MESSAGES[code], english[code]]),
    ]
    expect(cases.length).toBe(16)
    expect(LIFECYCLE_NOTE_MAX).toBe(2000)
    const problems: string[] = []
    for (const [message, expected] of cases) {
      if (localizeApiMessage(message, 'zh').text !== message) problems.push(`zh 原文变了  ${message}`)
      const en = localizeApiMessage(message, 'en')
      if (!en.localized || en.text !== expected) problems.push(`en  ${message}\n      得到 ${en.text}`)
      for (const locale of ['ja', 'fr', 'de', 'ko'] as const) {
        const result = localizeApiMessage(message, locale)
        if (!result.localized || result.text === message) problems.push(`${locale} 没有取到  ${message}`)
        // 带上限的那一句：译文里要把 2000 换进去，不残留花括号
        if (message.includes(String(LIFECYCLE_NOTE_MAX)) && (!result.text.includes(String(LIFECYCLE_NOTE_MAX)) || /\{[^{}]*\}/.test(result.text))) {
          problems.push(`${locale} 上限没有换进去  ${result.text}`)
        }
        if (locale !== 'ja' && /[\u3400-\u9fff]/.test(result.text)) problems.push(`${locale} 译文里有汉字  ${message}\n      ${result.text}`)
      }
    }
    expect(problems, 'LIFECYCLE_MESSAGES_2026_12_13').toEqual([])
  })

  // 日、法、德、韩：英文表里的每一条（固定条目与带参数的条目）都要有译文。四种语言按中文原文（或正则的 source）查，
  // 英文表加了条目而四种语言的表没跟上时，这里报出那一条；表里也不能有英文表里已经没有的条目
  it('英文表里的每一条在日、法、德、韩里都有译文，占位符一致，也没有多余的条目', () => {
    const { english, patternEnglish } = englishTables()
    expect(english.size).toBeGreaterThan(300)
    expect(patternEnglish.size).toBeGreaterThan(60)
    const placeholders = (text: string) => (text.match(/\{\d+\}/g) || []).sort().join(' ')
    const problems: string[] = []
    for (const [table, keys] of [
      [API_MESSAGES_FOUR, english],
      [API_PATTERN_FOUR, patternEnglish],
    ] as const) {
      for (const [key, en] of keys) {
        for (const locale of ['ja', 'fr', 'de', 'ko'] as const) {
          const value = table[key]?.[locale]
          if (typeof value !== 'string' || value.trim() === '') problems.push(`${locale} 缺：${key.slice(0, 40)}`)
          else if (placeholders(value) !== placeholders(en)) problems.push(`${locale} 占位符不一致：${key.slice(0, 40)}`)
        }
      }
      for (const key of Object.keys(table)) if (!keys.has(key)) problems.push(`多余的条目：${key.slice(0, 40)}`)
    }
    expect(problems).toEqual([])
  })

  // 写死在原因里的权限点（「复核：四眼审批」「复核：分派」「规则：编辑」这类）：英文点的是哪个权限点，
  // 四种语言的译文点名的就是它在后台叫法表里的写法，别处另起一个说法
  it('原因里点名的权限点，在日、法、德、韩里与后台叫法表是同一个写法', () => {
    const { english, patternEnglish } = englishTables()
    const problems: string[] = []
    let named = 0
    // 叫法互为子串的（「规则：编辑」在「规则：编辑版本」里面）只认长的那一个
    const labels = PERMISSIONS.map((permission) => ({ permission, en: permissionCatalog[permission].label.en })).sort((a, b) => b.en.length - a.en.length)
    for (const [table, keys] of [
      [API_MESSAGES_FOUR, english],
      [API_PATTERN_FOUR, patternEnglish],
    ] as const) {
      for (const [key, en] of keys) {
        const hit = labels.filter(({ en: label }) => en.includes(label)).find(({ en: label }) => !labels.some((other) => other.en !== label && other.en.includes(label) && en.includes(other.en)))
        if (!hit) continue
        named += 1
        for (const locale of ['ja', 'fr', 'de', 'ko'] as const) {
          const name = labelText(permissionCatalog[hit.permission].label, locale)
          if (!table[key]?.[locale]?.includes(name)) problems.push(`${locale} 没有按后台叫法点名权限点「${hit.en}」：${key.slice(0, 40)}`)
        }
      }
    }
    expect(named, 'NAMED_PERMISSION_MESSAGES').toBeGreaterThan(0)
    expect(problems).toEqual([])
  })
})
