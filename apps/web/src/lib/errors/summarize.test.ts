import { describe, expect, it } from 'vitest'

import { ERROR_MESSAGE_MAX, ERROR_STACK_MAX, redactSecrets, requestContextOf, summarizeError } from './summarize'

// 意外错误的摘要（清单第 141 节）：落库之前压成定长的几段并抹掉口令；请求只留方法与路径
describe('意外错误的摘要', () => {
  describe('抹掉口令', () => {
    it('连接串里的口令', () => {
      expect(redactSecrets('connect failed: postgres://autobom:s3cret@db:5432/autobom')).toBe('connect failed: postgres://autobom:***@db:5432/autobom')
      expect(redactSecrets('redis://:hunter2@redis:6379')).toBe('redis://:***@redis:6379')
      expect(redactSecrets('mongodb+srv://user%40x:p%40ss@cluster.example')).toBe('mongodb+srv://user%40x:***@cluster.example')
      expect(redactSecrets('https://Autobom:S3cret@minio.example:9000/bucket')).toBe('https://Autobom:***@minio.example:9000/bucket')
    })

    it('键值里的口令：等号、冒号、带引号的 JSON、带引号的取值', () => {
      expect(redactSecrets('password=hunter2&user=autobom')).toBe('password=***&user=autobom')
      expect(redactSecrets('{"password": "hunter2 and more", "host": "db"}')).toBe('{"password": "***", "host": "db"}')
      expect(redactSecrets(`{'api_key': 'it has "quotes" and spaces'}`)).toBe(`{'api_key': '***'}`)
      expect(redactSecrets('api_key: "sk-live-1234567890"')).toBe('api_key: "***"')
      expect(redactSecrets('signingSecret=wh-abcdef')).toBe('signingSecret=***')
      expect(redactSecrets('client_secret: s3cret, grant_type: code')).toBe('client_secret: ***, grant_type: code')
      expect(redactSecrets('数据库口令：abc123')).toBe('数据库口令：***')
      expect(redactSecrets('access_token=eyJhbGciOi.x.y&scope=read')).toBe('access_token=***&scope=read')
      expect(redactSecrets('Authorization: Basic dXNlcjpwYXNz')).toBe('Authorization: ***')
    })

    it('取值末尾多出来的右括号是句子的标点，不跟着口令一起抹掉；口令里成对的括号照抹', () => {
      expect(redactSecrets('connect failed (password=hunter2)')).toBe('connect failed (password=***)')
      expect(redactSecrets('connect failed (password=hunter2)) done')).toBe('connect failed (password=***)) done')
      expect(redactSecrets('password=pa(ss)')).toBe('password=***')
      expect(redactSecrets('(password=hunter2')).toBe('(password=***')
    })

    it('Bearer 令牌与请求头里的 cookie', () => {
      // Bearer 后面的令牌先抹掉，Authorization 那一条再把剩下的方式与取值一起抹掉
      expect(redactSecrets('upstream said 401 for Authorization: Bearer eyJhbGciOi.y.z')).toBe('upstream said 401 for Authorization: ***')
      expect(redactSecrets('Cookie: payload-token=abc.DEF-123')).toBe('Cookie: ***')
      expect(redactSecrets('Set-Cookie: payload-token=abc; Path=/; HttpOnly')).toBe('Set-Cookie: ***; Path=/; HttpOnly')
      expect(redactSecrets('{"authorization": "Bearer eyJhbGciOi.y.z"}')).toBe('{"authorization": "***"}')
    })

    it('没有口令的文字原样留着', () => {
      const plain = 'relation "rule_versions" does not exist (code 42P01), query was SELECT 1'
      expect(redactSecrets(plain)).toBe(plain)
      expect(redactSecrets('CSRF token missing')).toBe('CSRF token missing')
      expect(redactSecrets('https://example.com/a?b=c@d')).toBe('https://example.com/a?b=c@d')
    })
  })

  describe('错误对象压成四段', () => {
    it('Error：名称、原因、代码（有才记）、调用栈', () => {
      const summary = summarizeError(Object.assign(new Error('duplicate key value violates unique constraint'), { code: '23505' }))
      expect(summary.name).toBe('Error')
      expect(summary.message).toBe('duplicate key value violates unique constraint')
      expect(summary.code).toBe('23505')
      expect(String(summary.stack)).toContain('duplicate key value violates unique constraint')
      expect(String(summary.stack)).not.toContain('\r')
    })

    it('不是 Error 的值：字符串、带 message 的对象、别的对象、空值', () => {
      expect(summarizeError('plain string')).toMatchObject({ name: 'string', message: 'plain string', code: null, stack: null })
      expect(summarizeError({ message: 'boom', status: 200 })).toMatchObject({ name: 'object', message: 'boom', stack: null })
      // 没有原因文字的对象只记键名，不展开取值
      expect(summarizeError({ status: 503, secret: 'do-not-store' }).message).toBe('[object] keys: status,secret')
      expect(summarizeError(undefined)).toMatchObject({ name: 'undefined', message: 'undefined', stack: null })
      expect(summarizeError(null).name).toBe('null')
    })

    it('原因与调用栈里的口令也抹掉', () => {
      const error = new Error('connect postgres://autobom:s3cret@db/autobom failed')
      const summary = summarizeError(error)
      expect(summary.message).toBe('connect postgres://autobom:***@db/autobom failed')
      expect(String(summary.stack)).not.toContain('s3cret')
    })

    it('多行压成一行，超长的截断并留省略号', () => {
      const long = 'x'.repeat(ERROR_MESSAGE_MAX + 50)
      const summary = summarizeError(new Error(`first line\nsecond\t line ${long}`))
      expect(summary.message).not.toContain('\n')
      expect(summary.message.startsWith('first line second line xxx')).toBe(true)
      expect(summary.message).toHaveLength(ERROR_MESSAGE_MAX)
      expect(summary.message.endsWith('…')).toBe(true)
      expect(summarizeError(new Error('m')).message).toBe('m')
    })

    it('调用栈至多留 ERROR_STACK_MAX 个字符', () => {
      const error = new Error('deep')
      const longStack = `${'    at frame (file.ts:1:1)\n'.repeat(300)}${error.stack ?? ''}`
      const summary = summarizeError(Object.assign(error, { stack: longStack }))
      expect(summary.stack).toHaveLength(ERROR_STACK_MAX)
      expect(summary.stack?.endsWith('…')).toBe(true)
    })
  })

  describe('请求只要方法与路径', () => {
    it('方法名大写，路径不带查询串', () => {
      const context = requestContextOf(new Request('https://autobom.example/api/bom/123/export?token=abc&format=xlsx', { method: 'post' }))
      expect(context).toEqual({ method: 'POST', path: '/api/bom/123/export' })
    })

    it('超长的路径截断，读不出地址时按没有处理', () => {
      const long = requestContextOf(new Request(`https://autobom.example/api/${'a'.repeat(400)}`))
      expect(long.path).toHaveLength(200)
      expect(long.path?.endsWith('…')).toBe(true)
      expect(requestContextOf({ url: 'not a url', method: 'GET' } as unknown as Request)).toEqual({ method: 'GET', path: null })
    })
  })
})
