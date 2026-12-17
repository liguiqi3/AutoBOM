import 'dotenv/config'

import path from 'path'

import { requireArg } from './args'
import { importMaterialsFromCli } from './lib/materialsImport'

// CLI 薄封装：核心逻辑在 scripts/lib/materialsImport.ts（与 Web 导入 Worker 共用），可以被测试直接调用
console.log(JSON.stringify(await importMaterialsFromCli(path.resolve(requireArg('file')), 'pg-fast-upsert'), null, 2))
process.exit(0)
