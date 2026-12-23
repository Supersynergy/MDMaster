import { invoke } from '@tauri-apps/api/core'
import { afterEach, expect, it, vi } from 'vitest'
import { createSaveSnapshot } from '@/services/saveSnapshot'
import { act, StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { enableMapSet } from 'immer'
import { createHash } from 'node:crypto'
import { save } from '@tauri-apps/plugin-dialog'
import { getFileObject, getSaveOpenedEditorEntries, setFileObject } from '@/helper/files'
import { initialFileContent } from '@/services/file-info'
import { createDraft, unlockDraft, type DraftRecord } from '@/services/draftRecovery'
import useEditorStateStore from '@/stores/useEditorStateStore'
import useEditorStore from '@/stores/useEditorStore'
import bus from '@/helper/eventBus'
import useCommandStore from '@/stores/useCommandStore'
import TextEditor from './TextEditor'
import DraftRecovery from './DraftRecovery'
import { getFileTypeConfig } from '@/helper/fileTypeHandler'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))
afterEach(() => { vi.resetAllMocks(); vi.useRealTimers() })

it('keeps the generation after conflict, cancelled copy, failure or concurrent input', async () => {
  const draft = createDraft(() => 'edit', () => true, vi.fn())
  await draft.start('synthetic test password', true)
  const ticket = draft.ticket()
  const snapshot = createSaveSnapshot(async ({ filePath }) => ({ code: filePath === '/a.md' ? 'Conflict' : 'Success' }))
  snapshot.loaded('/a.md', 'old')
  draft.saved(ticket, (await snapshot.save('/a.md', 'edit')).code)
  draft.saved(ticket, undefined)
  draft.saved(ticket, 'PermissionDenied')
  draft.changed()
  draft.saved(ticket, (await snapshot.save('/copy.md', 'edit')).code)
  expect(vi.mocked(invoke).mock.calls.map(([cmd]) => cmd)).toEqual(['store_draft'])
  draft.stop()
})

it('marks only a confirmed matching generation and stops pending work', async () => {
  const read = vi.fn(() => 'edit')
  const draft = createDraft(read, () => true, vi.fn())
  await draft.start('synthetic test password', true)
  draft.saved(draft.ticket(), 'Success')
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith('mark_draft_saved', { id: expect.any(String), generation: 1 }))
  vi.useFakeTimers()
  draft.changed()
  vi.advanceTimersByTime(1999)
  draft.stop()
  expect(vi.getTimerCount()).toBe(0)
  expect(read).toHaveBeenCalledTimes(1)
})

vi.mock('@tauri-apps/plugin-dialog', () => ({ save: vi.fn() }))
vi.mock('@/helper/speech', () => ({ speechEngines: async () => [] }))
vi.mock('./createWysiwygDelegateOptions', () => ({ createWysiwygDelegateOptions: vi.fn() }))
vi.mock('./createMdviewyWysiwygDelegate', () => ({ createMdviewyWysiwygDelegate: vi.fn() }))
vi.mock('./GitHubMarkdownPreview', () => ({}))
vi.mock('@/components/ui-v2/ContextMenu', () => ({}))
vi.mock('@/stores/useOpenedCacheStore', () => ({ default: { getState: () => ({ addRecentDocument: vi.fn() }) } }))
vi.mock('@/hooks/useKeyboard', () => ({ useEditorKeybindingStore: { getState: () => ({ editorKeybingMap: {} }) } }))
const settings = vi.hoisted(() => ({ autosave: false, autosave_interval: 30 }))
vi.mock('@/stores/useAppSettingStore', () => ({ default: () => ({ settingData: settings }) }))
vi.mock('zens', () => ({ toast: { error: vi.fn() } }))
vi.mock('react-i18next', () => {
  const t = (k: string, o?: { defaultValue?: string }) => o?.defaultValue ?? k
  return { useTranslation: () => ({ t }) }
})
vi.mock('rme', () => ({
  EditorViewType: { PREVIEW: 'preview', SOURCECODE: 'sourceCode', WYSIWYG: 'wysiwyg' },
  createSourceCodeDelegate: () => ({ docToString: (doc: { text: string }) => doc.text }),
  Editor: ({ onChange, content }: { onChange: (event: unknown) => void; content: string }) => (
    <textarea defaultValue={content} onInput={e => onChange({ tr: { docChanged: true, getMeta: () => false },
      state: { doc: { text: e.currentTarget.value } }, helpers: { undoDepth: () => 1 } })} />
  ),
}))

