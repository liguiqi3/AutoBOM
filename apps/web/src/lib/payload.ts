import { getPayload, type SanitizedConfig } from 'payload'

// 配置在第一次用到时才加载，不在顶层静态引入。
// 这份文件被各个业务模块的服务引用，而 payload.config 又引用全部业务模块的集合配置——顶层引入的话，
// 哪个模块先被加载，配置就在那个模块初始化到一半时被求值，取它的导出会得到
// 「Cannot access 'X' before initialization」（按不同顺序加载各模块的入口时复现过，见 architecture.test.ts）。
// 改成用到时再加载之后，配置只在第一次请求、任务或脚本真正要连 Payload 时求值一次，那时各模块都已加载完
let configPromise: Promise<SanitizedConfig> | null = null

const loadConfig = (): Promise<SanitizedConfig> => {
  configPromise ??= import('@/payload.config').then((module) => module.default)
  return configPromise
}

export const getPayloadClient = async () => getPayload({ config: await loadConfig() })
