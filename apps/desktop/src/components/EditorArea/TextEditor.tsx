import { EVENT } from '@/constants'
import { captureError } from '@/errorReporting'
import { clipboardRead } from '@/helper/clipboard'
import bus from '@/helper/eventBus'
import { createSaveQueue,
  delSaveOpenedEditorEntries,
  getFileObject,
  setSaveOpenedEditorEntries,
  updateFileObject,
} from '@/helper/files'
import {
  canvasDataToBinary,
  FileResultCode,
  FileSysResult,
  getFileNameFromPath,
  getFolderPathFromPath,
} from '@/helper/filesys'
import { FileTypeConfig, isTextfileType } from '@/helper/fileTypeHandler'
import {
  classifyMarkdownSize,
  formatDocSizeLabel,
  LARGE_WYSIWYG_NODE_SIZE,
  type LargeModeReason,
  recommendedModeForMarkdown,
} from '@/helper/largeMarkdown'
import { analyzeMarkdownContent } from '@/helper/markdownInsights'
import { normalizeMarkdownSource } from '@/helper/markdownText'
import {
  expandHome,
  expandUserPath,
  findPathCandidates,
  pathLabel,
  resolveAgainst,
} from '@/helper/pathCandidates'
import { speak, speechEngines, stopSpeaking, type SpeechEngine } from '@/helper/speech'
import { openTerminalAt, shellQuote } from '@/helper/terminal'
import { printActiveDocument } from '@/helper/printDocument'
import { debounce, type DebouncedFunc, throttle } from '@/helper/timing'
import { useEditorKeybindingStore } from '@/hooks/useKeyboard'
import { getFileContent, initialFileContent } from '@/services/file-info'
import { createSaveSnapshot } from '@/services/saveSnapshot'
import { useCommandStore, useEditorStateStore, useEditorStore } from '@/stores'
import useAppSettingStore from '@/stores/useAppSettingStore'
import useEditorCounterStore from '@/stores/useEditorCounterStore'
import useEditorViewTypeStore from '@/stores/useEditorViewTypeStore'
import useOpenedCacheStore from '@/stores/useOpenedCacheStore'
import { invoke } from '@tauri-apps/api/core'
import { writeText } from '@tauri-apps/plugin-clipboard-manager'
import { revealItemInDir } from '@tauri-apps/plugin-opener'
import { save } from '@tauri-apps/plugin-dialog'
import classNames from 'classnames'
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useMount, useUnmount } from 'react-use'
import {
  createSourceCodeDelegate,
  EditorChangeEventParams,
  EditorChangeHandler,
  EditorContext,
  EditorRef,
  EditorViewType,
  MfCodemirrorView,
  Editor as MfEditor,
  EditorProps as MfEditorProps,
} from 'rme'
import { toast } from 'zens'
import { toggleContextMenu } from '@/components/ui-v2/ContextMenu'
import { buildEditorContextMenu, readEditorContextTarget } from './editorContextMenu'
import { resolveLocalHref } from '@/helper/localLink'
import {
  ANCHOR_EVENT,
  copyImageToClipboard,
  openLinkHref,
  openWikiLink,
  openWithDefaultApp,
  type AnchorRequest,
} from '@/services/linkOpener'
import { installSublimeSourceEditing } from './sublimeSourceEditing'
import { applySourceLanguage } from './sourceLanguage'
import { createWysiwygDelegateOptions } from './createWysiwygDelegateOptions'
import { createMdviewyWysiwygDelegate } from './createMdviewyWysiwygDelegate'
import { EditorWrapper, normalizeEditorContentWidth } from './EditorWrapper'
import { installHandoffEditing } from './handoffEditing'
import { installSourceLinks } from './sourceLinks'
import { findRenderedHeading, findSourceHeading } from './anchorScroll'
import { GitHubMarkdownPreview, requiresSourceSafeEditing } from './GitHubMarkdownPreview'
import { WarningHeader } from './styles'
import { useDraftProtection } from './DraftRecovery'

type SaveHandlerParams = {
  /**
   * when active is true, saveHandler will save the file content to disk.
   * when active is false, saveHandler will save when editor is active.
   */
  active?: boolean
  /** Always ask for a destination, even when the file already has a path. */
  saveAs?: boolean
  onSuccess?: () => void
  onFinally?: () => void
}

export const sourceCodeCodemirrorViewMap: Map<string, MfCodemirrorView> = new Map()

