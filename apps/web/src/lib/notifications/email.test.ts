import { afterEach, describe, expect, it } from 'vitest'

import { appUrl, emailLink, emailParagraph, emailText, publicAppUrl } from './email'

// 邮件里的小片段：文字转义、链接只指向本应用、对外地址在运行时读取

afterEach(() => {
  delete process.env.PAYLOAD_SERVER_URL
})

describe('邮件片段', () => {
  it('文字一律转义，包成一段', () => {
    expect(emailText('<b a="1">&x</b>')).toBe('&lt;b a=&quot;1&quot;&gt;&amp;x&lt;/b&gt;')
    expect(emailParagraph('a<b')).toBe('<p style="margin:0 0 8px">a&lt;b</p>')
  })

  it('对外地址取 PAYLOAD_SERVER_URL，去掉末尾的斜杠；没配置时按本机地址', () => {
    process.env.PAYLOAD_SERVER_URL = 'https://bom.example.com/'
    expect(publicAppUrl()).toBe('https://bom.example.com')
    expect(appUrl('/bom/1')).toBe('https://bom.example.com/bom/1')
    expect(appUrl('review')).toBe('https://bom.example.com/review')
    delete process.env.PAYLOAD_SERVER_URL
    expect(publicAppUrl()).toBe('http://localhost:3000')
  })

  it('链接只指向本应用的地址；指向别处的不生成', () => {
    process.env.PAYLOAD_SERVER_URL = 'https://bom.example.com'
    expect(emailLink('https://bom.example.com/bom/1?x=1', '打开')).toBe('<p style="margin:8px 0 0"><a href="https://bom.example.com/bom/1?x=1">打开</a></p>')
    expect(emailLink('https://evil.example.com/bom/1', '打开')).toBe('')
    expect(emailLink('https://bom.example.com.evil.example/', '打开')).toBe('')
  })
})
