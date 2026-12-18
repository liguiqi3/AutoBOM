import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

// Local API 的多字段排序要写成数组：sort: ['-isDefault', 'name']。
// 写成一个字符串（sort: '-isDefault,name'）时 Local API 不按逗号拆开（只有 REST 接口拆），适配器把它当成一个字段路径去找，
// 找不到就把整个排序悄悄丢掉、退回按创建时间倒序——不报错，列表的先后就是错的；拿它翻页时还会漏行或重行。
// 2026-12-18 量到的：导入配置列表「默认优先」没有生效（默认的那一份排在第 2 位）；导出 Worker 按 'rowNo,id' 翻页，
// 同一时刻写入的 2,100 行漏了第 501 行、另一行重复出现。改成数组之后两处都对。
// 这条守护按文本扫 src 下的 .ts / .tsx（测试文件除外）：sort 的值是带逗号的一个字符串就报出来，出现即失败。
// 查不到的写法：排序的字段名是拼出来的（变量、模板字符串）

const root = path.join(process.cwd(), 'src')
const pattern = /\bsort:\s*(['"])-?[A-Za-z_][A-Za-z0-9_.]*(?:,-?[A-Za-z_][A-Za-z0-9_.]*)+\1/g

const listSources = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const file = path.join(dir, name)
    return statSync(file).isDirectory() ? listSources(file) : /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [file] : []
  })

describe('Local API 的多字段排序写成数组', () => {
  it("源码里没有把几个字段写成一个字符串的排序（sort: 'a,b'）", () => {
    const offenders: string[] = []
    for (const file of listSources(root)) {
      for (const match of readFileSync(file, 'utf8').matchAll(pattern)) offenders.push(`${path.relative(root, file).split(path.sep).join('/')}: ${match[0]}`)
    }
    expect(offenders).toEqual([])
  })

  it('守护认得出这种写法，也不误伤单字段与数组', () => {
    const hits = (source: string) => [...source.matchAll(pattern)].map((match) => match[0])
    expect(hits("find({ sort: '-isDefault,name' })")).toEqual(["sort: '-isDefault,name'"])
    expect(hits('find({ sort: "createdAt,-id" })')).toEqual(['sort: "createdAt,-id"'])
    expect(hits('find({ sort: "rank,id" })')).toEqual(['sort: "rank,id"'])
    expect(hits("find({ sort: 'rowNo' })")).toEqual([])
    expect(hits("find({ sort: '-createdAt' })")).toEqual([])
    expect(hits("find({ sort: ['-isDefault', 'name'] })")).toEqual([])
    expect(hits('find({ sort: [`row.${field}`, "id"] })')).toEqual([])
  })
})
