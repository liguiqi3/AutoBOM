import { readFileSync } from 'node:fs'
import path from 'node:path'

// 应用版本（package.json 的 version），读一次留着。系统诊断、指标端点与意外错误的落库（lib/errors/record.ts）都用它。
// 单独放一个文件：错误出口那一侧只要这一个数，不该把系统诊断的整张依赖图带过去
let cachedVersion: string | undefined

export const readAppVersion = (): string => {
  if (cachedVersion) return cachedVersion
  try {
    const pkg = JSON.parse(readFileSync(path.join(process.cwd(), 'package.json'), 'utf8')) as { version?: string }
    cachedVersion = pkg.version || 'unknown'
  } catch {
    cachedVersion = 'unknown'
  }
  return cachedVersion
}
