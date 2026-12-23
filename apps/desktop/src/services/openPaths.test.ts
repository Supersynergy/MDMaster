import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createSaveQueue, delSaveOpenedEditorEntries, getFileObjectByPath, replaceFileObjects, setSaveOpenedEditorEntries } from '@/helper/files'
import { FileResultCode } from '@/helper/filesys'
import { getFileTypeConfig } from '@/helper/fileTypeHandler'
import NiceModal from '@ebay/nice-modal-react'
import useEditorStateStore from '@/stores/useEditorStateStore'
import { initialFileContent } from '@/services/file-info'
import useEditorStore from '@/stores/useEditorStore'
import { invoke } from '@tauri-apps/api/core'
import { enableMapSet } from 'immer'
import { toast } from 'zens'
import { handleOpenedPaths, openPathInApp } from './openPaths'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))
vi.mock('@ebay/nice-modal-react', () => ({ default: { show: vi.fn() } }))
vi.mock('@/components/Modal', () => ({ MODAL_CONFIRM_ID: 'confirm' }))
vi.mock('@/helper/documentFocus', () => ({ requestDocumentFocus: vi.fn() }))
vi.mock('zens', () => ({ Button: 'button', toast: { error: vi.fn() } }))

enableMapSet()

const reads = () => vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === 'get_file_content')

beforeEach(() => {
  vi.clearAllMocks()
  replaceFileObjects([])
  useEditorStore.setState({ opened: [], activeId: undefined })
  vi.mocked(invoke).mockImplementation(async (cmd) => {
    if (cmd === 'is_dir') return false as never
    if (cmd === 'get_file_content') return { code: FileResultCode.Success, content: 'Grüße\n' } as never
    throw new Error(`Unexpected IPC: ${cmd}`)
  })
})

describe('desktop document open', () => {
  it('opens verified extensionless text in source mode and loads content once', async () => {
    const path = '/tmp/release-notes'
    expect(await openPathInApp(path)).toBe(true)
    const file = getFileObjectByPath(path)!
    expect(getFileTypeConfig(file).defaultMode).toBe('sourceCode')
    expect(initialFileContent.get(file)).toBe('Grüße\n')
    expect(file.content).toBeUndefined()
    expect(reads()).toEqual([['get_file_content', { filePath: path }]])
    expect(useEditorStore.getState().opened).toEqual([file.id])
  })

  it('does not text-decode PDF or image previews', async () => {
    await handleOpenedPaths(['/tmp/a.PDF', '/tmp/b.PNG'])
    expect(reads()).toHaveLength(0)
    expect(useEditorStore.getState().opened).toHaveLength(2)
    expect(useEditorStore.getState().activeId).toBe(getFileObjectByPath('/tmp/b.PNG')?.id)
  })

  it('rejects binary data renamed to .txt, reports the read problem, and continues a batch', async () => {
    const bad = '/tmp/blob.txt'
    vi.mocked(invoke).mockImplementation(async (cmd, args) => {
      if (cmd === 'is_dir') return false as never
      return ('filePath' in (args ?? {}) && (args as { filePath: string }).filePath === bad
        ? { code: FileResultCode.InvalidText, content: 'Not readable as text' }
        : { code: FileResultCode.Success, content: '' }) as never
    })
    await handleOpenedPaths(['/tmp/first.md', bad])
    expect(toast.error).toHaveBeenCalledWith('Cannot open blob.txt: Not readable as text')
    expect(getFileObjectByPath(bad)).toBeUndefined()
    expect(useEditorStore.getState().activeId).toBe(getFileObjectByPath('/tmp/first.md')?.id)
  })

  it('coalesces simultaneous opens and preserves the already open buffer', async () => {
    const path = '/tmp/notes.txt'
    await Promise.all([openPathInApp(path), handleOpenedPaths([path]), openPathInApp(path)])
    expect(reads()).toHaveLength(1)
    expect(useEditorStore.getState().opened).toEqual([getFileObjectByPath(path)?.id])
  })

  it('returns false on unreadable links so callers can fall back', async () => {
    vi.mocked(invoke).mockImplementation(async (cmd) => (cmd === 'is_dir'
      ? false
      : { code: FileResultCode.NotFound, content: 'File not found' }) as never)
    expect(await openPathInApp('/tmp/missing.txt')).toBe(false)
    expect(useEditorStore.getState().opened).toEqual([])
  })
})

