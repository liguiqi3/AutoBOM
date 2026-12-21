import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { describe, expect, it } from 'vitest'

import { oversizeLimitMessage, refsLimitMessage, SOLDER_MAX_FILE_BYTES, SOLDER_MAX_REFS } from './limits'
import { parseBomFile, probePickAndPlace } from './parse'

// 上传入口把守的守护（清单第 198 节 P2-5 / P2-1 的正反两面）：
//   * 两句超限文案逐字钉住常量——接口报错按中文原文精确匹配登记，改了上限或文案而不改登记，这里会红；
//   * 路由源码里 413 / 422 的把守分支都在，超限文案走 oversizeLimitMessage（路由不再各写一份「10 MB」），
//     把把守删掉或改坏上限，这里或集成用例会红（接口级行为用例在 tests/int/solderBoards.int.spec.ts）；
//   * 上传表单的 accept 与解析器支持面互相钉住：accept 清单里每个扩展名解析器都认，表单不认的
//     .xls 解析器也不认，表单源码里的 accept 数组逐字比对——改任何一边不带另一边都会红。

// 源码按 process.cwd()（vitest 的运行根 apps/web）定位：jsdom 环境下 import.meta.url 不是 file:
// 协议，fileURLToPath 会抛 TypeError，wiredText.test.ts 与 viewerTemplate.test.ts 用的是同一套写法
const routeSource = (): string => readFileSync(resolve(process.cwd(), 'src/app/api/solder/boards/route.ts'), 'utf8')
const formSource = (): string => readFileSync(resolve(process.cwd(), 'src/app/(workbench)/solder/SolderUploadForm.tsx'), 'utf8')

describe('焊接上传的两句超限文案与把守常量', () => {
  it('单文件上限是 10 MB，超限文案的 MB 数由常量算出', () => {
    expect(SOLDER_MAX_FILE_BYTES).toBe(10 * 1024 * 1024)
    expect(oversizeLimitMessage('pnp.txt')).toBe('文件超过大小限制（10 MB）：pnp.txt。')
  })

  it('位号上限是 20,000，超限文案逐字与接口报错的登记键一致', () => {
    expect(SOLDER_MAX_REFS).toBe(20_000)
    expect(refsLimitMessage()).toBe('位号总数超过上限（20,000 个），请拆分板子后再上传。')
  })

  it('路由把守都在：超限 413 走 oversizeLimitMessage，空文件 422；路由里不再写死 10 MB', () => {
    const source = routeSource()
    expect(source).toContain('jsonError(oversizeLimitMessage(')
    expect(source).toContain('413')
    expect(source).toContain('上传文件为空')
    expect(source).toContain('422')
    expect(source).not.toContain('10 MB')
  })
})

describe('上传表单的 accept 与解析器支持面一致', () => {
  // 内容随便给：这里只核对扩展名认不认（内容坏了也是别的报错，不是「不支持的扩展名」）
  const bytes = Buffer.from('Designator,Mid X,Mid Y,Layer,Rotation,Comment\nR1,1,2,Top,0,10k\n', 'utf8')

  it('accept 里的每个扩展名解析器都认（.xlsm 与 .xlsx 同一路）', async () => {
    for (const ext of ['csv', 'txt', 'xlsx', 'xlsm']) {
      const probe = await probePickAndPlace(`pnp.${ext}`, bytes)
      expect(probe.reason ?? '', `贴装坐标 .${ext}`).not.toContain('不支持的贴片坐标文件扩展名')
      // BOM 一侧没有 probe：认不出的扩展名才抛「不支持的焊接 BOM 文件扩展名」，认得的即使内容坏了也是别的报错
      const bomError = await parseBomFile({ buffer: bytes, fileName: `bom.${ext}` }).then(
        () => null,
        (error: unknown) => error as { message?: string },
      )
      expect(String(bomError?.message ?? ''), `焊接 BOM .${ext}`).not.toContain('不支持的焊接 BOM 文件扩展名')
    }
  })

  it('反例：表单不认的 .xls 解析器也不认（贴装坐标与焊接 BOM 各一条）', async () => {
    const probe = await probePickAndPlace('pnp.xls', bytes)
    expect(probe.matched).toBe(false)
    expect(probe.reason).toContain('不支持的贴片坐标文件扩展名')
    await expect(parseBomFile({ buffer: bytes, fileName: 'bom.xls' })).rejects.toMatchObject({
      status: 422,
      message: expect.stringContaining('不支持的焊接 BOM 文件扩展名'),
    })
  })

  it('表单源码里的 accept 逐字对齐支持面（改任何一边，这里会红）', () => {
    // 第 202 节起四个文件字段共用表单里的 filePicker 小函数，accept 以参数传入（accept: '...'），逐个列出来比对
    const accepts = [...formSource().matchAll(/accept:\s*'([^']+)'/g)].map((match) => match[1])
    expect(accepts).toEqual([
      '.csv,.txt,.xlsx,.xlsm,text/plain,text/csv',
      '.csv,.txt,.xlsx,.xlsm',
      '.dxf',
      '.html,.htm',
    ])
  })
})
