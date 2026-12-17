// 输入本身有问题（文件里没有工作表、导入配置指定的工作表不存在）：原因是写给调用方看的，不是程序缺陷。
// 这个包不能引应用里的 lib，所以按约定的形状在错误对象上带 status（422）：
// 应用的路由经 handleRouteError（apps/web/src/lib/utils/http.ts）按它回，没有 status 的错误按意外错误处理、不回原文。
// 导入 Worker 与脚本照旧读 error.message 记失败原因
export const inputError = (message: string): Error & { status: 422 } => Object.assign(new Error(message), { status: 422 as const })
