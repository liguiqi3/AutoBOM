import 'dotenv/config'

import path from 'path'
import { fileURLToPath } from 'url'

import { getPayloadClient } from '../src/lib/payload'
import { applyLegacyPlan, buildLegacyPlan, verifyLegacyPlan } from '../src/modules/conversion'
import type { LegacyCategory } from '../src/modules/conversion'

const args = new Set(process.argv.slice(2))
const allowedFlags = new Set(['--', '--plan', '--apply', '--verify', '--only', '--root'])
for (const arg of process.argv.slice(2)) {
  if (arg.startsWith('--') && !allowedFlags.has(arg)) throw new Error(`未知参数：${arg}`)
}
const actions = ['--plan', '--apply', '--verify'].filter((flag) => args.has(flag))
if (actions.length > 1) throw new Error('只能选择 --plan、--apply、--verify 中的一种模式。')
const action = actions[0] ?? '--plan'

const valueAfter = (flag: string) => {
  const index = process.argv.indexOf(flag)
  if (index < 0) return undefined
  const value = process.argv[index + 1]
  if (!value || value.startsWith('--')) throw new Error(`${flag} 缺少参数值。`)
  return value
}

const categoryValues = ['customers', 'rules', 'materials', 'truth'] as const
const only = valueAfter('--only')?.split(',').map((value) => value.trim()).filter(Boolean)
if (only && only.length === 0) throw new Error('--only 至少指定一种来源类别。')
if (only?.some((value) => !categoryValues.includes(value as LegacyCategory))) {
  throw new Error(`--only 只接受 ${categoryValues.join(',')}，多个类别以逗号分隔。`)
}
const root = path.resolve(valueAfter('--root') || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..'))

try {
  const plan = await buildLegacyPlan(root, only as LegacyCategory[] | undefined)
  if (action === '--plan') {
    console.log(JSON.stringify({ mode: 'plan', root, sources: plan.map(({ id, category, relativePath, sha256, size, customers }) => ({
      id, category, relativePath, sha256, size, customerCount: customers?.length,
    })) }, null, 2))
  } else {
    const payload = await getPayloadClient()
    if (action === '--apply') {
      const results = await applyLegacyPlan(payload, plan, (result) => console.log(JSON.stringify({ progress: result })))
      const verification = await verifyLegacyPlan(payload, plan)
      console.log(JSON.stringify({ mode: 'apply', results, verification }, null, 2))
      if (!verification.ok) process.exitCode = 1
    } else {
      const verification = await verifyLegacyPlan(payload, plan)
      console.log(JSON.stringify({ mode: 'verify', sources: plan.length, ...verification }, null, 2))
      if (!verification.ok) process.exitCode = 1
    }
  }
} catch (error) {
  console.error(error instanceof Error ? error.stack || error.message : String(error))
  process.exitCode = 1
}

// Payload 数据库连接保持进程存活；CLI 输出完成后显式结束。
process.exit(process.exitCode || 0)
