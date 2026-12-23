import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import MdLibrary from './index'

const { invoke, openPath, contextMenu } = vi.hoisted(() => ({
  invoke: vi.fn(), openPath: vi.fn(), contextMenu: vi.fn(),
}))

vi.mock('@tauri-apps/api/core', () => ({ invoke }))
vi.mock('zens', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock('@tauri-apps/api/path', () => ({ homeDir: async () => '/home/user' }))
vi.mock('@/hooks', () => ({ useOpen: () => ({ openFolder: vi.fn() }) }))
vi.mock('@/services/openPaths', () => ({ handleOpenedPaths: openPath }))
vi.mock('@/components/Explorer/FlatResults', () => ({ bumpFrecency: vi.fn(), frecencyBoost: () => ({}) }))
vi.mock('@/components/ui-v2/ContextMenu', () => ({ showContextMenu: contextMenu }))
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    i18n: { language: 'en' },
    t: (_: string, options: { defaultValue: string; count?: number }) => options.defaultValue.replace('{{count}}', String(options.count)),
  }),
}))

it('combines text with a name hit and exposes a duplicate for opening', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const path = '/home/user/notes/Orbits.md'
  const copy = '/home/user/archive/Orbits copy.md'
  const hit = { path, documentKey: path, copies: [copy], copyCount: 1, mtime: 0, size: 40 }
  invoke.mockImplementation(async (command: string) => {
    if (command === 'md_library_status') return { ready: true, revision: 1, roots: ['/home/user'], scanning: false, files: 2, docs: 1 }
    if (command === 'md_library_search') return [hit]
    if (command === 'md_library_cancel_content') return null
    if (command === 'md_library_content') return { hits: [{ ...hit, line: 7, snippet: 'The orbit has a period' }], complete: true }
    throw new Error(`Unexpected command ${command}`)
  })
  vi.useFakeTimers()
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  try {
    await act(async () => root.render(<MdLibrary />))
    await act(async () => vi.advanceTimersByTimeAsync(60))
    const search = host.querySelector('input')!
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    await act(async () => {
      setValue.call(search, 'orbit')
      search.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => vi.advanceTimersByTimeAsync(250))
    expect(invoke.mock.calls.some(([cmd]) => cmd === 'md_library_content')).toBe(false)
    await act(async () => host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click())
    await act(async () => vi.advanceTimersByTimeAsync(250))
    expect(invoke).toHaveBeenCalledWith('md_library_content', { query: 'orbit', revision: 1, offset: 0, limit: 60 })
    expect(host.querySelectorAll('[data-row]')).toHaveLength(1)
    expect(host.querySelector('[data-row]')?.textContent).toContain('The orbit has a period')
    expect(host.textContent).not.toContain('Orbits copy.md')

    const row = host.querySelector('[data-row]')!
    await act(async () => row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true })))
    expect(contextMenu).toHaveBeenCalledWith(expect.objectContaining({
      items: expect.arrayContaining([expect.objectContaining({ label: 'Other locations (1)' })]),
    }))
    await act(async () => row.querySelector<HTMLButtonElement>('button[aria-expanded]')!.click())
    const location = host.querySelector<HTMLButtonElement>(`button[title="${copy}"]`)
    expect(location?.textContent).toContain('Orbits copy.md')
    await act(async () => location!.click())
    expect(openPath).toHaveBeenCalledWith([copy])
  } finally {
    await act(async () => root.unmount())
    host.remove()
    vi.useRealTimers()
  }
})
