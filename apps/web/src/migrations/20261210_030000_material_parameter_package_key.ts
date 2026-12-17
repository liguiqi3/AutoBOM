import { MigrateDownArgs, MigrateUpArgs, sql } from '@payloadcms/db-postgres'

// 物料参数的封装键（material_parameters 加一列 package_key，varchar，带索引）：封装的归一键，匹配按键比封装——
// 只差大小写与分隔符的写法（SOT-23 与 SOT23、sod323 与 SOD-323）是同一个封装，「尺寸码 + 厚度码」（0603_06）按尺寸码算。
// 原始值 package 原样保留。存量的键在这里回填；之后的记录由集合的钩子与物料库整份导入写入。
//
// 键的算法是 @autobom/core 的 packageKeyOf 的冻结副本：迁移一经发布不再随应用代码演进。以后改了算法要配一条新的迁移重新回填。

const SEPARATORS = /[\s\-_]+/g
const LEADING_OR_TRAILING_SEPARATORS = /^[\s\-_]+|[\s\-_]+$/g
const SIZE_CODE_WITH_THICKNESS = /^(\d{4})(?:[\s\-_]+\d+(?:\.\d+)?)?$/
const NO_PACKAGE = new Set(['NOPACKAGE', 'N/A', 'NA', 'NONE', 'NULL', 'N.V.', '数据缺失', '无', '0'])
const HAS_LETTER_OR_DIGIT = /[\p{L}\p{N}]/u

const packageKeyOf = (value: unknown): string => {
  let key = String(value ?? '').trim().toUpperCase()
  if (!key) return ''
  key = key.replace(LEADING_OR_TRAILING_SEPARATORS, '')
  const sized = SIZE_CODE_WITH_THICKNESS.exec(key)
  if (sized) return sized[1]
  key = key.replace(SEPARATORS, '')
  if (!HAS_LETTER_OR_DIGIT.test(key)) return ''
  return NO_PACKAGE.has(key) ? '' : key
}

type ParameterRow = { id: string; package: string | null }

export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    ALTER TABLE "material_parameters" ADD COLUMN "package_key" varchar;
  `)
  await db.execute(sql`
    CREATE INDEX "material_parameters_package_key_idx" ON "material_parameters" USING btree ("package_key");
  `)

  // 按 id 游标分批回填：每一批读出封装、算好键，再整批写回
  const batchSize = 5000
  let lastId = '00000000-0000-0000-0000-000000000000'
  for (;;) {
    const batch = (await db.execute(sql`
      select id, package from material_parameters
      where id > ${lastId}::uuid order by id limit ${batchSize}
    `)).rows as ParameterRow[]
    if (batch.length === 0) return
    const fills = JSON.stringify(batch.map((row) => ({ id: row.id, key: packageKeyOf(row.package) })))
    await db.execute(sql`
      update material_parameters as parameter set package_key = fills.key
      from jsonb_to_recordset(${fills}::jsonb) as fills(id uuid, key varchar)
      where parameter.id = fills.id
    `)
    lastId = batch[batch.length - 1].id
  }
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
    DROP INDEX IF EXISTS "material_parameters_package_key_idx";
  `)
  await db.execute(sql`
    ALTER TABLE "material_parameters" DROP COLUMN IF EXISTS "package_key";
  `)
}
