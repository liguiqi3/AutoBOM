// 正则规则的长度上限只是基本的输入约束，回溯风险由实测把关（lib/regex/performance）。
// 库里一个遗留算子长 2716 个字符，上限取 4000 以保证既有规则在复制、合并草稿时仍能通过校验。
// 无依赖：集合配置（服务端）与页面组件（浏览器端）都要用
export const PATTERN_LIMITS = { flags: 8, name: 120, pattern: 4000 } as const

// 每个用户最多可维护的个人规则数：个人规则会在该用户上传的每一行 BOM 上执行，数量需要有上限
export const PERSONAL_RULE_LIMIT = 50
