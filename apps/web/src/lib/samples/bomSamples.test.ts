import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import {
  BOM_SAMPLES_MANIFEST,
  bomSampleContentType,
  bomSampleNote,
  bomSamplesDir,
  decodeBomSampleId,
  encodeBomSampleId,
  findBomSample,
  listBomSamples,
  parseBomSampleManifest,
  readBomSample,
  resetBomSampleCache,
} from './bomSamples'

// 示例 BOM 清单：置顶的排在最前并带说明，其余按路径排序；锁文件、不支持的扩展名、排除项不出现；
// 地址里的 id 只能指到清单里的文件，读文件时不能越过示例目录
const dirs: string[] = []
const makeDir = () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'autobom-samples-'))
  dirs.push(dir)
  return dir
}
const put = (root: string, relPath: string, content = 'x') => {
  const full = path.join(root, ...relPath.split('/'))
  mkdirSync(path.dirname(full), { recursive: true })
  writeFileSync(full, content)
}

afterEach(() => {
  resetBomSampleCache()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const manifest = {
  recommended: [
    { file: '推荐 B.xlsx', customer: 'DEMO', rows: 12, note: '说明文字', noteEn: 'A note in English' },
    { file: '不存在.xlsx', customer: null, rows: null, note: null },
  ],
  excludeDirs: ['备份'],
  exclude: ['final_output'],
}

const seed = (root: string) => {
  put(root, 'b 客户.xlsx')
  put(root, 'a 客户.xlsm')
  put(root, '推荐 B.xlsx', 'recommended-bytes')
  put(root, '旧格式.xls')
  put(root, '~$锁文件.xlsx')
  put(root, '.隐藏.xlsx')
  put(root, 'final_output_test.xlsx')
  put(root, '子目录/inner.xlsx', 'inner-bytes')
  put(root, '子目录/深层/more.xlsx')
  put(root, '子目录/再深一层/三层的.xlsx')
  put(root, '子目录/二层/三层/四层/五层/六层的.xlsx')
  put(root, '备份/dup.xlsx')
  writeFileSync(path.join(root, BOM_SAMPLES_MANIFEST), JSON.stringify(manifest), 'utf8')
}

// 仓库里随公开仓库提供的虚构示例包。不读环境变量：环境变量可能把示例目录指到自己的样本目录去
const repoSamplesDir = path.resolve(process.cwd(), '..', '..', 'samples', 'bom')

describe('示例 BOM 清单', () => {
  it('置顶的排在最前并带说明，其余按路径排序；锁文件、隐藏文件、不支持的扩展名、排除项与太深的目录不出现', async () => {
    const dir = makeDir()
    seed(dir)
    const samples = await listBomSamples({ dir })
    expect(samples.map((sample) => sample.relPath)).toEqual([
      '推荐 B.xlsx',
      'a 客户.xlsm',
      'b 客户.xlsx',
      '子目录/inner.xlsx',
      '子目录/再深一层/三层的.xlsx',
      '子目录/深层/more.xlsx',
    ])
    // 置顶的带说明与清单里写的归属客户名；没置顶的两样都没有
    expect(samples[0]).toMatchObject({ recommended: true, note: '说明文字', noteEn: 'A note in English', customer: 'DEMO', group: '', file: '推荐 B.xlsx', size: 'recommended-bytes'.length })
    expect(samples[1]).toMatchObject({ recommended: false, note: null, noteEn: null, customer: null })
    // 清单里列了、目录里没有的文件不出现，也不报错
    expect(samples.some((sample) => sample.relPath === '不存在.xlsx')).toBe(false)
    expect(samples[3]?.group).toBe('子目录')
    expect(samples.every((sample) => sample.recommended === sample.relPath.startsWith('推荐'))).toBe(true)
  })

  it('没有清单文件时照样列出，只是没有置顶与排除', async () => {
    const dir = makeDir()
    put(dir, '一份.xlsx')
    put(dir, '备份/另一份.xlsx')
    const samples = await listBomSamples({ dir })
    expect(samples.map((sample) => sample.relPath)).toEqual(['一份.xlsx', '备份/另一份.xlsx'])
    expect(samples.every((sample) => !sample.recommended && sample.note === null)).toBe(true)
  })

  it('目录不存在时清单为空', async () => {
    expect(await listBomSamples({ dir: path.join(os.tmpdir(), 'autobom-samples-missing-dir') })).toEqual([])
  })

  it('清单缓存一分钟，refresh 可以绕过', async () => {
    const dir = makeDir()
    put(dir, '第一份.xlsx')
    expect((await listBomSamples({ dir })).length).toBe(1)
    put(dir, '第二份.xlsx')
    expect((await listBomSamples({ dir })).length).toBe(1)
    expect((await listBomSamples({ dir, refresh: true })).length).toBe(2)
    resetBomSampleCache()
    expect((await listBomSamples({ dir })).length).toBe(2)
  })

  it('地址里的 id 只能指到清单里的文件：编不出的、被改过的、目录里没有的一律找不到', async () => {
    const dir = makeDir()
    seed(dir)
    const inside = await findBomSample(encodeBomSampleId('子目录/inner.xlsx'), { dir })
    expect(inside?.relPath).toBe('子目录/inner.xlsx')
    // 仓库里的其它文件：不在清单里
    expect(await findBomSample(encodeBomSampleId('../package.json'), { dir })).toBeNull()
    expect(await findBomSample(encodeBomSampleId('旧格式.xls'), { dir })).toBeNull()
    // 不合法的 base64url：解码后再编码与原来不同
    expect(decodeBomSampleId('不是合法的 id')).toBe('')
    expect(await findBomSample('不是合法的 id', { dir })).toBeNull()
    expect(await findBomSample('', { dir })).toBeNull()
  })

  it('读出来的字节与文件一致，类型按扩展名给；自造的路径不能越过示例目录', async () => {
    const dir = makeDir()
    seed(dir)
    const inner = await findBomSample(encodeBomSampleId('子目录/inner.xlsx'), { dir })
    if (!inner) throw new Error('示例应当找得到')
    const read = await readBomSample(inner, { dir })
    expect(read.buffer.toString('utf8')).toBe('inner-bytes')
    expect(read.contentType).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    expect(read.filename).toBe('inner.xlsx')
    expect(bomSampleContentType('宏.xlsm')).toBe('application/vnd.ms-excel.sheet.macroEnabled.12')
    await expect(readBomSample({ ...inner, relPath: '../outside.xlsx' }, { dir })).rejects.toThrow('示例目录')
  })

  it('清单解析：不是 JSON、结构不对、字段缺失时退回空值，不抛错', () => {
    expect(parseBomSampleManifest('')).toEqual({ recommended: [], excludeDirs: [], exclude: [] })
    expect(parseBomSampleManifest('{')).toEqual({ recommended: [], excludeDirs: [], exclude: [] })
    expect(parseBomSampleManifest('[]')).toEqual({ recommended: [], excludeDirs: [], exclude: [] })
    expect(parseBomSampleManifest(JSON.stringify({ recommended: [{ file: 1 }, { note: '没有文件名' }, { file: 'a\\b.xlsx', rows: '12', noteEn: '   ' }, { file: 'c.xlsx', seed: 'reviewed', noteEn: 'in English' }, { file: 'd.xlsx', seed: '乱写' }], excludeDirs: 'x', exclude: [null, 3, 'ok'] }))).toEqual({
      recommended: [
        { file: 'a/b.xlsx', customer: null, rows: null, note: null, noteEn: null, seed: 'none' },
        { file: 'c.xlsx', customer: null, rows: null, note: null, noteEn: 'in English', seed: 'reviewed' },
        { file: 'd.xlsx', customer: null, rows: null, note: null, noteEn: null, seed: 'none' },
      ],
      excludeDirs: [],
      exclude: ['ok'],
    })
  })

  it('示例的说明按界面语言挑：中文取中文，其余语言取英文，没写英文的退回中文', () => {
    const both = { note: '中文说明', noteEn: 'English note' }
    const zhOnly = { note: '只有中文', noteEn: null }
    expect(bomSampleNote(both, 'zh')).toBe('中文说明')
    expect(bomSampleNote(both, 'zh-TW')).toBe('中文说明')
    expect(bomSampleNote(both, 'en')).toBe('English note')
    expect(bomSampleNote(both, 'fr')).toBe('English note')
    expect(bomSampleNote(zhOnly, 'en')).toBe('只有中文')
    expect(bomSampleNote({ note: null, noteEn: null }, 'en')).toBeNull()
  })

  it('默认的示例目录是仓库里的示例包 samples/bom，环境变量可以改', () => {
    const saved = process.env.AUTOBOM_SAMPLE_BOM_DIR
    try {
      delete process.env.AUTOBOM_SAMPLE_BOM_DIR
      expect(bomSamplesDir().replace(/\\/g, '/').endsWith('/samples/bom')).toBe(true)
      process.env.AUTOBOM_SAMPLE_BOM_DIR = path.join(os.tmpdir(), 'elsewhere')
      expect(bomSamplesDir()).toBe(path.join(os.tmpdir(), 'elsewhere'))
    } finally {
      if (saved === undefined) delete process.env.AUTOBOM_SAMPLE_BOM_DIR
      else process.env.AUTOBOM_SAMPLE_BOM_DIR = saved
    }
  })

  // 仓库里的示例包：置顶的几份都在目录里、带行数、归属客户与两种文字的说明，排除项都没有列出；
  // 留着不预置的那一份（seed 为 none）也在清单里——上传页靠清单里的归属客户切客户，不在清单里就只能挂在别的客户名下导入
  it('仓库里示例包的清单文件：置顶的几份都在目录里、带行数、归属客户与两种文字的说明', async () => {
    const dir = repoSamplesDir
    const manifest = parseBomSampleManifest(readFileSync(path.join(dir, BOM_SAMPLES_MANIFEST), 'utf8'))
    expect(manifest.recommended.length, '清单里要有置顶的示例').toBeGreaterThan(0)
    const samples = await listBomSamples({ dir, refresh: true })
    // 置顶的顺序照清单；清单里列了、目录里没有的那一条不占位——所以每一条置顶的都要真的在目录里
    const recommendedFiles = manifest.recommended.map((entry) => entry.file)
    expect(samples.filter((sample) => sample.recommended).map((sample) => sample.relPath)).toEqual(recommendedFiles)
    // 清单里排除的目录、文件与路径片段都没有列出
    for (const part of [...manifest.excludeDirs, ...manifest.exclude]) {
      expect(samples.some((sample) => sample.relPath.includes(part)), `排除项被列出：${part}`).toBe(false)
    }
    // 不预置的置顶示例也写了归属客户（pnpm seed:demo 据此把这位客户建出来放进试用账号的范围）
    const notSeeded = manifest.recommended.filter((entry) => entry.seed === 'none')
    expect(notSeeded.length, '留一份给试用的人自己导').toBeGreaterThan(0)
    for (const entry of notSeeded) expect(entry.customer, entry.file).toBeTruthy()
    // 置顶的每一份都写了行数、归属客户与中英两种文字的说明（英文界面的在线演示页要靠它，不然整页英文里夹着一句中文）
    for (const sample of samples) {
      if (!sample.recommended) continue
      expect(sample.rows, sample.relPath).toBeGreaterThan(0)
      expect(sample.customer, sample.relPath).toBeTruthy()
      expect(sample.note, sample.relPath).toBeTruthy()
      expect(sample.noteEn, sample.relPath).toBeTruthy()
      expect(bomSampleNote(sample, 'en'), sample.relPath).toBe(sample.noteEn)
    }
  })
})
