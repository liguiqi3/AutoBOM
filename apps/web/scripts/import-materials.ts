import 'dotenv/config'

import path from 'path'

import { requireArg } from './args'
import { importMaterialsFromCli } from './lib/materialsImport'

// CLI 薄封装：与 import:materials:fast 是同一套实现（按物料编码 upsert，重复导入不产生重复物料），
// 仅任务结果里的 mode 标记不同
console.log(JSON.stringify(await importMaterialsFromCli(path.resolve(requireArg('file')), 'pg-upsert'), null, 2))
process.exit(0)
