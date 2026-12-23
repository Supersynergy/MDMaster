import { useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { create } from 'zustand'
import { getFileObject } from '@/helper/files'
import { addRecoveredDraft } from '@/services/editor-file'
import { allowedDraft, createDraft, listDrafts, readDraft, type DraftInfo, type DraftStatus } from '@/services/draftRecovery'
import useEditorStateStore from '@/stores/useEditorStateStore'
import useEditorStore from '@/stores/useEditorStore'

type Binding = { controller: ReturnType<typeof createDraft>; status: DraftStatus; editable: boolean; enabled: boolean }
const useBindings = create<Record<string, Binding>>(() => ({}))

// The toolbar only sees the active binding. A tab owns its timer, snapshot and key.
export function useDraftProtection(id: string, editable: boolean, read: () => string) {
  const latest = useRef(read)
  const [controller] = useState(() => createDraft(
    () => latest.current(),
    () => {
      const file = getFileObject(id)
      return Boolean(file && file.kind === 'file' && !file.partial && allowedDraft(file.path || file.name)
        && useBindings.getState()[id]?.editable)
    },
    status => {
      const entry = useBindings.getState()[id]
      if (entry?.controller === controller && (status.state !== 'pending' || entry.status.state !== 'pending')) {
        useBindings.setState({ [id]: { ...entry, status, enabled: status.state === 'pending' || !!controller.ticket() } })
      }
    },
  ))
  useLayoutEffect(() => {
    useBindings.setState({ [id]: { controller, status: { state: 'off' }, editable: false, enabled: false } })
    return () => {
      const { [id]: removed, ...rest } = useBindings.getState()
      if (removed?.controller === controller) useBindings.setState(rest, true)
      controller.stop()
    }
  }, [id, controller])
  useLayoutEffect(() => {
    latest.current = read
    const entry = useBindings.getState()[id]
    if (entry.editable !== editable) useBindings.setState({ [id]: { ...entry, editable } })
  }, [id, editable, read])
  return controller
}

function Protect({ id, binding }: { id: string; binding: Binding }) {
  const { t } = useTranslation()
  const dialog = useRef<HTMLDialogElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const { controller, status, editable, enabled } = binding
  const file = getFileObject(id)
  if (!enabled && (!editable || !file || file.kind !== 'file' || file.partial || !allowedDraft(file.path || file.name))) return null
  return <>
    <span role='status'>{status.state === 'secured'
      ? t('draft.secured', { time: new Date(status.time).toLocaleTimeString() })
      : t(`draft.${status.state}`)}</span>
    {enabled ? <button type='button' onClick={controller.stop}>{t('draft.stop')}</button>
      : <button type='button' onClick={() => dialog.current?.showModal()}>{t('draft.protect')}</button>}
    <dialog ref={dialog} aria-label={t('draft.protect')} style={dialogStyle}
      onClose={() => { if (input.current) input.current.value = '' }} onKeyDown={e => e.stopPropagation()}>
      <form autoComplete='off' onSubmit={e => {
        e.preventDefault()
        const phrase = input.current!.value
        input.current!.value = ''
        dialog.current?.close()
        if (useEditorStore.getState().activeId !== id || !editable) return
        void controller.start(phrase, !!useEditorStateStore.getState().idStateMap.get(id)?.hasUnsavedChanges)
      }}>
        <h2>{t('draft.protect')}</h2>
        <p>{t('draft.privacy')}</p><p>{t('draft.limits')}</p><p>{t('draft.risk')}</p>
        <label>{t('draft.phrase')}<input ref={input} type='password' required minLength={12} maxLength={1024}
          style={{ display: 'block', width: '100%', marginBlock: 12 }} autoComplete='off' /></label>
        <button type='button' onClick={() => dialog.current?.close()}>{t('draft.cancel')}</button>{' '}
        <button type='submit'>{t('draft.enable')}</button>
      </form>
    </dialog>
  </>
}

const dialogStyle = { color: 'CanvasText', background: 'Canvas', border: '1px solid GrayText', borderRadius: 10,
  padding: 22, maxWidth: 'min(460px, 85vw)', lineHeight: 1.5, fontSize: 14 }

export default function DraftRecovery({ activeId }: { activeId?: string }) {
  const binding = useBindings(state => activeId ? state[activeId] : undefined)
  return <div className='draft-controls'>
    <style>{`
      .draft-controls { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end;
        gap: 4px 8px; padding: 4px 12px; border-top: 1px solid #80808044; font-size: 12px; }
      .draft-controls > [role=status] { flex: 1; min-width: 10em; padding-inline: 4px; }
      .draft-controls button { border: 1px solid #80808066; color: inherit; background: transparent;
        font: inherit; cursor: pointer; border-radius: 6px; padding: 4px 9px; min-height: 26px; }
      .draft-controls button:hover { background: #80808022; }
      .draft-controls dialog::backdrop { background: #10232c66; }
      .draft-controls dialog { margin: auto; box-shadow: 0 12px 50px #0003; }
      .draft-controls h2 { font-size: 18px; margin: 0 0 12px; }
      .draft-controls p { margin: 10px 0; }
      .draft-controls input, .draft-controls select { box-sizing: border-box; border: 1px solid #80808099;
        font: inherit; background: Canvas; color: CanvasText; padding: 6px; border-radius: 6px; }
      .draft-controls button[type=submit] { background: #126966; color: white; padding: 6px 12px; }
      .draft-controls button:disabled { opacity: .6; cursor: wait; }
    `}</style>
    {activeId && binding && <Protect key={activeId} id={activeId} binding={binding} />}
    <Restore />
  </div>
}

function Restore() {
  const { t } = useTranslation()
  const dialog = useRef<HTMLDialogElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const request = useRef(0)
  const [items, setItems] = useState<DraftInfo[]>([])
  const [selected, setSelected] = useState(0)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)

  async function run(action: () => Promise<() => void>) {
    const token = ++request.current
    setBusy(true)
    setFailed(false)
    try {
      const commit = await action()
      if (token === request.current && dialog.current?.open) commit()
    } catch {
      if (token === request.current && dialog.current?.open) setFailed(true)
    } finally {
      if (token === request.current) setBusy(false)
    }
  }
  function show() {
    setItems([])
    setSelected(0)
    dialog.current?.showModal()
    void run(async () => {
      const list = await listDrafts()
      return () => setItems(list)
    })
  }
  return <>
    <button type='button' onClick={show}>{t('draft.restore')}</button>
    <dialog ref={dialog} aria-label={t('draft.restore')} style={dialogStyle} onKeyDown={e => e.stopPropagation()}
      onClose={() => {
        request.current++
        if (input.current) input.current.value = ''
        setItems([])
      }}>
      <form autoComplete='off' onSubmit={e => {
        e.preventDefault()
        const info = items[selected]
        if (!info || busy) return
        const phrase = input.current!.value
        input.current!.value = ''
        void run(async () => {
          const text = await readDraft(info, phrase)
          return () => {
            addRecoveredDraft(text)
            dialog.current?.close()
          }
        })
      }}>
        <h2>{t('draft.restore')}</h2>
        {items.length > 0 && <>
          <p>{t('draft.copy')}</p>
          <label>{t('draft.choose')}
            <select style={{ display: 'block', width: '100%', marginBlock: 12 }} value={selected} disabled={busy}
              onChange={e => { setSelected(Number(e.target.value)); setFailed(false); input.current!.value = '' }}>
              {items.map((item, index) => <option value={index} key={item.id}>
                {new Date(item.time).toLocaleString()} · {item.size.toLocaleString()} B{item.saved ? ` · ${t('draft.saved')}` : ''}
              </option>)}
            </select>
          </label>
          <label>{t('draft.phrase')}<input ref={input} type='password' required minLength={12} maxLength={1024}
            style={{ display: 'block', width: '100%', marginBlock: 12 }} autoComplete='off' disabled={busy} /></label>
        </>}
        {failed && <p role='alert'>{t('draft.failed')}</p>}
        {busy && <p role='status'>{t('draft.pending')}</p>}
        {!failed && !busy && !items.length && <p>{t('draft.empty')}</p>}
        <button type='button' onClick={() => dialog.current?.close()}>{t('draft.cancel')}</button>{' '}
        {!!items.length && <button type='submit' disabled={busy}>{t('draft.unlock')}</button>}
      </form>
    </dialog>
  </>
}
