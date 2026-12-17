// 下载按钮：按钮文案固定，文件名单独一行省略显示（避免长文件名撑破按钮）
// 用原生 <a download> 而非 Next Link：文件下载不应走路由器客户端导航
export const DownloadButton = ({
  href,
  label,
  filename,
}: {
  href: string
  label: string
  filename?: string | null
}) => (
  <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 4, minWidth: 0, maxWidth: '100%' }}>
    <a className="button primary" download href={href}>
      ↓ {label}
    </a>
    {filename ? (
      <span
        className="muted mono"
        style={{ fontSize: 12, maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
        title={filename}
      >
        {filename}
      </span>
    ) : null}
  </div>
)
