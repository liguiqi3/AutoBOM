import { getPayload } from 'payload'
import config from '../../src/payload.config.js'

const sourceHash = 'e2e-import-job-hash'
const storageKey = 'e2e/import-job-fixture.xlsx'

export async function seedImportJob(): Promise<string> {
  const payload = await getPayload({ config })

  await payload.delete({
    collection: 'import-jobs',
    where: { sourceHash: { equals: sourceHash } },
    overrideAccess: true,
  })
  await payload.delete({
    collection: 'stored-files',
    where: { storageKey: { equals: storageKey } },
    overrideAccess: true,
  })

  const storedFile = await payload.create({
    collection: 'stored-files',
    data: {
      filename: 'import-job-fixture.xlsx',
      originalFilename: 'import-job-fixture.xlsx',
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      size: 128,
      sha256: sourceHash,
      storageKey,
      bucket: 'autobom',
      sourceType: 'bom',
    },
    overrideAccess: true,
  })

  const job = await payload.create({
    collection: 'import-jobs',
    data: {
      jobType: 'bom_import',
      sourceFile: storedFile.id,
      sourceHash,
      status: 'failed',
      stagingStats: { valid: 0, invalid: 1 },
      finalStats: { rowCount: 0 },
      errorDetails: { message: 'fixture failure' },
      retryCount: 1,
      rollbackable: true,
    },
    overrideAccess: true,
  })

  return job.id
}

export async function cleanupImportJob(): Promise<void> {
  const payload = await getPayload({ config })
  await payload.delete({
    collection: 'import-jobs',
    where: { sourceHash: { equals: sourceHash } },
    overrideAccess: true,
  })
  await payload.delete({
    collection: 'stored-files',
    where: { storageKey: { equals: storageKey } },
    overrideAccess: true,
  })
}
