import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// semantic-release 的 @semantic-release/exec 在 prepare 阶段调用：把新版本号写进各工作区包的 package.json。
// 用法：node scripts/release/sync-version.js <version>
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const version = process.argv[2] ?? ''

if (!/^\d+\.\d+\.\d+(-[\w.-]+)?$/.test(version)) {
  console.error('用法：node scripts/release/sync-version.js <version>（如 0.13.0）')
  process.exit(1)
}

// 版本号统一由根包管理的工作区；文档站（apps/docs）与导入器包（packages/importers）独立演进，不在此列
const files = ['package.json', 'apps/web/package.json']
for (const relative of files) {
  const file = path.join(root, relative)
  const before = readFileSync(file, 'utf8')
  const after = before.replace(/("version":\s*")[^"]*(")/, `$1${version}$2`)
  if (after === before) {
    console.error(`没有在 ${relative} 里找到 version 字段`)
    process.exit(1)
  }
  writeFileSync(file, after)
  console.log(`${relative} → ${version}`)
}
