// Next.js 在服务进程启动时调用一次，这里只挂 HTTP 服务器层的指标采集：订阅 Node 的 diagnostics_channel，
// 请求开始与响应结束时记数，不经过任何路由代码，所以页面、接口、后台都算在内。
// 只动态引入 lib/metrics/http（纯 Node 内置模块）：启动路径上不能拖进 BullMQ 或 Payload 配置（配置要用到时才加载，见 lib/payload.ts）。
//
// 运行时判断不能省（2026-12-04 实测）：Next 会把本文件按 Node 与 Edge 两个运行时各编译一份，process.env.NEXT_RUNTIME
// 在编译期就被换成常量（Node 那份是 'nodejs'、Edge 那份是 'edge'，Turbopack 与 webpack 都这样），Edge 那份因此把整段分支消掉、
// 不会去打包 node:diagnostics_channel。去掉判断的话，开发模式（next dev --webpack）的 Edge 编译报
// 「Unhandled scheme: node:diagnostics_channel」，服务起不来。写成 !== 'edge' 是多留一手：万一哪天构建没有内联这个变量，
// 运行时它是 undefined，也不至于静默地什么都不装
export async function register() {
  if (process.env.NEXT_RUNTIME !== 'edge') {
    const { installHttpMetrics } = await import('@/lib/metrics/http')
    installHttpMetrics()
  }
}
