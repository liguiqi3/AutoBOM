# AutoBOM PLM Connector for Odoo (17 / 18)

该插件将 **Odoo MRP / PLM (`mrp.bom`、`product.product`)** 直接接入 AutoBOM Public API v1，利用 AutoBOM 的标准化物料库（仓库自带的物料库工作簿有 73,000 多条物料）、客户真值表与匹配策略管线实现后台自动标准化转化。

## 安装步骤

1. 将本目录 `autobom_plm_connector` 复制到 Odoo 的 `addons_path`。
2. 在 AutoBOM 管理后台 `/admin/integrations` 签发一枚带 `boms:write` 与 `boms:read` 作用域的 API Key（`boms:write` 调用转化接口；`boms:read` 在大清单转化时查看任务状态、取回结果。幂等重放时服务端按 `Idempotency-Key` 返回既有结果）。
3. 在 Odoo 中更新应用列表并安装 **AutoBOM PLM Connector**（依赖 `mrp`）。
4. 打开 **设置 → 制造 → AutoBOM PLM Integration**，填写：
   - **AutoBOM Server URL**：如 `https://autobom.yourcompany.com`
   - **AutoBOM API Key**：`abk_live_...`
   - **Default AutoBOM Customer Code**：AutoBOM 中对应的客户编码
   - **Auto-create Standardized Products**：匹配到的标准物料在 Odoo 里不存在时，是否自动创建 `product.product`（默认开启）
5. 打开任意制造物料清单（`mrp.bom`），点击顶部 **Convert with AutoBOM**。

## 升级

1. 用新版本的 `autobom_plm_connector` 目录覆盖 `addons_path` 里的那一份。
2. 在 Odoo 里更新应用列表，对 **AutoBOM PLM Connector** 点「升级」；或者停掉服务，执行 `odoo-bin -d <数据库名> -u autobom_plm_connector --stop-after-init`，再启动服务。
3. 版本号在模块表单里核对：Odoo 会在前面加上自己的主版本号，例如 17 上显示 `17.0.1.1.2`。

升级失败时 Odoo 会回滚这一步、模块停在原来的版本，错误在服务器日志里（`Failed to load registry`）。1.1.0 升级到 1.1.1 在 Odoo 17 上验证过（空库装上 1.1.0 再升级）：模块升到新版本，视图与设置页的数据文件在升级时重新加载没有报错，定时任务仍是每 2 分钟、不限次数、启用；Odoo 18 上验证了同版本再升级一次。

## 点击按钮后发生什么

1. 插件把当前 `mrp.bom` 的每一行整理成转化请求（行 ID、`product_id.default_code`、厂商料号、描述、数量、位号），调用 `POST /api/v1/integrations/odoo/convert-bom`（`persist: true`）。
2. AutoBOM 用标准库做匹配并在 Chatter 里留下结果摘要：`AutoBOM conversion finished: 已匹配行数/总行数 (匹配率%)`，同时把 AutoBOM 侧的 BOM ID 与匹配率写到清单上的 **AutoBOM File ID / Match Rate** 字段。
3. 对每一行回写：`x_autobom_confidence`（置信度）、`x_autobom_score`（得分）、`x_autobom_resolved_pn`（AutoBOM 解析出的厂商料号）；匹配到标准物料且该物料在 Odoo 里存在（或允许自动创建）时，把行的 `product_id` 换成标准物料，并把这一行原来选的物料记到 **AutoBOM Source Product**（列表里默认收起）。自动创建的物料类型是 **Goods**（`consu`，Odoo 17 / 18 里旧的 `product` 取值已非法），厂商料号写在 `product.product` 自己的 **Manufacturer PN** 字段上——不占用原生 `barcode`，后者有唯一约束、留给真正的条码。工程师自己填的 **Manufacturer PN** 列是转化输入，插件不改它。
4. 请求带 `Idempotency-Key`，由清单 ID、行数与**行内容哈希**组成。行内容按「来源物料 + 工程师填的料号 + 数量 + 位号」计算，转化把物料换成标准物料不会改变它：同一份清单重复点击命中同一次转化结果，不会重复建 BOM；工程师改了任何一行（数量、位号、料号）后再点，才会触发新的转化。

## 大清单（超过 500 行）

同步转化接口要在一次请求里等匹配跑完，单次最多 500 行；整机 BOM 动辄上千行。插件 1.1.0 起按行数自动选择：

| 行数 | 走哪条接口 | 点击之后 |
| --- | --- | --- |
| ≤ 500 | `POST /api/v1/integrations/odoo/convert-bom`（同步） | 当场写回，页面刷新后看到结果 |
| > 500（最多 10,000） | `POST /api/v1/integrations/odoo/convert-bom/async`（异步，AutoBOM v0.35.0+） | 插件在请求里最多等 45 秒：任务跑完就当场写回；没跑完就先返回 |

异步那条路没在请求里等到结果时：

- 清单上记下任务号（**AutoBOM Job ID** 字段，只读），Chatter 留一条 `AutoBOM conversion submitted as background job …`，页面提示「已提交到后台」并重新打开清单。
- 清单头出现 **Apply AutoBOM Result** 按钮（没有待应用的任务时不显示）：点一下再看一眼任务，跑完就写回。
- 定时任务 **AutoBOM: apply pending conversion results** 每 2 分钟自动处理一遍所有记着任务号的清单，结果写回后按钮与任务号一起消失。Odoo 需要开启定时任务（默认开启；`max_cron_threads` 不能为 0）。
- 任务失败、被取消或在服务端被删掉时，任务号被清掉，原因留在 Chatter 的 `AutoBOM conversion failed: …` 里，工程师处理后重新点击 **Convert with AutoBOM** 即可。网络不通、服务端暂时不可达这类临时问题不清任务号，下一轮再看。

