<script setup lang="ts">
import ArtistLetterIndex from '@renderer/shared/components/ArtistLetterIndex.vue'
import { currentArtistLetter, visibleIndex } from '@renderer/shared/artistIndexPosition'
import { buildArtistAnchors, resolveIndexArtist } from '@shared/utils/artistIndex'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { useWindowFocus } from '@vueuse/core'
import { onBeforeRouteLeave, onBeforeRouteUpdate, useRoute, useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import type { TrackListItem } from '@shared/types/libraryScan'
import { auralis } from '@renderer/shared/ipc/client'
import { useSettingsDialog } from '@renderer/features/settings/composables/useSettingsDialog'
import { useSongFontWeights } from '@renderer/features/appearance/composables/useSongFontWeights'
import { useSongFontSizes } from '@renderer/features/appearance/composables/useSongFontSizes'
import { useSongCoverInfoLayout } from '@renderer/features/appearance/composables/useSongCoverInfoLayout'
import { usePageParameterSource } from '@renderer/features/appearance/composables/usePageParameters'
import { usePageParameters } from '@renderer/features/appearance/composables/usePageParameters'
import PageParameterTrigger from '@renderer/features/appearance/components/PageParameterTrigger.vue'
import SongRow from '../components/SongRow.vue'
import MostPlayedTrack from '../components/MostPlayedTrack.vue'
import FlatTrackColumnHeader from '../components/FlatTrackColumnHeader.vue'
import FlatTrackColumnMenu from '../components/FlatTrackColumnMenu.vue'
import AlbumCoverGroup from '../components/AlbumCoverGroup.vue'
import LibraryContextMenu from '../components/LibraryContextMenu.vue'
import LibraryStatusState from '../components/LibraryStatusState.vue'
import { LIBRARY_LAYOUT_CSS_VARS, LIBRARY_LAYOUT_METRICS } from '../constants/libraryLayoutMetrics'
import type { LibraryPageIdentity } from '../types/libraryPageIdentity'
import type { LibraryViewMode } from '../types/libraryInteraction'
import { getArtworkUrl } from '@renderer/shared/media/getArtworkUrl'
import { resolveLibrarySurfaceKind } from '../utils/librarySurface'
import type { LibraryRouteScope } from '../utils/libraryRouteScope'
import { usePlayback } from '@renderer/features/playback/composables/usePlayback'
import { useLibraryFocusSession } from '../composables/useLibraryFocusSession'
import { useLibraryTrackSelection } from '../composables/useLibraryTrackSelection'
import { useLibraryInitialFolder } from '../composables/useLibraryInitialFolder'
import { useLibraryVirtualLayout } from '../composables/useLibraryVirtualLayout'
import { useLibraryViewport } from '../composables/useLibraryViewport'
import { useLibraryContextMenu } from '../composables/useLibraryContextMenu'
import { useLibraryCatalogLoader } from '../composables/useLibraryCatalogLoader'
import { libraryCatalogClient, playlistCatalogClient } from '../utils/libraryCatalogClient'
import { libraryNavigationViewportStore } from '../utils/libraryNavigationViewport'
import type { LibraryFlatColumnId, LibraryFlatColumnWidths } from '../utils/libraryFlatColumnLayout'
import '../styles/flatTrackGrid.css'

const { t } = useI18n()
const pageParameters = usePageParameters()
const hasPageParameters = computed(() => pageParameters?.context.value?.kind === 'songs')

const playback = usePlayback()
const { selectedTrackId, selectTrack } = useLibraryTrackSelection()
const isWindowFocused = useWindowFocus()
const route = useRoute()
const router = useRouter()
const instanceRouteName = route.name
let hasLeftInstanceRoute = false
// Route transitions can keep an outgoing instance mounted while the next page
// loads. Once it has left, returning to the same route must not revive its work.
watch(
  () => route.name,
  (name) => {
    if (name !== instanceRouteName) hasLeftInstanceRoute = true
  },
  { flush: 'sync' },
)

const librarySurfaceKind = computed(() => resolveLibrarySurfaceKind(route.name))
const { songFontWeightStyle } = useSongFontWeights()
const { songFontSizeStyle } = useSongFontSizes()
// All song surfaces share the song page's preferences; only the song page exposes editing.
const coverInfo = useSongCoverInfoLayout()

const pageIdentity = ref<LibraryPageIdentity | null>(null)
const showPlayCount = computed(
  () =>
    pageIdentity.value?.kind === 'smart-playlist' && pageIdentity.value.preset === 'mostListened',
)
const tracks = shallowRef<TrackListItem[]>([])
const isLoading = ref(true)
const scrollRef = ref<HTMLElement | null>(null)
const indexScrollTop = ref(0)
const flatHeaderRef = ref<{
  beginPointerResize: (handleId: string, event: PointerEvent) => void
  getResizeHandles: () => HTMLElement[]
} | null>(null)
const isFlatColumnResizeActive = ref(false)
const isFlatColumnResizeTarget = ref(false)
const LIBRARY_VIEW_MODE_KEY = 'auralis-library-view-mode'
const COVER_TOP_INSET = LIBRARY_LAYOUT_METRICS.coverContentTopInset
const smartPlaylistId = computed(() => {
  if (route.name !== 'smart-playlist') return null
  const parsed = Number(route.params.id)
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null
})
const playlistId = computed(() => {
  if (route.name !== 'playlist') return null
  const parsed = Number(route.params.id)
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null
})
const isScopedPlaylist = computed(() => smartPlaylistId.value !== null || playlistId.value !== null)

function captureLibraryRouteScope(): LibraryRouteScope {
  if (smartPlaylistId.value !== null) {
    return { kind: 'smart-playlist', id: smartPlaylistId.value }
  }
  if (playlistId.value !== null) {
    return { kind: 'playlist', id: playlistId.value }
  }
  return { kind: 'library' }
}

function getViewModeStorageKey(): string {
  return LIBRARY_VIEW_MODE_KEY
}

function readPersistedViewMode(): LibraryViewMode {
  const stored = localStorage.getItem(getViewModeStorageKey())
  return stored === 'cover' ? 'cover' : 'flat'
}

const libraryViewMode = ref<LibraryViewMode>(readPersistedViewMode())
const isCoverView = computed(() => libraryViewMode.value === 'cover')
if (instanceRouteName === 'library') {
  usePageParameterSource(
    'songs',
    computed(() => (isCoverView.value ? 'cover' : 'list')),
  )
}
let isPageUnmounted = false

interface FlatColumnMenuState {
  clientX: number
  clientY: number
  openReason: 'pointer' | 'keyboard'
  returnFocusElement: HTMLElement | null
}

const flatColumnMenu = ref<FlatColumnMenuState | null>(null)

const {
  emptyLibraryAction,
  folderActionPending,
  folderActionError,
  refreshRootState,
  selectInitialFolder,
  retryInitialScan,
} = useLibraryInitialFolder({
  library: auralis.library,
  isLibrary: computed(() => librarySurfaceKind.value === 'library'),
  isSettingsOpen: useSettingsDialog().isSettingsOpen,
  isDisposed: () => isPageUnmounted || hasLeftInstanceRoute,
  t,
})

const {
  coverViewportHeight,
  coverLayout,
  onCoverColumnMeasure,
  flatColumnLayoutState,
  flatColumnLayout,
  flatLayoutCssVars,
  featuredLayout,
  featuredCount,
  featuredTracks,
  flatHeaderHeight,
  virtualRows,
  totalSize,
  albumGroups,
  canonicalAlbumIndex,
  libraryDerivedIndex,
  getAlbumGroupByTrackId,
  virtualAlbumGroups,
  albumGroupsTotalSize,
  albumVirtualWindowStart,
  prepareForegroundViewport,
  dispose: disposeLibraryVirtualLayout,
} = useLibraryVirtualLayout({
  tracks,
  scrollRef,
  isCoverView,
  showPlayCount,
  metadataLayout: coverInfo.metadataLayout,
  splitIndexArtists: computed(() => librarySurfaceKind.value === 'library'),
  isLoading,
  isInactive: () => isPageUnmounted || hasLeftInstanceRoute,
  isPositioningForegroundViewport: () => isPositioningForegroundViewport.value,
  viewport: {
    captureScrollGeneration: () => viewport.captureScrollGeneration(),
    isScrollInputCancelled: (generation) => viewport.isScrollInputCancelled(generation),
    scheduleFirstVisibleTrackIndexUpdate: () => viewport.scheduleFirstVisibleTrackIndexUpdate(),
    preserveFlatScrollAnchor: (...args) => viewport.preserveFlatScrollAnchor(...args),
  },
})

const libraryPageStyle = computed(() => ({
  ...LIBRARY_LAYOUT_CSS_VARS,
  ...flatLayoutCssVars.value,
  ...coverInfo.style.value,
  '--library-cover-artwork-size': `${coverLayout.value.artworkSize}px`,
  ...songFontWeightStyle.value,
  ...songFontSizeStyle.value,
}))

const artistAnchors = computed(() =>
  isCoverView.value
    ? buildArtistAnchors(albumGroups.value, (group) =>
        resolveIndexArtist(group.albumArtist, group.tracks[0]?.artist),
      )
    : buildArtistAnchors(tracks.value, (track) =>
        resolveIndexArtist(track.albumArtist, track.artist),
      ),
)
function jumpToArtist(index: number): void {
  const track = isCoverView.value ? albumGroups.value[index]?.tracks[0] : tracks.value[index]
  if (track) viewport.scrollRenderedTrackToTop(track.id)
}

const currentLetter = computed(() => {
  const index = isCoverView.value
    ? visibleIndex(virtualAlbumGroups.value, indexScrollTop.value - COVER_TOP_INSET)
    : visibleIndex(
        virtualRows.value,
        indexScrollTop.value + LIBRARY_LAYOUT_METRICS.flatHeaderHeight,
      )
  return currentArtistLetter(artistAnchors.value, index)
})

const viewport = useLibraryViewport({
  scrollRef,
  tracks,
  isCoverView,
  derivedIndex: libraryDerivedIndex,
  albumGroups,
  virtualAlbumGroups,
  currentTrackId: () => playback.state.currentTrackId,
  selectedTrackId: () => selectedTrackId.value,
  isDisposed: () => isPageUnmounted || hasLeftInstanceRoute,
  flatRowHeight: computed(() => flatColumnLayout.value.rowHeight),
  flatPrefix: featuredLayout,
  flatHeaderHeight,
  onViewSwitchComplete: (targetTrackId) => focusSession.onViewSwitchComplete(targetTrackId),
})

const {
  scheduleFirstVisibleTrackIndexUpdate,
  scrollToTrackById,
  scrollToPlaybackTrack,
  captureLibraryViewportRestore,
  restoreLibraryViewportRestore,
  beginViewSwitch,
  onLibraryViewEnter,
  dispose: disposeLibraryViewport,
} = viewport

const focusSession = useLibraryFocusSession({
  tracks,
  derivedIndex: libraryDerivedIndex,
  scrollRef,
  viewport,
  selectedTrackId: () => selectedTrackId.value,
  currentTrackId: () => playback.state.currentTrackId,
  getAlbumGroupByTrackId,
  isInteractiveTarget,
  isContextMenuOpen: () => contextMenu.value !== null,
  selectTrack,
  playTrack: (trackId) => onPlay(trackId),
})
const {
  keyboardFocusTrackId,
  onRowFocus,
  ensureKeyboardFocusTrackId,
  restoreLibraryFocus,
  onListShellKeyDown,
  setViewSwitchReturnTarget,
} = focusSession

let navigationRestorePending = true
let navigationRestoreIntent = viewport.captureNavigationIntent()

function saveNavigationViewport(): void {
  if (
    hasLeftInstanceRoute ||
    !pageIdentity.value ||
    isLoading.value ||
    isPositioningForegroundViewport.value
  )
    return
  libraryNavigationViewportStore.save(pageIdentity.value, viewport.captureNavigationViewport())
}

function leaveLibraryViewport(): void {
  saveNavigationViewport()
  viewport.cancelNavigationRestore()
}

onBeforeRouteLeave(leaveLibraryViewport)
onBeforeRouteUpdate(leaveLibraryViewport)

async function restoreNavigationViewport(isRequestCurrent: () => boolean): Promise<boolean> {
  if (!navigationRestorePending || !pageIdentity.value) return false
  const saved = libraryNavigationViewportStore.get(pageIdentity.value)
  if (!saved) {
    navigationRestorePending = false
    return false
  }
  if (viewport.captureNavigationIntent() !== navigationRestoreIntent) {
    navigationRestorePending = false
    return true
  }
  // Preserve the record through empty/error states until valid content mounts.
  await nextTick()
  if (!isRequestCurrent()) return true
  if (viewport.restoreNavigationViewport(saved, navigationRestoreIntent, isRequestCurrent)) {
    navigationRestorePending = false
  }
  return true
}

function onSelect(trackId: number) {
  keyboardFocusTrackId.value = trackId
  selectTrack(trackId)
}

function onPlay(trackId: number) {
  onSelect(trackId)
  playback.playTrackFromQueue(tracks.value, trackId, {
    shufflePool: isScopedPlaylist.value ? tracks.value : undefined,
  })
}

const {
  contextMenu,
  contextSelectedTrackId,
  contextSelectedAlbumKey,
  contextMenuAnchor,
  contextMenuTrackTitle,
  contextMenuAlbumTitle,
  regularPlaylistItems,
  addToPlaylistFeedback,
  revealFeedback,
  playlistLoading,
  playlistLoadError,
  isCreatingPlaylistFromMenu,
  closeContextMenu,
  onOpenContextMenu,
  onOpenAlbumArtworkContextMenu,
  onContextMenuPlay,
  onContextMenuInsert,
  onLocateCurrentTrack,
  onAddContextTracksToPlaylist,
  onCreatePlaylistAndAddContextTracks,
  onRevealInExplorer,
  loadRegularPlaylistItems,
  dispose: disposeLibraryContextMenu,
} = useLibraryContextMenu({
  tracks,
  isScopedPlaylist: () => isScopedPlaylist.value,
  getTrackById: (trackId) => libraryDerivedIndex.value.trackById.get(trackId) ?? null,
  getAlbumGroupByTrackId,
  getAlbumTracksByTrackId: (trackId) => {
    const index = canonicalAlbumIndex.value
    const group = index.albumGroupIndexByTrackId.get(trackId)
    return group === undefined ? [] : index.albumGroups[group].tracks
  },
  currentTrackId: () => playback.state.currentTrackId,
  onTrackActivated: (trackId) => {
    keyboardFocusTrackId.value = trackId
  },
  playTrackFromQueue: (queue, trackId, playOptions) => {
    selectTrack(trackId)
    return playback.playTrackFromQueue(queue, trackId, playOptions)
  },
  insertTrackAfterCurrent: (track) => playback.insertTrackAfterCurrent(track),
  insertTracksAfterCurrent: (albumTracks) => playback.insertTracksAfterCurrent(albumTracks),
  scrollToTrackById,
  setViewSwitchReturnTarget,
  restoreFocus: (target, scroll) =>
    flatColumnMenu.value ? Promise.resolve() : restoreLibraryFocus(target, scroll),
  t: (key, values) => (values ? String(t(key, values)) : String(t(key))),
  listSidebarItems: () => auralis.playlists.listSidebarItems(),
  createPlaylist: () => auralis.playlists.create(),
  addTracksToPlaylist: (playlistId, trackIds) => auralis.playlists.addTracks(playlistId, trackIds),
  revealInExplorer: (trackIds) => auralis.library.revealInExplorer({ trackIds }),
})

function switchLibraryViewMode(nextMode: LibraryViewMode, anchorTrackId?: number | null): void {
  if (showPlayCount.value && nextMode === 'cover') return
  closeFlatColumnMenu()
  beginViewSwitch(anchorTrackId ?? null)

  libraryViewMode.value = nextMode
  if (smartPlaylistId.value !== null) {
    void auralis.smartPlaylists.updateViewMode(smartPlaylistId.value, nextMode)
  } else if (playlistId.value !== null) {
    void auralis.playlists.updateViewMode(playlistId.value, nextMode)
  } else {
    localStorage.setItem(getViewModeStorageKey(), nextMode)
  }
  closeContextMenu('view-switch')
}

function isInteractiveTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  const tagName = target.tagName.toLowerCase()
  if (['input', 'textarea', 'select', 'button'].includes(tagName)) return true
  if (target.isContentEditable) return true
  if (target.closest('[role="dialog"]') || target.closest('[role="menu"]')) return true
  return false
}

