import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { PreviewContent } from './PreviewContent'

const { invoke, reveal, launch } = vi.hoisted(() => ({
  invoke: vi.fn().mockRejectedValue('invalid'), reveal: vi.fn().mockResolvedValue(null), launch: vi.fn(),
}))
vi.mock('@tauri-apps/api/core', () => ({ invoke }))
vi.mock('@tauri-apps/plugin-opener', () => ({ openPath: launch, revealItemInDir: reveal }))
vi.mock('zens', () => ({ Button: 'button', Image: 'img' }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (_: string, fallback: string) => fallback }) }))
vi.mock('../previewContextMenu', () => ({}))

it('only converts an active office tab and reveals broken documents without reopening them', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const host = document.createElement('div')
  const root = createRoot(host)
  const filePath = '/tmp/broken.docx'
  try {
    await act(async () => root.render(<PreviewContent type='office' filePath={filePath} active={false} />))
    expect(invoke).not.toHaveBeenCalled()
    await act(async () => root.render(<PreviewContent type='office' filePath={filePath} active />))
    expect(invoke.mock.calls).toEqual([['office_preview', { filePath }]])
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Cannot preview')
    await act(async () => host.querySelector('button')!.click())
    expect(reveal).toHaveBeenCalledWith(filePath)
    expect(launch).not.toHaveBeenCalled()
  } finally { await act(async () => root.unmount()) }
})
