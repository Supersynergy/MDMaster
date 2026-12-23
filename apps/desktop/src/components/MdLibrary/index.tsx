import { bumpFrecency, frecencyBoost } from '@/components/Explorer/FlatResults'
import { showContextMenu } from '@/components/ui-v2/ContextMenu'
import { useOpen } from '@/hooks'
import { handleOpenedPaths } from '@/services/openPaths'
import { open } from '@tauri-apps/plugin-dialog'
import { homeDir } from '@tauri-apps/api/path'
import { writeText } from '@tauri-apps/plugin-clipboard-manager'
import { revealItemInDir } from '@tauri-apps/plugin-opener'
import type { KeyboardEvent, MouseEvent } from 'react'
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { MenuItemData } from 'zens'
import { toast } from 'zens'
import {
  type ContentResult,
  type LibraryStatus,
  type NameHit,
  highlightParts,
  libraryStatus,
  queryTokens,
  refreshLibrary,
  selectFolders,
  stopLibrary,
  relativeTime,
  searchContent,
  searchNames,
  shortenHome,
  splitPath,
  cancelContent,
  copyPaths,
  mergeMatches,
} from './api'
import * as S from './styles'

const NAME_LIMIT = 150
const CONTENT_LIMIT = 60
const CONTENT_MIN_CHARS = 3

type Row = {
  key: string
  path: string
  copies: string[]
  copyCount: number
  mtime: number
  snippet?: string
  line?: number
  matchPath?: string
}

const Highlighted = ({ text, tokens }: { text: string; tokens: string[] }) => (
  <>
    {highlightParts(text, tokens).map((p, i) => (p.mark ? <mark key={i}>{p.text}</mark> : <span key={i}>{p.text}</span>))}
  </>
)