function onFlatColumnResizePreview(widths: LibraryFlatColumnWidths): void {
  flatColumnLayoutState.preview(widths)
}

function onFlatColumnResizeCommit(
  widths: LibraryFlatColumnWidths,
  changedColumns: readonly LibraryFlatColumnId[],
): void {
  flatColumnLayoutState.commit(widths, changedColumns)
}

function onFlatColumnResizeCancel(): void {
  flatColumnLayoutState.cancelPreview()
}

function onFlatColumnResizeStateChange(active: boolean): void {
  isFlatColumnResizeActive.value = active
  isFlatColumnResizeTarget.value = active
}

function isPointInsideFlatResizeHandle(clientX: number, clientY: number): boolean {
  if (isCoverView.value) return false
  return (
    flatHeaderRef.value?.getResizeHandles().some((handle) => {
      const rect = handle.getBoundingClientRect()
      return (
        clientX >= rect.left &&
        clientX <= rect.right &&
        clientY >= rect.top &&
        clientY <= rect.bottom
      )
    }) ?? false
  )
}

function onLibrarySurfaceMouseMove(event: MouseEvent): void {
  const insideHandle = isPointInsideFlatResizeHandle(event.clientX, event.clientY)
  isFlatColumnResizeTarget.value = insideHandle || isFlatColumnResizeActive.value
}

