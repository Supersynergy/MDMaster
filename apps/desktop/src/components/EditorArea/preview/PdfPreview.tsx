import useOpenedCacheStore from '@/stores/useOpenedCacheStore'
import { FileResultCode, FileSysResult, getFileNameFromPath } from '@/helper/filesys'
import { invoke } from '@tauri-apps/api/core'
import { useTranslation } from 'react-i18next'
import { openPath, revealItemInDir } from '@tauri-apps/plugin-opener'
import { FC, useEffect, useRef, useState } from 'react'
import styled from 'styled-components'
import { Button } from 'zens'

interface PdfPreviewProps {
  filePath?: string
  office?: boolean
}

type LoadState = { status: 'loading' } | { status: 'ok' } | { status: 'error'; message: string }

function base64ToBytes(base64: string): Uint8Array {
  const bin = atob(base64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return bytes
}

const pending = new Map<string, Promise<ArrayBuffer>>()

async function loadPages(filePath: string, office: boolean) {
  if (!office) {
    const result = await invoke<FileSysResult>('read_u8_array_from_file', { filePath })
    if (result.code !== FileResultCode.Success) throw new Error(result.content || 'Could not read file')
    return base64ToBytes(result.content)
  }
  let request = pending.get(filePath)
  if (!request) {
    request = invoke<ArrayBuffer>('office_preview', { filePath }).finally(() => pending.delete(filePath))
    pending.set(filePath, request)
  }
  return new Uint8Array((await request).slice(0))
}

async function renderPdf(container: HTMLElement, bytes: Uint8Array, signal: AbortSignal, office: boolean) {
  const [pdfjs, workerUrlModule] = await Promise.all([
    import('pdfjs-dist'),
    import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
  ])
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrlModule.default

  signal.throwIfAborted()
  const task = pdfjs.getDocument({ data: bytes })
  try {
    const doc = await task.promise
    const width = Math.max(1, (container.clientWidth || 720) - 48)
    const pageBudget = 48_000_000 / doc.numPages
    for (let n = 1; n <= doc.numPages; n++) {
      signal.throwIfAborted()
      const page = await doc.getPage(n)
      const base = page.getViewport({ scale: 1 })
      const cssScale = Math.min(width / base.width, 2)
      const scale = cssScale * (window.devicePixelRatio || 1)
      const maxScale = Math.sqrt(pageBudget / (base.width * base.height))
      const viewport = page.getViewport({ scale: office ? Math.min(scale, maxScale) : scale })
      if (office && (viewport.width < 1 || viewport.height < 1)) throw new Error('limit')
      signal.throwIfAborted()
      const canvas = document.createElement('canvas')
      canvas.width = Math.ceil(viewport.width)
      canvas.height = Math.ceil(viewport.height)
      canvas.style.width = `${Math.floor(base.width * cssScale)}px`
      canvas.className = 'pdf-page'
      canvas.setAttribute('aria-label', `${n} / ${doc.numPages}`)
      container.appendChild(canvas)
      await page.render({ canvas, viewport }).promise
      page.cleanup()
    }
  } finally {
    await task.destroy()
  }
}

export const PdfPreview: FC<PdfPreviewProps> = ({ filePath, office = false }) => {
  const { t } = useTranslation()
  const containerRef = useRef<HTMLDivElement>(null)
  const [state, setState] = useState<LoadState>({ status: 'loading' })

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    const container = containerRef.current
    if (!filePath || !container) return
    setState({ status: 'loading' })
    void loadPages(filePath, office)
      .then((data) => renderPdf(container, data, signal, office))
      .then(() => {
        if (signal.aborted) return
        setState({ status: 'ok' })
        const history = useOpenedCacheStore.getState()
        if (office && history.recentDocuments[0]?.path !== filePath) {
          void history.addRecentDocument({ path: filePath, name: getFileNameFromPath(filePath) || filePath }).catch(() => undefined)
        }
      })
      .catch((error) => {
        if (signal.aborted) return
        container.replaceChildren()
        setState({ status: 'error', message: error instanceof Error ? error.message : String(error) })
      })
    return () => {
      controller.abort()
      container.replaceChildren()
    }
  }, [filePath, office])

  const message = state.status === 'error' ? state.message : ''
  const officeError = message === 'unavailable' ? t('office.unavailable', 'Preview requires LibreOffice in Applications on macOS.')
    : message === 'size' ? t('office.size', 'The file exceeds the 32 MiB preview limit.')
    : message === 'limit' ? t('office.limit', 'Preview exceeded the time or PDF size limit.')
    : t('office.error', 'Cannot preview this document. Check file access, format and password protection.')

  return (
    <Container>
      {state.status === 'loading' && <Status role='status'>{office ? t('office.loading', 'Preparing read-only preview…') : 'Loading PDF…'}</Status>}
      {state.status === 'error' && (
        <Status role='alert'>
          <p>{office ? officeError : `Could not render PDF: ${message}`}</p>
          {filePath && (office
            ? <Button onClick={() => void revealItemInDir(filePath).catch(() => {})}>{t('office.finder', 'Show in Finder')}</Button>
            : <Button onClick={() => void openPath(filePath).catch(() => {})}>Open externally</Button>)}
        </Status>
      )}
      <Pages ref={containerRef} />
    </Container>
  )
}

const Container = styled.div`
  width: 100%;
  height: 100%;
  overflow: auto;
`

const Pages = styled.div`
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 16px;
  padding: 24px;

  .pdf-page {
    box-shadow: 0 2px 12px rgba(0, 0, 0, 0.25);
    border-radius: 2px;
    background: white;
    flex: none;
    max-width: 100%;
    height: auto;
  }
`

const Status = styled.div`
  display: flex;
  flex-direction: column;
  gap: 12px;
  align-items: center;
  padding: 48px 24px;
  color: ${(p) => p.theme.primaryFontColor};
`
