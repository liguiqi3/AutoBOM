const supportedWorkbookExtensions = ['.xlsx', '.xlsm'] as const

const supportedWorkbookExtensionSet = new Set<string>(supportedWorkbookExtensions)

export const workbookAccept = supportedWorkbookExtensions.join(',')
export const workbookExtensionLabel = supportedWorkbookExtensions.join('、')

export const getFileExtension = (filename: string) => {
  const index = filename.lastIndexOf('.')
  return index >= 0 ? filename.slice(index).toLowerCase() : ''
}

export const isSupportedWorkbookExtension = (filenameOrExtension: string) =>
  supportedWorkbookExtensionSet.has(
    filenameOrExtension.startsWith('.') ? filenameOrExtension.toLowerCase() : getFileExtension(filenameOrExtension),
  )
