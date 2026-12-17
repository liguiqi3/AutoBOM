// 通知域给浏览器代码用的公开入口：只有不依赖 Node、数据库与 Payload 的部分。
// 客户端组件（'use client'）只能从这里导入——index.ts 带着集合配置与邮件，引用它会把服务端的东西拉进浏览器包。
// 这里只有类型与文案渲染的纯函数（铃铛按当前语言显示标题与正文）

export type { NotificationCategory, NotificationData, NotificationItem, NotificationKind, NotificationTone } from './services/describe'
export {
  categoryOfNotificationKind,
  describeNotification,
  isNotificationCategory,
  isNotificationKind,
  NOTIFICATION_CATEGORIES,
  NOTIFICATION_KINDS_BY_CATEGORY,
  notificationLink,
} from './services/describe'
