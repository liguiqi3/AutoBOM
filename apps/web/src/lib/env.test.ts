import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { ALLOW_DEFAULT_PASSWORD_ENV, ADMIN_EMAIL_ENV, ADMIN_PASSWORD_ENV } from '@/lib/auth/defaultAdmin'
import { DEMO_EMAIL_ENV, DEMO_PASSWORD_ENV, DEMO_PUBLIC_ENV } from '@/lib/demo/account'
import { SAMPLE_BOM_DIR_ENV } from '@/lib/samples/bomSamples'
import { USAGE_TIME_ZONE_ENV_KEY, usageTimeZoneFromEnv } from '@/lib/utils/datetime'

import { assertRequiredEnv } from './env'

// 启动时的环境变量校验（P2-06）：必需项缺失直接报错，部署相关的可选项缺失给出可读的警告
describe('环境变量启动校验', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it('缺少必需项时报错，并点名缺的是哪几个', () => {
    vi.stubEnv('PAYLOAD_SECRET', '')
    vi.stubEnv('DATABASE_URL', '')
    expect(() => assertRequiredEnv()).toThrow(/缺少必需环境变量：PAYLOAD_SECRET、DATABASE_URL/)
  })

  it('生产环境没有配置对外地址时给出警告', () => {
    vi.stubEnv('PAYLOAD_SECRET', 'x'.repeat(32))
    vi.stubEnv('DATABASE_URL', 'postgres://db.example.com/autobom')
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('PAYLOAD_SERVER_URL', '')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)

    assertRequiredEnv()

    const messages = warn.mock.calls.map((call) => String(call[0])).join('\n')
    expect(messages).toMatch(/PAYLOAD_SERVER_URL/)
  })

  // 开放 API 的用量按天统计与每日转化额度按 API_USAGE_TIMEZONE 算自然日（v0.41.0）：
  // 没配用默认值、配对了都不告警；配了 Intl 不认识的名字回退 UTC 并点名原来的写法。
  // 这里钉的是文档里写的名字：v0.41.0 的启动校验读的是另一个拼写（API_USAGE_TIME_ZONE），这条告警一直没有触发过
  it('统计时区写错了给出警告并回退 UTC，没配或配对了不告警', () => {
    vi.stubEnv('PAYLOAD_SECRET', 'x'.repeat(32))
    vi.stubEnv('DATABASE_URL', 'postgres://db.example.com/autobom')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const timezoneWarnings = () =>
      warn.mock.calls.map((call) => String(call[0])).filter((message) => message.includes(USAGE_TIME_ZONE_ENV_KEY))

    vi.stubEnv(USAGE_TIME_ZONE_ENV_KEY, '')
    assertRequiredEnv()
    expect(timezoneWarnings()).toEqual([])

    warn.mockClear()
    vi.stubEnv(USAGE_TIME_ZONE_ENV_KEY, 'Asia/Shanghai')
    assertRequiredEnv()
    expect(timezoneWarnings()).toEqual([])

    warn.mockClear()
    vi.stubEnv(USAGE_TIME_ZONE_ENV_KEY, 'Mars/Olympus_Mons')
    assertRequiredEnv()
    expect(timezoneWarnings()).toHaveLength(1)
    expect(timezoneWarnings()[0]).toMatch(/Mars\/Olympus_Mons/)
    expect(timezoneWarnings()[0]).toMatch(/UTC/)
  })

  // 部署的人照着 .env.example 配：样例里写的名字必须就是服务读的那个，否则配了不生效、也没有任何报错
  it('统计时区的变量名与 .env.example 里写的是同一个', () => {
    const example = readFileSync(path.resolve(process.cwd(), '.env.example'), 'utf8')
    const documented = /#(API_USAGE[A-Z_]*ZONE)=/.exec(example)?.[1]

    expect(documented).toBe(USAGE_TIME_ZONE_ENV_KEY)
    expect(usageTimeZoneFromEnv({ [USAGE_TIME_ZONE_ENV_KEY]: 'Europe/Berlin' })).toEqual({ timeZone: 'Europe/Berlin', source: 'env' })
  })

  // 示例文件与在线演示的变量名同理。在线演示那三个只在服务端读（页面要不要公开试用账号是服务端决定的），
  // 所以也不带 NEXT_PUBLIC_ 前缀——构建期内联的话，部署时再打开开关也不会生效
  it('示例文件与在线演示的变量名与 .env.example 里写的是同一个', () => {
    const example = readFileSync(path.resolve(process.cwd(), '.env.example'), 'utf8')
    const names = [
      SAMPLE_BOM_DIR_ENV,
      DEMO_EMAIL_ENV,
      DEMO_PASSWORD_ENV,
      DEMO_PUBLIC_ENV,
      // pnpm seed:demo 读取规则、物料库与真值表的位置（scripts/seed-demo.ts）
      'AUTOBOM_RULES_DIR',
      'AUTOBOM_MATERIALS_FILE',
      'AUTOBOM_TRUTH_FILE',
    ]
    for (const name of names) expect(example, name).toContain(`#${name}=`)
    expect(names.some((name) => name.startsWith('NEXT_PUBLIC_'))).toBe(false)
  })

  // 初始管理员的三个变量名同理，而且两份样例都要写对：本地照着 apps/web/.env.example 配，
  // 对外的部署照着仓库根目录的 .env.production.example 配（登录接口读 AUTOBOM_ALLOW_DEFAULT_PASSWORD，pnpm seed:dev 读另外两个）
  it('初始管理员的变量名与两份环境变量样例里写的是同一个', () => {
    const files = ['.env.example', '../../.env.production.example']
    const examples = files.map((file) => readFileSync(path.resolve(process.cwd(), file), 'utf8'))
    for (const name of [ADMIN_EMAIL_ENV, ADMIN_PASSWORD_ENV, ALLOW_DEFAULT_PASSWORD_ENV]) {
      for (const [file, example] of files.map((file, index) => [file, examples[index]] as const)) expect(example, `${name} in ${file}`).toContain(`${name}=`)
    }
    // 对外的部署样例里故意不给现成的占位值：忘了改的占位值就是第二个公开的默认口令。
    // 生产环境没设这一项时 pnpm seed:dev 会直接报错，比带着一个人人可猜的口令建出管理员要好
    expect(examples[1]).not.toMatch(new RegExp(`^${ADMIN_PASSWORD_ENV}=.`, 'm'))
  })
})

