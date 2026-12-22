import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { enableMapSet } from 'immer'
import i18next from 'i18next'
import { describe, expect, it, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import { save } from '@tauri-apps/plugin-dialog'
import { toast } from 'zens'
import TextEditor from '@/components/EditorArea/TextEditor'
import { useLinkInteractions } from '@/hooks/useLinkInteractions'
import { openPathInApp } from '@/services/openPaths'
import useCommandStore from '@/stores/useCommandStore'
import useEditorStore from '@/stores/useEditorStore'
import de from '../../../../locales/links/de.json'
import { getFileObject, replaceFileObjects } from './files'
import { getFileTypeConfig } from './fileTypeHandler'
import { resolveImageSource } from './link-actions'
import { isDangerousExecPath, resolveLocalHref } from './localLink'

const DOC = '/Users/demo/notes/index.md'

describe('resolveLocalHref', () => {
  it('returns null for web/mailto/data links and anchors', () => {
    expect(resolveLocalHref('https://x.dev', DOC)).toBeNull()
    expect(resolveLocalHref('mailto:a@b.c', DOC)).toBeNull()
    expect(resolveLocalHref('#section', DOC)).toBeNull()
    expect(resolveLocalHref('data:image/png;base64,xx', DOC)).toBeNull()
    expect(resolveLocalHref('', DOC)).toBeNull()
  })

  it('resolves relative links against the document folder', () => {
    expect(resolveLocalHref('./other.md', DOC)).toBe('/Users/demo/notes/other.md')
    expect(resolveLocalHref('../assets/x.png', DOC)).toBe('/Users/demo/assets/x.png')
    expect(resolveLocalHref('sub/file.txt', DOC)).toBe('/Users/demo/notes/sub/file.txt')
  })

  it('keeps absolute and home paths', () => {
    expect(resolveLocalHref('/tmp/a.rs', DOC)).toBe('/tmp/a.rs')
    expect(resolveLocalHref('~/notes/b.md', DOC)).toBe('/Users/demo/notes/b.md')
  })

  it('handles file urls, percent escapes, query and fragment', () => {
    expect(resolveLocalHref('file:///tmp/a%20b.pdf', DOC)).toBe('/tmp/a b.pdf')
    expect(resolveLocalHref('./a%20b.md#x?y=1', DOC)).toBe('/Users/demo/notes/a b.md')
    // Encoded #/? belong to the file name, not the URL syntax.
    expect(resolveLocalHref('file:///tmp/a%23b.md', DOC)).toBe('/tmp/a#b.md')
  })

  it('rejects non-local schemes instead of mangling them into paths', () => {
    expect(resolveLocalHref('obsidian://open?vault=x', DOC)).toBeNull()
    expect(resolveLocalHref('vscode://file/tmp/x.ts', DOC)).toBeNull()
    expect(resolveLocalHref('ftp://host/f.zip', DOC)).toBeNull()
  })

  it('keeps Windows drive and UNC paths absolute', () => {
    expect(resolveLocalHref('C:\\docs\\a.md', DOC)).toBe('C:\\docs\\a.md')
    expect(resolveLocalHref('C:/docs/a.md', DOC)).toBe('C:/docs/a.md')
  })

  it('rejects relative links without a doc path instead of using cwd', () => {
    expect(resolveLocalHref('/abs/x.md')).toBe('/abs/x.md')
    expect(resolveLocalHref('./rel.md')).toBeNull()
    expect(resolveLocalHref('../up.md')).toBeNull()
  })

  it('rejects file urls that name a remote host', () => {
    expect(resolveLocalHref('file://nas/share/x.md', DOC)).toBeNull()
    expect(resolveLocalHref('file://localhost/tmp/x.md', DOC)).toBe('/tmp/x.md')
  })

  it('blocks execute-on-open targets', () => {
    expect(isDangerousExecPath('/tmp/x.command')).toBe(true)
    expect(isDangerousExecPath('/tmp/x.app')).toBe(true)
    expect(isDangerousExecPath('/tmp/x.exe')).toBe(true)
    expect(isDangerousExecPath('/tmp/x.sh')).toBe(false)
    expect(isDangerousExecPath('/tmp/x.md')).toBe(false)
  })
})

// Keep the editor command, preview, click handler and in-app file opener real.
// Substitute native boundaries and services unrelated to reading Markdown.
vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
  convertFileSrc: (path: string) => `asset://localhost/${encodeURIComponent(path)}`,
}))
vi.mock('@tauri-apps/plugin-dialog', () => ({ save: vi.fn() }))
vi.mock('@/helper/speech', () => ({ speechEngines: async () => [] }))
vi.mock('@/components/EditorArea/createWysiwygDelegateOptions', () => ({ createWysiwygDelegateOptions: vi.fn() }))
vi.mock('@/components/EditorArea/createMdviewyWysiwygDelegate', () => ({ createMdviewyWysiwygDelegate: vi.fn() }))
vi.mock('@/components/ui-v2/ContextMenu', () => ({}))
vi.mock('@/components/Modal', () => ({ MODAL_CONFIRM_ID: 'confirm' }))
vi.mock('@/stores/useOpenedCacheStore', () => ({ default: { getState: () => ({ addRecentDocument: vi.fn() }) } }))
vi.mock('@/stores/useAppSettingStore', () => {
  const getState = () => ({ settingData: { autosave: false, md_editor_default_mode: 'preview' } })
  return { default: Object.assign(() => getState(), { getState }) }
})
vi.mock('zens', () => ({ toast: { error: vi.fn() } }))
vi.mock('rme', () => ({
  EditorViewType: { PREVIEW: 'preview', SOURCECODE: 'sourceCode', WYSIWYG: 'wysiwyg' },
}))

