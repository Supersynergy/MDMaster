import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { enableMapSet } from 'immer'
import { createInstance } from 'i18next'
import { I18nextProvider } from 'react-i18next'
import { expect, it, vi } from 'vitest'
import de from '../../../../../locales/links/de.json'
import en from '../../../../../locales/links/en.json'
import { setFileObject } from '@/helper/files'
import useEditorStore from '@/stores/useEditorStore'
import useEditorStateStore from '@/stores/useEditorStateStore'
import EditorAreaTabs from './EditorAreaTabs'

vi.mock('zens', () => ({ Tooltip: ({ children }: { children: React.ReactNode }) => children }))
vi.mock('@/components/Modal', () => ({ MODAL_CONFIRM_ID: 'confirm' }))
vi.mock('@/components/ui-v2/ContextMenu', () => ({ showContextMenu: vi.fn() }))
enableMapSet()
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

it.each(['de', 'en'])('names all five controls and follows the selected document in %s', async lng => {
  const i18n = createInstance()
  await i18n.init({ lng, resources: { de: { translation: de }, en: { translation: en } }, interpolation: { escapeValue: false } })
  setFileObject('a', { id: 'a', name: 'A & B.txt', kind: 'file' })
  setFileObject('b', { id: 'b', name: 'B.md', kind: 'file' })
  setFileObject('start', { id: 'start', name: 'Start', kind: 'new_tab' })
  useEditorStore.setState({ opened: ['a'], activeId: 'a' })
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const headings = () => [...host.querySelectorAll('h1,[role=heading][aria-level="1"]')].map(e => e.textContent)
  const icons = () => [...host.querySelectorAll<HTMLButtonElement>('button.icon')]
  try {
    await act(async () => root.render(<I18nextProvider i18n={i18n}><EditorAreaTabs /></I18nextProvider>))
    expect(icons().map(b => b.getAttribute('aria-label'))).toEqual(lng === 'de'
      ? ['Vorheriger Tab', 'Nächster Tab', 'A & B.txt schließen', 'Neuer Tab', 'Weitere Tab-Aktionen']
      : ['Previous tab', 'Next tab', 'Close A & B.txt', 'New tab', 'More tab actions'])
    expect(headings()).toEqual(['A & B.txt'])
    expect(icons().slice(0, 2).every(b => b.disabled)).toBe(true)
    await act(async () => { useEditorStore.setState({ opened: ['a', 'b', 'start'] }) })
    await act(async () => icons()[1].click())
    expect(headings()).toEqual(['B.md'])
    const title = host.querySelector<HTMLButtonElement>('button[aria-current=true]')!
    title.focus()
    expect(document.activeElement).toBe(title)
    await act(async () => { useEditorStateStore.getState().setIdStateMap('b', { hasUnsavedChanges: true }) })
    expect(document.activeElement).toBe(title)
    expect(title.getAttribute('aria-label')).toContain(lng === 'de' ? 'ungespeichert' : 'unsaved')
    await act(async () => icons()[1].click())
    expect(headings()).toEqual([]) // EmptyState owns the MDMaster heading.
    await act(async () => title.click())
    expect(headings()).toEqual(['B.md'])
  } finally {
    await act(async () => root.unmount())
    useEditorStateStore.getState().delIdStateMap('b')
    host.remove()
  }
})
