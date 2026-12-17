import ts from 'typescript'

// 用语法树取界面词典每个语言段里「自己写下」的键（变量名 → 键的集合）。
// 日、法、德、韩是在英文基础上覆盖的（{ ...en, … }）：运行时的对象带着英文的全部键，分不出哪一些是这种语言自己给的，
// 所以「某种语言是不是漏了一条」只能看源码。给守护用例用（dictionaryKeys.test.ts、enumKeys.test.ts）
export const ownDictionaryKeys = (source: string): Record<string, Set<string>> => {
  const file = ts.createSourceFile('dictionaries.ts', source, ts.ScriptTarget.Latest, true)
  const result: Record<string, Set<string>> = {}
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && node.initializer && ts.isObjectLiteralExpression(node.initializer)) {
      const names = new Set<string>()
      for (const property of node.initializer.properties) {
        if (ts.isPropertyAssignment(property)) names.add(property.name.getText(file).replace(/^['"]|['"]$/g, ''))
      }
      result[node.name.getText(file)] = names
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  return result
}
