// 初始管理员账号：pnpm seed:dev 按这两个变量建账号，没设时用下面的默认值。默认口令写在文档里，是公开的——
// 只能在自己的电脑上用。对外的部署（NODE_ENV=production）不允许管理员靠它把门：
//   登录接口拒绝这个口令（不管哪个账号），seed:dev 也不用它建账号、不用它重置口令；
//   写口令的入口（用户集合的钩子、找回密码的接口）同样拒绝，否则设了之后这个账号就进不来了；
//   确实要用的环境（只在内部网络里试用）用 AUTOBOM_ALLOW_DEFAULT_PASSWORD=true 显式放行。
// 变量都只在服务端读取（名字不带 NEXT_PUBLIC_ 前缀，不会在构建期内联）
export const ADMIN_EMAIL_ENV = 'AUTOBOM_ADMIN_EMAIL'
export const ADMIN_PASSWORD_ENV = 'AUTOBOM_ADMIN_PASSWORD'
export const ALLOW_DEFAULT_PASSWORD_ENV = 'AUTOBOM_ALLOW_DEFAULT_PASSWORD'
export const DEFAULT_ADMIN_EMAIL = 'admin@autobom.local'
export const DEFAULT_ADMIN_PASSWORD = 'AutoBOM@123456'

export const isDefaultAdminPassword = (password: unknown): boolean => password === DEFAULT_ADMIN_PASSWORD

// 这个部署允不允许用文档里公开的默认口令。本地开发（NODE_ENV 不是 production）允许；生产要显式放行，且只认小写的 true
export const defaultAdminPasswordAllowed = (env: Record<string, string | undefined> = process.env): boolean =>
  env.NODE_ENV !== 'production' || env[ALLOW_DEFAULT_PASSWORD_ENV] === 'true'

// 这个口令在当前部署里是否被拒绝：是文档里的默认口令，并且没有放行。登录接口与写口令的入口都看它
export const publishedDefaultPasswordRefused = (password: unknown): boolean => isDefaultAdminPassword(password) && !defaultAdminPasswordAllowed()
