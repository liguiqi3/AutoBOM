// 物料库工作簿里加工费与成本三格的表头候选（旧中文列名原样保留；带「(第二页)」后缀的写法优先）。
// 导入器包的物料归一、应用侧的快速导入读取（readMaterialSource）与存量回填（extra_parameters 的键）
// 都用这一份，谁也不许另写一份——此前回填只认带后缀的两个键，工作簿第二页没有「(第二页)」后缀列名时，
// 新导入能归出工序类别、存量回填却归 unknown / 空码，两边口径对不上（评审 P3-3）。
export const MATERIAL_INSTALLATION_HEADERS = ['安装方式(第二页)', '安装方式'] as const
export const MATERIAL_FEE_CODE_HEADERS = ['加工费用代码(第二页)', '加工费用代码'] as const
// 「总成本」在第一页，只有这一种表头
export const MATERIAL_TOTAL_COST_HEADER = '总成本'
