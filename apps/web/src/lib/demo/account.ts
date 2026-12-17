// 在线演示的试用账号。三个变量都只在服务端读取（名字不带 NEXT_PUBLIC_ 前缀，不会在构建期内联，换账号不用重新构建）：
//   AUTOBOM_DEMO_EMAIL / AUTOBOM_DEMO_PASSWORD  试用账号。pnpm seed:demo 按它建账号，没设时用下面的默认值
//   AUTOBOM_DEMO_PUBLIC=true                    官网出现「在线演示」页，并把账号和密码写给访客；不设或不等于 true 就不出现
// 试用账号只有普通用户权限、只看得到演示客户的数据（见 scripts/lib/demoSeed.ts）。口令只放环境变量，不写进任何配置文件或仓库
export const DEMO_EMAIL_ENV = 'AUTOBOM_DEMO_EMAIL'
export const DEMO_PASSWORD_ENV = 'AUTOBOM_DEMO_PASSWORD'
export const DEMO_PUBLIC_ENV = 'AUTOBOM_DEMO_PUBLIC'
export const DEFAULT_DEMO_EMAIL = 'demo@autobom.local'
export const DEFAULT_DEMO_PASSWORD = 'Demo@123456'

export type DemoCredentials = { email: string; password: string }

export const demoCredentials = (env: Record<string, string | undefined> = process.env): DemoCredentials => {
  const email = (env[DEMO_EMAIL_ENV] || '').trim() || DEFAULT_DEMO_EMAIL
  return { email, password: env[DEMO_PASSWORD_ENV] || DEFAULT_DEMO_PASSWORD }
}

// 官网要不要公开试用账号：部署方明确选择公开（AUTOBOM_DEMO_PUBLIC=true）才公开
export const publicDemoAccount = (env: Record<string, string | undefined> = process.env): DemoCredentials | null =>
  env[DEMO_PUBLIC_ENV] === 'true' ? demoCredentials(env) : null

// 这个邮箱是不是公开的试用账号。公开的试用账号不因连续输错口令而被锁：口令本来就写在官网上，锁定保护不了它，
// 只会让别人一输错、所有访客都登不进去（按来源地址的限流照旧）。没打开在线演示时，这个账号和别的账号一样会被锁
export const isPublicDemoAccount = (email: string, env: Record<string, string | undefined> = process.env): boolean => {
  const demo = publicDemoAccount(env)
  return demo !== null && demo.email.trim().toLowerCase() === email.trim().toLowerCase()
}
