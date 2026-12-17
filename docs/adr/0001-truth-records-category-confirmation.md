# ADR-0001：真值表按“类别确认”语义建模

- 日期：2026-09-15
- 状态：已采纳（实现于 `simpleMatcher.ts`）
- 背景：PRD §8.1 将 truth_records 设计为 `inputSignature → expectedMaterial` 的“期望物料”模型；导入真实 `BOM Truth Tabulate Lib.xlsx`（568 条）后核实其实际列结构为 `类别确认 | 客户名 | 位号RE | Cap/Discrete/IC/Resister... 分类标志列`，**没有期望物料列**。
- 决策：
  1. 保留集合 schema 的 `expectedMaterial` 字段（兼容未来更丰富的真值数据），但匹配引擎按双模式实现：
     - 期望物料型（expectedMaterial 非空）→ 直接生成 96 分 `truth` 候选；
     - 类别确认型（当前真实数据）→ 对现有候选做类别确认加权（+6）/冲突降权（-8）与前置排序。
  2. `未知待定` 类真值不携带确认信息，不参与加权或降权。
  3. 全部决策写入 `scoreBreakdown.truthCategory*`，保证可解释（PRD §15.6）。
- 依据：旧桌面端“客户真值组”功能即按客户+位号前缀确认类别（legacy-inventory §2）。
- 影响：`docs/import-flow.md`、`docs/matching-engine.md`、RB 清单 P1-01 均按此语义记录。
