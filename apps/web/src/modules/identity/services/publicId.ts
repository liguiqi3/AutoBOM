import { randomBytes } from 'crypto'

// 用户 ID（publicId）：建号时生成、唯一、不可改。个人资料页与「我的 API 用量」页上显示、可复制，
// 给使用者一个不暴露邮箱与手机号的对外标识（资料这一轮的需求：用户数据至少要有用户 ID）。
// 字符集是大写 base32 去掉易混的 I、L、O、U（Crockford 式），U 开头 + 8 位：`U` + [0-9A-HJ-NP-TV-Z]{8}。
// 生成放在用户集合的 beforeChange（create）钩子里（见 collections/Users.ts），撞号（唯一约束）重试三次

// 32 个字符：0-9 + A-Z 去掉 I、L、O、U（22 个字母）
export const PUBLIC_ID_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

export const PUBLIC_ID_LENGTH = 8
// 校验口径与生成一致：U 开头 + 8 位上面的字符集（区段 A-H、J-K、M-N、P-T、V-Z 把 I、L、O、U 都避开）
export const PUBLIC_ID_PATTERN = /^U[0-9A-HJ-KM-NP-TV-Z]{8}$/

// 随机源给一位字符的序号（0–31）。默认用 crypto 的随机字节；测试里可注入固定的序列
export type PublicIdRandom = (alphabetSize: number) => number

// 32 是 2 的幂：一个随机字节的低 5 位正好均匀落在 0–31，没有模偏差
const defaultRandom: PublicIdRandom = () => randomBytes(1)[0] & 31

// 生成一个候选：不查库、不抛错（查重与重试在调用方）
export const generatePublicId = (random: PublicIdRandom = defaultRandom): string => {
  let id = 'U'
  for (let index = 0; index < PUBLIC_ID_LENGTH; index += 1) {
    id += PUBLIC_ID_ALPHABET[random(PUBLIC_ID_ALPHABET.length)]
  }
  return id
}

// 校验：格式对了才算。迁移回填的核对与测试共用
export const isValidPublicId = (value: unknown): boolean => typeof value === 'string' && PUBLIC_ID_PATTERN.test(value)
