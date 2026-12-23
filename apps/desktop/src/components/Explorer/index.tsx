import { FileTree } from '@/components/FileTree'
import type { IFile } from '@/helper/filesys'
import { useOpen } from '@/hooks'
import { openRecentDocument } from '@/services/recent-documents'
import { open } from '@tauri-apps/plugin-dialog'
import { toast } from 'zens'
import { useEditorStore } from '@/stores'
import useOpenedCacheStore from '@/stores/useOpenedCacheStore'
import { homeDir } from '@tauri-apps/api/path'
import classNames from 'classnames'
import type { FC, MouseEventHandler } from 'react'
import { memo, useCallback, useDeferredValue, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import FilterBar, { loadFilter } from './FilterBar'
import { filterExplorerTree, type ExplorerFilter } from './filter'
import FlatResults, { bumpFrecency } from './FlatResults'
import { Container } from './styles'

const shortenPath = (path: string, homePath: string) => {
  if (!homePath) return path
  if (path === homePath) return '~'
  if (path.startsWith(homePath)) {
    const nextChar = path[homePath.length]
    if (nextChar === '/' || nextChar === '\\') {
      return `~${path.slice(homePath.length)}`
    }
  }
  return path
}

const getFolderName = (path: string) => {
  if (!path) return ''
  // Remove trailing separator if exists
  const normalized = path.replace(/[/\\]$/, '')
  const match = normalized.match(/[^/\\]+$/)
  return match ? match[0] : normalized
}

const Explorer: FC<ExplorerProps> = (props) => {
  const { t } = useTranslation()
  const { folderData, activeId, addOpenedFile, setActiveId } = useEditorStore()
  const { recentWorkspaces, recentDocuments, clearRecentWorkspaces, clearRecentDocuments } = useOpenedCacheStore()
  const { openFolderDialog, openFolder, openFile } = useOpen()
  const [dndRootElement, setDndRootElement] = useState<HTMLDivElement | null>(null)
  const [homePath, setHomePath] = useState<string>('')
  const [filter, setFilter] = useState<ExplorerFilter>(() => loadFilter())
  const deferredQuery = useDeferredValue(filter.query)
  const deferredFilter = useMemo(
    () => ({ ...filter, query: deferredQuery }),
    [filter.scope, filter.customExt, filter.hideHidden, filter.flat, deferredQuery],
  )

  useEffect(() => {
    homeDir().then(setHomePath).catch(() => undefined)
  }, [])

  const filteredData = useMemo(
    () => filterExplorerTree(folderData, deferredFilter, Infinity),
    [folderData, deferredFilter],
  )
  const queryActive = deferredQuery.trim() !== ''
  const renderFlatResults = queryActive || filter.flat

  const handleSelect = (item: IFile) => {
    if (item?.kind !== 'file') return
    bumpFrecency(item.path || '')
    addOpenedFile(item.id)
    setActiveId(item.id)
  }

  const root = folderData?.[0]
  const chooseSubfolder = async () => {
    try {
      const selected = await open({ directory: true, defaultPath: root?.path })
      if (selected) await openFolder(selected)
    } catch (error) { toast.error(String(error)) }
  }
  const history = (items: { path: string }[], folders: boolean) => items.length > 0 && (
    <details open={!root}>
      <summary>{folders ? t('sidebarExplorer.folders', 'Recent folders') : t('sidebarExplorer.recent', 'Recent files')}</summary>
      {items.map(({ path }) => (
        <button type='button' key={path} title={path} onClick={() => folders
          ? openFolder(path) : openRecentDocument(path)}>
          <i aria-hidden='true' className={folders ? 'ri-folder-line' : 'ri-file-line'} />
          {getFolderName(path)}
          <small>{shortenPath(path, homePath)}</small>
        </button>
      ))}
      <button type='button' onClick={folders ? clearRecentWorkspaces : clearRecentDocuments}>{t('sidebarExplorer.clear', 'Clear history')}</button>
    </details>
  )

  const handleContextMenu: MouseEventHandler = useCallback((e) => e.preventDefault(), [])

  const containerCLs = classNames(props.className)

  return (
    <Container className={containerCLs} onContextMenu={handleContextMenu}>
      <div className='explorer-actions'>
        <button type='button' onClick={openFile}><i aria-hidden='true' className='ri-file-line' />{t('sidebarExplorer.openFile', 'Open file')}</button>
        <button type='button' onClick={openFolderDialog}><i aria-hidden='true' className='ri-folder-open-line' />{t('sidebarExplorer.openFolder', 'Open folder')}</button>
      </div>
      <div className={classNames('explorer-history', { 'no-folder': !root })}>
        {history(recentDocuments, false)}
        {history(recentWorkspaces, true)}
        {!recentDocuments.length && !recentWorkspaces.length && <p>{t('sidebarExplorer.none', 'No recent items')}</p>}
      </div>
      {root?.partial && <div className='explorer-notice' role='status'>
        {t('sidebarExplorer.partial', 'Partial view: maximum 25,000 entries and 48 levels. Some folders may be inaccessible.')}
        <button type='button' onClick={chooseSubfolder}>{t('sidebarExplorer.sub', 'Open subfolder')}</button>
      </div>}
      {root && (
        <FilterBar value={filter} onChange={setFilter} />
      )}
      <div className='explorer-tree w-full overflow-hidden' ref={(ref) => setDndRootElement(ref)}>
        {filteredData && filteredData.length > 0 ? (
          renderFlatResults ? (
            <FlatResults
              files={filteredData}
              rootPath={folderData?.[0]?.path}
              query={deferredQuery}
              onOpen={handleSelect}
            />
          ) : !filteredData[0].children?.length ? (
            <p role='status'>{t('sidebarExplorer.empty', 'No matching files')}</p>
          ) : (
            <FileTree
              data={filteredData}
              sourceData={folderData}
              activeId={activeId}
              onSelect={handleSelect}
              dndRootElement={dndRootElement as unknown as Node}
            />
          )
        ) : null}
      </div>
    </Container>
  )
}

interface ExplorerProps {
  className?: string
}

export default memo(Explorer)
