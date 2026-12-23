import { isSafeStart } from '@/boot/recovery'
import EditorArea from '@/components/EditorArea'
import { PageLayout } from '@/components/Layout'
import SideBar from '@/components/SideBar'
import RightBar from '@/components/SideBar/RightBar'
import StatusBar from '@/components/StatusBar'
import { useRefreshAIProvidersModels } from '@/extensions/ai/useAiChatStore'
import useBookMarksStore from '@/extensions/bookmarks/useBookMarksStore'
import { useCommandInit } from '@/hooks/useCommandInit'
import { useLinkInteractions } from '@/hooks/useLinkInteractions'
import { useNativeMenuCommands } from '@/hooks/useNativeMenuCommands'
import { subscribeDocumentFocus } from '@/helper/documentFocus'
import { appInfoStoreSetup } from '@/services/app-info'
import { useCommandStore } from '@/stores'
import useLayoutStore from '@/stores/useLayoutStore'
import { memo, useEffect, useRef } from 'react'
import { Group, Panel, PanelImperativeHandle, useDefaultLayout } from 'react-resizable-panels'
import DeferredRootSurfaces from './DeferredRootSurfaces'
import { startLayout } from './startLayout'
import { StyleSeparator } from './styles'

export const RESIZE_PANEL_STORAGE_KEY = 'root-resize-panel'
export const RESIZE_PANEL_LOCAL_STORAGE_KEY = `react-resizable-panels:${RESIZE_PANEL_STORAGE_KEY}`

const panelLayoutStorage = {
  getItem(key: string) {
    if (isSafeStart()) return null
    try { return localStorage.getItem(key) } catch { return null }
  },
  setItem(key: string, value: string) {
    if (isSafeStart()) return
    try { localStorage.setItem(key, value) } catch { /* Storage may be unavailable. */ }
  },
}

function Root() {
  useRefreshAIProvidersModels()

  const { defaultLayout, onLayoutChanged } = useDefaultLayout({
    id: RESIZE_PANEL_STORAGE_KEY,
    storage: panelLayoutStorage,
  })

  const { setLeftBarVisible, setRightBarVisible } = useLayoutStore()
  const leftPanelRef = useRef<PanelImperativeHandle>(null)
  const rightPanelRef = useRef<PanelImperativeHandle>(null)

  const focusDocument = () => {
    leftPanelRef.current?.collapse()
    rightPanelRef.current?.collapse()
    setLeftBarVisible(false)
    setRightBarVisible(false)
  }

  const toggleLeftPanelVisible = () => {
    const panel = leftPanelRef.current
    if (panel) {
      if (panel.isCollapsed()) {
        panel.expand()
        setLeftBarVisible(true)
      } else {
        panel.collapse()
        setLeftBarVisible(false)
      }
    }
  }

  const toggleRightPanelVisible = () => {
    const panel = rightPanelRef.current
    if (panel) {
      if (panel.isCollapsed()) {
        panel.expand()
        setRightBarVisible(true)
      } else {
        panel.collapse()
        setRightBarVisible(false)
      }
    }
  }

  const { getBookMarkList } = useBookMarksStore()

  useCommandInit()
  useLinkInteractions()
  useNativeMenuCommands()

  useEffect(() => {
    appInfoStoreSetup()
    useCommandStore.getState().addCommand({
      id: 'app_toggleLeftsidebarVisible',
      handler: toggleLeftPanelVisible,
    })
    useCommandStore.getState().addCommand({
      id: 'app_toggleRightsidebarVisible',
      handler: toggleRightPanelVisible,
    })
    useCommandStore.getState().addCommand({
      id: 'app_reset_layout',
      handler: () => {
        localStorage.removeItem(RESIZE_PANEL_LOCAL_STORAGE_KEY)
        window.location.reload()
      },
    })

    const unsubscribeDocumentFocus = subscribeDocumentFocus(focusDocument)

    leftPanelRef.current?.isCollapsed() ? setLeftBarVisible(false) : setLeftBarVisible(true)
    rightPanelRef.current?.isCollapsed() ? setRightBarVisible(false) : setRightBarVisible(true)

    return unsubscribeDocumentFocus
  }, [])

  useEffect(() => {
    getBookMarkList()
  }, [])

  return (
    <PageLayout>
      {/* <TitleBar /> */}
      <Group defaultLayout={startLayout(defaultLayout)} onLayoutChange={onLayoutChanged}>
        <Panel
          id='root-left'
          collapsible
          collapsedSize={0}
          defaultSize={20}
          minSize={160}
          panelRef={leftPanelRef}
        >
          <SideBar />
        </Panel>
        <StyleSeparator />
        <Panel id='root-center' defaultSize={60} minSize={40}>
          <EditorArea />
        </Panel>
        <StyleSeparator />
        <Panel
          id='root-right'
          collapsible
          collapsedSize={0}
          defaultSize={20}
          minSize={160}
          panelRef={rightPanelRef}
        >
          <RightBar />
        </Panel>
      </Group>
      <StatusBar />

      <DeferredRootSurfaces />
    </PageLayout>
  )
}

export default memo(Root)
