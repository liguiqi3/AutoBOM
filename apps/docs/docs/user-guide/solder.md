---
title: BOM焊接
description: 焊接辅助视图：上传贴装坐标（可带 BOM 与板框）或 InteractiveHtmlBom 导出的网页，对照可交互的板子视图逐行勾焊接进度
sidebar_position: 9.5
---

import { AppLink } from '@site/src/components/AppLink';

<AppLink to="/solder">BOM焊接</AppLink> 是焊接阶段的辅助视图：把一块板子的元器件摆到可交互的板子图上，左边是按「值 + 封装」分组的 BOM 行，右边是可以放大、翻面、高亮的板子视图；焊完一行就勾一行，进度按人分开记。入口在侧栏「工作台」分组的「BOM焊接」，需要「BOM焊接：查看」权限点。

## 能做什么 {#what}

- **对照板子焊接**：左边一行（同值、同封装的一组位号），右边板上这组元器件一起高亮；点板上的元器件，左表也会选中对应的行。另一面的元器件同样高亮，只是被板子挡住时看得到轮廓。
- **进度按人分开**：每个账号对每块板子有自己的已焊清单；行的勾选立即保存，保存失败会恢复原状并提示。进度不是业务凭证：勾了就是勾了，取消就是从清单里去掉，没有历史版本。
- **来源可追溯**：上传的原始文件（贴装坐标、BOM、板框或 ibom 网页）与生成的板子数据都进对象存储并在文件库登记，建板与删板写审计日志。

## 支持哪些输入 {#inputs}

上传页一张表单，两种建板方式，任选其一：

| 输入 | 必填 | 格式 | 说明 |
| --- | --- | --- | --- |
| 贴装坐标 | 与 ibom 网页二选一，必填 | `.txt` / `.csv` / `.xlsx` / `.xlsm` | Altium Designer 导出的 Pick and Place 文本。表头认 Designator / RefDes / 位号 等位号列与 Mid X / Center-X / X 等坐标列；文件头要有 Units 声明（缺了按毫米处理并提示）；层列（Layer）决定每行是顶面还是底面（T、TopLayer、BottomLayer 等），没有层列时按顶面处理并提示。没有封装列也能建板：封装取 BOM 表里的，没有 BOM（或 BOM 里没有这一位号）时元器件按占位框画出并提示一次；板上的外形与焊盘按这个封装名估算。`.txt` 按空白分列，内容是逗号分隔的也认。可以一次多选几份（比如顶面与底面各一份），行会合在一起 |
| BOM 表 | 可选 | `.csv` / `.txt` / `.xlsx` / `.xlsm` | 给位号配上值、封装与备注。位号列（Designator）必须有一格多个位号与 `R1-R5` 这类范围写法都认；没有数量列时按位号数计 |
| 板框 DXF | 可选 | `.dxf` | 板子外形。只支持 ASCII 文本格式；单位按文件里的 `$INSUNITS`（毫米或英寸）。没有板框时按元器件中心外扩 3 mm 的矩形近似 |
| ibom 导出网页 | 可选（代替上面三项） | `.html` | 别人用 InteractiveHtmlBom 导出的网页：只取其中的板子数据，页面仍由本站自己的模板渲染。开了压缩的导出取不出数据，会拒绝 |

两类的坐标统一换算成毫米；Y 轴方向由平台统一换算，不需要在上传前自己翻转。

## 从 Altium Designer 导出 {#altium}

贴装坐标、BOM 与板框都可以直接从 Altium Designer 导出。菜单与对话框的写法对着 Altium 官方文档（「Preparing Assembly Data」「Preparing a BOM in the Report Manager」与「AutoCAD-DXF Import-Export Support」）核实过：

1. **贴装坐标**：打开 PCB，菜单 `File » Assembly Outputs » Generates pick and place files`（或者在 OutputJob 里加一个 Assembly Output），在 **Pick and Place Setup** 对话框里：
   - **Units** 选 Metric（公制）；
   - **Formats** 勾 CSV 和/或 Text（两种都能解析）；
   - 坐标列勾 Center-X 与 Center-Y（元器件中心的坐标）；
   - 生成的报告包含每只元器件的位置、旋转角与所在面，层列原样保留。
2. **不要勾 Y-Flip Bottom Side Components**（Output Settings 里把底面元器件的 Y 值取反的选项）：平台按同一套坐标方向读顶面与底面，勾了它，底面元器件在板子视图里会上下镜像。
3. **BOM**：菜单 `Reports » Bill of Materials` 打开 Report Manager，确认 Designator（位号）列没有被折进分组，然后在 **Export Options** 的 File Format 里选 `MS-Excel (*.xls, *.xlsx, *.xlsm)` 或 `CSV (Comma Delimited)`，点 Export 导出。一格写多个位号（`R1, R2, R3`）与范围写法都能解析。
4. **板框 DXF**：PCB 编辑器里走菜单 `File » Export » DXF/DWG`（或者在 OutputJob 里加一个 AutoCAD dwg/dxf PCB 的导出输出），在 **Export to AutoCAD** 对话框里把 Format 选 DXF、Units 选 Metric，并在层列表里勾上画板子外形的那一层（通常是某个机械层或 Keep-Out 层）。平台读 ASCII 文本 DXF 的 LINE / ARC / CIRCLE / LWPOLYLINE / POLYLINE 图元，单位按文件里的 `$INSUNITS`（毫米或英寸；没有声明或取值不认时按毫米处理并提示）。

