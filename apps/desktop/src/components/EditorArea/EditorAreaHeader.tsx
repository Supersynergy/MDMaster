import { getFileObject } from '@/helper/files'
import { checkUnsavedFiles } from '@/services/checkUnsavedFiles'
import { addEmptyEditorTab } from '@/services/editor-file'
import { useEditorStore } from '@/stores'
import { memo, useCallback, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { MfIconButton } from '../ui-v2/Button'
import { showContextMenu } from '../ui-v2/ContextMenu'

export const EditorAreaHeader = memo(() => {
  const { opened, activeId, delAllOpenedFile } = useEditorStore()
  const { t } = useTranslation()
  const ref = useRef<HTMLButtonElement>(null)
  const curFile = activeId ? getFileObject(activeId) : undefined

  const handleClick = useCallback(() => {
    const rect = ref.current?.getBoundingClientRect()
    if (rect === undefined) return

    showContextMenu({
      x: rect.x,
      y: rect.y + rect.height,
      items: [
        {
          label: t('contextmenu.editor_tab.close_all'),
          value: 'close_all',
          handler: () => {
            if (
              checkUnsavedFiles({
                fileIds: opened,
                onSaveAndClose: () => delAllOpenedFile(),
                onUnsavedAndClose: () => {
                  delAllOpenedFile()
                },
              }) > 0
            ) {
              return
            }
            delAllOpenedFile()
          },
        },
      ],
    })
  }, [opened, delAllOpenedFile, t])

  return (
    <div className='editor-area-header'>
      <MfIconButton icon='ri-add-line' ariaLabel={t('tabBar.add')} onClick={addEmptyEditorTab} />
      {curFile && (
        <MfIconButton iconRef={ref} icon='ri-more-2-fill' ariaLabel={t('tabBar.more')} onClick={handleClick} />
      )}
    </div>
  )
})
