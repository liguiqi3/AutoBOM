import { existsSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

// 工作区锁文件守护：pnpm-lock.yaml 的 importers 一节要与各工作区包 package.json 里的依赖声明逐项一致。
// v2.23.0 带着一条不一致发了出去：导入器包的 package.json 新增了 @autobom/core，锁文件没有跟着更新——开发机上依赖目录
// 早就联接好，类型检查、用例、构建全都照常，直到快照推到公开仓库、持续集成在「安装依赖」那一步才失败
// （全新克隆上 pnpm install --frozen-lockfile 报 ERR_PNPM_OUTDATED_LOCKFILE，镜像构建同样会失败）。
// 这里不装依赖、不联网，只读文件比对：名称与写法（specifier）两边都要一样，锁文件里也不能留着已经不存在的包。
// 改了 package.json 的依赖之后要跑 pnpm install（或 pnpm install --lockfile-only）并把锁文件一起提交。

const REPO_ROOT = path.resolve(import.meta.dirname, '../../../..')
const SECTIONS = ['dependencies', 'devDependencies', 'optionalDependencies'] as const
type Section = (typeof SECTIONS)[number]
type Declared = Partial<Record<Section, Record<string, string>>>

// YAML 的键可能带单引号或双引号（'@types/node'）：去掉引号
const unquote = (key: string) => key.replace(/^['"]|['"]$/g, '')

// 只认 lockfile v9 的 importers 一节：两层缩进是包的路径，四层是 dependencies / devDependencies / optionalDependencies，
// 六层是依赖名，八层是 specifier。按缩进读，不引 YAML 库（形状是 pnpm 自己写死的）
const readImporters = (lock: string): Map<string, Declared> => {
  const importers = new Map<string, Declared>()
  let inside = false
  let current: Declared | null = null
  let section: Section | null = null
  let name: string | null = null
  for (const line of lock.split(/\r?\n/)) {
    if (/^[^\s#]/.test(line)) {
      inside = line === 'importers:'
      current = null
      section = null
      name = null
      continue
    }
    if (!inside || line.trim() === '') continue
    const indent = line.length - line.trimStart().length
    const text = line.trim()
    if (indent === 2) {
      current = {}
      importers.set(unquote(text.replace(/:$/, '')), current)
      section = null
    } else if (indent === 4 && current) {
      const key = text.replace(/:$/, '')
      section = (SECTIONS as readonly string[]).includes(key) ? (key as Section) : null
      if (section) current[section] = {}
      name = null
    } else if (indent === 6 && current && section) {
      name = unquote(text.replace(/:$/, ''))
      current[section]![name] = ''
    } else if (indent === 8 && name && current && section && text.startsWith('specifier:')) {
      current[section]![name] = text.slice('specifier:'.length).trim()
    }
  }
  return importers
}

// 工作区里有哪些包：pnpm-workspace.yaml 的 packages 只写成一层的通配（apps/*、packages/*），照它找 package.json
const workspacePackages = (): string[] => {
  const workspace = readFileSync(path.join(REPO_ROOT, 'pnpm-workspace.yaml'), 'utf8')
  const found: string[] = []
  for (const match of workspace.matchAll(/^\s*-\s*['"]?([A-Za-z0-9_@./-]+\/\*)['"]?\s*$/gm)) {
    const dir = match[1].replace(/\/\*$/, '')
    for (const entry of readdirSync(path.join(REPO_ROOT, dir), { withFileTypes: true })) {
      if (entry.isDirectory() && existsSync(path.join(REPO_ROOT, dir, entry.name, 'package.json'))) found.push(`${dir}/${entry.name}`)
    }
  }
  return ['.', ...found.sort()]
}

const declared = (dir: string): Declared => {
  if (!existsSync(path.join(REPO_ROOT, dir, 'package.json'))) return {}
  const pkg = JSON.parse(readFileSync(path.join(REPO_ROOT, dir, 'package.json'), 'utf8')) as Record<string, unknown>
  const out: Declared = {}
  for (const section of SECTIONS) {
    const value = pkg[section]
    if (value && typeof value === 'object') out[section] = Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, String(v)]))
  }
  return out
}

// 两边的差别写成读得懂的句子（空数组表示一致）
const differences = (dir: string, fromPackage: Declared, fromLock: Declared): string[] => {
  const out: string[] = []
  for (const section of SECTIONS) {
    const want = fromPackage[section] ?? {}
    const have = fromLock[section] ?? {}
    for (const [name, specifier] of Object.entries(want)) {
      if (!(name in have)) out.push(`${dir} 的 ${section} 里声明了 ${name}（${specifier}），锁文件的 importers 里没有——跑一次 pnpm install 并提交锁文件`)
      else if (have[name] !== specifier) out.push(`${dir} 的 ${section}.${name} 两边写法不同：package.json 是 ${specifier}，锁文件是 ${have[name]}`)
    }
    for (const name of Object.keys(have)) {
      if (!(name in want)) out.push(`${dir} 的 ${section}.${name} 只在锁文件的 importers 里还有，package.json 里已经没有`)
    }
  }
  return out
}

const lock = readFileSync(path.join(REPO_ROOT, 'pnpm-lock.yaml'), 'utf8')
const importers = readImporters(lock)
const packages = workspacePackages()

describe('工作区锁文件（全新克隆与持续集成里 pnpm install --frozen-lockfile 要能过）', () => {
  it('锁文件的 importers 一节读得出来：根包与四个工作区包都在', () => {
    expect(lock).toMatch(/^lockfileVersion: '9\.0'$/m)
    expect(packages).toEqual(['.', 'apps/docs', 'apps/web', 'packages/core', 'packages/importers'])
    for (const dir of packages) expect(importers.has(dir), `锁文件里没有 ${dir}`).toBe(true)
  })

  it.each(packages)('%s：package.json 与锁文件里的依赖名称和写法逐项一致', (dir) => {
    expect(differences(dir, declared(dir), importers.get(dir) ?? {})).toEqual([])
  })

  it('锁文件里没有已经不存在的包', () => {
    const stale = [...importers.keys()].filter((dir) => !packages.includes(dir))
    expect(stale).toEqual([])
  })

  it('导入器包依赖核心包是写进锁文件的（v2.23.0 漏掉的那一条）', () => {
    expect(importers.get('packages/importers')?.dependencies?.['@autobom/core']).toBe('workspace:*')
    expect(declared('packages/importers').dependencies?.['@autobom/core']).toBe('workspace:*')
  })
})
