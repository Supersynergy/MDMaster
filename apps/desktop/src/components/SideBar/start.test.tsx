import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import SideBar from './index'

const invoke = vi.hoisted(() => vi.fn(async () => ({ ready: false, roots: [], scanning: false })))
vi.mock('@tauri-apps/api/core', () => ({ invoke }))
vi.mock('@tauri-apps/api/path', () => ({ homeDir: async () => '/home/user' }))
vi.mock('@/components/Explorer', () => ({ default: () => <div>Explorer</div> }))
vi.mock('@/components/Explorer/FlatResults', () => ({ frecencyBoost: () => ({}) }))
vi.mock('@/hooks', () => ({ useOpen: () => ({}) }))
vi.mock('@/services/openPaths', () => ({}))
vi.mock('@/components/ui-v2/ContextMenu', () => ({}))
vi.mock('@/stores', () => ({ useEditorStore: () => false }))
vi.mock('zens', () => ({ Tooltip: ({ children }: { children: React.ReactNode }) => children }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ i18n: { language: 'en' }, t: (key: string) => key }) }))

it('starts and restarts in Explorer and only asks for status on library visits, even after six hours', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  await import('@/components/MdLibrary')
  vi.useFakeTimers()
  try {
    for (let launch = 0; launch < 2; launch++) {
      const host = document.createElement('div')
      const root = createRoot(host)
      invoke.mockClear()
      await act(async () => root.render(<SideBar />))
      expect(host.textContent).toBe('Explorer')
      expect(invoke).not.toHaveBeenCalled()
      for (let visit = 0; visit < 2; visit++) {
        await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="library.title"]')!.click())
        await act(async () => vi.advanceTimersByTimeAsync(21601000))
        await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Explorer"]')!.click())
      }
      expect(invoke.mock.calls.filter(([cmd]: unknown[]) => cmd !== 'md_library_cancel_content')).toEqual([['md_library_status'], ['md_library_status']])
      await act(async () => root.unmount())
    }
  } finally { vi.useRealTimers() }
})
