import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

// instrumentation.ts 里的运行时判断是必须的，不是可有可无的样板（2026-12-04 实测）：Next 把这个文件按 Node 与 Edge
// 两个运行时各编译一份，process.env.NEXT_RUNTIME 在编译期被换成常量，Edge 那份因此把整段分支消掉、不会去打包
// node:diagnostics_channel。去掉判断后开发模式（next dev --webpack）的 Edge 编译报「Unhandled scheme:
// node:diagnostics_channel」，服务起不来；而生产构建（Turbopack）、单元与集成用例、生产模式的端到端全都发现不了。
// 这里按源码的结构守住它：判断必须在，动态引入必须落在判断里面，顶层不能有静态引入
describe('instrumentation.ts', () => {
  const source = readFileSync(path.join(process.cwd(), 'src/instrumentation.ts'), 'utf8')
  const register = source.slice(source.indexOf('export async function register()'))

  it('register 只在 Node 运行时安装采集：动态引入与安装都落在 NEXT_RUNTIME 的判断里面', () => {
    expect(register, '要有 export async function register()').not.toEqual('')
    // 写 !== 'edge' 或 === 'nodejs' 都行（编译期都会被折成常量）
    const guard = /if \(process\.env\.NEXT_RUNTIME (?:!== ['"]edge['"]|=== ['"]nodejs['"])\) \{/.exec(register)
    expect(guard, 'register 里要有 process.env.NEXT_RUNTIME 的运行时判断').not.toBeNull()
    // 判断之后紧跟的就是引入与安装，中间不夹别的语句（注释除外）
    const block = register.slice(guard!.index + guard![0].length)
    expect(block).toMatch(/^\s*(\/\/[^\n]*\n\s*)*const \{ installHttpMetrics \} = await import\('@\/lib\/metrics\/http'\)\s*installHttpMetrics\(\)\s*\}/)
  })

  it('顶层没有静态引入：启动路径上只能是动态引入，不把 BullMQ 或 Payload 配置拖进来', () => {
    expect(source).not.toMatch(/^import /m)
  })
})
