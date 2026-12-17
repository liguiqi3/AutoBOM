import 'dotenv/config'

import { CreateBucketCommand, HeadBucketCommand, S3Client } from '@aws-sdk/client-s3'

// 确保对象存储里存在配置的存储桶（S3_BUCKET，默认 autobom）：已存在就什么都不做。
// 没配置 S3 时应用把文件存在本地目录，不需要建桶，直接退出。
// 适用于任何 S3 兼容服务（RustFS、云厂商对象存储等）。用法：pnpm storage:ensure-bucket
const { S3_ENDPOINT, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY } = process.env
if (!S3_ENDPOINT || !S3_ACCESS_KEY_ID || !S3_SECRET_ACCESS_KEY) {
  console.log('未配置 S3_ENDPOINT / S3_ACCESS_KEY_ID / S3_SECRET_ACCESS_KEY：应用使用本地存储，不需要建桶。')
  process.exit(0)
}

const bucket = process.env.S3_BUCKET || 'autobom'

// S3 的桶名规则：3 到 63 个字符，只能用小写字母、数字、点与连字符，首尾必须是字母或数字。
// 不合规的名字会被对象存储拒绝，而「桶是否存在」这类探测的失败响应没有正文，SDK 只能报出「未知错误」，
// 所以先在本地校验，给出看得懂的提示
if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket)) {
  console.error(
    `S3_BUCKET「${bucket}」不是合法的存储桶名：需要 3 到 63 个字符，只能用小写字母、数字、点与连字符，首尾必须是字母或数字（例如 autobom、autobom-ci）。`,
  )
  process.exit(1)
}

// 客户端配置与应用运行时保持一致（见 src/lib/storage/objectStorage.ts）
const client = new S3Client({
  region: process.env.S3_REGION || 'us-east-1',
  endpoint: S3_ENDPOINT,
  forcePathStyle: process.env.S3_FORCE_PATH_STYLE !== 'false',
  credentials: { accessKeyId: S3_ACCESS_KEY_ID, secretAccessKey: S3_SECRET_ACCESS_KEY },
})

try {
  await client.send(new HeadBucketCommand({ Bucket: bucket }))
  console.log(`存储桶已存在：${bucket}`)
} catch (error) {
  const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode
  // 只有「桶不存在」才建桶
  if (status !== 404) {
    // 探测类请求的失败响应没有正文，错误码读不到，所以把状态码和排查方向写出来
    throw new Error(
      `探测存储桶 ${bucket} 失败（HTTP ${status ?? '无响应'}）。请检查 S3_ENDPOINT 是否可达、S3_ACCESS_KEY_ID / S3_SECRET_ACCESS_KEY 是否正确。`,
    )
  }
  await client.send(new CreateBucketCommand({ Bucket: bucket }))
  console.log(`已创建存储桶：${bucket}`)
} finally {
  client.destroy()
}
