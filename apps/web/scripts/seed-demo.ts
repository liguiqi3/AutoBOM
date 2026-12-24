import 'dotenv/config'

import { readFile } from 'node:fs/promises'
import path from 'node:path'

import { demoCredentials } from '../src/lib/demo/account'
import { getPayloadClient } from '../src/lib/payload'
import { readBomSampleManifest } from '../src/lib/samples/bomSamples'
import { DEMO_LIBRARIES } from '../src/lib/samples/samplePack/demoLibraries'
import { applyUsageMock, syncMaterialUsages } from '../src/modules/materials'
import { type DemoBom, seedDemo } from './lib/demoSeed'

// 演示数据：pnpm seed:demo。给在线演示与本地试用准备一个「已经有数据」的环境，逻辑在 scripts/lib/demoSeed.ts。
//   试用账号（AUTOBOM_DEMO_EMAIL / AUTOBOM_DEMO_PASSWORD，没设时是默认值）→ 演示客户与项目
//   → 规则（json/ 下三个旧规则库合并成一个已发布版本）、物料库、真值表（仓库里随公开仓库提供的虚构示例包 samples/）
//   → 示例 BOM：示例清单 samples/bom/samples.json 里标了要预置的几份，客户取清单里的 customer，一份 BOM 一个演示项目
//     （清单里写了 revisionOf 的那一份是某个版本的新版本，归到它的项目下）；
//     清单里写了客户但不预置的示例（多料号的 IO 板）只把它的客户建出来，放进试用账号的客户范围
// 四个位置都可以用环境变量改成自己的文件：AUTOBOM_SAMPLE_BOM_DIR、AUTOBOM_RULES_DIR、AUTOBOM_MATERIALS_FILE、AUTOBOM_TRUTH_FILE
// （自己的样本是真实业务数据，不随公开仓库提供，本地放回 test_bom/ 与仓库根目录的两个 xlsx 再指过去）
// 幂等，重复执行不产生重复数据；耗时主要在物料库（第一次导入）与 BOM 的匹配。
// 演示数据只该在专门做演示的库里跑：合并后的规则版本会发布出去，成为匹配采用的版本
const root = path.resolve(process.cwd(), '../..')

const asciiCode = (value: string) => value.toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-+|-+$/g, '')

const main = async () => {
  const payload = await getPayloadClient()
  const credentials = demoCredentials()

  const manifest = await readBomSampleManifest()
  // 清单里写了归属客户的示例，客户都要建出来（不预置的那一份也算）：上传页选用示例时要把客户切到它名下，试用账号的范围里得先有它
  const customers: Array<{ name: string; code: string }> = []
  const boms: DemoBom[] = []
  manifest.entries.forEach((entry, index) => {
    if (!entry.customer) return
    const code = `DEMO-${asciiCode(entry.customer) || `C${index + 1}`}`
    if (!customers.some((customer) => customer.code === code)) customers.push({ name: entry.customer, code })
    if (entry.seed === 'none') return
    const filename = path.basename(entry.file)
    // 项目名直接用文件名（不带扩展名）：演示数据是数据，不跟着界面语言变，所以不在这里写某一种语言的「演示项目」字样
    // 清单里写了它是哪一份的新版本（revisionOf，清单第 190 节）时归到那一份的项目下：换版对比按「同一个客户、同一个项目」找版本对。
    // 项目的编号按它在清单里的位置编，所以新示例要加在清单末尾：已经预置过的库里再跑一次，原来的项目不会变
    const revision = entry.revisionOf ? manifest.entries.find((other) => other.file === entry.revisionOf) : undefined
    const owner = revision ?? entry
    const base = path.basename(owner.file, path.extname(owner.file))
    boms.push({
      file: entry.absolutePath,
      label: filename,
      customer: { name: entry.customer, code },
      project: { name: base, code: `DEMO-P${manifest.entries.indexOf(owner) + 1}` },
      review: entry.seed,
    })
  })
  if (manifest.entries.length === 0) console.error(`[seed:demo] 示例目录里没有清单（${manifest.dir}），不预置示例 BOM`)

  // 演示账号的两个自建物料库（清单第 206 节）：读示例数据包里生成好的两份工作簿（samples/libraries/，由 samples:build 生成）。
  // 运行时不在进程里生成工作簿：生产镜像只装运行依赖，生成工作簿用的 jszip 不在里面（v2.33.0 上线后补跑 seed:demo 时撞到）
  const libraries: Array<{ name: string; description: string; filename: string; bytes: Buffer }> = []
  for (const spec of DEMO_LIBRARIES) {
    const bytes = await readFile(path.join(root, 'samples', spec.file)).catch(() => null)
    if (!bytes) {
      console.error(`[seed:demo] 演示物料库工作簿不存在，跳过：${spec.file}`)
      continue
    }
    libraries.push({ name: spec.name, description: spec.description, filename: path.basename(spec.file), bytes })
  }

  const result = await seedDemo({
    payload,
    email: credentials.email,
    password: credentials.password,
    customers,
    boms,
    ruleFiles: ['base_class.json', 'Package_All_Lib.json', 'base_patterns.json'].map((name) =>
      path.join(process.env.AUTOBOM_RULES_DIR || path.join(root, 'json'), name),
    ),
    materialsFile: process.env.AUTOBOM_MATERIALS_FILE || path.join(root, 'samples', 'materials.xlsx'),
    truthFile: process.env.AUTOBOM_TRUTH_FILE || path.join(root, 'samples', 'truth-table.xlsx'),
    // 试用账号自己的两个物料库（清单第 206 节）：演示「我的物料库」、上传页选库与自建库匹配
    libraries,
  })
  console.log(
    JSON.stringify(
      {
        demoEmail: result.account.email,
        // 口令不在这里回显：它来自环境变量 AUTOBOM_DEMO_PASSWORD，没设时是 lib/demo/account.ts 里的默认值
        account: result.account,
        ruleVersion: result.ruleVersion,
        boms: result.boms,
        libraries: result.libraries,
        durationsMs: result.durationsMs,
      },
      null,
      2,
    ),
  )

  // 物料复用的演示数据（清单第 196 节，需求 R3）：先把示例 BOM 确认过的料按复核结论推导成使用现状，
  // 再对演示客户与示例 BOM 用到的物料里入选的那一部分（按物料 ID 的散列，约四成）补几条虚构的复用日志（source mock）；
  // 重跑时不再入选的会撤掉。两步都可重复运行
  const usageSync = await syncMaterialUsages(payload)
  const usageMock = await applyUsageMock(payload, { now: new Date() })
  console.log(JSON.stringify({ usageSync, usageMock }, null, 2))
}

main()
  .then(() => process.exit(0))
  .catch((error: unknown) => {
    console.error(error)
    process.exit(1)
  })
