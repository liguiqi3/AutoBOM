// 生成虚构示例数据包：pnpm samples:build（在 apps/web 下跑）。
// 把仓库根目录 samples/ 里的物料库、真值表、示例 BOM 与示例清单按代码重新写一遍：内容只由代码决定，
// 客户、制造商、料号都是编的；同一台机器上重新生成，工作簿逐字节相同，内容没变时仓库里的文件不会跟着变。
// 自检过两遍（src/lib/samples/samplePack/selfCheck.ts）：写文件之前按定义查一遍；写完之后用导入器把工作簿读回来再查一遍，
// 第二遍带着导入器真实的处理（空格子往下填充等），定义与读出来的必须一致。
// 工作簿先写进系统临时目录，两遍自检都过了才搬进 samples/：任何一遍不过就报错退出，samples/ 下的文件一个都不动。
// 清单里的行数不是数出来的，是用导入器读生成好的工作簿数出来的，与上传后导进来的一样。
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import type { BomNormalizedRow, NormalizedRecord } from '@autobom/importers'
import { bomImporter } from '@autobom/importers'

import { buildSampleWorkbooks, workbookBytes } from '../src/lib/samples/samplePack/build'
import { buildBomSamples, buildMaterialCatalog, buildSampleManifest, buildTruthRows, checkSamplePack, checkWrittenSamplePack, FICTION_CUSTOMERS, manifestText, normalizeSampleBom } from '../src/lib/samples/samplePack/index'

// 在 apps/web 下运行时，仓库根目录是上两级
const root = path.resolve(process.cwd(), '..', '..')
const target = path.join(root, 'samples')
const MANIFEST = 'bom/samples.json'

const main = async () => {
  const catalog = buildMaterialCatalog()
  const samples = buildBomSamples(catalog)
  // 第一遍：按定义查。不过就停在这里，还没有写任何文件
  checkSamplePack(catalog, samples)

  const staging = await mkdtemp(path.join(os.tmpdir(), 'autobom-samples-'))
  try {
    const workbooks: Array<{ file: string; bytes: Buffer }> = []
    for (const { file, workbook } of buildSampleWorkbooks()) {
      const bytes = await workbookBytes(workbook)
      workbooks.push({ file, bytes })
      const full = path.join(staging, file)
      await mkdir(path.dirname(full), { recursive: true })
      await writeFile(full, bytes)
    }

    // 第二遍：用导入器读一遍写好的工作簿（带着介质算子读，与真实导入写进行上的提示一致）。行数、校验结果与每一行的内容就是上传后看到的那样
    const written: Array<{ file: string; records: NormalizedRecord<BomNormalizedRow>[] }> = []
    for (const sample of samples) {
      const records = normalizeSampleBom(await bomImporter.parse(path.join(staging, 'bom', sample.file)))
      written.push({ file: sample.file, records })
    }
    checkWrittenSamplePack(catalog, samples, (file) => written.find((entry) => entry.file === file)?.records ?? [])

    // 两遍都过了才搬进仓库。字节没变的文件不重写：内容没变时，仓库里的文件与它们的时间都不动
    const manifest = manifestText(buildSampleManifest(samples, (file) => written.find((entry) => entry.file === file)?.records.length ?? 0))
    for (const { file, bytes } of [...workbooks, { file: MANIFEST, bytes: Buffer.from(manifest, 'utf8') }]) {
      const full = path.join(target, file)
      if ((await readFile(full).catch(() => null))?.equals(bytes)) continue
      await mkdir(path.dirname(full), { recursive: true })
      await writeFile(full, bytes)
    }

    console.log(
      JSON.stringify(
        {
          target,
          materials: catalog.length,
          truth: buildTruthRows(FICTION_CUSTOMERS.map((customer) => customer.name)).length,
          boms: written.map((entry) => ({ file: entry.file, rows: entry.records.length })),
        },
        null,
        2,
      ),
    )
  } finally {
    await rm(staging, { recursive: true, force: true })
  }
}

main()
  .then(() => process.exit(0))
  .catch((error: unknown) => {
    console.error(error)
    process.exit(1)
  })
