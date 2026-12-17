# -*- coding: utf-8 -*-


def post_init_hook(env):
    """装完之后补上 Odoo 17 专有的两个定时任务字段。

    17 的 ir.cron 有 numbercall（默认 1，只跑一次）和 doall（停机期间错过的次数要不要补跑）；18 把这两个字段删掉了
    （不限次数、不补跑）。数据文件两版共用一份，写了 17 专有的字段 18 装不上（Invalid field 'numbercall'，
    2026-12-05 在真实的 18.0 上装出来就是这个错），所以只在有这个字段的版本上写。
    """
    cron_model = env["ir.cron"]
    if "numbercall" not in cron_model._fields:
        return
    env.ref("autobom_plm_connector.ir_cron_autobom_apply_pending").write({"numbercall": -1, "doall": False})
