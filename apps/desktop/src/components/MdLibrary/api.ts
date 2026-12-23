import { invoke } from '@tauri-apps/api/core'

export interface LibraryStatus {
  ready: boolean
  revision: number
  scanning: boolean
  found: number
  files: number
  docs: number
  scannedAt: number
  roots: string[]
  error: string | null
}

export interface NameHit {
  documentKey: string
  path: string
  mtime: number
  size: number
  /** Other locations with identical content (at most 30 listed). */
  copies: string[]
  copyCount: number
}

export interface ContentHit {
  documentKey: string
  path: string
  mtime: number
  line: number
  snippet: string
  copies: string[]
  copyCount: number
}

export interface ContentResult {
  hits: ContentHit[]
  /** Documents read so far, newest first; pass back as `offset` to continue. */
  searched: number
  total: number
  complete: boolean
}

export const libraryStatus = () => invoke<LibraryStatus>('md_library_status')

export const selectFolders = (roots: string[]) => invoke<LibraryStatus>('md_library_select', { roots })
export const stopLibrary = () => invoke<LibraryStatus>('md_library_stop')
export const refreshLibrary = () => invoke<LibraryStatus>('md_library_refresh')

export const searchNames = (query: string, limit: number, boost: Record<string, number>) =>
  invoke<NameHit[]>('md_library_search', { query, limit, boost })

export const searchContent = (query: string, revision: number, offset: number, limit: number) =>
  invoke<ContentResult>('md_library_content', { query, revision, offset, limit })

export const cancelContent = () => invoke('md_library_cancel_content')

export const copyPaths = (path: string, offset: number) =>
  invoke<string[]>('md_library_copies', { path, offset })

const separator = (path: string) => /^(?:[a-z]:|\\\\)/i.test(path) ? '\\' : '/'

export const splitPath = (path: string) => {
  const sep = separator(path)
  const i = path.lastIndexOf(sep)
  if (i < 0) return { dir: '', name: path }
  const rootEnd = sep === '/' ? 0 : 2
  return { dir: path.slice(0, i <= rootEnd ? i + 1 : i), name: path.slice(i + 1) }
}

export const shortenHome = (path: string, home: string) => {
  const sep = separator(home)
  const h = home.endsWith(sep) ? home.slice(0, -1) : home
  if (!h) return path
  if (path === h) return '~'
  return path.startsWith(`${h}${sep}`) ? `~${path.slice(h.length)}` : path
}

export const queryTokens = (query: string) =>
  query.toLowerCase().split(/\s+/).filter(Boolean)

/** Splits `text` into plain and matched parts for every query word (case-insensitive). */
export const highlightParts = (text: string, tokens: string[]) => {
  const lower = text.toLowerCase()
  const marks = new Array<boolean>(text.length).fill(false)
  for (const t of tokens) {
    let i = lower.indexOf(t)
    while (t && i >= 0) {
      marks.fill(true, i, i + t.length)
      i = lower.indexOf(t, i + t.length)
    }
  }
  const parts: { text: string; mark: boolean }[] = []
  for (let i = 0; i < text.length; i += 1) {
    const last = parts[parts.length - 1]
    if (last && last.mark === marks[i]) last.text += text[i]
    else parts.push({ text: text[i], mark: marks[i] })
  }
  return parts
}

export const relativeTime = (secs: number, nowMs: number, lang = 'en') => {
  if (!secs) return ''
  const diff = Math.round(secs - nowMs / 1000)
  const rtf = new Intl.RelativeTimeFormat(lang, { numeric: 'auto', style: 'short' })
  const abs = Math.abs(diff)
  if (abs < 60) return rtf.format(0, 'minute')
  if (abs < 3600) return rtf.format(Math.round(diff / 60), 'minute')
  if (abs < 86_400) return rtf.format(Math.round(diff / 3600), 'hour')
  if (abs < 2_592_000) return rtf.format(Math.round(diff / 86_400), 'day')
  if (abs < 31_536_000) return rtf.format(Math.round(diff / 2_592_000), 'month')
  return rtf.format(Math.round(diff / 31_536_000), 'year')
}

export const mergeMatches = (names: NameHit[], hits: ContentHit[]) => {
  const searchable = new Map(hits.map((hit) => [hit.documentKey, hit]))
  const byName = names.map((hit) => {
    const match = searchable.get(hit.documentKey)
    searchable.delete(hit.documentKey)
    return { ...hit, snippet: match?.snippet, line: match?.line, matchPath: match?.path }
  })
  return { byName, byContent: [...searchable.values()] }
}
