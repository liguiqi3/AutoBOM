import type { Dirent } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import path from 'node:path'

import { isSupportedWorkbookExtension } from '@autobom/importers/shared/workbook-support'

// 示例 BOM：示例目录（默认是仓库根目录的 samples/bom，里面是随公开仓库提供的虚构示例，由 pnpm samples:build 生成）里
// 可以拿来试导入的工作簿。上传页「用示例文件试一试」从这里取清单，再把选中的那份文件交给正常的上传流程；这里只读文件系统，不碰业务模块。
// 清单 samples.json 放在示例目录里：recommended 是置顶的几份（带说明），excludeDirs / exclude 是不列出的目录与路径片段。
// 自己的样本（真实业务数据，不随公开仓库提供）用 AUTOBOM_SAMPLE_BOM_DIR 指过去：清单与目录都不存在时这一块不出

export type BomSample = {
  // 相对路径的 base64url：接口地址里用它指代一份文件，解码后必须能在清单里原样找到
  id: string
  // 相对示例目录的路径，统一用 /
  relPath: string
  file: string
  // 所在的一级目录；顶层文件是空串
  group: string
  size: number
  recommended: boolean
  // 清单里写的行数（用导入器读出来的），只有置顶的几份有
  rows: number | null
  // 清单里写的说明，中文与英文各一条（它是数据，不进词典）；只有置顶的几份有
  note: string | null
  noteEn: string | null
  // 清单里写了的归属客户名，只有置顶的几份有：这份示例按它的格式解析，上传时该导到这个客户名下；其余是 null
  customer: string | null
}

// seed：pnpm seed:demo 要不要把这份示例预先导进演示环境——open（导入并匹配，留在复核队列里）、reviewed（导入，并把匹配上的行确认掉）、none（不预置）
export type BomSampleSeed = 'open' | 'reviewed' | 'none'

// revisionOf：这一份是清单里哪一份的新版本（清单第 190 节）。pnpm seed:demo 把它归到那个版本所属的项目下；清单里没写、或写的那一份不在清单里时，它就是独立的一份
export type BomSampleManifestEntry = { file: string; customer: string | null; rows: number | null; note: string | null; noteEn: string | null; seed: BomSampleSeed; revisionOf?: string }

export type BomSampleManifest = { recommended: BomSampleManifestEntry[]; excludeDirs: string[]; exclude: string[] }

export const BOM_SAMPLES_MANIFEST = 'samples.json'
export const SAMPLE_BOM_DIR_ENV = 'AUTOBOM_SAMPLE_BOM_DIR'
const CACHE_MS = 60_000
// 目录最多往下走四层：样本按「专题 / 客户 / 负责人 / 板子」归档，最深的一批在第三层目录里
const MAX_DEPTH = 4

const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const XLSM_TYPE = 'application/vnd.ms-excel.sheet.macroEnabled.12'

type CacheEntry = { at: number; samples: BomSample[] }
const cache = new Map<string, CacheEntry>()

// 运行时 process.cwd() 是 apps/web，仓库根目录是上两级；示例目录随镜像走（samples/ 不在 .dockerignore 里）
export const bomSamplesDir = () => path.resolve(process.env[SAMPLE_BOM_DIR_ENV] || path.join(process.cwd(), '..', '..', 'samples', 'bom'))

const toPosix = (value: string) => value.split(path.sep).join('/')
// 清单里写的路径可能在 Windows 上写成了反斜杠：不管在哪个系统上解析，都当成斜杠
// （toPosix 只换本系统的分隔符，在 Linux 上留着反斜杠）
const manifestPath = (value: string) => value.split(/[\\/]+/).join('/')

export const encodeBomSampleId = (relPath: string): string => Buffer.from(relPath, 'utf8').toString('base64url')

// 解码后再编码必须与原来相同：base64url 解码会悄悄丢掉不合法的字符，别让两个不同的地址指到同一份文件
export const decodeBomSampleId = (id: string): string => {
  const decoded = Buffer.from(id, 'base64url').toString('utf8')
  return encodeBomSampleId(decoded) === id ? decoded : ''
}

export const bomSampleContentType = (filename: string) => (path.extname(filename).toLowerCase() === '.xlsm' ? XLSM_TYPE : XLSX_TYPE)

const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value.trim() : null)

// 清单读不到、不是合法 JSON 或结构不对时按空清单处理：示例照样能列出，只是没有置顶与排除
export const parseBomSampleManifest = (raw: string): BomSampleManifest => {
  const empty: BomSampleManifest = { recommended: [], excludeDirs: [], exclude: [] }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return empty
  }
  if (typeof parsed !== 'object' || parsed === null) return empty
  const source = parsed as Record<string, unknown>
  const strings = (value: unknown): string[] => (Array.isArray(value) ? value.map(text).filter((item): item is string => item !== null) : [])
  const seeds: BomSampleSeed[] = ['open', 'reviewed', 'none']
  const recommended = Array.isArray(source.recommended)
    ? source.recommended
        .map((item): BomSampleManifestEntry | null => {
          const file = text((item as Record<string, unknown> | null)?.file)
          if (!file) return null
          const record = item as Record<string, unknown>
          const rows = typeof record.rows === 'number' && Number.isFinite(record.rows) ? record.rows : null
          const seed = text(record.seed)
          const revisionOf = text(record.revisionOf)
          return {
            file: manifestPath(file),
            customer: text(record.customer),
            rows,
            note: text(record.note),
            noteEn: text(record.noteEn),
            seed: seed && seeds.includes(seed as BomSampleSeed) ? (seed as BomSampleSeed) : 'none',
            ...(revisionOf ? { revisionOf: manifestPath(revisionOf) } : {}),
          }
        })
        .filter((item): item is BomSampleManifestEntry => item !== null)
    : []
  return { recommended, excludeDirs: strings(source.excludeDirs), exclude: strings(source.exclude) }
}