function onLibrarySurfaceMouseLeave(): void {
  if (isFlatColumnResizeActive.value) return
  isFlatColumnResizeTarget.value = false
}

function onLibraryPointerDownCapture(event: PointerEvent): void {
  if (isCoverView.value) return
  const header = flatHeaderRef.value
  if (!header) return

  const handles = header.getResizeHandles()
  const target = event.target instanceof Element ? event.target : null
  const directHandle = target?.closest<HTMLElement>('[data-column-resize-handle]')
  const handle =
    directHandle && handles.includes(directHandle)
      ? directHandle
      : handles.find((candidate) => {
          const rect = candidate.getBoundingClientRect()
          return (
            event.clientX >= rect.left &&
            event.clientX <= rect.right &&
            event.clientY >= rect.top &&
            event.clientY <= rect.bottom
          )
        })
  const handleId = handle?.dataset.columnResizeHandle
  if (handleId) header.beginPointerResize(handleId, event)
}

function onLibraryContextMenuCapture(event: MouseEvent): void {
  if (isCoverView.value) return
  const header = scrollRef.value?.querySelector<HTMLElement>('.library-flat-track-header')
  const target = event.target instanceof Element ? event.target : null
  if (!header || (target && header.contains(target))) return
  const rect = header.getBoundingClientRect()
  if (
    event.clientX < rect.left ||
    event.clientX > rect.right ||
    event.clientY < rect.top ||
    event.clientY > rect.bottom
  ) {
    return
  }
  event.preventDefault()
  event.stopPropagation()
  openFlatColumnMenu(event, 'pointer')
}