function ActivePreview() {
  useLinkInteractions()
  const id = useEditorStore(state => state.activeId)!
  return createElement(TextEditor, {
    key: id, id, active: true, fileTypeConfig: getFileTypeConfig(getFileObject(id)),
  })
}

it('Save As: opens the moved copy, not the original, a namesake or the literal URL', async () => {
  enableMapSet()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  await i18next.init({ lng: 'de', resources: { de: { translation: de } }, interpolation: { escapeValue: false } })
  useCommandStore.getState().addCommand({ id: 'app:toc_refresh', handler: vi.fn() })
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const dir = mkdtempSync(join(process.cwd(), '.local-link-'))
  try {
    const original = join(dir, 'Original')
    const copy = join(dir, 'Kopie')
    const moved = join(dir, 'Umzug Süd')
    const name = 'Grüner Plan.md'
    const image = 'Tür #1.svg'
    const encoded = encodeURIComponent(image)
    const svg = (label: string) => `<svg xmlns="http://www.w3.org/2000/svg"><title>${label}</title></svg>`
    const markdown = [
      '# Überblick', '[Hier](#%C3%BCberblick)', '[Fehlt](./B/Fehlt%20%C3%B6.md)',
      `[Plan](./B/${encodeURIComponent(name)})`, `![Tür](./B/${encoded}?v=1#detail)`, '',
    ].join('\n\n')
    const missing = 'Fehlt ö.md'
    for (const folder of ['A', 'B']) {
      mkdirSync(join(original, folder), { recursive: true })
      writeFileSync(join(original, folder, name), `Original ${folder}`)
      writeFileSync(join(original, folder, image), svg(`Original ${folder}`))
      writeFileSync(join(original, folder, missing), 'Nur am falschen Ort')
    }
    const source = join(original, 'Start.md')
    writeFileSync(source, markdown)
    cpSync(original, copy, { recursive: true })
    writeFileSync(join(copy, 'B', name), '# Richtiger Inhalt aus B')
    writeFileSync(join(copy, 'B', image), svg('Kopie B'))
    writeFileSync(join(copy, 'B', encoded), svg('Falscher Prozentname'))
    unlinkSync(join(copy, 'B', missing))

    const saved = join(copy, 'Neuer Name.md')
    vi.mocked(save).mockResolvedValueOnce(saved)
    vi.mocked(invoke).mockImplementation(async (op, args) => {
      const { filePath, content } = args as { filePath: string; content: string }
      if (!filePath?.startsWith(dir + '/')) throw new Error(`Unexpected path: ${filePath}`)
      if (op === 'file_exists') return existsSync(filePath) as never
      if (op === 'get_file_content') return { code: 'Success', content: readFileSync(filePath, 'utf8') } as never
      if (op === 'write_file' && filePath === saved) {
        writeFileSync(filePath, content, { flag: 'wx' })
        return { code: 'Success' } as never
      }
      throw new Error(`Unexpected IPC: ${op}`)
    })
    expect(await openPathInApp(source)).toBe(true)
    await act(async () => root.render(createElement(ActivePreview)))
    await act(async () => useCommandStore.getState().execute('app_saveAs'))
    const activePath = () => getFileObject(useEditorStore.getState().activeId!).path
    expect(activePath()).toBe(saved)
    expect(readFileSync(saved, 'utf8')).toBe(markdown)
    expect(readFileSync(source, 'utf8')).toBe(markdown)
    // Save As must also update the mounted preview before a close/reopen.
    const displayed = resolveImageSource(host.querySelector('img')!.getAttribute('src')!)
    if (displayed.kind !== 'file') throw new Error('Expected the saved project image')
    expect(displayed.path).toBe(join(copy, 'B', image))
    expect(readFileSync(displayed.path, 'utf8')).toBe(svg('Kopie B'))
    await act(async () => root.render(null))
    renameSync(copy, moved)
    const reopened = join(moved, 'Neuer Name.md')
    expect(await openPathInApp(reopened)).toBe(true)
    await act(async () => root.render(createElement(ActivePreview)))
    expect(activePath()).toBe(reopened)
    const preview = host.querySelector('[data-testid="github-markdown-preview"]')!
    const [anchor, absent, plan] = preview.querySelectorAll('a')
    const scroll = vi.spyOn(preview.querySelector('h1')!, 'scrollIntoView')
    await act(async () => anchor.click())
    expect(scroll).toHaveBeenCalledOnce()
    await act(async () => absent.click())
    expect(toast.error).toHaveBeenCalledWith(`Datei nicht gefunden: ${join(moved, 'B', missing)}`)
    expect(activePath()).toBe(reopened)
    const target = resolveImageSource(preview.querySelector('img')!.getAttribute('src')!)
    if (target.kind !== 'file' || !target.path.startsWith(dir + '/')) throw new Error('Expected local fixture image')
    const bytes = readFileSync(target.path)
    await act(async () => plan.click())
    expect(activePath()).toBe(join(moved, 'B', name))
    expect(host.querySelector('h1')?.textContent).toBe('Richtiger Inhalt aus B')
    expect(toast.error).toHaveBeenCalledOnce()
    expect(bytes.toString()).toBe(svg('Kopie B'))
    expect(target.path).toBe(join(moved, 'B', image))
  } finally {
    await act(async () => root.unmount())
    host.remove()
    replaceFileObjects([])
    useEditorStore.setState({ opened: [], activeId: undefined })
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    rmSync(dir, { recursive: true, force: true })
  }
})
