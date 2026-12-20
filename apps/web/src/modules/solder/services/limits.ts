// BOM焊接的把守口径（纯常量：路由与服务共用；客户端组件目前用不到，client.ts 也没有导出——
// 哪天要用再从 client.ts 补导出）：
//   - 单个文件 ≤ 10 MB：贴装坐标与 ibom 网页是文本，10 MB 已经装下几万个位号；
//   - 位号总数 ≤ 20,000：上游查看器对几万位号仍流畅，但明细表与进度数组没必要更大。
// 解析在上传请求里同步做（「按判断先做」）：贴装坐标几千行的解析与建 pcbdata 都是毫秒级（本机量过）；
// ibom 网页那一路的字面量解析有 MAX_VALUES / MAX_DEPTH 的硬上限，但接近上限（10 MB、几十万个值）时
// 的耗时与内存没有量过——超大 ibom 网页同步解析的耗时是推断，发版说明按推断写，不写成量过的结论；
// 真有超大板子再改成任务。
export const SOLDER_MAX_FILE_BYTES = 10 * 1024 * 1024
export const SOLDER_MAX_REFS = 20_000
export const SOLDER_PAGE_SIZE = 20

// 超过单文件上限的提示文案：MB 数从这里算出来，路由别再各写一份「10 MB」（改上限时文案跟着走）
export const oversizeLimitMessage = (fileName: string): string =>
  `文件超过大小限制（${Math.round(SOLDER_MAX_FILE_BYTES / 1024 / 1024)} MB）：${fileName}。`

// 位号总数超限的提示文案：个数从这里算出来（千位逗号；接口报错按中文原文精确匹配登记，
// 改了上限要同步改 i18n/apiMessages 里的键，守护用例钉住这句话）
export const refsLimitMessage = (): string =>
  `位号总数超过上限（${SOLDER_MAX_REFS.toLocaleString('en-US')} 个），请拆分板子后再上传。`
