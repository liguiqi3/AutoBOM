// 真值签名工具：签名字符串是匹配期的唯一依据（simpleMatcher 按前缀 like 查询），
// 所有写入路径（导入器 / API / 页面表单）必须经由这里构建，保证格式一致：
//   客户名|位号RE|类别|封装   （空段过滤，见 packages/importers truth-records normalize）
export type TruthSignatureParts = {
  customerName: string
  refdesPattern: string
  category: string
  packageName: string
}

export const parseTruthSignature = (signature: string | null | undefined): Partial<TruthSignatureParts> => {
  const parts = String(signature || '')
    .split('|')
    .map((part) => part.trim())
  return {
    customerName: parts[0] || '',
    refdesPattern: parts[1] || '',
    category: parts[2] || '',
    packageName: parts[3] || '',
  }
}

export const buildTruthSignature = (parts: Partial<TruthSignatureParts>): string =>
  [parts.customerName, parts.refdesPattern, parts.category, parts.packageName]
    .map((value) => String(value || '').trim())
    .filter(Boolean)
    .join('|')
