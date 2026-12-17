export const getArg = (name: string, fallback?: string) => {
  const index = process.argv.indexOf(`--${name}`)
  if (index >= 0) return process.argv[index + 1]
  return fallback
}

export const requireArg = (name: string) => {
  const value = getArg(name)
  if (!value) throw new Error(`缺少参数 --${name}`)
  return value
}
