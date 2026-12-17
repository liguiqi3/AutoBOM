import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'

import ts from 'typescript'
import { beforeAll, describe, expect, it } from 'vitest'

import { dictionaries } from './dictionaries'

// 审计名称的完整性守卫。审计日志里的「模块」「动作」在库里存的是英文代码，后台显示时到词典里取 audit.module.<代码> /
// audit.action.<代码>，查不到就把代码原样显示（列表里写着 conversion_profile_create 这样的名字）。
// 2026-12-05 清点时有 61 个动作、3 个模块没有叫法：有的逐个版本漏掉，有的动作名要到运行时才拼出来、按字面量查不到。这里查两件事：
//   1. 代码里以字面量写进审计的 action / module，中文与英文词典里都有叫法。用语法树找四种写法：
//      recordAudit / writeAudit 的对象字面量参数、转交给 recordAudit 的 audit: { … }、按类别取名的 auditAction、集合钩子登记的模块名
//   2. 运行时拼出来或在几个分支里选一个的动作名，按取值范围逐个列出；取值范围是常量的（BOM 生命周期、结论、批量结论、报价状态）
//      从源码里读出来算，常量加了值而词典没跟上时这里失败
// 缺叫法时在词典里补一条即可，不用改代码。
// 这里一律把源码当文本读、不引用业务模块：相关常量所在的文件带着数据库与事务，词典的守护用例不该为此加载半个应用的模块

const WEB_ROOT = path.resolve(process.cwd(), 'src')
const CORE_ROOT = path.resolve(process.cwd(), '../../packages/core/src')
// 只查中文与英文：其余四种语言在词典里是「在英文的基础上覆盖」，缺了键会退回英文（见 dictionaryKeys.test.ts）
const LOCALES = ['zh', 'en'] as const
const AUDIT_CALLS = new Set(['recordAudit', 'writeAudit'])
const HOOK_FACTORIES = new Set(['auditAfterChange', 'auditAfterDelete'])

type Found = { actions: Set<string>; modules: Set<string> }

const walk = (dir: string, out: string[] = []): string[] => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(full, out)
    else if (/\.(ts|tsx)$/.test(entry.name) && !/payload-types\.ts$|\.test\.tsx?$/.test(entry.name)) out.push(full)
  }
  return out
}

const parse = (file: string) => ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true)

const literalOf = (node: ts.Node | undefined): string | null =>
  node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) ? node.text : null
const nameOf = (property: ts.PropertyAssignment) => property.name.getText().replace(/^['"]|['"]$/g, '')

// 对象字面量里写成字面量的 action 与 module
const collect = (object: ts.ObjectLiteralExpression, found: Found): void => {
  for (const property of object.properties) {
    if (!ts.isPropertyAssignment(property)) continue
    const value = literalOf(property.initializer)
    if (value === null) continue
    const name = nameOf(property)
    if (name === 'action') found.actions.add(value)
    if (name === 'module') found.modules.add(value)
  }
}

const scan = (): Found => {
  const found: Found = { actions: new Set(), modules: new Set() }
  for (const file of walk(WEB_ROOT)) {
    if (!/\b(recordAudit|writeAudit|auditAfterChange|auditAfterDelete)\b/.test(readFileSync(file, 'utf8'))) continue
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node)) {
        const callee = ts.isIdentifier(node.expression) ? node.expression.text : ''
        // recordAudit(payload, { … }) 与 writeAudit(req, { … })：第二个参数是审计内容
        const input = node.arguments[1]
        if (AUDIT_CALLS.has(callee) && input && ts.isObjectLiteralExpression(input)) collect(input, found)
        // 集合钩子登记的模块：auditAfterChange('<模块>', '<集合>', …)
        const moduleName = HOOK_FACTORIES.has(callee) ? literalOf(node.arguments[0]) : null
        if (moduleName) found.modules.add(moduleName)
      }
      if (ts.isPropertyAssignment(node)) {
        // 转交给 recordAudit 的审计内容 audit: { … }；按类别取名的 auditAction: '…'
        if (nameOf(node) === 'audit' && ts.isObjectLiteralExpression(node.initializer)) collect(node.initializer, found)
        const action = nameOf(node) === 'auditAction' ? literalOf(node.initializer) : null
        if (action) found.actions.add(action)
      }
      ts.forEachChild(node, visit)
    }
    visit(parse(file))
  }
  return found
}

