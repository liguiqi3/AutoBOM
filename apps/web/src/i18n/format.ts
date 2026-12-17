// 随界面语言变化的标点：并列项的分隔符与「叫法：内容」里的冒号。
// 中文、日文用全角的「、」「：」，其余语言用半角加一个空格。
// 页面上把几项文字拼成一行时用它，不要写死「、」（英文界面里会出现中文标点）
export const listSeparator = (locale: string): string => (locale === 'zh' || locale === 'ja' ? '、' : ', ')

export const labelColon = (locale: string): string => (locale === 'zh' || locale === 'ja' ? '：' : ': ')

// 并列的几个短句之间的分号
export const clauseSeparator = (locale: string): string => (locale === 'zh' || locale === 'ja' ? '；' : '; ')

// 「叫法（补充说明）」里的一对括号
export const parentheses = (locale: string, text: string): string => (locale === 'zh' || locale === 'ja' ? `（${text}）` : ` (${text})`)

// 句号：中文、日文用全角的「。」，其余语言用「.」（句子是拼出来的时候用；成句的词条自己在译文里带句号）
export const sentenceEnd = (locale: string): string => (locale === 'zh' || locale === 'ja' ? '。' : '.')
