import Link from 'next/link'

// 页头账户区的「头像 + 账号」：工作台页头（UserMenu，链到账号安全）与官网页头（链到工作台）共用同一个组件与外观
// （第 195 节：官网与工作台右上角一致）。头像有就显示（服务端算好的 /api/account/avatar/… 地址，带版本号），
// 没有沿用邮箱首字母的圆标。alt 用显示名或邮箱（不在地址里暴露邮箱；alt 是给读屏的，不是给别人看的）
export const UserChip = ({
  email,
  href,
  title,
  avatarUrl,
  displayName,
}: {
  email: string
  href: string
  title?: string
  avatarUrl?: string | null
  displayName?: string | null
}) => (
  <Link className="user-chip" href={href} title={title}>
    {avatarUrl ? (
      // eslint-disable-next-line @next/next/no-img-element -- 头像走自己的读取接口（带会话 cookie、可缓存版本号），不走 next/image 的优化器
      <img alt={displayName || email} className="user-avatar user-avatar--img" src={avatarUrl} />
    ) : (
      <span aria-hidden="true" className="user-avatar">{email.slice(0, 1).toUpperCase()}</span>
    )}
    <span className="user-email">{email}</span>
  </Link>
)
