// 部署页的命令片段：一行一条，带 $ 提示符；以两个空格开头的续行（命令里的 \ 之后）不重复提示符
export const CodeBlock = ({ lines }: { lines: readonly string[] }) => (
  <pre className="code-block">
    <code>
      {lines.map((line, index) => (
        <span className="code-line" key={index}>
          <span aria-hidden="true" className="code-prompt">
            {line.startsWith('  ') ? '' : '$'}
          </span>
          {line}
        </span>
      ))}
    </code>
  </pre>
)
