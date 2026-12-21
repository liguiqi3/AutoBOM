#!/usr/bin/env node
// 密钥与敏感信息检查（清单第 191 节）。零依赖，两种用法：
//   node scripts/secrets-check.mjs --staged   提交之前：只查暂存的改动（husky 的 pre-commit 钩子调用）
//   node scripts/secrets-check.mjs            持续集成里：查全部跟踪文件
// 查三类东西：
//   1. 不该入库的文件：环境文件（变量模板除外）、私钥与证书、登录凭据文件、凭据与本机资料的目录、
//      抓包与浏览器会话、数据库转储与备份包、不随公开仓库提供的业务数据；
//   2. 文本里的密钥形状：私钥块、SSH 公钥、各类访问令牌、JWT、带账号与口令的地址（口令不是占位写法时）、
//      群机器人的真实令牌、Telegram 群组编号、公网地址；
//   3. 会进公开仓库的文件里不该有的说法（服务器上的其它项目、维护人本机的东西）。词表不进仓库：放在维护者本机的
//      .local-infra/secrets-check-words.txt 里（或环境变量 SECRETS_CHECK_WORDS 指到的文件），文件不在时这一类不查——
//      公开仓库里只有通用的规则，不列出那些说法；
// 这是绊线不是保证：写得不像密钥的密钥查不出来；真实的客户与人名由维护者本机的审计脚本去比，那套规则不进仓库。
// 发现就列出位置（命中值打码）并以 1 退出；带 --json 时输出 JSON。
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const staged = process.argv.includes('--staged')
const asJson = process.argv.includes('--json')
const git = (args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 512 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] })