function TextEditor(props: TextEditorProps) {
  const { id, active, fileTypeConfig } = props
  const curFile = getFileObject(id)
  const createDelegate = useCallback(
    (editorViewType = EditorViewType.WYSIWYG, sourceCodeLanguage?: string) => {
      if (editorViewType === 'sourceCode') {
        return createSourceCodeDelegate({
          language: sourceCodeLanguage,
          disableAllBuildInShortcuts: true,
          overrideShortcutMap: useEditorKeybindingStore.getState().editorKeybingMap,
          clipboardReadFunction: clipboardRead,
          onCodemirrorViewLoad: (cmView) => {
            installSublimeSourceEditing(cmView)
            installHandoffEditing(cmView, curFile.name)
            installSourceLinks(cmView, {
              docPath: () => getFileObject(id)?.path,
              expand: expandUserPath,
              exists: (path) => invoke<boolean>('file_exists', { filePath: path }),
              open: (href, wiki) => {
                void (wiki ? openWikiLink(href) : openLinkHref(href))
              },
            })
            applySourceLanguage(cmView, curFile.name)
            sourceCodeCodemirrorViewMap.set(id, cmView)
          },
        })
      } else {
        return createMdviewyWysiwygDelegate(createWysiwygDelegateOptions(id))
      }
    },
    [id],
  )
  const [loadError, setLoadError] = useState<string>()

  const { setEditorDelegate, setEditorCtx, getEditorContent, insertNodeToFolderData } =
    useEditorStore()
  const { execute } = useCommandStore()
  const { t } = useTranslation()
  const { settingData } = useAppSettingStore()
  const editorViewType = useEditorViewTypeStore(
    (state) => state.editorViewTypeMap.get(id) ?? fileTypeConfig.defaultMode,
  )
  const [content, setContent] = useState<string>()
  const [largeDocNotice, setLargeDocNotice] = useState<LargeModeReason | null>(null)
  const [voices, setVoices] = useState<SpeechEngine[]>([])
  const [delegate, setDelegate] = useState(() =>
    // Non-textfile types (e.g. RTF) reach this editor only through an explicit
    // sourceCode view — build the matching delegate, not the type's default.
    createDelegate(
      isTextfileType(fileTypeConfig) ? fileTypeConfig.defaultMode : editorViewType,
      fileTypeConfig.type,
    ),
  )

  const debounceSaveHandlerCacheRef = useRef<DebouncedFunc<() => Promise<void>>>(null)
  const [enqueueSave] = useState(createSaveQueue)
  const [snapshot] = useState(() => createSaveSnapshot((args) =>
    invoke<FileSysResult | { code: 'Conflict'; content: string }>('write_file', args),
  ))
  const [conflictPath, setConflictPath] = useState<string>()
  const mounted = useRef(false)
  useLayoutEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      debounceSaveHandlerCacheRef.current?.cancel()
    }
  }, [])
  const editorRef = useRef<EditorRef>(null)
  const editorContextRef = useRef<EditorChangeEventParams>(null)

  const updateEditorCounter = useCallback(
    (markdown: string) => {
      useEditorCounterStore.getState().addEditorCounter({
        id,
        data: analyzeMarkdownContent(markdown),
      })
    },
    [id],
  )

  const updateEditorCounterFromDoc = useCallback(
    (doc: EditorChangeEventParams['state']['doc']) => {
      // Avoid running expensive WYSIWYG Markdown serialization on large docs
      // solely to refresh the status-bar counters.
      if (typeof doc?.nodeSize === 'number' && doc.nodeSize > LARGE_WYSIWYG_NODE_SIZE) {
        updateEditorCounter(doc.textBetween(0, doc.content.size, '\n'))
        return
      }
      updateEditorCounter(delegate.docToString(doc))
    },
    [delegate, updateEditorCounter],
  )

  const debounceUpdateEditorCounterFromDoc = useMemo(
    () => debounce(updateEditorCounterFromDoc, 300),
    [updateEditorCounterFromDoc],
  )

  const refreshTocSoon = useCallback(() => {
    const run = () => {
      if (!active) return
      if (useEditorStore.getState().activeId !== id) return
      execute('app:toc_refresh')
    }

    run()
    requestAnimationFrame(run)
    ;[40, 120, 300].forEach((delay) => window.setTimeout(run, delay))
  }, [active, execute, id])

  // StrictMode replays unmount cleanup, including delIdStateMap, on first mount.
  const [initiallyDirty] = useState(() => !curFile.path &&
    useEditorStateStore.getState().idStateMap.get(id)?.hasUnsavedChanges === true)
  useMount(async () => {
    if (initiallyDirty && !useEditorStateStore.getState().idStateMap.has(id)) {
      useEditorStateStore.getState().setIdStateMap(id, { hasUnsavedChanges: true })
    }
    setEditorDelegate(id, delegate)
    // Voices are looked up once; the menu only lists what is installed.
    setVoices(await speechEngines())
  })

  useUnmount(() => {
    debounceUpdateEditorCounterFromDoc.cancel()
    useEditorCounterStore.getState().deleteEditorCounter({ id })
    // Path-stable ids mean a reopened file would briefly see the destroyed
    // view — drop the reference on unmount.
    sourceCodeCodemirrorViewMap.delete(id)
    const { delIdStateMap } = useEditorStateStore.getState()

    delIdStateMap(id)
  })

  const filePath = curFile.path
  // The file registry is not reactive. Refresh the preview base even when the text is unchanged.
  const [savedPath, setSavedPath] = useState<string>()
  // Snapshot before the first effect, including React's StrictMode replay.
  const [initialDocument] = useState(() => ({
    file: curFile,
    path: filePath,
    content: initialFileContent.get(curFile),
  }))
  const preloadedContent = filePath === initialDocument.path ? initialDocument.content : undefined
  const unsavedContent = filePath ? undefined : curFile.content
  const isMarkdown = fileTypeConfig.type === 'markdown'
  const replacedText = useRef<string | undefined>(undefined)
  const draft = useDraftProtection(id,
    typeof content === 'string' && !loadError && editorViewType !== EditorViewType.PREVIEW &&
      (isMarkdown || fileTypeConfig.type === 'text') && !largeDocNotice && content.length <= 1024 * 1024,
    () => {
      if (replacedText.current !== undefined) return replacedText.current
      const doc = editorContextRef.current?.state.doc
      if (doc && doc.nodeSize > 1024 * 1024 + 2) throw new Error('Draft too large')
      return doc ? delegate.docToString(doc) : content ?? ''
    },
  )

  useLayoutEffect(() => {
    if (filePath && filePath === savedPath) return
    let cancelled = false
    setLoadError(undefined)
    initialFileContent.delete(initialDocument.file)
    const init = async () => {
      try {
        let source = preloadedContent ?? unsavedContent
        if (source === undefined && filePath) {
          const result = await getFileContent(filePath)
          if (cancelled) return
          if (result.code !== FileResultCode.Success) throw new Error(result.content)
          source = result.content
        }
        if (filePath && source !== undefined) snapshot.loaded(filePath, source)
        const loaded = isMarkdown ? normalizeMarkdownSource(source ?? '') : source ?? ''
        if (isMarkdown) {
          const currentMode =
            useEditorViewTypeStore.getState().editorViewTypeMap.get(id) ??
            fileTypeConfig.defaultMode
          const recommendation = recommendedModeForMarkdown(loaded, currentMode)
          setLargeDocNotice(recommendation.reason ?? null)
          if (recommendation.mode !== currentMode) {
            if (recommendation.mode === EditorViewType.SOURCECODE) {
              const sourceDelegate = createDelegate(EditorViewType.SOURCECODE, fileTypeConfig.type)
              setEditorDelegate(id, sourceDelegate)
              setDelegate(sourceDelegate)
            }
            useEditorViewTypeStore.getState().setEditorViewType(id, recommendation.mode)
          }
        } else {
          setLargeDocNotice(null)
        }
        setContent(loaded)
        updateEditorCounter(loaded)
        if (filePath) {
          void useOpenedCacheStore.getState().addRecentDocument({
            path: filePath,
            name: getFileNameFromPath(filePath) || filePath,
          })
        }
      } catch (error) {
        if (!cancelled) setLoadError(error instanceof Error ? error.message : String(error))
      }
    }
    void init()
    return () => {
      cancelled = true
    }
  }, [
    filePath,
    savedPath,
    preloadedContent,
    unsavedContent,
    isMarkdown,
    initialDocument,
    snapshot,
    updateEditorCounter,
    id,
    fileTypeConfig.defaultMode,
    fileTypeConfig.type,
    createDelegate,
    setEditorDelegate,
  ])

  // Focus and editor-mode changes refresh the outline, not the disk buffer.
  useEffect(() => {
    if (typeof content === 'string') refreshTocSoon()
  }, [content, refreshTocSoon])

  const saveHandler = useCallback(
    async (params: SaveHandlerParams = {}) => {
      if (!active && !params.active) {
        params.onFinally?.()
        return
      }
      return enqueueSave(async () => {
        try {
          if (!mounted.current) return
          const file = getFileObject(id)
          if (!file) return
          const { idStateMap, setIdStateMap } = useEditorStateStore.getState()
          if (!idStateMap.get(id)?.hasUnsavedChanges && !params.saveAs) {
            params.onSuccess?.()
            return
          }
          const doc = editorContextRef.current?.state.doc
          const draftTicket = draft.ticket()
          const replacement = replacedText.current
          const fileContent = replacement ?? (doc ? delegate.docToString(doc) : content ?? file.content)
          if (fileContent === undefined) return
          const needsPath = !file.path || params.saveAs
          const path = needsPath
            ? await save({ title: 'Save File', defaultPath: file.name ?? `${t('file.untitled')}.md` })
            : file.path
          if (!path) return
          const createOnly = (!file.path && initiallyDirty) || (!!params.saveAs && !!conflictPath)
          const result = await snapshot.save(path, fileContent, createOnly)
          if (result.code === 'Conflict') {
            if (createOnly || path !== file.path) {
              // Retain the original conflict and autosave pause until a copy succeeds.
              toast.error(t('file.copyExists', { defaultValue: 'Ziel bereits vorhanden. Bitte einen neuen Dateinamen wählen.' }))
              return
            }
            setConflictPath(path)
            return
          }
          if (result.code !== FileResultCode.Success) {
            toast.error(result.content)
            return
          }
          setConflictPath(undefined)
          if (needsPath) {
            const name = getFileNameFromPath(path)
            updateFileObject(id, { ...file, path, name })
            setSavedPath(path)
            insertNodeToFolderData({ ...file, name, path })
          }
          // Do not mark edits made while the dialog or write was pending as saved.
          if (doc === editorContextRef.current?.state.doc && replacement === replacedText.current) {
            draft.saved(draftTicket, result.code)
            setContent(fileContent)
            setIdStateMap(id, { hasUnsavedChanges: false })
            params.onSuccess?.()
          }
        } catch (error) {
          toast.error(String(error))
        } finally {
          params.onFinally?.()
        }
      })
    },
    [active, content, id, delegate, t, insertNodeToFolderData, enqueueSave, snapshot, draft, initiallyDirty, conflictPath],
  )

  const debounceSave = useMemo(() => {
    return debounce(() => {
      if (!conflictPath || conflictPath !== filePath) void saveHandler({ active: true })
    }, settingData.autosave_interval)
  }, [settingData.autosave_interval, saveHandler, conflictPath, filePath])

  const debounceRefreshToc = useMemo(
    () => debounce(() => execute('app:toc_refresh'), 1000),
    [execute],
  )

  const debounceSaveHandler = useCallback(() => {
    if (debounceSave) {
      debounceSaveHandlerCacheRef.current?.cancel()

      debounceSaveHandlerCacheRef.current = debounceSave
      debounceSave()
    }
  }, [debounceSave])

  useLayoutEffect(() => {
    setSaveOpenedEditorEntries(id, () => saveHandler({ active: true }))

    return () => {
      delSaveOpenedEditorEntries(id)
    }
  }, [debounceSave])

  const setContentHandler = useCallback(
    (newContent: string) => {
      if (!active) return
      editorRef.current?.setContent(newContent)
      replacedText.current = newContent
      draft.changed()
      setContent(newContent)
      updateEditorCounter(newContent)
      refreshTocSoon()
      
      // Set save state to unsaved after content change
      const { setIdStateMap } = useEditorStateStore.getState()
      setIdStateMap(id, {
        hasUnsavedChanges: true,
      })
    },
    [active, id, refreshTocSoon, updateEditorCounter, draft],
  )

  const editorTypeSwitchingRef = useRef(false)

  useEffect(() => {
    const cb = throttle((payload: EditorViewType) => {
      if (active) {
        const currentContent = content || ''
        const sizeClass = isMarkdown ? classifyMarkdownSize(currentContent) : 'normal'
        let nextView = payload
        if (payload === EditorViewType.WYSIWYG && sizeClass !== 'normal') {
          nextView = EditorViewType.SOURCECODE
          toast.info(
            `Large Markdown (${formatDocSizeLabel(currentContent.length)}) — opened Source mode for fast editing.`,
          )
        } else if (payload === EditorViewType.WYSIWYG && requiresSourceSafeEditing(currentContent)) {
          nextView = EditorViewType.SOURCECODE
          toast.error('This document uses GitHub syntax. Opened Source mode to preserve it safely.')
        }
        if (editorTypeSwitchingRef.current) {
          return
        }

        const currentView =
          useEditorViewTypeStore.getState().editorViewTypeMap.get(curFile.id) ??
          fileTypeConfig.defaultMode
        if (currentView === nextView) {
          return
        }

        editorTypeSwitchingRef.current = true
        bus.emit(EVENT.app_save, {
          onSuccess: () => {
            if (nextView === EditorViewType.SOURCECODE) {
              const sourceCodeDelegate = createDelegate(
                EditorViewType.SOURCECODE,
                fileTypeConfig.type,
              )
              setEditorDelegate(curFile.id, sourceCodeDelegate)
              setDelegate(sourceCodeDelegate)
              debounceRefreshToc()
            } else if (nextView === EditorViewType.PREVIEW) {
              const latestDoc = editorContextRef.current?.state.doc
              if (latestDoc) {
                setContent(delegate.docToString(latestDoc))
              }
              editorContextRef.current = null
              debounceRefreshToc()
            } else {
              const wysiwygDelegate = createMdviewyWysiwygDelegate(
                createWysiwygDelegateOptions(curFile.id),
              )
              setEditorDelegate(curFile.id, wysiwygDelegate)
              setDelegate(wysiwygDelegate)
              debounceRefreshToc()
            }
            useEditorViewTypeStore.getState().setEditorViewType(curFile.id, nextView)
            editorRef.current?.toggleType(nextView)
            refreshTocSoon()
          },
          onFinally: () => {
            editorTypeSwitchingRef.current = false
          },
        })
      }
    }, 300, { leading: true, trailing: false })

    bus.on('editor_toggle_type', cb)

    return () => {
      cb.cancel()
      bus.detach('editor_toggle_type', cb)
    }
  }, [
    active,
    content,
    curFile,
    createDelegate,
    delegate,
    execute,
    fileTypeConfig.defaultMode,
    fileTypeConfig.type,
    isMarkdown,
    refreshTocSoon,
    setEditorDelegate,
    getEditorContent,
    debounceRefreshToc,
  ])

  useEffect(() => {
    const exportImageHandler = async () => {
      if (!active) {
        return
      }

      save({
        title: t('contextmenu.editor_tab.export_image'),
        defaultPath: curFile.name.split('.')?.[0] + '.jpg',
      }).then(async (path) => {
        if (!path) return

        const n = toast.loading(t('contextmenu.editor_tab.export_image') + '...')

        const { default: html2canvas } = await import('html2canvas')
        html2canvas(document.getElementById(id) as HTMLElement).then((canvas) => {
          // to base 64
          const image = canvas.toDataURL('image/jpg')

          const data = canvasDataToBinary(image)

          invoke('write_u8_array_to_file', { filePath: path, content: data })
            .then(() => {
              toast.dismiss(n)
              toast.success('Exported to ' + path)
            })
            .catch((error) => {
              toast.dismiss(n)
              toast.error(String(error))
            })
        })
      })
    }

    const exportHtmlHandler = async () => {
      if (!active) {
        return
      }

      save({
        title: t('contextmenu.editor_tab.export_html'),
        defaultPath: curFile.name.split('.')?.[0] + '.html',
      })
        .then(async (path) => {
          if (!path) return

          const n = toast.loading(t('contextmenu.editor_tab.export_html') + '...')
          const previewHtml = document.querySelector(
            '[data-mdviewy-active-editor="true"] [data-testid="github-markdown-preview"]',
          )?.innerHTML
          const res =
            editorViewType === EditorViewType.PREVIEW
              ? previewHtml ?? ''
              : await editorRef.current?.exportHtml()
          const scStyled = document.head.querySelectorAll('style[data-styled]')

          const html = `
  <!DOCTYPE html>
  <html lang="en">
  <head>
  <meta charset="UTF-8">
  <meta http-equiv="X-UA-Compatible" content="IE=edge">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Document</title>
  <style>
  ${scStyled[0].innerHTML}
  </style>
  </head>
  <body style="height: 100vh; overflow: auto;">
  <div class="${document.getElementById(id)?.className}">
  ${res}
  </div>
  </body>
  </html>
          `

          invoke('export_html_to_path', { str: html, path }).then(() => {
            toast.dismiss(n)
            toast.success('Exported to ' + path)
          })
        })
        .catch((error) => {
          toast.error(String(error))
        })
    }

    const printPdfHandler = () => {
      if (!active) return
      try {
        printActiveDocument()
      } catch (error) {
        toast.error(String(error))
      }
    }

    bus.on('editor_export_html', exportHtmlHandler)
    bus.on('editor_export_image', exportImageHandler)
    bus.on('editor_print_pdf', printPdfHandler)
    bus.on('editor_set_content', setContentHandler)

    return () => {
      bus.detach('editor_export_html', exportHtmlHandler)
      bus.detach('editor_export_image', exportImageHandler)
      bus.detach('editor_print_pdf', printPdfHandler)
      bus.detach('editor_set_content', setContentHandler)
    }
  }, [active, setContentHandler])

  useEffect(() => {
    if (active) {
      debounceRefreshToc()
    }
  }, [active, debounceRefreshToc])

  useEffect(() => {
    if (active) {
      const { addCommand } = useCommandStore.getState()
      addCommand({
        id: 'app_save',
        handler: () => {
          saveHandler()
        },
      })
      useCommandStore.getState().addCommand({
        id: 'app_saveAs',
        handler: () => {
          saveHandler({ saveAs: true })
        },
      })
    }
  }, [active, saveHandler])

  useEffect(() => {
    const callback = (hooks: SaveHandlerParams) => {
      if (!active) {
        return
      }
      saveHandler({ onSuccess: hooks?.onSuccess, onFinally: hooks?.onFinally })
    }

    bus.on(EVENT.app_save, callback)

    return () => {
      bus.detach(EVENT.app_save, callback)
    }
  }, [active, saveHandler])

  useEffect(() => {
    if (!active) return

    const scrollTo = (anchor: string): boolean => {
      if (!anchor) {
        document.querySelector('#editor-panel')?.scrollTo({ top: 0, behavior: 'smooth' })
        return true
      }

      if (editorViewType === EditorViewType.SOURCECODE) {
        const cm = sourceCodeCodemirrorViewMap.get(id)?.cm
        if (!cm) return false
        const lines = Array.from({ length: cm.state.doc.lines }, (_, i) => cm.state.doc.line(i + 1).text)
        const heading = findSourceHeading(lines, anchor)
        if (!heading) return false
        cm.dispatch({
          selection: { anchor: cm.state.doc.line(heading.line + 1).from },
          scrollIntoView: true,
        })
        cm.focus()
        return true
      }

      const surface = document.querySelector('[data-mdviewy-active-editor="true"]')
      const root =
        editorViewType === EditorViewType.PREVIEW
          ? surface?.querySelector('[data-testid="github-markdown-preview"]')
          : surface?.querySelector('.ProseMirror')
      const heading = root ? findRenderedHeading(root, anchor) : undefined
      if (!heading) return false
      heading.scrollIntoView({ behavior: 'smooth', block: 'start' })
      return true
    }

    const onAnchor = (event: Event) => {
      const request = (event as CustomEvent<AnchorRequest>).detail
      if (!request || request.handled) return
      if (request.path && getFileObject(id)?.path !== request.path) return
      if (scrollTo(request.anchor)) request.handled = true
    }

    window.addEventListener(ANCHOR_EVENT, onAnchor)
    return () => window.removeEventListener(ANCHOR_EVENT, onAnchor)
  }, [active, id, editorViewType])

  // Links are opened by the document-level hook (useLinkInteractions); this
  // handler only returns focus to the editor when the margin is clicked.
  const handleWrapperClick: React.MouseEventHandler<HTMLDivElement> = useCallback(
    (e) => {
      if (
        (e.target as HTMLElement)?.id === 'editorarea-wrapper' ||
        (e.target as HTMLElement).parentElement?.id === 'editorarea-wrapper'
      ) {
        ;(delegate as any)?.manager?.view?.focus?.()
      }
    },
    [delegate],
  )

  /**
   * Replaces the WebView's default menu (Look Up, Font, Speech, Substitutions,
   * Services ...) with actions that act on the Markdown under the pointer.
   */
  const handleContextMenu: React.MouseEventHandler<HTMLDivElement> = useCallback(
    (event) => {
      const ctx = useEditorStore.getState().editorCtxMap.get(id)
      const commands = (ctx?.commands ?? {}) as Record<string, (attrs?: unknown) => void>
      const selection = window.getSelection()?.toString() ?? ''
      const file = getFileObject(id)

      const baseDir = getFolderPathFromPath(file?.path)
      const home = file?.path?.match(/^\/Users\/[^/]+/)?.[0]
      const paths = findPathCandidates(selection)
        .map((candidate) => resolveAgainst(expandHome(candidate, home), baseDir))
        .map((path) => ({ label: pathLabel(path), path }))

      // Rendered text reads far better aloud than Markdown source would.
      const documentText =
        event.currentTarget.querySelector('.ProseMirror, .cm-content')?.textContent ?? undefined

      const target = readEditorContextTarget(event, {
        selection,
        filePath: file?.path,
        documentText,
        rootPath: useEditorStore.getState().getRootPath() || undefined,
      })

      // A clicked link IS a path candidate: `[x](./a.md)` must offer the same
      // Reveal/Terminal actions as a bare path in the text.
      if (target.link && !target.link.wiki) {
        const resolved = resolveLocalHref(target.link.href, file?.path)
        target.link.resolvedPath = resolved
        if (resolved && !paths.some((p) => p.path === resolved)) {
          paths.push({ label: pathLabel(resolved), path: resolved })
        }
      }
      target.paths = paths

      const items = buildEditorContextMenu(target, {
        available: (command) => typeof commands[command] === 'function',
        run: (command, attrs) => commands[command]?.(attrs),
        copy: (text) => {
          void writeText(text)
          toast.success(t('linkmenu.copied', { defaultValue: 'Copied' }))
        },
        cut: () => {
          // execCommand('cut') is unreliable in WKWebView; copy, then let the
          // editor delete the selection it still owns.
          void writeText(selection)
          document.execCommand('delete')
        },
        paste: () => {
          if (document.execCommand('paste')) return
          void clipboardRead().then((clipboard) => {
            const text = typeof clipboard === 'string' ? clipboard : clipboard?.text
            if (text) document.execCommand('insertText', false, text)
          })
        },
        pastePlainText: () => {
          void clipboardRead().then((clipboard) => {
            const text = typeof clipboard === 'string' ? clipboard : clipboard?.text
            if (!text) return
            document.execCommand('insertText', false, text)
          })
        },
        findInDocument: (query) => {
          window.dispatchEvent(new CustomEvent('mf:find_replace:open', { detail: { query } }))
        },
        openLink: (href, wiki) => {
          void (wiki ? openWikiLink(href) : openLinkHref(href))
        },
        openInApp: async (path) => (await import('@/services/openPaths')).openPathInApp(path),
        revealInFinder: () => {
          if (file?.path) void revealItemInDir(file.path)
        },
        speechEngines: voices,
        speak: (engineId, text) => {
          void speak(engineId, text).catch((error: unknown) => toast.error(String(error)))
        },
        stopSpeaking: () => {
          void stopSpeaking()
        },
        revealPath: (path) => {
          void revealItemInDir(path).catch(() => toast.error(`Not found: ${path}`))
        },
        openPath: (path) => {
          void openWithDefaultApp(path)
        },
        selectAll: () => {
          const surface = (event.target as Element).closest('[contenteditable="true"]')
          if (surface) {
            ;(surface as HTMLElement).focus()
            document.execCommand('selectAll')
            return
          }
          const preview = (event.currentTarget as HTMLElement).querySelector(
            '[data-testid="github-markdown-preview"]',
          )
          if (preview) window.getSelection()?.selectAllChildren(preview)
        },
        copyImage: (src) => {
          void copyImageToClipboard(src).then((ok) =>
            ok ? toast.success(t('linkmenu.copied', { defaultValue: 'Copied' })) : toast.error(t('linkmenu.copy_image_failed', { defaultValue: 'Could not copy the image' })),
          )
        },
        t: (key, fallback, params) => t(key, { defaultValue: fallback, ...params }),
        openPathInTerminal: (path) => {
          const dir = /\.[a-z0-9]+$/i.test(path) ? getFolderPathFromPath(path) : path
          if (dir) void openTerminalAt(dir).catch((error: unknown) => toast.error(String(error)))
        },
        askAgent: (agent, text) => {
          const dir = baseDir || home || '.'
          const prompt = `Regarding ${file?.name ?? 'this document'}: ${text}`
          void openTerminalAt(dir, `${agent} ${shellQuote(prompt)}`).then((launch) => {
            if (!launch.ranCommand) {
              void writeText(`${agent} ${shellQuote(prompt)}`)
              toast.success(`${launch.id} opened; command on clipboard`)
            }
          })
        },
        replaceSelection: (text) => {
          document.execCommand('insertText', false, text)
        },
        insertText: (text) => {
          document.execCommand('insertText', false, text)
        },
        copyAiPrompt: (text) => {
          const name = file?.name || file?.path || 'this document'
          void writeText(
            [`In ${name} I selected:`, '', text, '', 'Explain it, then propose a concrete improvement.'].join('\n'),
          )
          toast.success('Prompt copied')
        },
      })

      if (!items.length) return

      event.preventDefault()
      event.stopPropagation()
      toggleContextMenu({ x: event.clientX, y: event.clientY, items })
    },
    [id, voices, t],
  )

  /** Context-menu key / Shift+F10: open the same menu at the caret or the focused link. */
  const handleMenuKey: React.KeyboardEventHandler<HTMLDivElement> = useCallback(
    (event) => {
      if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return
      const focused = event.target as Element
      const selection = window.getSelection()
      const caret = selection?.anchorNode
      const inEditable = Boolean(focused.closest('[contenteditable="true"]'))
      const element = inEditable
        ? caret instanceof Element
          ? caret
          : (caret?.parentElement ?? focused)
        : focused

      let rect = inEditable && selection?.rangeCount ? selection.getRangeAt(0).getBoundingClientRect() : null
      if (!rect || (rect.width === 0 && rect.height === 0 && rect.x === 0 && rect.y === 0)) {
        rect = element.getBoundingClientRect()
      }

      event.preventDefault()
      handleContextMenu({
        target: element,
        currentTarget: event.currentTarget,
        clientX: rect.left,
        clientY: rect.bottom,
        preventDefault: () => {},
        stopPropagation: () => {},
      } as unknown as React.MouseEvent<HTMLDivElement>)
    },
    [handleContextMenu],
  )

  const editorProps: MfEditorProps = useMemo(
    () => ({
      initialType:
        editorViewType === EditorViewType.PREVIEW
          ? fileTypeConfig.defaultMode
          : isTextfileType(fileTypeConfig)
            ? editorViewType
            : editorViewType,
      content: content!,
      delegate,
      style: {
        height: '100%',
      },
      wysiwygTextContainerProps: {
        spellCheck: settingData.wysiwyg_editor_spellcheck,
      },
      sourceCodeTextContainerProps: {
        spellCheck: settingData.source_code_editor_spellcheck,
      },
      // Halved with the wrapper padding: the document should sit close to the
      // window edge, not behind a wide gutter.
      offset: { top: 6, left: 8 },
      styleToken: {
        id,
        rootFontSize: `${settingData.editor_root_font_size}px`,
        rootLineHeight: settingData.editor_root_line_height,
      },
      onContextMounted: (context: EditorContext) => {
        setEditorCtx(id, context)
        refreshTocSoon()
      },
      delegateOptions: createWysiwygDelegateOptions(curFile.id),
      wysiwygToolBarOptions: {
        enable: false,
      },
      errorHandler: {
        onError(params) {
          if (params.error) {
            void captureError(params.error)
          }
        },
      },
    }),
    [
      content,
      delegate,
      editorViewType,
      setEditorCtx,
      id,
      active,
      settingData,
      fileTypeConfig,
      refreshTocSoon,
    ],
  )

  const centerActiveCursor = useCallback(() => {
    if (!settingData.editor_typewriter_scroll) return

    requestAnimationFrame(() => {
      const scrollEl = document.querySelector('#editor-panel') as HTMLElement | null
      if (!scrollEl) return

      let cursorTop: number | null = null

      try {
        if (editorRef.current?.getType?.() === EditorViewType.SOURCECODE) {
          const codemirrorView = sourceCodeCodemirrorViewMap.get(id)
          const cm = codemirrorView?.cm
          const head = cm?.state?.selection?.main?.head
          if (cm && typeof head === 'number') {
            cursorTop = cm.coordsAtPos(head)?.top ?? null
          }
        } else {
          const editorView = (delegate as any)?.manager?.view
          const pos = editorView?.state?.selection?.from
          if (typeof pos === 'number') {
            cursorTop = editorView.coordsAtPos(pos)?.top ?? null
          }
        }
      } catch {
        cursorTop = null
      }

      if (cursorTop === null) return

      const containerTop = scrollEl.getBoundingClientRect().top
      const targetTop = scrollEl.scrollTop + cursorTop - containerTop - scrollEl.clientHeight * 0.45
      scrollEl.scrollTo({ top: Math.max(0, targetTop), behavior: 'smooth' })
    })
  }, [delegate, id, settingData.editor_typewriter_scroll])

  const handleChange: EditorChangeHandler = useCallback(
    (params) => {
      const { tr, helpers } = params

      if (!active) return
      editorContextRef.current = params
      centerActiveCursor()

      if (tr?.docChanged && !tr.getMeta('APPLY_MARKS')) {
        replacedText.current = undefined
        draft.changed()
        debounceUpdateEditorCounterFromDoc(params.state.doc)
        const state = {
          hasUnsavedChanges: true,
          undoDepth: helpers.undoDepth(),
        }
        const { setIdStateMap } = useEditorStateStore.getState()

        setIdStateMap(id, state)
        debounceRefreshToc()
        const curFile = getFileObject(id)
        if (settingData.autosave && curFile?.path) {
          debounceSaveHandler()
        }
      }
    },
    [
      active,
      centerActiveCursor,
      debounceRefreshToc,
      debounceSaveHandler,
      debounceUpdateEditorCounterFromDoc,
      draft,
      id,
      settingData,
    ],
  )

  if (loadError) {
    return <WarningHeader role='alert'>Could not open {curFile.name}: {loadError}</WarningHeader>
  }

  // Instant feedback while we wait for the file IPC + initial editor parse.
  // Previously returned `null` here → first file-open felt "stuck" for the
  // duration of the read + WYSIWYG mount even though IPC was fast.
  if (typeof content !== 'string') {
    return (
      <div
        className='markdown-body'
        style={{
          padding: '24px 32px',
          display: 'flex',
          flexDirection: 'column',
          gap: 12,
          opacity: 0.55,
          pointerEvents: 'none',
        }}
        aria-hidden='true'
      >
        <div style={{ height: 24, width: '60%', borderRadius: 6, background: 'currentColor', opacity: 0.15 }} />
        <div style={{ height: 12, width: '90%', borderRadius: 4, background: 'currentColor', opacity: 0.1 }} />
        <div style={{ height: 12, width: '85%', borderRadius: 4, background: 'currentColor', opacity: 0.1 }} />
        <div style={{ height: 12, width: '70%', borderRadius: 4, background: 'currentColor', opacity: 0.1 }} />
        <div style={{ height: 18, width: '40%', borderRadius: 5, background: 'currentColor', opacity: 0.12, marginTop: 12 }} />
        <div style={{ height: 12, width: '95%', borderRadius: 4, background: 'currentColor', opacity: 0.1 }} />
        <div style={{ height: 12, width: '88%', borderRadius: 4, background: 'currentColor', opacity: 0.1 }} />
      </div>
    )
  }

  const cls = classNames('markdown-body', {
    'editor-active': active,
  })

  return (
    <EditorWrapper
      id='editorarea-wrapper'
      className={cls}
      contentWidth={normalizeEditorContentWidth(
        settingData.editor_content_width,
        settingData.editor_full_width,
      )}
      data-mdviewy-active-editor={active ? 'true' : 'false'}
      active={active}
      onClick={handleWrapperClick}
      onContextMenu={handleContextMenu}
      onKeyDown={handleMenuKey}
    >
      {conflictPath && conflictPath === filePath && (
        <div role='alert' style={{ zIndex: 2, alignSelf: 'start', background: 'Canvas', color: 'CanvasText', padding: '8px 12px', border: '1px solid currentColor' }}>
          {t('file.externalChange', { defaultValue: 'Datei extern geändert oder gelöscht. Automatisches Speichern pausiert. Dein Entwurf bleibt offen.' })}{' '}
          <button type='button' onClick={() => void saveHandler({ saveAs: true })}>
            {t('file.saveCopy', { defaultValue: 'Kopie speichern …' })}
          </button>
        </div>
      )}
      {largeDocNotice && (
        <div
          data-testid='large-document-banner'
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            padding: '8px 12px',
            marginBottom: 12,
            borderRadius: 8,
            border: '1px solid rgba(127,127,127,0.28)',
            background: 'rgba(127,127,127,0.08)',
            fontSize: '0.82rem',
          }}
        >
          <span>
            {editorViewType === EditorViewType.PREVIEW
              ? `Large Markdown (${formatDocSizeLabel(content.length)}) — Reading Preview for smooth performance.`
              : `Large Markdown (${formatDocSizeLabel(content.length)}) — Fast Source mode for smooth editing.`}
          </span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
            {editorViewType === EditorViewType.PREVIEW ? (
              <button
                type='button'
                onClick={() => bus.emit('editor_toggle_type', EditorViewType.SOURCECODE)}
                style={{
                  border: '1px solid currentColor',
                  background: 'transparent',
                  color: 'inherit',
                  borderRadius: 6,
                  padding: '2px 8px',
                  fontSize: '0.78rem',
                  cursor: 'pointer',
                }}
              >
                Edit in Source
              </button>
            ) : (
              <button
                type='button'
                onClick={() => bus.emit('editor_toggle_type', EditorViewType.PREVIEW)}
                style={{
                  border: '1px solid currentColor',
                  background: 'transparent',
                  color: 'inherit',
                  borderRadius: 6,
                  padding: '2px 8px',
                  fontSize: '0.78rem',
                  cursor: 'pointer',
                }}
              >
                Reading Preview
              </button>
            )}
            <button
              type='button'
              aria-label='Dismiss large document notice'
              onClick={() => setLargeDocNotice(null)}
              style={{
                border: 'none',
                background: 'transparent',
                color: 'inherit',
                opacity: 0.7,
                cursor: 'pointer',
                padding: '0 4px',
              }}
            >
              ×
            </button>
          </div>
        </div>
      )}
      {editorViewType !== EditorViewType.PREVIEW && (
        <div style={{ height: '100%' }}>
          <MfEditor ref={editorRef} onChange={handleChange} {...editorProps} />
        </div>
      )}
      {editorViewType === EditorViewType.PREVIEW && (
        <GitHubMarkdownPreview content={content} filePath={curFile.path} />
      )}
    </EditorWrapper>
  )
}

export interface TextEditorProps {
  id: string
  active: boolean
  fileTypeConfig: FileTypeConfig
  onSave?: () => void
}

export default memo(TextEditor)