enableMapSet()
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
useCommandStore.getState().addCommand({ id: 'app:toc_refresh', handler: vi.fn() })
const hash = (value: string) => createHash('sha256').update(value).digest('hex')
const passphrase = 'synthetic-only phrase'
it('mounted editor: opt-in, conflict, cancelled dialog, copy and stop leave external text untouched', async () => {
  const file = { id: 'tab', kind: 'file' as const, name: 'file.md', path: '/synthetic/file.md' }
  setFileObject(file.id, file)
  initialFileContent.set(file, 'original')
  useEditorStore.setState({ activeId: file.id, opened: [file.id] })
  const disk = new Map([[file.path, 'externally changed']])
  disk.set('/synthetic/taken.md', 'other')
  const before = hash(disk.get(file.path)!)
  const records: DraftRecord[] = []
  vi.mocked(invoke).mockImplementation(async (op, args) => {
    if (op === 'store_draft') records.push((args as { record: DraftRecord }).record)
    if (op === 'write_file') {
      const { filePath, expectedContent, content, createOnly } = args as {
        filePath: string; expectedContent?: string; content: string; createOnly?: boolean
      }
      if (createOnly ? disk.has(filePath) : expectedContent !== undefined && disk.get(filePath) !== expectedContent) return { code: 'Conflict' } as never
      disk.set(filePath, content)
      return { code: 'Success' } as never
    }
    return undefined as never
  })
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const press = async (target: string) => {
    const button = Array.from(host.querySelectorAll('button')).find(b => b.textContent?.includes(target))
    expect(button, target).toBeTruthy()
    await act(async () => button!.click())
  }
  try {
    const config = { type: 'markdown', defaultMode: 'sourceCode', supportedModes: ['sourceCode'] } as const
    await act(async () => root.render(<><DraftRecovery activeId={file.id} />
      <TextEditor id={file.id} active fileTypeConfig={config as unknown as import('./TextEditor').TextEditorProps['fileTypeConfig']} /></>))
    const value = 'Übung 🐚\n\nletzte Zeile\n\n'
    const input = host.querySelector('textarea')!
    await act(async () => {
      input.value = value
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(records).toHaveLength(0)
    await press('draft.protect')
    host.querySelector('input')!.value = passphrase
    await press('draft.enable')
    await act(async () => { await vi.waitFor(() => expect(records).toHaveLength(1)) })
    expect(await unlockDraft(records[0], passphrase)).toBe(value)
    await act(async () => { await getSaveOpenedEditorEntries(file.id)!() })
    expect(host.querySelector('[role=alert]')?.textContent).toContain('extern')
    vi.mocked(save).mockResolvedValueOnce(null).mockResolvedValueOnce('/synthetic/taken.md').mockResolvedValueOnce('/synthetic/copy.md')
    await press('Kopie speichern')
    expect(useEditorStateStore.getState().idStateMap.get(file.id)?.hasUnsavedChanges).toBe(true)
    expect(vi.mocked(invoke).mock.calls.some(([cmd]) => cmd === 'mark_draft_saved')).toBe(false)
    await press('Kopie speichern')
    expect(disk.get('/synthetic/taken.md')).toBe('other')
    expect(getFileObject(file.id).path).toBe(file.path)
    expect(vi.mocked(invoke).mock.calls.some(([cmd]) => cmd === 'mark_draft_saved')).toBe(false)
    await press('Kopie speichern')
    expect(disk.get('/synthetic/copy.md')).toBe(value)
    expect(getFileObject(file.id).path).toBe('/synthetic/copy.md')
    expect(invoke).toHaveBeenCalledWith('mark_draft_saved', { id: records[0].id, generation: 1 })
    await act(async () => { bus.emit('editor_set_content', 'new edit') })
    expect(host.textContent).toContain('draft.pending')
    const renderTab = (activeId: string) => <><DraftRecovery activeId={activeId} />
      <TextEditor id={file.id} active={activeId === file.id} fileTypeConfig={config as unknown as import('./TextEditor').TextEditorProps['fileTypeConfig']} /></>
    await act(async () => root.render(renderTab('other')))
    expect(host.textContent).not.toContain('draft.stop')
    await act(async () => { bus.emit('editor_set_content', 'unrelated tab') })
    await act(async () => root.render(renderTab(file.id)))
    await act(async () => { await vi.waitFor(() => expect(records).toHaveLength(2), { timeout: 3500 }) })
    expect(await unlockDraft(records[1], passphrase)).toBe('new edit')
    await press('draft.stop')
    expect(host.textContent).toContain('draft.off')
    expect(hash(disk.get(file.path)!)).toBe(before)
  } finally { await act(async () => root.unmount()); host.remove() }
})

it('fresh UI reads metadata on request only, unlocks a new dirty source tab and requires Save As', async () => {
  const text = 'Übung 🐚\n\n![never](https://example.invalid/x)\n\n'
  const source = createDraft(() => text, () => true, vi.fn())
  await source.start(passphrase, true)
  const { record } = vi.mocked(invoke).mock.calls[0][1] as { record: DraftRecord }
  source.stop()
  vi.mocked(invoke).mockClear().mockImplementation(async (op) => {
    if (op === 'list_drafts') return [{ id: record.id, generation: 1, saved: false, size: 50, time: 1000 }] as never
    if (op === 'read_draft') return record as never
    throw new Error('Unexpected IPC')
  })
  setFileObject('blank', { id: 'blank', kind: 'new_tab', name: 'blank' })
  useEditorStore.setState({ opened: ['blank'], activeId: 'blank' })
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  try {
    await act(async () => root.render(<StrictMode><DraftRecovery activeId='blank' /></StrictMode>))
    expect(invoke).not.toHaveBeenCalled()
    await act(async () => host.querySelector('button')!.click())
    expect(vi.mocked(invoke).mock.calls.map(([op]) => op)).toEqual(['list_drafts'])
    const unlock = async (pass: string) => {
      host.querySelector('input')!.value = pass
      await act(async () => { host.querySelector<HTMLButtonElement>('button[type=submit]')!.click() })
    }
    await unlock('incorrect synthetic phrase')
    await vi.waitFor(async () => {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 25)) })
      expect(host.textContent).toContain('draft.failed')
    })
    expect(useEditorStore.getState().opened).toEqual(['blank'])
    await unlock(passphrase)
    await act(async () => { await vi.waitFor(() => expect(useEditorStore.getState().opened).toHaveLength(2)) })
    const { activeId: id, opened } = useEditorStore.getState()
    expect(opened).toEqual(['blank', id])
    const file = getFileObject(id!)
    expect(file.path).toBeUndefined()
    expect(file.content).toBe(text)
    const config = getFileTypeConfig(file)
    expect(config.defaultMode).toBe('sourceCode')
    await act(async () => root.render(<StrictMode><TextEditor id={id!} active fileTypeConfig={config} /></StrictMode>))
    expect(host.querySelector('textarea')?.value).toBe(text)
    expect(host.querySelector('img')).toBeNull()
    expect(useEditorStateStore.getState().idStateMap.get(id!)?.hasUnsavedChanges).toBe(true)
    vi.mocked(save).mockResolvedValueOnce(null)
    await act(async () => { await getSaveOpenedEditorEntries(id!)!() })
    expect(save).toHaveBeenCalledTimes(1)
    expect(useEditorStateStore.getState().idStateMap.get(id!)?.hasUnsavedChanges).toBe(true)
    expect(vi.mocked(invoke).mock.calls.map(([op]) => op)).toEqual(['list_drafts', 'read_draft', 'read_draft'])
    const original = '/synthetic/externally-changed.txt'
    const copy = '/synthetic/recovered.txt'
    const disk = new Map([[original, 'external change']])
    vi.mocked(invoke).mockImplementation(async (op, args) => {
      if (op !== 'write_file') throw new Error('Unexpected IPC')
      const { filePath, content, createOnly } = args as { filePath: string; content: string; createOnly?: boolean }
      if (createOnly && disk.has(filePath)) return { code: 'Conflict' } as never
      disk.set(filePath, content)
      return { code: 'Success' } as never
    })
    vi.mocked(save).mockResolvedValueOnce(original).mockResolvedValueOnce(copy)
    await act(async () => { await getSaveOpenedEditorEntries(id!)!() })
    expect(disk.get(original)).toBe('external change')
    expect(getFileObject(id!).path).toBeUndefined()
    expect(useEditorStateStore.getState().idStateMap.get(id!)?.hasUnsavedChanges).toBe(true)
    await act(async () => { await getSaveOpenedEditorEntries(id!)!() })
    expect(disk.get(copy)).toBe(text)
    expect(getFileObject(id!).path).toBe(copy)
    expect(useEditorStateStore.getState().idStateMap.get(id!)?.hasUnsavedChanges).toBe(false)
  } finally { await act(async () => root.unmount()); host.remove() }
})

