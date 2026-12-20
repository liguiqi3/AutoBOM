// 取回 InteractiveHtmlBom 查看器的上游文件（pnpm --dir apps/web vendor:ibom）：
// 按版本标签从 GitHub 原样下载到 public/vendor/ibom-v2.12.0/，重写本目录的 NOTICE.md 并逐文件核对 SHA-256。
// 上游文件一个字节不改；改动都要在上游提，或者写在我们自己的模板与桥接脚本里。
// 用法：vendor:ibom（默认下载） / node scripts/vendor-ibom.mjs --check（只核对已有文件与 NOTICE 一致，CI 与本地守护用例同源）
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const WEB_ROOT = 'https://raw.githubusercontent.com/openscopeproject/InteractiveHtmlBom/v2.12.0'
const VERSION = 'v2.12.0'
// 首次取回日期写死在这里：重跑脚本不会把 NOTICE 里的日期刷成当天，避免没有意义的差异
const FETCHED_AT = '2026-12-19'
const REPO = 'https://github.com/openscopeproject/InteractiveHtmlBom'

const WEB = 'InteractiveHtmlBom/web'
// name: 上游仓库里的路径（仓库根相对）
const FILES = [
  ['ibom.html', `${WEB}/ibom.html`],
  ['ibom.js', `${WEB}/ibom.js`],
  ['render.js', `${WEB}/render.js`],
  ['util.js', `${WEB}/util.js`],
  ['split.js', `${WEB}/split.js`],
  ['table-util.js', `${WEB}/table-util.js`],
  ['pep.js', `${WEB}/pep.js`],
  ['lz-string.js', `${WEB}/lz-string.js`],
  ['ibom.css', `${WEB}/ibom.css`],
  ['LICENSE', 'LICENSE'],
]

const here = path.dirname(fileURLToPath(import.meta.url))
const targetDir = path.resolve(here, '../public/vendor/ibom-v2.12.0')
const noticePath = path.join(targetDir, 'NOTICE.md')

const sha256 = (buffer) => createHash('sha256').update(buffer).digest('hex')

// NOTICE.md 的内容由这份模板生成：哈希表按 FILES 的顺序排，字节级可复现
const renderNotice = (hashes) => `# InteractiveHtmlBom 查看器上游文件（原样入库）

本目录下的文件取自 openscopeproject/InteractiveHtmlBom 的 \`${VERSION}\` 标签，一个字节未改。
AutoBOM 的「BOM焊接」功能把它们作为静态资源提供（\`/vendor/ibom-v2.12.0/…\`），由自己的模板
页面注入 \`pcbdata\` 与 \`config\` 后调用（见 \`apps/web/src/modules/solder/services/viewerTemplate.ts\`）。

- 上游仓库：<${REPO}>
- 版本标签：\`${VERSION}\`
- 许可证：MIT（全文见本目录 \`LICENSE\`，版权归 qu1ck / InteractiveHtmlBom 作者所有）
- 首次取回日期：${FETCHED_AT}
- 取回方式：\`pnpm --dir apps/web vendor:ibom\`（脚本 \`apps/web/scripts/vendor-ibom.mjs\`，
  按标签重新下载并逐文件核对 SHA-256；守护用例 \`src/lib/vendorIbom.test.ts\` 核对入库文件与下表一致）

第三方组件（随上游一并入库，均按其原始许可分发）：

- \`split.js\`：Split.js v1.3.5，MIT（文件头部有声明）
- \`lz-string.js\`：LZ-String，WTFPL v2（文件头部有声明）
- \`pep.js\`：PEP v0.4.3（Pointer Events Polyfill），MIT（文件头部有声明）

| 文件 | 来源路径（相对仓库根） | SHA-256 |
| --- | --- | --- |
${FILES.map(([name, source]) => `| \`${name}\` | \`${source}\` | \`${hashes.get(name)}\` |`).join('\n')}
`

const fail = (message) => {
  console.error(`[vendor:ibom] ${message}`)
  process.exit(1)
}

const checkOnly = process.argv.includes('--check')

const download = async (source) => {
  const response = await fetch(`${WEB_ROOT}/${source}`)
  if (!response.ok) fail(`下载 ${source} 失败：HTTP ${response.status}`)
  return Buffer.from(await response.arrayBuffer())
}

await mkdir(targetDir, { recursive: true })
const hashes = new Map()

if (checkOnly) {
  // 只核对：入库文件与 NOTICE.md 里的哈希逐一对上，任何一处对不上都以非零码退出
  const notice = await readFile(noticePath, 'utf8').catch(() => fail('NOTICE.md 不存在，先跑一次 vendor:ibom'))
  for (const [name] of FILES) {
    const expected = new RegExp(`\\| \\\`${name}\\\` \\| [^|]+ \\| \\\`([0-9a-f]{64})\\\` \\|`).exec(notice)?.[1]
    if (!expected) fail(`NOTICE.md 里没有 ${name} 的哈希`)
    const actual = sha256(await readFile(path.join(targetDir, name)).catch(() => fail(`文件缺失：${name}`)))
    if (actual !== expected) fail(`${name} 的哈希与 NOTICE.md 不一致（${actual} ≠ ${expected}）`)
    hashes.set(name, expected)
    console.log(`ok ${name}`)
  }
} else {
  for (const [name, source] of FILES) {
    const buffer = await download(source)
    await writeFile(path.join(targetDir, name), buffer)
    hashes.set(name, sha256(buffer))
    console.log(`ok ${name} (${buffer.length} bytes)`)
  }
  await writeFile(noticePath, renderNotice(hashes))
  console.log(`ok NOTICE.md`)
}
