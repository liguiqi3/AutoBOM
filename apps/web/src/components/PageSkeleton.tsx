import React from 'react'

// 路由级加载骨架：导航时立即渲染，替代“页面无反馈的干等”
// variant=table 用于列表页；variant=cards 用于总览/上传等工作台首页
export const PageSkeleton = ({ variant = 'table' }: { variant?: 'table' | 'cards' }) => {
  if (variant === 'cards') {
    return (
      <>
        <div className="page-title">
          <div>
            <span className="skeleton skeleton-title" />
            <span className="skeleton skeleton-desc" />
          </div>
        </div>
        <div className="metric-grid">
          {Array.from({ length: 4 }, (_, i) => (
            <div className="card" key={i}>
              <span className="skeleton skeleton-cell" style={{ width: 64 }} />
              <span className="skeleton skeleton-line" style={{ width: 96, height: 28 }} />
            </div>
          ))}
        </div>
        <div className="split-panels">
          {Array.from({ length: 4 }, (_, i) => (
            <section className="panel" key={i}>
              <span className="skeleton skeleton-cell" style={{ width: 88, height: 14 }} />
              {Array.from({ length: 5 }, (_, j) => (
                <span className="skeleton skeleton-line" key={j} />
              ))}
            </section>
          ))}
        </div>
      </>
    )
  }

  return (
    <>
      <div className="page-title">
        <div>
          <span className="skeleton skeleton-title" />
          <span className="skeleton skeleton-desc" />
        </div>
      </div>
      <span className="skeleton skeleton-filter" />
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              {Array.from({ length: 6 }, (_, i) => (
                <th key={i}>
                  <span className="skeleton skeleton-cell" style={{ width: '60%' }} />
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {Array.from({ length: 10 }, (_, r) => (
              <tr key={r}>
                {Array.from({ length: 6 }, (_, c) => (
                  <td key={c}>
                    <span className="skeleton skeleton-cell" style={{ width: c === 0 ? '90%' : '70%' }} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  )
}
