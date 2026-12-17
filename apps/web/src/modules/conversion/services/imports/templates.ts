import { buildPriceTemplate } from '@autobom/importers'

// 有模板可下载的后台导入类型：模板由导入器按表头与示例行现生成，里面没有业务数据。
// 下载入口在后台数据导入栏（ImportUpload），接口是 GET /api/admin/imports/template?type=<类型>
const IMPORT_TEMPLATES = {
  price_import: () => buildPriceTemplate().xlsx.writeBuffer(),
} as const

export type TemplateImportType = keyof typeof IMPORT_TEMPLATES

export const isTemplateImportType = (type: string): type is TemplateImportType => type in IMPORT_TEMPLATES

// 生成某个类型的模板（.xlsx 的字节）；没有模板的类型返回 null
export const getImportTemplate = async (type: string): Promise<Buffer | null> => {
  if (!isTemplateImportType(type)) return null
  return Buffer.from(await IMPORT_TEMPLATES[type]())
}
