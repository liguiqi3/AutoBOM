'use client'

import { useRouter } from 'next/navigation'
import React, { useState } from 'react'

export type ImportUploadLabels = {
  title: string
  type: string
  file: string
  submit: string
  submitting: string
  // 入队成功后的提示模板，{id} 会换成任务 ID 的前八位
  queued: string
  choose: string
  noFile: string
  types: { value: string; label: string }[]
  // 有模板可下载的导入类型，与下载链接的文字（链接指向 /api/admin/imports/template?type=<类型>）
  template: string
  templateTypes: string[]
}

// 导入任务列表上方的「后台数据导入」：选类型、选文件、提交到应用自己的接口（权限校验、幂等与任务创建都在那一层）。
// 文案与可导入的类型由服务端的父组件传进来
export const ImportUpload = ({ labels }: { labels: ImportUploadLabels }) => {
  const router = useRouter()
  const [loading, setLoading] = useState(false)
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null)
  const [fileName, setFileName] = useState('')
  const [jobType, setJobType] = useState(labels.types[0]?.value ?? '')

  return (
    <form
      className="ab-upload"
      onSubmit={async (event) => {
        event.preventDefault()
        // 事件对象在第一个 await 之后就失效（currentTarget 变成 null），表单元素要先取出来
        const formElement = event.currentTarget
        const form = new FormData(formElement)
        setLoading(true)
        setMessage(null)
        try {
          const response = await fetch('/api/admin/imports', { method: 'POST', body: form })
          const result = (await response.json().catch(() => ({}))) as { success?: boolean; message?: string; importJobId?: string }
          if (!response.ok || !result.success) throw new Error(result.message || labels.submit)
          setMessage({ ok: true, text: labels.queued.replace('{id}', result.importJobId?.slice(0, 8) ?? '') })
          setFileName('')
          formElement.reset()
          router.refresh()
        } catch (error) {
          setMessage({ ok: false, text: error instanceof Error ? error.message : labels.submit })
        } finally {
          setLoading(false)
        }
      }}
    >
      <strong className="ab-upload__title">{labels.title}</strong>
      <label className="ab-upload__field">
        <span>{labels.type}</span>
        <span className="ab-upload__control">
          <select
            defaultValue={jobType}
            disabled={loading}
            name="jobType"
            onChange={(event) => setJobType(event.currentTarget.value)}
          >
            {labels.types.map((type) => (
              <option key={type.value} value={type.value}>
                {type.label}
              </option>
            ))}
          </select>
          {/* 模板按所选的类型给：只有列了模板的类型才出现这个链接 */}
          {labels.templateTypes.includes(jobType) && (
            <a href={`/api/admin/imports/template?type=${encodeURIComponent(jobType)}`}>
              {labels.template}
            </a>
          )}
        </span>
      </label>
      {/* 浏览器默认的文件框在各主题下都很突兀：把它藏起来，用自己画的按钮触发，旁边显示已选的文件名 */}
      <label className="ab-upload__field">
        <span>{labels.file}</span>
        <span className="ab-upload__pick">
          <input
            accept=".json,.xlsx,.xlsm"
            className="ab-upload__input"
            disabled={loading}
            name="file"
            onChange={(event) => setFileName(event.currentTarget.files?.[0]?.name ?? '')}
            required
            type="file"
          />
          <span className="ab-upload__button">{labels.choose}</span>
          <span className="ab-upload__filename">{fileName || labels.noFile}</span>
        </span>
      </label>
      <button className="btn btn--size-medium btn--style-primary" disabled={loading} type="submit">
        {loading ? labels.submitting : labels.submit}
      </button>
      {message && <span className={message.ok ? 'ab__check-state ab__check-state--ok' : 'ab__check-state ab__check-state--danger'}>{message.text}</span>}
    </form>
  )
}
