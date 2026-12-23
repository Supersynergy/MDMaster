import { getFileObject, getFileObjectByPath } from '@/helper/files'
import { createFile } from '@/helper/filesys'
import type { EditorViewType } from 'rme'
import useEditorViewTypeStore from '@/stores/useEditorViewTypeStore'
import useFileTypeConfigStore from '@/stores/useFileTypeConfigStore'
import { initialFileContent } from '@/services/file-info'
import { useEditorStateStore, useEditorStore } from '@/stores'
import i18n from 'i18next'

interface AddNewMarkdownFileEditParams {
  fileName: string
  content: string
}

export const addNewMarkdownFileEdit = async (params: AddNewMarkdownFileEditParams) => {
  await addMarkdownFileEdit(params)
}

interface AddExistingMarkdownFileEditParams {
  fileName: string
  content?: string
  path: string
  verifiedText?: boolean
}

export const addExistingMarkdownFileEdit = async (params: AddExistingMarkdownFileEditParams) => {
  return addMarkdownFileEdit(params)
}

interface AddMarkdownFileEditParams {
  fileName: string
  content?: string
  path?: string
  verifiedText?: boolean
}

export const addMarkdownFileEdit = async (params: AddMarkdownFileEditParams) => {
  const { fileName, content, ...file } = params
  const newFile = createFile({
    ...getFileObjectByPath(file.path),
    ...file,
    name: fileName,
    content: file.path ? undefined : content,
  })
  if (file.path && content !== undefined) initialFileContent.set(newFile, content)
  const { addOpenedFile, setActiveId } = useEditorStore.getState()
  const { setIdStateMap } = useEditorStateStore.getState()

  addOpenedFile(newFile.id)
  setActiveId(newFile.id)
  if (params.path) {
    const state = {
      hasUnsavedChanges: false,
      undoDepth: 0,
    }
    const { setIdStateMap } = useEditorStateStore.getState()

    setIdStateMap(newFile.id, state)
  } else {
    // A brand-new document holds nothing the user typed yet — dirty only
    // turns on via tr.docChanged, so closing an untouched file stays silent.
    setIdStateMap(newFile.id, {
      hasUnsavedChanges: false,
    })
  }
  return newFile.id
}

// A recovered document is never a preview or a replacement for an existing tab,
// including the empty welcome tab. Its first write must go through Save As.
export function addRecoveredDraft(content: string) {
  const file = createFile({ name: `${i18n.t('draft.recovered') || 'Recovered'}.txt`, ext: 'txt', content })
  // Prepare both stores before publishing the tab: Editor must not update a
  // mounted toolbar during render or briefly choose Markdown/preview mode.
  const source = 'sourceCode' as EditorViewType
  useEditorViewTypeStore.getState().setEditorViewType(file.id, source)
  useFileTypeConfigStore.getState().setFileTypeConfig(file.id, {
    type: 'text', defaultMode: source, supportedModes: [source],
  })
  useEditorStateStore.getState().setIdStateMap(file.id, { hasUnsavedChanges: true })
  useEditorStore.setState(state => ({ opened: [...state.opened, file.id], activeId: file.id }))
  return file.id
}

export const addEmptyEditorTab = async () => {
  const empty = createFile({
    name: i18n.t('file.newTab'),
    content: '',
    path: undefined,
    kind: 'new_tab',
  })
  const { addOpenedFile, setActiveId } = useEditorStore.getState()
  const { setIdStateMap } = useEditorStateStore.getState()

  addOpenedFile(empty.id)
  setActiveId(empty.id)
  setIdStateMap(empty.id, {
    hasUnsavedChanges: false,
  })
}

export const isEmptyEditor = (id?: string): boolean => {
  if (!id) return false
  const file = getFileObject(id)
  if (!file) return false
  return file.kind === 'new_tab'
}