function openFlatColumnMenu(event: MouseEvent, openReason: 'pointer' | 'keyboard'): void {
  flatColumnMenu.value = {
    clientX: event.clientX,
    clientY: event.clientY,
    openReason,
    returnFocusElement:
      openReason === 'keyboard'
        ? event.target instanceof HTMLElement
          ? event.target
          : (document.activeElement as HTMLElement)
        : null,
  }
  if (contextMenu.value) closeContextMenu()
}

function closeFlatColumnMenu(): void {
  flatColumnMenu.value = null
}

function openSongRowContextMenu(
  trackId: number,
  event: MouseEvent,
  openReason: 'pointer' | 'keyboard' = 'pointer',
): void {
  flatColumnMenu.value = null
  onOpenContextMenu(trackId, event, 'track', openReason)
}

function restoreDefaultFlatColumns(): void {
  flatColumnLayoutState.reset()
}

const {
  initialLoadError,
  isPositioningForegroundViewport,
  loadLibraryData,
  retryInitialLoad,
  bindExternalPlaylistEvents,
  subscribeLibraryEvents,
  dispose: disposeLibraryCatalogLoader,
} = useLibraryCatalogLoader({
  catalogClient: libraryCatalogClient,
  isDisposed: () => isPageUnmounted || hasLeftInstanceRoute,
  captureRouteScope: captureLibraryRouteScope,
  pageIdentity,
  tracks,
  libraryViewMode,
  isLoading,
  getTrackPage: (request) => auralis.library.getTrackPage(request),
  getPlaylistDetail: (id) => playlistCatalogClient.getPlaylistDetail(id),
  getSmartPlaylistDetail: (id) => playlistCatalogClient.getSmartPlaylistDetail(id),
  readPersistedViewMode,
  onSnapshotCommitted: ensureKeyboardFocusTrackId,
  captureViewportRestore: captureLibraryViewportRestore,
  restoreViewportRestore: restoreLibraryViewportRestore,
  scrollToPlaybackTrack,
  prepareForegroundViewport,
  restoreNavigationViewport,
  replaceWithLibraryHome: () => router.replace('/songs'),
  loadErrorMessage: () => t('library.status.loadError'),
  onPlaylistChanged: (callback) => auralis.playlists.onChanged(callback),
  onLibraryChanged: (callback) => auralis.library.onChanged(callback),
  onScanProgress: (callback) => auralis.library.onScanProgress(callback),
})

