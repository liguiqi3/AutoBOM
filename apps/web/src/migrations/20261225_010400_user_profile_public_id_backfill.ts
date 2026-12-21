import { MigrateDownArgs, MigrateUpArgs, sql } from '@payloadcms/db-postgres'

// 用户 ID 的存量回填（接着 20261225_010300_user_profile 的结构迁移，数据修正单独一条）：已有账号补上 public_id。
// 取值规则与服务里的一致（modules/identity/services/publicId.ts）：U + 8 位大写 base32（字符集去掉 I、L、O、U）。
// 这里用 SQL 从 md5(id) 推导：md5 的每对十六进制位合成一个字节，取低 5 位（&31，32 是 2 的幂、均匀）从字符集里取字符。
// 推导值由 id 唯一决定：同一个账号重跑得到同一个 ID；不同账号在 32^8 的空间里撞上的概率可以忽略，
// 万一撞上唯一索引会让迁移报错停下（不是悄悄重复），再跑一次也不会好——那就手工改这一行的来源数据
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    UPDATE "users" u SET "public_id" = gen.pid
    FROM (
      SELECT src.id,
             'U' || string_agg(alphabet.ch, '' ORDER BY n) AS pid
        FROM "users" src
        CROSS JOIN LATERAL (SELECT md5(src.id::text) AS digest) d
        CROSS JOIN GENERATE_SERIES(1, 8) AS n
        CROSS JOIN LATERAL (
          SELECT (string_to_array('0123456789ABCDEFGHJKMNPQRSTVWXYZ', NULL))[
            (
              (
                (position(substr(d.digest, n * 2 - 1, 1) IN '0123456789abcdef') - 1) * 16
                + (position(substr(d.digest, n * 2, 1) IN '0123456789abcdef') - 1)
              ) & 31
            ) + 1
          ] AS ch
        ) alphabet
       WHERE src.public_id IS NULL
       GROUP BY src.id, d.digest
    ) gen
    WHERE u.id = gen.id
  `)
}

export async function down({ db }: MigrateDownArgs): Promise<void> {
  // 结构迁移建列时全是空值，回填的每一行都退回空；回退到结构迁移之前时列会一起删掉
  await db.execute(sql`
    UPDATE "users" SET "public_id" = NULL WHERE "public_id" IS NOT NULL;
  `)
}