describe('workspace switches with unsaved changes', () => {
  it.each(['cancelled', 'failed', 'saved', 'missing', 'discarded', 'modal cancel'] as const)('handles a %s save on workspace switch', async (outcome) => {
    await openPathInApp('/tmp/draft.txt')
    const id = getFileObjectByPath('/tmp/draft.txt')!.id
    useEditorStateStore.getState().setIdStateMap(id, { hasUnsavedChanges: true })
    const save = vi.fn(async () => {
      if (outcome === 'failed') throw new Error('Disk full')
      if (outcome === 'saved') useEditorStateStore.getState().setIdStateMap(id, { hasUnsavedChanges: false })
    })
    if (outcome !== 'missing') setSaveOpenedEditorEntries(id, save)
    vi.mocked(invoke).mockImplementation(async (cmd) => {
      if (cmd === 'is_dir') return true as never
      if (cmd === 'open_folder_async') return { code: FileResultCode.Success, content: '[]' } as never
      if (cmd === 'get_path_name') return 'new-folder' as never
      throw new Error(`Unexpected IPC: ${cmd}`)
    })
    try {
      await handleOpenedPaths(['/tmp/new-folder'])
      const modal = vi.mocked(NiceModal.show).mock.lastCall?.[1] as {
        actionsGenerater: (hide: () => void) => { props: { onClick: () => unknown } }[]
      }
      const hide = vi.fn()
      const actions = modal.actionsGenerater(hide)
      await actions[outcome === 'modal cancel' ? 2 : outcome === 'discarded' ? 1 : 0].props.onClick()
      const switched = outcome === 'saved' || outcome === 'discarded'
      expect(hide).toHaveBeenCalledOnce()
      expect(save).toHaveBeenCalledTimes(['missing', 'discarded', 'modal cancel'].includes(outcome) ? 0 : 1)
      expect(useEditorStore.getState().getRootPath()).toBe(switched ? '/tmp/new-folder' : undefined)
      expect(useEditorStore.getState().opened.includes(id)).toBe(!switched)
    } finally {
      delSaveOpenedEditorEntries(id)
      useEditorStore.setState({ folderData: null })
    }
  })
})

it('prompts for edits made while the destination folder was loading', async () => {
  await openPathInApp('/tmp/draft.txt')
  const id = getFileObjectByPath('/tmp/draft.txt')!.id
  let finishReading: () => void = () => { throw new Error('Folder read not started') }
  vi.mocked(invoke).mockImplementation(async (cmd) => {
    if (cmd === 'is_dir') return true as never
    if (cmd === 'get_path_name') return 'new-folder' as never
    if (cmd === 'open_folder_async') {
      await new Promise<void>((resolve) => { finishReading = resolve })
      return { code: FileResultCode.Success, content: '[]' } as never
    }
    throw new Error(`Unexpected IPC: ${cmd}`)
  })
  const opening = handleOpenedPaths(['/tmp/new-folder'])
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith('open_folder_async', { folderPath: '/tmp/new-folder' }))
  useEditorStateStore.getState().setIdStateMap(id, { hasUnsavedChanges: true })
  finishReading()
  await opening
  expect(NiceModal.show).toHaveBeenCalledOnce()
  expect(useEditorStore.getState().opened).toContain(id)
  expect(useEditorStore.getState().getRootPath()).toBeUndefined()
})

describe('overlapping saves', () => {
  it('persists the latest edit after a slower pending write', async () => {
    const enqueue = createSaveQueue()
    let disk = ''
    let text = 'first'
    let resume!: () => void
    const pending = new Promise<void>(done => { resume = done })
    const first = enqueue(async () => {
      const snapshot = text
      await pending
      disk = snapshot
    })
    await Promise.resolve()
    text = 'latest'
    const second = enqueue(async () => { disk = text })
    expect(disk).toBe('')
    resume()
    await Promise.all([first, second])
    expect(disk).toBe('latest')
  })

  it('does not poison the next save after one write rejects', async () => {
    const enqueue = createSaveQueue()
    const next = vi.fn(async () => {})
    await expect(enqueue(async () => { throw Error('disk full') })).rejects.toThrow('disk full')
    await enqueue(next)
    expect(next).toHaveBeenCalledTimes(1)
  })
})

it('never reads office previews as text or puts them in the save queue', async () => {
  const paths = ['/tmp/test.docx', '/tmp/test.DOC', '/tmp/test.odt']
  await handleOpenedPaths(paths)
  expect(reads()).toHaveLength(0)
  expect(useEditorStore.getState().opened).toHaveLength(3)
  for (const path of paths) {
    const file = getFileObjectByPath(path)!
    expect(initialFileContent.get(file)).toBeUndefined()
    expect(getFileTypeConfig(file).supportedModes).toEqual(['preview'])
  }
})
