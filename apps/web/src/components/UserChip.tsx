import Link from 'next/link'

// 页头账户区的「头像 + 账号」：工作台页头（UserMenu，链到账号安全）与官网页头（链到工作台）共用同一个组件与外观
// （第 195 节：官网与工作台右上角一致）。头像显示邮箱首字母，不上传（用户资料在后面的一轮做）。
// title 给悬停说明：工作台写「邮箱 · 角色」，官网写「进入工作台」
export const UserChip = ({ email, href, title }: { email: string; href: string; title?: string }) => (
  <Link className="user-chip" href={href} title={title}>
    <span aria-hidden="true" className="user-avatar">{email.slice(0, 1).toUpperCase()}</span>
    <span className="user-email">{email}</span>
  </Link>
)
