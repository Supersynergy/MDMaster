import { getFileObjectByPath } from '@/helper/files'
import { expandUserPath } from '@/helper/pathCandidates'
import { getFileTypeConfig } from '@/helper/fileTypeHandler'
import { FileResultCode, getFileNameFromPath, readDirectory } from '@/helper/filesys'
import { logger } from '@/helper/logger'
import { requestDocumentFocus } from '@/helper/documentFocus'
import { addExistingMarkdownFileEdit } from '@/services/editor-file'
import { checkUnsavedFiles } from '@/services/checkUnsavedFiles'
import { getFileContent } from '@/services/file-info'
import useEditorStore from '@/stores/useEditorStore'
import { invoke } from '@tauri-apps/api/core'
import { toast } from 'zens'

const openingDocuments = new Map<string, Promise<string>>()

async function openDocument(path: string): Promise<string> {
  const state = useEditorStore.getState()
  const existing = getFileObjectByPath(path)
  if (existing && state.opened.includes(existing.id)) return existing.id

  const pending = openingDocuments.get(path)
  if (pending) return pending

  const task = (async () => {
    const fileName = getFileNameFromPath(path) || path
    const { type } = getFileTypeConfig({ name: fileName, path, kind: 'file', id: '' })
    let content: string | undefined
    if (type !== 'office' && type !== 'pdf' && type !== 'image') {
      const result = await getFileContent(path)
      if (result.code !== FileResultCode.Success) throw new Error(result.content)
      if (type !== 'rtf') content = result.content
    }
    const current = getFileObjectByPath(path)
    if (current && useEditorStore.getState().opened.includes(current.id)) return current.id
    return addExistingMarkdownFileEdit({ fileName, content, path, verifiedText: type === 'unsupported' })
  })()
  openingDocuments.set(path, task)
  try {
    return await task
  } finally {
    openingDocuments.delete(path)
  }
}

export async function openWorkspaceInCurrentWindow(path: string, onOpened?: () => void) {
  // A directory read can be slow. Check for drafts after it, not before.
  const folder = await readDirectory(path)
  const applyFolder = () => {
    useEditorStore.getState().setFolderData(folder)
    onOpened?.()
  }
  if (checkUnsavedFiles({
    fileIds: () => useEditorStore.getState().opened,
    onSaveAndClose: applyFolder,
    onUnsavedAndClose: applyFolder,
  }) === 0) applyFolder()
}

export async function handleOpenedPaths(openedPaths: string[]) {
  const { setActiveId } = useEditorStore.getState()

  logger.debug('handleOpenedPaths', openedPaths)

  const handleOpenedPath = async (rawPath: string): Promise<string | undefined> => {
    let openedPath = rawPath
    try {
      openedPath = await expandUserPath(rawPath)
      const isDir = await invoke<boolean>('is_dir', { path: openedPath })

      if (isDir) {
        const rootPath = useEditorStore.getState().getRootPath()
        if (openedPath === rootPath) {
          return
        }
        if (rootPath || openedPaths.length > 1) {
          // Lazy: services/windows evaluates getCurrentWindow() at import time,
          // which only works inside the real Tauri webview.
          const { createNewWindow } = await import('@/services/windows')
          await createNewWindow({ path: openedPath })
        } else {
          await openWorkspaceInCurrentWindow(openedPath)
        }
        return
      }
      return await openDocument(openedPath)
    } catch (error) {
      const name = getFileNameFromPath(openedPath) || openedPath
      toast.error(`Cannot open ${name}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const ids = await Promise.all([...new Set(openedPaths)].map(handleOpenedPath))
  // Last successfully opened document in argument order, not IPC completion order.
  const last = ids.reverse().find((id) => id !== undefined)
  if (last) {
    setActiveId(last)
    if (openedPaths.length === 1) requestDocumentFocus()
  }
}

/** Tries the in-app viewer; callers can fall back to the system on failure. */
export const openPathInApp = async (path: string): Promise<boolean> => {
  try {
    const resolved = await expandUserPath(path)
    const id = await openDocument(resolved)
    useEditorStore.getState().setActiveId(id)
    requestDocumentFocus()
    return true
  } catch (error) {
    logger.debug('Cannot open document in app', path, error)
    return false
  }
}
