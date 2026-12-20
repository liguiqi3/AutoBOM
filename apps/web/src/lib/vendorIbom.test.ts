import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

// 查看器上游文件（InteractiveHtmlBom v2.12.0）的守护：入库文件与 NOTICE.md 里的哈希逐一对上。
// 上游文件要一个字节不改——要改行为就改我们自己的模板（modules/solder/services/viewerTemplate.ts），
// 或者在查看器页面里额外加载一份我们的样式与桥接脚本。
const VENDOR_DIR = path.resolve(import.meta.dirname, '../../public/vendor/ibom-v2.12.0')

// 与 apps/web/scripts/vendor-ibom.mjs 里 FILES 同一份清单（脚本重写 NOTICE，用例核对结果，两边保持一致）
const FILES = ['ibom.html', 'ibom.js', 'render.js', 'util.js', 'split.js', 'table-util.js', 'pep.js', 'lz-string.js', 'ibom.css', 'LICENSE'] as const

describe('InteractiveHtmlBom 上游文件的入库守护', () => {
  const notice = readFileSync(path.join(VENDOR_DIR, 'NOTICE.md'), 'utf8')

  it.each(FILES)('%s 与 NOTICE.md 里的 SHA-256 一致', (name) => {
    const expected = new RegExp(`\\| \\\`${name}\\\` \\| [^|]+ \\| \\\`([0-9a-f]{64})\\\` \\|`).exec(notice)?.[1]
    expect(expected, `NOTICE.md 里没有 ${name} 的哈希`).toBeTruthy()
    const actual = createHash('sha256').update(readFileSync(path.join(VENDOR_DIR, name))).digest('hex')
    expect(actual).toBe(expected)
  })

  it('NOTICE.md 覆盖了目录里的全部文件（没有私改出来的多余人库文件）', () => {
    const listed = [...notice.matchAll(/^\| `([^`]+)` \| [^|]+ \| `[0-9a-f]{64}` \|$/gm)].map((match) => match[1])
    expect(listed.sort()).toEqual([...FILES].sort())
  })

  it('LICENSE 是 MIT 许可证全文', () => {
    expect(readFileSync(path.join(VENDOR_DIR, 'LICENSE'), 'utf8')).toContain('Permission is hereby granted, free of charge')
  })
})
