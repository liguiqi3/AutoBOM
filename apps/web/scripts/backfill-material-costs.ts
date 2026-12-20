import 'dotenv/config'

import { backfillMaterialCosts } from '../src/modules/conversion'

// 存量物料的成本回填（第 197 节 A 路，升级后手工补跑用）：把 material_parameters.extra_parameters 里的
// 「总成本」「加工费用代码(第二页)」「安装方式(第二页)」三格按核心包的归一与拆分算出来，写回物料表的新列。
// 幂等：只扫 cost_basis 还空着的行，没有三格的行记成 'none'、不反复扫；规则清单已发布时再把 no-rule 的行
// 按现行清单重拆（「等有了规则再拆」的兑现：同一版清单第二遍不再动，换版后再重算），split 等其它口径不动。
// Worker 启动后也会自动补跑一轮；这里输出处理了多少行（scanned / updated / firstFill / noRuleResplit /
// remaining / feeListVersion），扫不完（到轮数上限）再跑一遍接着补。
const result = await backfillMaterialCosts()
console.log(JSON.stringify(result, null, 2))
process.exit(0)