// NEXT_PUBLIC_ 开头的变量会在构建期被内联进产物：镜像运行时再设置不会生效，而且没有任何报错。
// 本项目的部署变量都只在服务端读取，一律用不带前缀的名字。
// v0.13.0 之前 serverURL 用的就是带前缀的名字，结果生产环境配了对外地址也不生效（跨站请求的来源白名单为空）
describe('部署变量的命名', () => {
  it('源码里不引用 NEXT_PUBLIC_ 开头的环境变量', () => {
    const offenders: string[] = []
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) {
          walk(full)
        } else if (/\.(ts|tsx)$/.test(entry.name) && /process\.env\.NEXT_PUBLIC_/.test(readFileSync(full, 'utf8'))) {
          offenders.push(path.relative(process.cwd(), full))
        }
      }
    }

    walk(path.resolve(process.cwd(), 'src'))

    expect(offenders).toEqual([])
  })
})

// Payload 默认发现数据库不存在就自己建一个空库（开发模式下接着把表结构推进去）：连接串里库名写错不会有任何报错，
// 看上去像「数据全没了」（2026-11-27 一次性副本删掉后跑用例，就留下了一个空库）。
// 数据库一律事先建好：Compose、CI 的服务容器、本地模拟脚本都这么做
describe('数据库连接', () => {
  it('连接串指向不存在的库时启动失败，不自动建库', () => {
    const config = readFileSync(path.resolve(process.cwd(), 'src/payload.config.ts'), 'utf8')
    expect(config).toMatch(/^\s*disableCreateDatabase:\s*true,/m)
  })
})
