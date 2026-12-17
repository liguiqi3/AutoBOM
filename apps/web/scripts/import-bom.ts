import 'dotenv/config'

import path from 'path'

import { bomImporter } from '@autobom/importers'

import { requireArg } from './args'

const file = path.resolve(requireArg('file'))
const customer = requireArg('customer')
const records = bomImporter.validate(bomImporter.normalize(await bomImporter.parse(file)))
const summary = bomImporter.summarize(records)

console.log(JSON.stringify({ file, customer, summary }, null, 2))
