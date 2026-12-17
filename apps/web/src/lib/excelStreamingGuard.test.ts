import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

// 依赖通告 GHSA-2756-j7rr-9464（unzipper 的 Zip Slip，经 exceljs 带进来的传递依赖）评估后暂不升级，
// 前提是「应用从不走 exceljs 的流式读取」——exceljs 里只有流式读取的那一个文件用到 unzipper。
// 这条守护扫应用与两个共享包的源码：谁开始用流式读取（ExcelJS.stream、WorkbookReader、stream/xlsx），
// 这里就会失败，提醒先重新评估那条通告（记录在文档站「持续集成」一页，审计命令里的 --ignore 跟着改）。

const HERE = import.meta.dirname
const REPO = path.resolve(HERE, '../../../..')
const ROOTS = [path.join(REPO, 'apps/web/src'), path.join(REPO, 'packages/core/src'), path.join(REPO, 'packages/importers/src')]
const SKIP_DIRS = ['node_modules', '.next', 'dist', 'public', 'coverage']
// 流式读取的入口：ExcelJS.stream.xlsx.WorkbookReader / WorkbookWriter，或直接引入 exceljs 的 stream 目录
const STREAMING = /ExcelJS\.stream\b|\bstream\.xlsx\b|\bWorkbookReader\b|\bWorkbookWriter\b|exceljs\/stream/

const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name)
    if (statSync(full).isDirectory()) return SKIP_DIRS.includes(name) ? [] : walk(full)
    return /\.(ts|tsx|mts|mjs|cjs|js)$/.test(name) && !/\.d\.ts$/.test(name) ? [full] : []
  })

describe('exceljs 的流式读取', () => {
  it('应用与共享包的源码都不用它（依赖通告 GHSA-2756-j7rr-9464 暂不升级的前提）', () => {
    const files = ROOTS.filter((root) => existsSync(root)).flatMap(walk)
    const used = files.flatMap((file) =>
      readFileSync(file, 'utf8')
        .split('\n')
        .map((line, index) => ({ file: path.relative(REPO, file).split(path.sep).join('/'), line: index + 1, text: line.trim() }))
        .filter((row) => STREAMING.test(row.text) && !row.text.startsWith('//')),
    )
    expect(used, used.map((row) => `${row.file}:${row.line} ${row.text}`).join('\n')).toEqual([])
    expect(files.length).toBeGreaterThan(100)
  })
})