前两步与第三步的官方页面：[Preparing Assembly Data](https://www.altium.com/documentation/altium-designer/preparing-for-manufacture/output-jobs/assembly-data)、[Preparing a BOM in the Report Manager](https://www.altium.com/documentation/altium-designer/preparing-for-manufacture/output-jobs/bom-report-manager) 与 [AutoCAD-DXF Import-Export Support](https://www.altium.com/documentation/altium-designer/design-tools-interfacing/autocad-dxf-import-export)。

## 上传与列表 {#upload}

1. 在 <AppLink to="/solder">BOM焊接</AppLink> 页的「上传新的焊接板」表单里填标题（可选，默认取贴装文件或网页里的板名）与客户（可选，下拉里是当前账号客户范围内启用状态的客户）。
2. 选择文件，点「建焊接板」。解析在请求里同步做完（不进队列、不用等 Worker），成功后直接跳到板子页；认不出的格式、超过大小或位号上限、空文件，会把原因原样显示在表单上。
3. 页面下方「我的焊接板」按时间倒序列出板子：标题、元件数、顶面、底面、来源（贴装坐标 + BOM / 贴装坐标 / ibom 网页）、客户、创建时间，每页 20 条。有「BOM焊接：上传与删除」权限点的账号，操作列里有「删除」。

## 板子工作台 {#workbench}

打开一块板子，左边是行表，右边是「板子视图」（InteractiveHtmlBom 的查看器，嵌在本站页面里）：

- **左表**：列为已焊（勾选框）、值、封装、位号、数量、面。工具条上有搜索框（搜值、封装或位号，不分大小写）、面筛选（全部面 / 顶面 / 底面）与已焊筛选（全部 / 未焊 / 已焊），旁边写着当前进度（已焊 / 总位号）。
- **键盘**：`↑` `↓` 移动当前行（筛选后只在看得见的行之间走）；空格把当前行整行标已焊 / 取消。焦点在输入框、按钮或勾选框上时空格不抢（不会误把勾去掉）。
- **互相定位**：点左表一行或用键盘走到一行，板上这组元器件一起高亮；点板上的元器件，左表选中对应行并滚到可见。
- **板子视图**：可以切换正面 / 双面 / 背面（F / FB / B），设置菜单里有暗色、丝印、焊盘显隐与保存图片；主题跟随页头的深浅色切换。视图由贴装坐标生成：画的是元器件外形与焊盘的近似（焊盘只给认得出尺寸码的两脚器件），不是从 PCB 设计文件读出的完整图形。
- **左右分隔与全屏**：左表与板子视图之间是一条竖向分隔栏——拖动改左右两栏的宽度（25%–75%），双击恢复默认（左表 46%），聚焦后方向键每次 2%（按住 Shift 5%）、Home / End 到头尾、回车恢复默认；比例记在本机浏览器里。页头右上角的「全屏查看」让整页进入浏览器的全屏，左表与板子视图铺满窗口；再点「退出全屏」或按 Esc 回到普通页面。
- **导入时的提示**：解析时发现的问题（缺单位声明、缺层列、重复位号、认不出尺寸码的封装等）收在页面顶部「导入时的提示」折叠列表里。
- **BOM 独有的位号**：BOM 里有、坐标文件里没有的位号单独列在左表最后一行（没有勾选框），它们进不了板子视图。

## 进度与删除 {#progress}

- 进度一行「一个人 + 一块板」：勾选或取消都立即整行保存（`PUT /api/solder/boards/{id}/progress`），失败回滚并提示。看与写自己的进度只要「BOM焊接：查看」权限点。
- 删除板子要「BOM焊接：上传与删除」权限点，且只能删自己建立的板子（数据范围是「全部」的账号例外）。删除是连带性的：这块板子上每个人的进度一起删掉；存储里的原始文件与板子数据保留，由后台数据维护台的存储对账与孤儿回收处理。删除前有确认框，列出这两条后果。

## 权限与数据范围 {#permissions}

| 权限点 | 能做什么 | 预置角色里谁有 |
| --- | --- | --- |
| `solder.read`（BOM焊接：查看） | 看焊接板列表、板子明细、查看器数据与自己的焊接进度（进度的读与写都只要这一个） | 系统管理员、物料工程师、只读审计员、普通用户 |
| `solder.upload`（BOM焊接：上传与删除） | 上传贴装坐标、BOM 表、板框或 ibom 网页建焊接板；删除自己建立的焊接板 | 系统管理员、物料工程师、普通用户 |

数据范围与 BOM 对比的记录同一条规则：范围「全部」的都看得到；按客户的看得到自己客户名下的；没有客户归属的板子只有建立人自己看得到。权限点的配置见[后台管理 › 角色权限](/user-guide/admin#roles)，账号与登录见[账号与登录](/user-guide/account)。

## 限制与已知限制 {#limits}

- 单个文件不超过 10 MB；一块板的位号总数不超过 20,000。
- 老格式 `.xls` 不认（Altium 导出 BOM 时，File Format 请选 `.xlsx`、`.xlsm` 或 CSV）；贴装坐标与 BOM 表的文件选择框列的都是解析器认得的四种格式。
- 板框 DXF 只支持 ASCII 文本格式，二进制 DXF 会拒绝。
- 板子视图不含走线与网络：没有板框时按元器件外扩 3 mm 的矩形近似，封装名认不出尺寸码的元器件按 2 × 2 mm 的占位框画出（数量写在导入提示里）。
- `pnpm seed:demo` 会给试用账号建一块虚构的演示板（`ExampleWorks_ControlBoard_R03`，70 余个位号），在线演示里可以直接看「BOM焊接」的样子。

页面用到的接口见 [BOM焊接接口](/api/solder)。