// ---------- 1. 文件名 ----------
const NAME_RULES = [
  ['环境文件（变量模板 *.example 除外）', (file) => /(^|\/)\.env($|\.)/.test(file) && !/\.(example|sample)$/.test(file)],
  ['私钥与证书', (file) => /\.(pem|key|p12|pfx|jks|keystore|kdbx|ppk)$/i.test(file)],
  ['SSH 私钥', (file) => /(^|\/)id_(rsa|ed25519|ecdsa|dsa)(\.|$)/i.test(file) && !/\.pub$/.test(file)],
  ['登录凭据文件', (file) => /(^|\/)(\.netrc|_netrc|\.pgpass|\.git-credentials)$/i.test(file)],
  ['凭据与本机资料的目录', (file) => /(^|\/)(credentials|secrets|\.secrets|hk-vps-backup|\.ssh|\.aws|\.gnupg)(\/|$)/i.test(file)],
  // 维护者的本机工具 .local-infra/ 里只有工具脚本与说明随开发仓库同步（换机器时拉下来就能用）：根目录与各工具目录下的
  // .sh / .mjs / .js / .ts / .md 与两份说明文件；密钥、词表、便携运行时、数据、备份与各次运行的产物一律不入库。
  // 入库的那些照样要过下面第 2 类（文本里的密钥形状）
  ['本机工具里的密钥、词表、数据与运行产物（.local-infra 下只有工具脚本与说明可以入库）', (file) =>
    file.startsWith('.local-infra/') && !/^\.local-infra\/(?:\.gitignore|README\.md|(?:bin|ci|release|mirror|deploy)\/[^/]+\.(?:sh|mjs|cjs|js|ts|md))$/.test(file)],
  ['维护者本机的部署文档', (file) => /^docs\/hk-vps-deployment\//.test(file)],
  ['抓包与浏览器会话', (file) => /\.(har|dmp)$/i.test(file) || /(^|\/)[^/]*(storageState|storage-state|cookies?)\.json$/i.test(file)],
  ['数据库转储与备份包', (file) => /\.(dump|sql\.gz|tar\.zst|bak|orig|swp)$/i.test(file)],
  ['不随公开仓库提供的业务数据', (file) => /^test_bom\//.test(file) || /^1_Material_Lib_/.test(file) || /^BOM Truth Tabulate Lib\.xlsx$/.test(file) || /^json\/Client_Name_Lib\.json$/.test(file)],
]

// ---------- 2. 文本里的密钥形状（每条对一行文本判断，命中时返回一句打码后的说明） ----------
// 口令是这些写法时当占位：与用户名相同、常见的演示词、带模板或示例字样的
const PLACEHOLDER_PASSWORD = /^(?:postgres|autobom|password|passwd|secret|s3cret|hunter2|build|test|testing|unit|odoo|redis|minioadmin|rabbitmq|change-?me|example|placeholder|your-.*|.*(?:example|placeholder|your|sample|demo).*)$/i
const urlCredential = (text) => {
  for (const match of text.matchAll(/([a-z][a-z0-9+.-]*):\/\/([^\s/:@"'`<>]+):([^@\s"'`<>/]+)@/gi)) {
    const [, whole, user, password] = match
    if (password.length < 4 || PLACEHOLDER_PASSWORD.test(password) || password.toLowerCase() === user.toLowerCase()) continue
    if (/[$*{<…%]/.test(password)) continue
    return `${whole}://${user}:***@`
  }
  return null
}
const reservedIp = (a, b) =>
  a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
  (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19 || b === 51)) || (a === 203 && b === 0) || a >= 224
// 版本号长得像地址（某个组件的 1.31.9.1、下载地址里的 v5.0.14.1）：依赖清单与 package.json、用例与文档里不查；
// 正文里前面是「字母或数字加空格」「斜杠、括号、等号、冒号、逗号、连字符（可带 v）」的当作版本号，只有当一个地址是网址的主机部分时才算地址
const publicAddress = (text, file) => {
  if (/(^|\/)(package\.json|pnpm-lock\.yaml)$|\.(lock|sum|mod)$/.test(file) || inTestOrDoc(file)) return null
  for (const match of text.matchAll(/(?<![\d.])((?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d))(?![\d.])/g)) {
    const value = match[1]
    const [a, b] = value.split('.').map(Number)
    if (reservedIp(a, b)) continue
    const before = text.slice(Math.max(0, match.index - 60), match.index)
    const urlHost = /[a-z][a-z0-9+.-]*:\/\/[^\s/]*$/i.test(before)
    const versionLike = /(?:[A-Za-z\d]\s+v?|[/\\=([,|\-]\s*v?|[^A-Za-z\d]v)$/.test(before)
    // 中文后面跟着的数多半也是版本（「原 1.29.2.5」「→ 1.31.9.1」）；前面是「地址」「主机」「服务器」这类词时照算
    const afterChineseWord = /(?:[\u4e00-\u9fff）)→]\s*)$/.test(before) && !/(?:地址|主机|服务器)\s*$/.test(before)
    if (!urlHost && (versionLike || afterChineseWord)) continue
    return `${a}.${b}.x.x`
  }
  return null
}
const has = (re, note) => (text) => (re.test(text) ? note : null)
const head = (re) => (text) => {
  const match = text.match(re)
  return match ? match[0].slice(0, 8) + '…' : null
}
const appKey = (text, file) => {
  if (inTestOrDoc(file)) return null
  const match = text.match(/\babk_live_[A-Za-z0-9]{16,}/)
  return match ? match[0].slice(0, 12) + '…' : null
}
const inTestOrDoc = (file) => /\.test\.|(^|\/)tests?\/|(^|\/)__tests__\/|\.spec\.|\.e2e\.|\.int\.|^apps\/docs\/|^integrations\/sdk\/|README/i.test(file)
const CONTENT_RULES = [
  ['私钥块', has(/-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----/, '有私钥块')],
  ['SSH 公钥（真实长度）', has(/\bssh-(?:rsa|ed25519|dss) AAAA[0-9A-Za-z+/=]{200,}/, '有完整的 SSH 公钥')],
  ['GitHub 令牌', head(/\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})/)],
  ['云与常见服务的访问令牌', head(/\b(?:AKIA[0-9A-Z]{16}|ASIA[0-9A-Z]{16}|LTAI[0-9A-Za-z]{12,}|AIza[0-9A-Za-z_-]{35}|xox[baprs]-[A-Za-z0-9-]{10,}|glpat-[A-Za-z0-9_-]{20,}|npm_[A-Za-z0-9]{36}|sk-(?:proj-)?[A-Za-z0-9_-]{32,})/)],
  ['开放接口的应用密钥（abk_live_；用例、文档与 SDK 的示例里不算）', appKey],
  ['JWT', has(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/, '有 JWT')],
  ['npm 的认证令牌', has(/_[aA]uthToken\s*=\s*\S+/, '有 _authToken')],
  ['Telegram 机器人令牌', has(/(?<!\d)\d{8,10}:[A-Za-z0-9_-]{35}(?!\d)/, '有机器人令牌')],
  ['Telegram 群组编号', has(/(?<!\d)-100\d{10}(?!\d)/, '有群组编号')],
  ['Slack 入站钩子', has(/hooks\.slack\.com\/services\/T[A-Za-z0-9/]{20,}/, '有 Slack 钩子')],
  ['飞书 / 钉钉 / 企业微信机器人的真实令牌', has(/open\.feishu\.cn\/open-apis\/bot\/v2\/hook\/[0-9a-f-]{32,}|oapi\.dingtalk\.com\/robot\/send\?access_token=[0-9a-f]{32,}|qyapi\.weixin\.qq\.com\/cgi-bin\/webhook\/send\?key=[0-9a-f-]{32,}/, '有群机器人的令牌')],
  ['带账号与口令的地址（口令不是占位写法）', urlCredential],
  ['公网地址', publicAddress],
]

// ---------- 3. 会进公开仓库的文件里不该有的说法（词表在维护者本机，不进仓库） ----------
// 词表文件一行一条正则（写法与 RegExp 的源码相同）；以 @ 开头的行是不查的文件或目录（维护者的内部文档，不随公开仓库提供，
// 目录以 / 结尾）；空行与 # 开头的行不算。文件不在时这一类不查。
const wordsFile = process.env.SECRETS_CHECK_WORDS || path.join(root, '.local-infra', 'secrets-check-words.txt')
const wordRules = []
const wordsExcluded = []
if (fs.existsSync(wordsFile)) {
  String(fs.readFileSync(wordsFile, 'utf8')).split(/\r?\n/).forEach((raw, index) => {
    const line = raw.trim()
    if (!line || line.startsWith('#')) return
    if (line.startsWith('@')) { wordsExcluded.push(line.slice(1)); return }
    try {
      wordRules.push(new RegExp(line))
    } catch {
      console.error(`词表第 ${index + 1} 行不是合法的正则`)
      process.exit(2)
    }
  })
}
const wordsExcludedFile = (file) => wordsExcluded.some((item) => (item.endsWith('/') ? file.startsWith(item) : file === item))
const SKIP_CONTENT = /(^|\/)pnpm-lock\.yaml$|\.(png|jpe?g|gif|webp|ico|pdf|zip|woff2?|ttf|xlsx?|mp4|webm|jar|class)$/i
// 文档里「只对维护者成立」的那一段用一对 HTML 注释围起来，写法见文档规范（开头是「<!-- …：开始 -->」，结尾是「<!-- …：结束 -->」）
const PRIVATE_BLOCK_START = /<!--\s*\S[^\n]*：开始\s*-->/
const PRIVATE_BLOCK_END = /<!--\s*\S[^\n]*：结束\s*-->/

// ---------- 取文件与内容（暂存模式读索引里的那一份） ----------
const files = staged
  ? git(['diff', '--cached', '--name-only', '-z', '--diff-filter=ACMR']).split('\0').filter(Boolean)
  : git(['ls-files', '-z']).split('\0').filter(Boolean)
const read = (file) => {
  try {
    return staged
      ? execFileSync('git', ['show', `:${file}`], { cwd: root, encoding: 'buffer', maxBuffer: 512 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] })
      : fs.readFileSync(path.join(root, file))
  } catch {
    return null
  }
}

// ---------- 查 ----------
const problems = []
for (const file of files) {
  for (const [label, test] of NAME_RULES) {
    if (test(file)) problems.push({ file, line: 0, rule: `不该入库的文件：${label}`, hit: '' })
  }
  if (SKIP_CONTENT.test(file)) continue
  const buffer = read(file)
  if (!buffer || buffer.subarray(0, 8000).includes(0)) continue
  const lines = buffer.toString('utf8').split('\n')
  let privateBlock = false
  lines.forEach((line, index) => {
    // 文档里夹在一对「<!-- …：开始 -->」「<!-- …：结束 -->」注释之间的话只对维护者成立，生成公开仓库时整段去掉（见文档规范），不查。
    // 那一对注释里的字这里不写全：生成公开仓库的过滤器照这一对注释把中间的内容整段去掉，写全了会把脚本自己这一段也去掉
    if (PRIVATE_BLOCK_START.test(line)) privateBlock = true
    if (!privateBlock) {
      for (const [label, test] of CONTENT_RULES) {
        const hit = test(line, file)
        if (hit) problems.push({ file, line: index + 1, rule: label, hit })
      }
      if (wordRules.length && !wordsExcludedFile(file)) {
        const word = wordRules.map((rule) => line.match(rule)).find(Boolean)
        if (word) problems.push({ file, line: index + 1, rule: '会进公开仓库的文件里不该有的说法（服务器上的其它项目、维护人本机的东西；词表在维护者本机）', hit: word[0] })
      }
    }
    if (PRIVATE_BLOCK_END.test(line)) privateBlock = false
  })
}

if (asJson) {
  console.log(JSON.stringify({ mode: staged ? 'staged' : 'all', files: files.length, problems }, null, 1))
} else {
  console.log(`密钥与敏感信息检查：${staged ? '暂存的改动' : '全部跟踪文件'} ${files.length} 个，问题 ${problems.length} 处；说法词表 ${wordRules.length} 条${wordRules.length ? '' : '（本机没有词表文件，「不该有的说法」这一类不查）'}`)
  for (const problem of problems.slice(0, 80)) {
    console.log(`  ${problem.file}${problem.line ? `:${problem.line}` : ''}  [${problem.rule}]${problem.hit ? `  ${problem.hit}` : ''}`)
  }
  if (problems.length > 80) console.log(`  ……还有 ${problems.length - 80} 处`)
  if (problems.length) console.log('密钥真的进了提交的话，先把它作废（换口令、吊销令牌），再从历史里去掉；只删文件不够。')
}
process.exit(problems.length ? 1 : 0)
