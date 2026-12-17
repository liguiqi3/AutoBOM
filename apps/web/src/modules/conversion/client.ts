// 转化域给浏览器代码用的公开入口：只有不依赖 Node、数据库与 Payload 的部分。
// 客户端组件（'use client'）只能从这里导入——index.ts 带着集合配置与 Worker 相关服务，会把 Payload 拉进浏览器包

export type { ConversionChain, ConversionProfileInput, ConversionProfileView } from './services/conversionProfiles'