// The opt-in integration path forwards the mounted editor's actual IPC arguments
// to the Rust command. Only the transport and input surface are substituted.
if (process.env.MDMASTER_NATIVE_SAVE_TEST === '1') {
  it.each(['manual', 'autosave'])('native conflict: %s preserves external bytes and keeps the edit', async mode => {
    const { execFileSync } = await import('node:child_process')
    const { resolve } = await import('node:path')
    const file = { id: mode, kind: 'file' as const, name: 'synthetic.txt', path: '/synthetic/note.txt' }
    const baseline = 'first\r\n'
    const mine = 'Änderung 🐚\n\n'
    const external = 'extern 🐚\r\n'
    const writes: unknown[] = []
    let evidence: { code: string; before: number[]; after: number[]; control: number[] } | undefined
    vi.mocked(invoke).mockImplementation(async (op, args) => {
      if (op !== 'write_file') throw new Error(`Unexpected operation: ${op}`)
      writes.push(args)
      const output = execFileSync('cargo', ['test', '--offline', '--locked', '-j', '2', '-p', 'mdviewy', '--lib',
        'fc::tests::native_save_fixture', '--', '--ignored', '--exact', '--nocapture'], {
        cwd: resolve(__dirname, '../../../../..'), encoding: 'utf8', timeout: 75000,
        stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, RUSTFLAGS: '', MDMASTER_TEST_IPC: JSON.stringify(args) },
      })
      const line = output.split('\n').find(row => row.startsWith('SAVE_RESULT='))
      if (!line) throw new Error('No Rust command result')
      evidence = JSON.parse(line.slice('SAVE_RESULT='.length))
      return { code: evidence!.code } as never
    })
    settings.autosave = mode === 'autosave'
    setFileObject(file.id, file)
    initialFileContent.set(file, baseline)
    useEditorStore.setState({ activeId: file.id, opened: [file.id] })
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    try {
      await act(async () => root.render(<TextEditor id={file.id} active fileTypeConfig={getFileTypeConfig(file)} />))
      const input = host.querySelector('textarea')!
      const type = (text: string) => {
        input.value = text
        input.dispatchEvent(new Event('input', { bubbles: true }))
      }
      await act(async () => { type(mine) })
      expect(writes).toHaveLength(0)
      await act(async () => {
        if (mode === 'manual') useCommandStore.getState().execute('app_save')
        else await new Promise(resolve => setTimeout(resolve, settings.autosave_interval + 40))
      })
      expect(writes).toEqual([{ filePath: file.path, content: mine, expectedContent: baseline }])
      expect(evidence, 'Rust command must run, not just match a test filter').toBeDefined()
      expect(evidence!.code).toBe('Conflict')
      expect(evidence!.before).toEqual([...Buffer.from(external)])
      expect(evidence!.after).toEqual(evidence!.before)
      expect(evidence!.control).toEqual([...Buffer.from(mine)])
      expect(host.querySelector('[role=alert] button')?.textContent).toContain('Kopie speichern')
      expect(input.value).toBe(mine)
      expect(useEditorStateStore.getState().idStateMap.get(file.id)?.hasUnsavedChanges).toBe(true)
      expect(getFileObject(file.id).path).toBe(file.path)
      if (settings.autosave) {
        await act(async () => {
          type(mine + 'more')
          await new Promise(resolve => setTimeout(resolve, settings.autosave_interval + 40))
        })
        expect(writes).toHaveLength(1)
      }
      console.info(`${mode}: external SHA256 ${hash(Buffer.from(evidence!.after).toString())}; conflict + control passed`)
    } finally {
      settings.autosave = false
      await act(async () => root.unmount())
      host.remove()
    }
  })
}