function MdLibrary() {
  const { t, i18n } = useTranslation()
  const { openFolder } = useOpen()
  const [status, setStatus] = useState<LibraryStatus | null>(null)
  const [includeContent, setIncludeContent] = useState(false)
  const [pending, setPending] = useState(false)
  const statusSeq = useRef(0)
  const [home, setHome] = useState('')
  const [query, setQuery] = useState('')
  const [named, setNamed] = useState<{ query: string; revision: number; hits: NameHit[] } | null>(null)
  const [text, setText] = useState<{ query: string; revision: number; result: ContentResult } | null>(null)
  const [contentBusy, setContentBusy] = useState(false)
  const [loadError, setLoadError] = useState(false)
  const [contentError, setContentError] = useState(false)
  const [expanded, setExpanded] = useState<string | null>(null)
  const [extraCopies, setExtraCopies] = useState<{ key: string; paths: string[] } | null>(null)
  const [copiesBusy, setCopiesBusy] = useState(false)
  const [cursor, setCursor] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const nameSeq = useRef(0)
  const contentSeq = useRef(0)
  const tokens = useMemo(() => queryTokens(query), [query])
  const tr = useCallback(
    (key: string, fallback: string, opts?: Record<string, unknown>) =>
      t(`library.${key}`, { defaultValue: fallback, ...opts }),
    [t],
  )

  const request = useCallback(async (action: () => Promise<LibraryStatus>, manual = false) => {
    const seq = ++statusSeq.current
    if (manual) setPending(true)
    try {
      const next = await action()
      if (seq === statusSeq.current) {
        setStatus(next)
        setLoadError(false)
      }
    } catch {
      if (seq === statusSeq.current) setLoadError(true)
    } finally {
      if (manual) setPending(false)
    }
  }, [])

  useEffect(() => {
    homeDir().then(setHome).catch(() => undefined)
    void request(libraryStatus)
  }, [request])

  useEffect(() => {
    if (pending) return
    const refresh = () => void request(libraryStatus)
    window.addEventListener('focus', refresh)
    const id = status?.scanning ? window.setInterval(refresh, 1000) : undefined
    return () => {
      window.clearInterval(id)
      window.removeEventListener('focus', refresh)
    }
  }, [pending, status?.scanning, request])

  const roots = status?.roots ?? []
  const changeFolders = (paths: string[]) => {
    setNamed(null)
    setText(null)
    setExtraCopies(null)
    setCursor(0)
    void request(() => selectFolders(paths), true)
  }
  const chooseFolder = async () => {
    try {
      const dir = await open({ directory: true })
      if (dir && !roots.includes(dir)) changeFolders([...roots, dir])
    } catch { setLoadError(true) }
  }

  const revision = status?.revision ?? 0
  const contentQuery = includeContent && query.trim().length >= CONTENT_MIN_CHARS ? query.trim() : ''
  const shownText = text?.query === contentQuery && text.revision === revision ? text.result : null
  const shownNames = named?.query === query && named.revision === revision ? named.hits : null

  useEffect(() => {
    if (!revision) return
    const seq = ++nameSeq.current
    const id = window.setTimeout(() => {
      searchNames(query, NAME_LIMIT, frecencyBoost())
        .then((hits) => {
          if (seq === nameSeq.current) setNamed({ query, revision, hits })
        })
        .catch(() => { if (seq === nameSeq.current) setLoadError(true) })
    }, 60)
    return () => {
      nameSeq.current += 1
      window.clearTimeout(id)
    }
  }, [query, revision])

  useEffect(() => {
    const seq = ++contentSeq.current
    setContentError(false)
    setContentBusy(false)
    if (!contentQuery || !revision) return
    setContentBusy(true)
    let started = false
    const id = window.setTimeout(() => {
      started = true
      searchContent(contentQuery, revision, 0, CONTENT_LIMIT)
        .then((result) => {
          if (seq === contentSeq.current) setText({ query: contentQuery, revision, result })
        })
        .catch(() => { if (seq === contentSeq.current) setContentError(true) })
        .finally(() => { if (seq === contentSeq.current) setContentBusy(false) })
    }, 250)
    return () => {
      contentSeq.current += 1
      window.clearTimeout(id)
      if (started) void cancelContent().catch(() => undefined)
    }
  }, [contentQuery, revision])

  const continueContent = () => {
    if (!shownText || shownText.complete || contentBusy) return
    const seq = ++contentSeq.current
    setContentBusy(true)
    setContentError(false)
    searchContent(contentQuery, revision, shownText.searched, CONTENT_LIMIT)
      .then((result) => {
        if (seq !== contentSeq.current) return
        setText({ query: contentQuery, revision, result: { ...result, hits: [...shownText.hits, ...result.hits] } })
      })
      .catch(() => { if (seq === contentSeq.current) setContentError(true) })
      .finally(() => { if (seq === contentSeq.current) setContentBusy(false) })
  }

  const { byName, byContent } = useMemo(
    () => mergeMatches(shownNames ?? [], shownText?.hits ?? []),
    [shownNames, shownText],
  )
  const rows: Row[] = useMemo(
    () => [...byName, ...byContent].map((hit) => ({ ...hit, key: `${revision}:${hit.path}` })),
    [byName, byContent, revision],
  )
  const contentStart = byName.length

  const updateQuery = (value: string) => {
    setQuery(value)
    setCursor(0)
    setExpanded(null)
    setLoadError(false)
  }

  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-row="${cursor}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [cursor])

  const openPath = useCallback(async (path: string) => {
    bumpFrecency(path)
    try {
      await handleOpenedPaths([path])
    } catch {
      toast.error(tr('open_error', 'Could not open this file. It may have moved.'))
    }
  }, [tr])

  const toggle = (key: string) => setExpanded((prev) => prev === key ? null : key)

  const moreCopies = (row: Row, shown: number) => {
    setCopiesBusy(true)
    copyPaths(row.path, shown)
      .then((next) => {
        if (!next.length) {
          toast.error(tr('copies_changed', 'Locations changed. Search again after refreshing the index.'))
          return
        }
        setExtraCopies((prev) => ({ key: row.key, paths: [...(prev?.key === row.key ? prev.paths : []), ...next] }))
      })
      .catch(() => toast.error(tr('copies_error', 'Could not load more locations.')))
      .finally(() => setCopiesBusy(false))
  }

  const showMenu = useCallback(
    (e: MouseEvent, path: string, others: string[], total = others.length, expand?: () => void) => {
      e.preventDefault()
      e.stopPropagation()
      const copy = (text: string) => {
        void writeText(text).then(() => toast.success(t('linkmenu.copied', { defaultValue: 'Copied' })))
          .catch(() => toast.error(tr('copy_error', 'Could not copy the path.')))
      }
      const items: MenuItemData[] = [
        { label: t('linkmenu.open', { defaultValue: 'Open' }), value: 'open', handler: () => void openPath(path) },
        {
          label: tr('open_folder', 'Open containing folder'),
          value: 'open-folder',
          handler: () => void openFolder(splitPath(path).dir),
        },
        {
          label: t('linkmenu.reveal', { defaultValue: 'Reveal in Finder' }),
          value: 'reveal',
          handler: () => void revealItemInDir(path).catch((err) => toast.error(String(err))),
        },
        { label: t('linkmenu.copy_path', { defaultValue: 'Copy path' }), value: 'copy', handler: () => copy(path) },
      ]
      if (others.length > 0) {
        items.push(
          { type: 'divider' },
          {
            label: tr('other_locations', 'Other locations ({{count}})', { count: total }),
            value: 'others',
            children: [
              ...others.slice(0, 5).map((p, i) => ({
                label: shortenHome(p, home),
                value: `other-${i}`,
                handler: () => void openPath(p),
              })),
              ...(expand && total > 5 ? [{ label: tr('show_locations', 'Show locations in sidebar'), value: 'expand', handler: expand }] : []),
            ],
          },
        )
        if (others.length === total) {
          items.push({ label: tr('copy_all_paths', 'Copy all paths'), value: 'copy-all', handler: () => copy([path, ...others].join('\n')) })
        }
      }
      showContextMenu({ x: e.clientX, y: e.clientY, items })
    },
    [home, openFolder, openPath, t, tr],
  )

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    const row = rows[cursor]
    if (e.key === 'ArrowDown' && rows.length) {
      e.preventDefault()
      setCursor((c) => Math.min(c + 1, rows.length - 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setCursor((c) => Math.max(c - 1, 0))
    } else if (e.key === 'Enter' && row) {
      e.preventDefault()
      void openPath(row.path)
    } else if (e.key === 'ArrowRight' && row?.copyCount && e.currentTarget.selectionStart === query.length && e.currentTarget.selectionEnd === query.length) {
      e.preventDefault()
      toggle(row.key)
    } else if (e.key === 'Escape' && query) {
      e.preventDefault()
      updateQuery('')
    }
  }

  const lang = i18n.language === 'frFR' ? 'fr' : i18n.language
  const fmt = (n: number) => n.toLocaleString(lang)
  const now = Date.now()
  const renderRow = (row: Row, index: number) => {
    const { dir, name } = splitPath(row.path)
    const open = expanded === row.key
    const copies = extraCopies?.key === row.key ? [...row.copies, ...extraCopies.paths] : row.copies
    const total = row.copyCount + 1
    return (
      <div key={row.key}>
        <S.Row
          data-row={index}
          $active={index === cursor}
          onMouseEnter={() => setCursor(index)}
          onContextMenu={(e) => showMenu(e, row.path, copies, row.copyCount, () => setExpanded(row.key))}
        >
          <S.OpenRow type='button' title={row.path} onClick={() => void openPath(row.path)}>
            <S.RowTitle>
              <i className='ri-markdown-line' aria-hidden='true' />
              <span className='name'><Highlighted text={name} tokens={tokens} /></span>
            </S.RowTitle>
            {row.snippet && (
              <S.Snippet title={row.matchPath && row.matchPath !== row.path ? row.matchPath : undefined}>
                <span className='line'>{row.line}</span>
                <Highlighted text={row.snippet} tokens={tokens} />
              </S.Snippet>
            )}
            <S.RowMeta>
              <span className='dir'><Highlighted text={shortenHome(dir, home)} tokens={tokens} /></span>
              <span className='age'>{relativeTime(row.mtime, now, lang)}</span>
            </S.RowMeta>
          </S.OpenRow>
          {row.copyCount > 0 && (
            <S.CopyBadge
              type='button'
              $open={open}
              aria-expanded={open}
              aria-label={tr('locations_toggle', '{{count}} locations with the same content', { count: total })}
              title={tr('locations_toggle', '{{count}} locations with the same content', { count: total })}
              onClick={() => toggle(row.key)}
            >{fmt(total)}</S.CopyBadge>
          )}
        </S.Row>
        {open && (
          <S.Copies>
            {copies.map((p) => (
              <S.CopyRow
                key={p}
                type='button'
                title={p}
                onClick={() => void openPath(p)}
                onContextMenu={(e) => showMenu(e, p, [row.path, ...copies.filter((c) => c !== p)], row.copyCount)}
              >
                <i className='ri-arrow-right-s-line' aria-hidden='true' />
                <span>{shortenHome(p, home)}</span>
              </S.CopyRow>
            ))}
            {row.copyCount > copies.length && (
              <S.MoreButton type='button' disabled={copiesBusy} onClick={() => moreCopies(row, copies.length)}>
                {tr('more_copies', '+{{n}} more', { n: fmt(row.copyCount - copies.length) })}
              </S.MoreButton>
            )}
          </S.Copies>
        )}
      </div>
    )
  }

  const scanning = status?.scanning
  const hiddenCopies = status ? status.files - status.docs : 0

  return (
    <S.Container>
      <S.Top>
        <S.Search>
          <i className='ri-search-line' aria-hidden='true' />
          <input
            ref={inputRef}
            value={query}
            spellCheck={false}
            maxLength={512}
            aria-label={tr('search_label', 'Search selected folders')}
            placeholder={tr('placeholder', 'Name or folder…')}
            onChange={(e) => updateQuery(e.target.value)}
            onKeyDown={onKeyDown}
          />
          {query && (
            <S.IconButton type='button' aria-label={tr('clear', 'Clear')} onClick={() => { updateQuery(''); inputRef.current?.focus() }}>
              <i className='ri-close-line' aria-hidden='true' />
            </S.IconButton>
          )}
        </S.Search>
        <S.Controls>
          <label><input type='checkbox' checked={includeContent} onChange={(e) => setIncludeContent(e.target.checked)} />
            {tr('include', 'Also search contents')}
          </label>
          {roots.map((path) => (
            <div key={path}>
              <span title={path}>{shortenHome(path, home)}</span>
              <S.IconButton type='button' disabled={scanning || pending} aria-label={tr('remove', 'Remove {{path}}', { path })}
                onClick={() => changeFolders(roots.filter((p) => p !== path))}>
                <i className='ri-close-line' aria-hidden='true' />
              </S.IconButton>
            </div>
          ))}
          <S.MoreButton type='button' disabled={scanning || pending || !status} onClick={chooseFolder}>
            {tr('add', 'Choose folder')}
          </S.MoreButton>
          {roots.length > 0 && <small>{tr('scope_hint', 'Excludes build, cache and dependency folders, app bundles and top-level Library, Movies, Music/Music and go/pkg.')}</small>}
          <S.MoreButton type='button' disabled={pending || !roots.length}
            onClick={() => void request(scanning ? stopLibrary : refreshLibrary, true)}>
            {scanning ? tr('stop', 'Stop') : status?.ready ? tr('refresh', 'Update index') : tr('create', 'Create index')}
          </S.MoreButton>
        </S.Controls>
        {/* ui-design: keep middot-join — matches the explorer's compact status lines */}
        <S.Status>
          <span role='status' title={status?.scannedAt ? new Date(status.scannedAt * 1000).toLocaleString(lang) : undefined}>
            {scanning
              ? tr('scanning', 'Indexing… {{n}} found', { n: fmt(status?.found ?? 0) })
              : status?.ready
                ? tr('summary', '{{n}} files', { n: fmt(status.docs) })
                : tr('not_indexed', 'Not indexed yet')}
            {!scanning && hiddenCopies > 0 && (
              <span title={tr('copies_hint', 'Identical copies are grouped under one entry')}>
                {' · '}
                {tr('copies_grouped', '{{n}} copies grouped', { n: fmt(hiddenCopies) })}
              </span>
            )}
            {!scanning && status?.scannedAt ? ` · ${relativeTime(status.scannedAt, now, lang)}` : ''}
          </span>
        </S.Status>
        {(status?.error || loadError) && <S.Error role='alert'>{tr('index_error', 'Check folder access and try again.')}</S.Error>}
      </S.Top>
      <S.List ref={listRef} role='region' aria-label={tr('results', 'Markdown files')}>
        {byName.length > 0 && (
          <S.Section>
            <span>{query ? tr('by_name', 'Name & folder') : tr('recent', 'Recent & frequent')}</span>
            {byName.length === NAME_LIMIT && <span>{tr('top_results', 'Top {{n}}', { n: NAME_LIMIT })}</span>}
          </S.Section>
        )}
        {rows.slice(0, contentStart).map((row, i) => renderRow(row, i))}
        {contentQuery && (
          <S.Section>
            <span>{tr('by_content', 'In text')}</span>
            <span>
              {contentBusy
                ? tr('searching', 'searching…')
                : shownText && !shownText.complete
                  ? tr('partial_content', 'newest {{searched}} of {{total}}', {
                      searched: fmt(shownText.searched),
                      total: fmt(shownText.total),
                    })
                  : ''}
            </span>
          </S.Section>
        )}
        {rows.slice(contentStart).map((row, i) => renderRow(row, contentStart + i))}
        {contentError && <S.Error role='status'>{tr('text_error', 'Text search did not finish.')}</S.Error>}
        {contentQuery && shownText && !shownText.complete && !contentBusy && (
          <S.MoreButton type='button' onClick={continueContent}>
            {tr('search_older', 'Search older files')}
          </S.MoreButton>
        )}
        {shownNames && rows.length === 0 && !contentBusy && !contentError && (
          <S.Empty>{query ? (shownText && !shownText.complete ? tr('no_match_yet', 'No matches in the files checked so far') : tr('no_match', 'No matching Markdown files')) : tr('empty', 'No Markdown files found')}</S.Empty>
        )}
      </S.List>
    </S.Container>
  )
}

export default memo(MdLibrary)