onMounted(async () => {
  if (hasLeftInstanceRoute) return
  bindExternalPlaylistEvents()
  subscribeLibraryEvents()
  void loadRegularPlaylistItems()
  if (librarySurfaceKind.value === 'library') void refreshRootState()
  await loadLibraryData('foreground')
})

watch(
  () => route.fullPath,
  async () => {
    if (hasLeftInstanceRoute) return
    navigationRestorePending = true
    navigationRestoreIntent = viewport.captureNavigationIntent()
    closeFlatColumnMenu()
    closeContextMenu()
    await loadLibraryData('foreground')
    await nextTick()
    scheduleFirstVisibleTrackIndexUpdate()
  },
)

onBeforeUnmount(() => {
  isPageUnmounted = true
  disposeLibraryVirtualLayout()
  flatColumnMenu.value = null
  disposeLibraryViewport()
  disposeLibraryContextMenu()
  disposeLibraryCatalogLoader()
})
</script>

<template>
  <section
    class="library-page main-page-frame relative"
    :data-library-surface="librarySurfaceKind ?? undefined"
    :class="{
      'library-page--flat-resize-target': isFlatColumnResizeTarget,
      'library-page--flat-column-resizing': isFlatColumnResizeActive,
    }"
    :style="libraryPageStyle"
    @mousemove="onLibrarySurfaceMouseMove($event)"
    @mouseleave="onLibrarySurfaceMouseLeave()"
    @pointerdown.capture="onLibraryPointerDownCapture"
    @contextmenu.capture="onLibraryContextMenuCapture"
  >
    <div
      v-if="initialLoadError && pageIdentity"
      class="flex shrink-0 items-center gap-3 px-4 py-2 text-xs text-[var(--auralis-text-muted)]"
      role="status"
    >
      <span>{{ initialLoadError }}</span>
      <button type="button" class="underline" @click="retryInitialLoad">
        {{ t('library.status.retry') }}
      </button>
    </div>
    <div class="library-list-frame relative flex min-h-0 min-w-0 flex-1 flex-col">
      <LibraryStatusState v-if="isLoading" kind="loading" />

      <LibraryStatusState
        v-else-if="initialLoadError && !pageIdentity"
        kind="error"
        :error-message="initialLoadError"
        @retry="retryInitialLoad"
      />

      <LibraryStatusState
        v-else-if="tracks.length === 0"
        kind="empty"
        :empty-action="emptyLibraryAction"
        :empty-error="librarySurfaceKind === 'library' ? folderActionError : ''"
        :action-pending="folderActionPending"
        :is-playlist="playlistId !== null"
        :is-smart-playlist="smartPlaylistId !== null"
        @select-folder="selectInitialFolder"
        @retry-scan="retryInitialScan"
        @retry-roots="refreshRootState"
      />

      <div
        v-else
        class="library-list-shell relative flex min-h-0 flex-1 flex-col overflow-hidden"
        :style="{ visibility: isPositioningForegroundViewport ? 'hidden' : undefined }"
        :class="{ 'library-list-shell--play-count': showPlayCount }"
        @keydown="onListShellKeyDown"
      >
        <div
          ref="scrollRef"
          tabindex="-1"
          class="library-list-scroll main-page-scroll flex-1 overflow-auto pb-[var(--auralis-playbar-safe-area)] outline-none"
          :data-window-focused="isWindowFocused"
          :class="{ 'artist-index-scroll': librarySurfaceKind === 'library' }"
          @scroll="indexScrollTop = ($event.target as HTMLElement).scrollTop"
        >
          <Transition name="library-view-fade" mode="out-in" @enter="onLibraryViewEnter">
            <div :key="libraryViewMode" class="min-h-full">
              <template v-if="!isCoverView">
                <div
                  :style="{
                    height: `${totalSize + LIBRARY_LAYOUT_METRICS.flatBottomInset}px`,
                    width: '100%',
                    position: 'relative',
                  }"
                >
                  <div
                    v-if="featuredCount"
                    class="most-played-feature"
                    :class="{
                      'most-played-feature--stacked': featuredLayout.stacked,
                      'most-played-feature--compact': featuredLayout.compact,
                      'most-played-feature--single': featuredCount === 1,
                    }"
                    :style="{
                      height: `${featuredLayout.height}px`,
                      padding: `${featuredLayout.inset}px`,
                      gap: `${featuredLayout.gap}px`,
                    }"
                  >
                    <MostPlayedTrack
                      v-for="(track, index) in featuredTracks"
                      :key="track.id"
                      :track="track"
                      :rank="index + 1"
                      :now-playing="playback.state.currentTrackId === track.id"
                      :is-playing="playback.state.isPlaying"
                      :selected="selectedTrackId === track.id"
                      :context-selected="contextSelectedTrackId === track.id"
                      :focused="keyboardFocusTrackId === track.id"
                      @select="onSelect"
                      @play="onPlay"
                      @focus="onRowFocus"
                      @open-context-menu="openSongRowContextMenu"
                    />
                  </div>
                  <FlatTrackColumnHeader
                    v-if="!showPlayCount"
                    ref="flatHeaderRef"
                    :layout="flatColumnLayout"
                    :resizing="isFlatColumnResizeActive"
                    @resize-preview="onFlatColumnResizePreview"
                    @resize-commit="onFlatColumnResizeCommit"
                    @resize-cancel="onFlatColumnResizeCancel"
                    @resize-state="onFlatColumnResizeStateChange"
                    @open-context-menu="openFlatColumnMenu"
                  />
                  <SongRow
                    v-for="virtualRow in virtualRows"
                    :key="String(virtualRow.key)"
                    :track="tracks[virtualRow.index]"
                    :show-play-count="showPlayCount"
                    :visible-columns="flatColumnLayout.visibleColumnIds"
                    :index="virtualRow.index"
                    :now-playing="playback.state.currentTrackId === tracks[virtualRow.index].id"
                    :is-playing="playback.state.isPlaying"
                    :selected="selectedTrackId === tracks[virtualRow.index].id"
                    :context-selected="contextSelectedTrackId === tracks[virtualRow.index].id"
                    :focused="keyboardFocusTrackId === tracks[virtualRow.index].id"
                    :artwork-url="getArtworkUrl(tracks[virtualRow.index].artworkCacheKey)"
                    :style="{
                      height: `${virtualRow.size}px`,
                      top: `${virtualRow.start}px`,
                    }"
                    class="absolute left-0 w-full"
                    @select="onSelect"
                    @play="onPlay"
                    @focus="onRowFocus"
                    @open-context-menu="openSongRowContextMenu"
                  />
                </div>
              </template>

              <template v-else>
                <div
                  :style="{
                    height: `${albumGroupsTotalSize + COVER_TOP_INSET}px`,
                    width: '100%',
                    position: 'relative',
                  }"
                >
                  <div
                    class="library-cover-virtual-window"
                    :style="{
                      paddingTop: `${albumVirtualWindowStart + COVER_TOP_INSET}px`,
                    }"
                  >
                    <AlbumCoverGroup
                      v-for="virtualGroup in virtualAlbumGroups"
                      :key="String(virtualGroup.key)"
                      :data-album-key="albumGroups[virtualGroup.index].key"
                      :data-first-track-id="albumGroups[virtualGroup.index].tracks[0]?.id"
                      :group="albumGroups[virtualGroup.index]"
                      :viewport-height="coverViewportHeight"
                      :metadata-layout="coverLayout"
                      :scroll-element="scrollRef"
                      :start-offset="virtualGroup.start + COVER_TOP_INSET"
                      :now-playing-track-id="playback.state.currentTrackId"
                      :is-playing="playback.state.isPlaying"
                      :selected-track-id="selectedTrackId"
                      :context-selected-track-id="contextSelectedTrackId"
                      :artwork-context-selected="
                        contextSelectedAlbumKey === albumGroups[virtualGroup.index].key
                      "
                      :focused-track-id="keyboardFocusTrackId"
                      :style="{
                        height: `${virtualGroup.size}px`,
                      }"
                      class="w-full"
                      @measure-column="onCoverColumnMeasure"
                      @select="onSelect"
                      @play="onPlay"
                      @focus-track="onRowFocus"
                      @open-track-context-menu="openSongRowContextMenu"
                      @open-album-artwork-context-menu="
                        (anchorTrackId, event, openReason) =>
                          onOpenAlbumArtworkContextMenu(anchorTrackId, event, openReason)
                      "
                    />
                  </div>
                </div>
              </template>
            </div>
          </Transition>
        </div>
      </div>
      <ArtistLetterIndex
        v-if="librarySurfaceKind === 'library' && (tracks.length > 0 || hasPageParameters)"
        class="main-artist-index"
        :anchors="artistAnchors"
        :current="currentLetter"
        :label="t('library.a11y.artistIndex')"
        @select="jumpToArtist"
      >
        <PageParameterTrigger v-if="hasPageParameters" />
      </ArtistLetterIndex>
    </div>

    <LibraryContextMenu
      :open="contextMenu !== null"
      :source="contextMenu?.source ?? 'track'"
      :anchor="contextMenuAnchor"
      :track-title="contextMenuTrackTitle"
      :album-title="contextMenuAlbumTitle"
      :can-locate-current="Boolean(playback.state.currentTrackId)"
      :can-insert="
        Boolean(
          playback.state.currentTrackId &&
          (contextMenu?.source === 'album-artwork' ||
            playback.state.currentTrackId !== contextMenu?.trackId),
        )
      "
      :current-view-mode="libraryViewMode"
      :can-switch-to-cover="!showPlayCount"
      :playlists="regularPlaylistItems"
      :playlist-feedback="addToPlaylistFeedback"
      :reveal-feedback="revealFeedback"
      :playlist-loading="playlistLoading"
      :playlist-load-error="playlistLoadError"
      :creating-playlist="isCreatingPlaylistFromMenu"
      @close="closeContextMenu"
      @locate-current="onLocateCurrentTrack"
      @play="onContextMenuPlay"
      @insert-after-current="onContextMenuInsert"
      @add-to-playlist="onAddContextTracksToPlaylist"
      @create-playlist="onCreatePlaylistAndAddContextTracks"
      @open-in-explorer="onRevealInExplorer"
      @switch-view="(mode) => switchLibraryViewMode(mode, contextMenu?.trackId ?? null)"
    />

    <FlatTrackColumnMenu
      :open="flatColumnMenu !== null"
      :client-x="flatColumnMenu?.clientX ?? 0"
      :client-y="flatColumnMenu?.clientY ?? 0"
      :open-reason="flatColumnMenu?.openReason ?? 'pointer'"
      :return-focus-element="flatColumnMenu?.returnFocusElement ?? null"
      @close="closeFlatColumnMenu"
      @restore-defaults="restoreDefaultFlatColumns"
    />
  </section>
