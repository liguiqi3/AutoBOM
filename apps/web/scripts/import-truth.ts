import 'dotenv/config'

import path from 'path'

import { requireArg } from './args'
import { importTruthFromCli } from './lib/truthImport'

// CLI 薄封装：核心逻辑在 scripts/lib/truthImport.ts，可以被测试直接调用
console.log(JSON.stringify(await importTruthFromCli(path.resolve(requireArg('file')))))
process.exit(0)
