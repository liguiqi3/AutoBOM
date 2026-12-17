import 'dotenv/config'

import path from 'path'

import { requireArg } from './args'
import { importRulesFromCli } from './lib/rulesImport'

// CLI 薄封装：核心逻辑在 scripts/lib/rulesImport.ts，可以被测试直接调用
console.log(JSON.stringify(await importRulesFromCli(path.resolve(requireArg('file')))))
process.exit(0)