两条接口入参相同，异步那条的结果取自 `GET /api/v1/boms/{bomFileId}/export?format=odoo_json`，与同步接口返回的 `odooBom` 同形状：清单行的 `line_id` 原样出现在每行的 `external_line_id` 里，写回逻辑也只有一套。幂等键的口径与同步接口一致：大清单重复点击时，服务端按幂等键返回既有任务，写回的还是同一份结果。服务端的异步接口自 AutoBOM v0.36.0 起也接受 `pushBack` 与 `connectionId`（转化完成后由 AutoBOM 推回指定的 Odoo 连接，结果记在任务的 `autoSync` 里）；插件不走这条路——回写这一步由插件自己完成，所以请求里不带 `pushBack`，行一定在 AutoBOM 落库。

## 字段一览

| 模型 | 字段 | 说明 |
| --- | --- | --- |
| `product.product` | `x_manufacturer_pn` | 厂商原厂料号（索引，不唯一） |
| `mrp.bom` | `x_autobom_id`、`x_autobom_match_rate` | AutoBOM 侧 BOM ID 与匹配率（只读，复制清单时不带过去） |
| `mrp.bom` | `x_autobom_job_id` | 提交给 AutoBOM 后台、结果还没写回的转化任务号（大清单走异步接口时出现；只读，复制清单时不带过去） |
| `mrp.bom.line` | `x_refdes`、`x_manufacturer_pn` | 位号与厂商料号，转化输入，可手工维护后再转化 |
| `mrp.bom.line` | `x_autobom_resolved_pn`、`x_autobom_confidence`、`x_autobom_score` | AutoBOM 解析出的料号、置信度与得分（只读结果） |
| `mrp.bom.line` | `x_autobom_source_product_id` | 转化前这一行原来选的物料（只读；复制清单时不带过去） |

## 验证状态

- 视图继承逐条对照过 Odoo **17.0 与 18.0** 官方 `mrp` 源码：按钮、字段与设置项的 xpath 在两版里都能定位到节点（17 的部件清单是 `<tree>`、18 改成了 `<list>`，xpath 两种都匹配）。
- 模型取值对照过两版源码：`mrp.bom.product_tmpl_id` 必填、`type` 只有 `normal` / `phantom`，`product.template.type` 只有 `consu` / `service`。
- 离线用例 `integrations/odoo/tests/test_connector_payload.py`（不启动 Odoo、零网络，仓库根目录 `python -I` 运行）：请求内容、幂等键、同步 / 异步两条流程、按钮与定时任务的行为、视图与定时任务的接线、安装钩子、清单里的许可证取值，共 43 条。
- 真实 Odoo：**2026-12-05（AutoBOM v0.44.0）在本机从源码起的 Odoo 17.0 与 18.0 上各从空库装了一遍，并把互操作端到端跑完，两版各 4 条全过**——服务端 live 推送（首次 `created`、重推 `updated`，Odoo 里始终只有一条 `mrp.bom`，未匹配的行不写入）；在真实 Odoo 里点「Convert with AutoBOM」回调 AutoBOM 并回写（物料换成标准物料、来源物料记下、重复点击命中同一次转化）；超过 500 行的清单自动走异步接口，结果写回清单；清单上记着任务号时由定时任务把跑完的结果写回。流水线里另有跑在官方 `odoo` 镜像上的 Odoo 17 / 18 互操作作业。
- **插件 1.1.1 修了两个问题**：
  - 定时任务的数据文件里原来写着 `numbercall` 与 `doall`，这两个字段在 Odoo 18 里已经删除，插件在 18 上根本装不上（`Invalid field 'numbercall'`——读源码的静态检查没有发现，是真的装了一次才暴露的）。现在数据文件只写两版都有的字段；17 专有的「不限次数、不补跑」由安装钩子（`hooks.py` 的 `post_init_hook`）只在 17 上补。已经装着 1.1.0 的 Odoo 17 升级到 1.1.1 时这两个字段的原有取值保留（升级时实测）。
  - 清单里的许可证原来写着 `MIT`：仓库用的是 Apache-2.0，`MIT` 也不是 Odoo 认可的取值。新建安装时 Odoo 不校验它（所以一直装得上），**升级**（`-u`）时清单里的值要写回模块记录、这时才校验，直接报 `Wrong value for ir.module.module.license` 并回滚——插件从第一个版本起就升不了级，直到在真实的 Odoo 上走了一遍升级才发现。现在写的是 `Other OSI approved licence`。
- **升级路径在真实的 Odoo 上验证过（2026-12-05）**：17 上从空库装上 1.1.0 再升级到 1.1.1（模块升到新版本、定时任务仍是不限次数且启用），同版本再升级一次也通过；18 上新建安装后同版本再升级一次通过。把许可证改回 `MIT` 再跑同样的升级，两版都以同一个错误失败。
- **插件 1.1.2 只更新了清单里的描述**（补上 1.1.0 起就有的大清单异步转化与写回），代码没有变化。2026-12-06 又在真实的 Odoo 上走了一遍：17 上从 1.1.0 升级到 1.1.2（模块升到新版本，清单里的许可证写回成功，定时任务仍是不限次数且启用），同版本再升级一次通过；18 上从空库装上 1.1.2 再同版本升级一次通过；两版各把互操作端到端 4 条跑完。

## 许可证

插件随仓库采用 Apache License 2.0（见仓库根目录的 `LICENSE`）。Odoo 的清单只能从它认可的几种取值里选，`license` 写的是 `Other OSI approved licence`。