const loadManifest = async (dir: string): Promise<BomSampleManifest> => {
  const raw = await readFile(path.join(dir, BOM_SAMPLES_MANIFEST), 'utf8').catch(() => '')
  return raw ? parseBomSampleManifest(raw) : { recommended: [], excludeDirs: [], exclude: [] }
}

const walk = async (dir: string, folder: string, depth: number, manifest: BomSampleManifest): Promise<BomSample[]> => {
  // 目录不存在或读不了时按没有示例处理
  const entries = await readdir(folder, { withFileTypes: true }).catch(() => [] as Dirent[])
  const out: BomSample[] = []
  for (const entry of entries) {
    // Office 打开工作簿时留下的锁文件与隐藏文件不是示例
    if (entry.name.startsWith('~$') || entry.name.startsWith('.')) continue
    const full = path.join(folder, entry.name)
    if (entry.isDirectory()) {
      if (depth < MAX_DEPTH && !manifest.excludeDirs.includes(entry.name)) out.push(...(await walk(dir, full, depth + 1, manifest)))
      continue
    }
    // 不跟符号链接：清单里的每一项都必须是目录里真实存在的普通文件
    if (!entry.isFile() || !isSupportedWorkbookExtension(entry.name)) continue
    const relPath = toPosix(path.relative(dir, full))
    if (manifest.exclude.some((part) => relPath.includes(part))) continue
    const info = await stat(full).catch(() => null)
    if (!info) continue
    out.push({
      id: encodeBomSampleId(relPath),
      relPath,
      file: entry.name,
      group: relPath.includes('/') ? relPath.slice(0, relPath.indexOf('/')) : '',
      size: info.size,
      recommended: false,
      rows: null,
      note: null,
      noteEn: null,
      customer: null,
    })
  }
  return out
}

// 示例清单：置顶的几份按清单里的顺序排在前面，其余按路径排序。结果缓存一分钟（目录很大时不必每个请求都扫一遍）
export const listBomSamples = async (options: { refresh?: boolean; dir?: string } = {}): Promise<BomSample[]> => {
  const dir = path.resolve(options.dir ?? bomSamplesDir())
  const cached = cache.get(dir)
  if (!options.refresh && cached && Date.now() - cached.at < CACHE_MS) return cached.samples

  const manifest = await loadManifest(dir)
  const found = await walk(dir, dir, 0, manifest)
  // 置顶的顺序照清单；清单里列了、目录里没有的那一条不占位
  const rank = new Map<string, number>()
  for (const entry of manifest.recommended) {
    const sample = found.find((item) => item.relPath === entry.file)
    if (!sample) continue
    sample.recommended = true
    sample.rows = entry.rows
    sample.note = entry.note
    sample.noteEn = entry.noteEn
    sample.customer = entry.customer
    rank.set(entry.file, rank.size)
  }
  const orderOf = (sample: BomSample) => (sample.recommended ? (rank.get(sample.relPath) ?? 0) : Number.MAX_SAFE_INTEGER)
  const byPath = (a: BomSample, b: BomSample) => (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0)
  const samples = [...found].sort((a, b) => Number(b.recommended) - Number(a.recommended) || orderOf(a) - orderOf(b) || byPath(a, b))
  cache.set(dir, { at: Date.now(), samples })
  return samples
}

export const resetBomSampleCache = () => cache.clear()

// 示例的说明只有中文与英文两种文字：中文界面取中文，其余语言取英文，没写英文的退回中文
export const bomSampleNote = (sample: Pick<BomSample, 'note' | 'noteEn'>, locale: string): string | null =>
  locale.toLowerCase().startsWith('zh') ? sample.note : (sample.noteEn ?? sample.note)

// 给 pnpm seed:demo 用：清单里置顶的每一条，连同它在示例目录里的位置。目录或清单不存在时是空的
export const readBomSampleManifest = async (options: { dir?: string } = {}): Promise<{ dir: string; entries: Array<BomSampleManifestEntry & { absolutePath: string }> }> => {
  const dir = path.resolve(options.dir ?? bomSamplesDir())
  const manifest = await loadManifest(dir)
  return {
    dir,
    entries: manifest.recommended.map((entry) => ({ ...entry, absolutePath: path.resolve(dir, ...entry.file.split('/')) })),
  }
}

// 按地址里的 id 找一份示例：只认清单里有的文件，所以不可能指到示例目录之外
export const findBomSample = async (id: string, options: { refresh?: boolean; dir?: string } = {}): Promise<BomSample | null> => {
  const relPath = decodeBomSampleId(id)
  if (!relPath) return null
  return (await listBomSamples(options)).find((sample) => sample.relPath === relPath) ?? null
}

export const readBomSample = async (sample: BomSample, options: { dir?: string } = {}): Promise<{ buffer: Buffer; contentType: string; filename: string }> => {
  const dir = path.resolve(options.dir ?? bomSamplesDir())
  const absolute = path.resolve(dir, ...sample.relPath.split('/'))
  // 清单里的路径都是目录里扫出来的；这一条是给调用方传了自造的 relPath 时兜底
  if (!absolute.startsWith(dir + path.sep)) throw new Error('示例文件不在示例目录里。')
  const buffer = await readFile(absolute)
  return { buffer, contentType: bomSampleContentType(sample.file), filename: sample.file }
}