</template>

<style scoped>
.most-played-feature {
  display: grid;
  grid-template-columns: minmax(0, 1.15fr) minmax(0, 1fr);
  grid-template-rows: repeat(2, minmax(0, 1fr));
  box-sizing: border-box;
  box-shadow: inset 0 -1px var(--auralis-border-subtle);
}
.most-played-feature > :first-child {
  grid-row: 1 / -1;
  padding-right: 24px;
}
.most-played-feature:not(.most-played-feature--single, .most-played-feature--stacked)
  > :first-child {
  /* Keep the space previously occupied by the 1px border. */
  padding-right: 25px;
}
.most-played-feature:not(.most-played-feature--single, .most-played-feature--stacked)
  > :first-child::after {
  content: '';
  position: absolute;
  inset: 0 0 0 auto;
  width: 1px;
  background: var(--auralis-border-subtle);
  pointer-events: none;
}
.most-played-feature > :last-child:nth-child(2) {
  grid-row: 1 / -1;
}
.most-played-feature--compact {
  --most-played-lead-artwork: 148px;
  --most-played-artwork: 80px;
}
.most-played-feature--single {
  grid-template-columns: minmax(0, 1fr);
}
.most-played-feature--stacked {
  grid-template-columns: minmax(0, 1fr);
  grid-template-rows: none;
  grid-auto-rows: 128px;
}
.most-played-feature--stacked > :first-child,
.most-played-feature--stacked > :last-child:nth-child(2) {
  grid-row: auto;
}
.most-played-feature--stacked > :first-child {
  flex-direction: row;
  align-items: center;
  padding-right: 12px;
}
.most-played-feature--stacked :deep(.most-played-track--lead .most-played-artwork) {
  width: 80px;
}
.most-played-feature--stacked :deep(.most-played-track--lead .most-played-copy) {
  display: block;
  flex: 1;
}
.most-played-feature--stacked :deep(.most-played-track--lead .most-played-title) {
  font-size: var(--auralis-type-section-size);
  line-height: var(--auralis-type-section-line-height);
}
.most-played-feature--stacked :deep(.most-played-track--lead .most-played-count) {
  margin-top: 12px;
}
.library-cover-virtual-window {
  box-sizing: border-box;
  /* Reserve the existing 2px outline plus its 3px offset. */
  padding-inline: 5px;
}
</style>
