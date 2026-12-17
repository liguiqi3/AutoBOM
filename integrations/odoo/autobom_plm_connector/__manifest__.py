# -*- coding: utf-8 -*-
{
    "name": "AutoBOM PLM Connector",
    # 不带 Odoo 主版本前缀（例如 18.0.x.y）：17 只接受 x.y.z 或 17.0.x.y，18 只接受 x.y.z 或 18.0.x.y，
    # 带了别的主版本号在另一版上直接报 invalid manifest、装不上。两版通吃只能写 x.y.z
    # 1.1.1：定时任务定义去掉了 17 专有的 numbercall / doall（写在这里 18 装不上），改在 post_init_hook 里只给 17 补
    # 1.1.2：只更新了描述（补上 1.1.0 起就有的大清单异步转化与写回），代码没有变化
    "version": "1.1.2",
    "category": "Manufacturing/PLM",
    "summary": "Headless BOM standardization and component matching via AutoBOM API v1",
    # 描述写的是代码里实际有的东西（按钮名取自 views/mrp_bom_views.xml，行数上限取自 models/mrp_bom.py 的 SYNC_LINE_LIMIT，
    # 定时任务名与间隔取自 data/ir_cron.xml，设置项取自 views/res_config_settings_views.xml）；改这几处时一起改
    "description": """
Convert manufacturing bills of materials (mrp.bom) into AutoBOM's standardized
electronic component library (73,000+ parts) through the AutoBOM Public API v1.
- "Convert with AutoBOM" on the BOM form matches every line and writes the
  resolved part number, confidence and score back on each line
- BOMs of up to 500 lines are converted synchronously; larger ones run as a
  background job and are applied by the "Apply AutoBOM Result" button or by the
  scheduled task (every 2 minutes)
- Matched lines can be switched to the standard product automatically
- Settings: server address, API key, customer code and product auto-creation
    """,
    "author": "AutoBOM",
    # 许可证跟仓库一致，是 Apache-2.0。这里只能写 Odoo 认可的取值（ir.module.module.license 是选择字段，
    # 17 与 18 都只认 GPL-2 / GPL-3 / AGPL-3 / LGPL-3 / Other OSI approved licence / OEEL-1 / OPL-1 / Other proprietary）：
    # Apache-2.0 属于 OSI 认可的许可证，所以写后者。写成别的（比如 MIT）新建安装时 Odoo 不校验、照样装得上，
    # 但升级（odoo-bin -u autobom_plm_connector）时它会经 write 写回清单的值，直接报
    # Wrong value for ir.module.module.license、注册表加载失败——2026-12-05 在真实的 Odoo 17 上升级时才发现
    "license": "Other OSI approved licence",
    "depends": ["mrp"],
    "data": [
        "views/res_config_settings_views.xml",
        "views/mrp_bom_views.xml",
        "data/ir_cron.xml",
    ],
    "post_init_hook": "post_init_hook",
    "installable": True,
    "application": False,
}