// 读出源码里的字符串数组常量：export const NAME = [ 'a', 'b' ] as const
const stringConstant = (root: string, relativeFile: string, name: string): string[] => {
  const file = path.join(root, relativeFile)
  // 遍历是在回调里赋值：用盒子装着，外面读的时候类型才不会被收窄成 never
  const box: { values: string[] | null } = { values: null }
  const visit = (node: ts.Node): void => {
    const declaration =
      ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === name && node.initializer ? node.initializer : null
    if (declaration) {
      const initializer = ts.isAsExpression(declaration) ? declaration.expression : declaration
      if (ts.isArrayLiteralExpression(initializer)) box.values = initializer.elements.map((element) => (ts.isStringLiteral(element) ? element.text : ''))
    }
    ts.forEachChild(node, visit)
  }
  visit(parse(file))
  const { values } = box
  if (!values || values.length === 0 || values.some((value) => !value)) {
    throw new Error(`没能在 ${relativeFile} 里读到字符串数组常量 ${name}（文件挪动，或者常量不再是字符串数组）`)
  }
  return values
}

const reviewActions = stringConstant(WEB_ROOT, 'modules/review/services/decisions.ts', 'REVIEW_ACTIONS')
const batchActions = stringConstant(WEB_ROOT, 'modules/review/services/decisions.ts', 'BATCH_ACTIONS')
const quoteStatuses = stringConstant(WEB_ROOT, 'modules/quotation/services/pricing.ts', 'QUOTE_STATUSES')
const lifecycleActions = stringConstant(CORE_ROOT, 'bom/lifecycle.ts', 'BOM_LIFECYCLE_ACTIONS')

// 运行时拼出来、或在几个分支里选一个的动作名
const DYNAMIC_ACTIONS = [
  // packages/core 的 BOM_LIFECYCLE_ACTIONS；modules/bom/services/lifecycle.ts 记审计时写成 `bom_${action}`
  ...lifecycleActions.map((action) => `bom_${action}`),
  // platform/services/audit/hooks.ts：新建人工确认记录时 `review_${doc.action}`，取值是六种结论
  ...reviewActions.map((action) => `review_${action}`),
  // modules/review/services/decisions.ts：批量结论 `review_batch_${action}`
  ...batchActions.map((action) => `review_batch_${action}`),
  // modules/quotation/services/quotations.ts：报价单有了结果 `quote_${status}`（草稿与刚发布的不经过这里）
  ...quoteStatuses.filter((status) => status !== 'draft' && status !== 'issued').map((status) => `quote_${status}`),
  // app/api/auth/login/route.ts、identity/collections/Users.ts、identity/services/security.ts
  'login',
  'login_failed',
  'login_blocked',
  'login_oidc',
  // platform/services/audit/hooks.ts：其余集合沿用操作名；规则版本改状态、管理员代管账号、行评论记成语义化动作
  'create',
  'update',
  'delete',
  'publish',
  'archive',
  'admin_create_user',
  'admin_update_user',
  'admin_delete_user',
  'review_comment',
  'review_resolve_comment',
  // modules/materials/services/changeRequests.ts
  'approve_material_change_request',
  'reject_material_change_request',
  // modules/review/services/approval.ts
  'review_approval_approve',
  'review_approval_reject',
  // lib/queue/monitor.ts
  'retry_queue_job',
  'remove_queue_job',
]

const withoutName = (prefix: 'audit.module' | 'audit.action', names: Iterable<string>) =>
  [...names]
    .filter((name) => LOCALES.some((locale) => !dictionaries[locale][`${prefix}.${name}`]?.trim()))
    .sort()
    .map((name) => `${prefix}.${name}`)

describe('审计名称的完整性', () => {
  let found: Found
  beforeAll(() => {
    found = scan()
  })

  it('四种写法都确实扫到了（少一种，下面的断言就有一块在空转）', () => {
    // recordAudit 的对象字面量参数、转交的 audit 对象、按类别取名的 auditAction、集合钩子登记的模块
    expect(found.actions.has('create_api_key')).toBe(true)
    expect(found.actions.has('sync_odoo_bom')).toBe(true)
    expect(found.actions.has('prune_job_outbox')).toBe(true)
    expect(found.modules.has('master-data')).toBe(true)
  })

  it('代码里以字面量写进审计的模块与动作，中文与英文里都有叫法', () => {
    expect(withoutName('audit.module', found.modules)).toEqual([])
    expect(withoutName('audit.action', found.actions)).toEqual([])
  })

  it('运行时拼出来的动作名，中文与英文里都有叫法', () => {
    expect(withoutName('audit.action', DYNAMIC_ACTIONS)).toEqual([])
  })
})
