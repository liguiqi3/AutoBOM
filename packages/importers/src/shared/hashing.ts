import { createHash } from 'crypto'
import { createReadStream } from 'fs'

export const sha256Buffer = (buffer: Buffer): string => createHash('sha256').update(buffer).digest('hex')

export const sha256File = async (filePath: string): Promise<string> =>
  new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    const stream = createReadStream(filePath)

    stream.on('error', reject)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('end', () => resolve(hash.digest('hex')))
  })
