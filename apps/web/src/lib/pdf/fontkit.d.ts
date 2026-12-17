// fontkit 3.0 不带类型声明，这里只声明本目录用到的几个：打开字体、按码位取字与宽度。
// 名字与 fontkit 的公开接口一致（升级 fontkit 之后对一遍）；加载时会读 familyName 这些字段，对不上去用例会失败
declare module 'fontkit' {
  export interface FontkitGlyph {
    id: number
    codePoints: number[]
    advanceWidth: number
  }

  export interface FontkitFont {
    unitsPerEm: number
    ascent: number
    descent: number
    lineGap: number
    familyName: string
    subfamilyName: string
    version: string
    numGlyphs: number
    hasGlyphForCodePoint(codePoint: number): boolean
    glyphForCodePoint(codePoint: number): FontkitGlyph
  }

  export function openSync(filename: string, postscriptName?: string): FontkitFont
  export function create(buffer: Buffer | Uint8Array, postscriptName?: string): FontkitFont
}
