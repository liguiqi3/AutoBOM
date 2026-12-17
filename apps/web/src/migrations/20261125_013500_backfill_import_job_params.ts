import { MigrateDownArgs, MigrateUpArgs, sql } from '@payloadcms/db-postgres'

// 回填导入任务的上传参数（数据迁移）：BOM 导入完成时，worker 用暂存汇总整体覆盖了 staging_stats，
// 把上传时写入的 customerId、importProfileId、排列、匹配模式冲掉了。受影响的有三处：
// 普通用户的工作台统计（今日导入、最近导入任务）与下载鉴权按 staging_stats.customerId 判断客户，全部落空；
// 「重新解析」从上一个任务继承排列与导入配置，会悄悄退回默认值。
// 这里用任务对应的匹配运行把客户补回去，排列与匹配模式取 final_stats.conversionMode；只补缺失的行，可重复执行。
export async function up({ db }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
    update import_jobs j
    set staging_stats = coalesce(j.staging_stats, '{}'::jsonb) || jsonb_build_object(
      'customerId', m.customer_id::text,
      'importProfileId', case
        when j.final_stats -> 'importProfile' ->> 'source' = 'explicit' then j.final_stats -> 'importProfile' ->> 'id'
        else null
      end,
      'arrangement', coalesce(j.final_stats -> 'conversionMode' ->> 'arrangement', '列'),
      'matchMode', coalesce(j.final_stats -> 'conversionMode' ->> 'matchMode', '性能优先'),
      'needGearQuery', coalesce((j.final_stats -> 'conversionMode' ->> 'needGearQuery')::boolean, false)
    )
    from matching_runs m
    where j.job_type = 'bom_import'
      and j.final_stats ->> 'matchingRun' ~ '^[0-9a-fA-F-]{36}$'
      and (j.final_stats ->> 'matchingRun')::uuid = m.id
      and not (coalesce(j.staging_stats, '{}'::jsonb) ? 'customerId')
  `)
}

// 回填的是本应保留的业务数据：回滚不删除
export async function down(_args: MigrateDownArgs): Promise<void> {}
