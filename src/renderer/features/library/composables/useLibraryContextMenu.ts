import { computed, ref } from 'vue'
import type { TrackListItem } from '@shared/types/libraryScan'
import { rendererDiagnostics } from '@renderer/shared/diagnostics/rendererDiagnostics'
import type { LibraryAlbumGroup } from '../types/libraryAlbumGroup'
import type {
  LibraryContextMenuAnchor,
  LibraryContextMenuSource,
  LibraryContextMenuState,
  LibraryRevealFeedback,
  LibraryRevealRequest,
} from '../types/libraryInteraction'
import type { LibraryFocusTarget } from '../types/libraryInteraction'
import {
  useLibraryContextMenuPlaylists,
  type LibraryContextMenuPlaylistServices,
} from './useLibraryContextMenuPlaylists'

export function useLibraryContextMenu(
  options: LibraryContextMenuPlaylistServices & {
    tracks: { readonly value: TrackListItem[] }
    isScopedPlaylist: () => boolean
    getTrackById: (trackId: number) => TrackListItem | null
    getAlbumGroupByTrackId: (trackId: number) => LibraryAlbumGroup | null
    getAlbumTracksByTrackId?: (trackId: number) => readonly TrackListItem[]
    currentTrackId: () => number | null
    onTrackActivated: (trackId: number) => void
    playTrackFromQueue: (
      queue: TrackListItem[],
      trackId: number,
      playOptions?: { shufflePool?: TrackListItem[] },
    ) => void | Promise<void>
    insertTrackAfterCurrent: (track: TrackListItem) => void
    insertTracksAfterCurrent: (tracks: TrackListItem[]) => void
    scrollToTrackById: (trackId: number) => Promise<void>
    setViewSwitchReturnTarget: (target: LibraryFocusTarget) => void
    restoreFocus: (target: LibraryFocusTarget, scroll: boolean) => Promise<void>
    revealInExplorer: LibraryRevealRequest
  },
) {
  const contextMenu = ref<LibraryContextMenuState | null>(null)
  // 菜单选中态只在菜单打开期间生效，不写入播放器的持久选择。
  const contextSelectedTrackId = computed(() =>
    contextMenu.value?.source === 'track' ? contextMenu.value.trackId : null,
  )
  const contextSelectedAlbumKey = computed(() =>
    contextMenu.value?.source === 'album-artwork'
      ? (options.getAlbumGroupByTrackId(contextMenu.value.trackId)?.key ?? null)
      : null,
  )
  const revealFeedback = ref<LibraryRevealFeedback | null>(null)
  let disposed = false
  let revealRevision = 0
  let revealInFlight = false

  function ownsMenu(origin: LibraryContextMenuState | null): boolean {
    return !disposed && origin !== null && contextMenu.value === origin
  }

  const playlists = useLibraryContextMenuPlaylists({
    t: options.t,
    listSidebarItems: options.listSidebarItems,
    createPlaylist: options.createPlaylist,
    addTracksToPlaylist: options.addTracksToPlaylist,
    getMenu: () => contextMenu.value,
    ownsMenu,
    getTrackIds: getContextMenuTrackIds,
    onOperationStart: invalidateReveal,
    closeMenu: closeContextMenu,
  })

  const contextMenuAnchor = computed<LibraryContextMenuAnchor>(() => ({
    clientX: contextMenu.value?.anchor.clientX ?? 0,
    clientY: contextMenu.value?.anchor.clientY ?? 0,
    returnFocusTrackId: contextMenu.value?.anchor.returnFocusTrackId ?? null,
    openReason: contextMenu.value?.anchor.openReason ?? 'pointer',
  }))

  const contextMenuTrackTitle = computed(() => {
    if (!contextMenu.value) return ''
    const track = options.getTrackById(contextMenu.value.trackId)
    return track?.title || options.t('library.missing.title')
  })

  const contextMenuAlbumTitle = computed(() => {
    if (!contextMenu.value) return ''
    const track = options.getTrackById(contextMenu.value.trackId)
    return track?.album || options.t('library.missing.album')
  })

  function invalidateReveal(): void {
    revealRevision++
    revealFeedback.value = null
    revealInFlight = false
  }

  function closeContextMenu(handoffTarget?: 'view-switch'): void {
    playlists.reset()
    invalidateReveal()
    if (!contextMenu.value) return

    const target: LibraryFocusTarget = {
      trackId: contextMenu.value.trackId,
      source: contextMenu.value.source,
      openReason: contextMenu.value.anchor.openReason,
    }

    contextMenu.value = null

    if (handoffTarget === 'view-switch') {
      options.setViewSwitchReturnTarget(target)
    } else {
      void options.restoreFocus(target, target.openReason !== 'pointer')
    }
  }

  function onOpenContextMenu(
    trackId: number,
    event: MouseEvent,
    source: LibraryContextMenuSource = 'track',
    openReason: 'pointer' | 'keyboard' = 'pointer',
  ): void {
    if (disposed) return
    playlists.reset()
    invalidateReveal()
    options.onTrackActivated(trackId)
    contextMenu.value = {
      trackId,
      source,
      anchor: {
        clientX: event.clientX,
        clientY: event.clientY,
        returnFocusTrackId: trackId,
        openReason,
      },
    }
    void playlists.loadRegularPlaylistItems()
  }

  function onOpenAlbumArtworkContextMenu(
    anchorTrackId: number,
    event: MouseEvent,
    openReason: 'pointer' | 'keyboard' = 'pointer',
  ): void {
    onOpenContextMenu(anchorTrackId, event, 'album-artwork', openReason)
  }

  function albumTracks(trackId: number): readonly TrackListItem[] {
    return (
      options.getAlbumTracksByTrackId?.(trackId) ??
      options.getAlbumGroupByTrackId(trackId)?.tracks ??
      []
    )
  }

  function getContextMenuTrackIds(): number[] {
    if (!contextMenu.value) return []

    if (contextMenu.value.source === 'album-artwork') {
      return albumTracks(contextMenu.value.trackId).map((track) => track.id)
    }

    return [contextMenu.value.trackId]
  }

  function getShufflePool(): TrackListItem[] | undefined {
    return options.isScopedPlaylist() ? options.tracks.value : undefined
  }

  async function onPlayContextTrack(trackId: number): Promise<void> {
    closeContextMenu()
    await options.playTrackFromQueue(options.tracks.value, trackId, {
      shufflePool: getShufflePool(),
    })
  }

  function onInsertAfterCurrent(trackId: number): void {
    closeContextMenu()
    const track = options.getTrackById(trackId)
    if (!track) return
    options.insertTrackAfterCurrent(track)
  }

  function onInsertAlbumAfterCurrent(trackId: number): void {
    closeContextMenu()
    const tracks = albumTracks(trackId)
    if (!tracks.length) return
    options.insertTracksAfterCurrent([...tracks])
  }

  function onPlayAlbum(trackId: number): void {
    closeContextMenu()
    const tracks = albumTracks(trackId)
    if (!tracks.length) return
    void options.playTrackFromQueue([...tracks], tracks[0].id, {
      shufflePool: getShufflePool(),
    })
  }

  function onContextMenuPlay(): void {
    if (!contextMenu.value) return
    if (contextMenu.value.source === 'album-artwork') {
      onPlayAlbum(contextMenu.value.trackId)
    } else {
      void onPlayContextTrack(contextMenu.value.trackId)
    }
  }

  function onContextMenuInsert(): void {
    if (!contextMenu.value) return
    if (contextMenu.value.source === 'album-artwork') {
      onInsertAlbumAfterCurrent(contextMenu.value.trackId)
    } else {
      onInsertAfterCurrent(contextMenu.value.trackId)
    }
  }

  async function onLocateCurrentTrack(): Promise<void> {
    closeContextMenu()
    const currentTrackId = options.currentTrackId()
    if (!currentTrackId) return
    await options.scrollToTrackById(currentTrackId)
  }

  async function onRevealInExplorer(): Promise<void> {
    const origin = contextMenu.value
    if (!origin || revealInFlight) return
    const trackIds = getContextMenuTrackIds()
    if (trackIds.length === 0) {
      revealFeedback.value = {
        kind: 'error',
        message: options.t('library.contextMenu.reveal.not-found'),
      }
      return
    }

    const revision = ++revealRevision
    playlists.clearAddToPlaylistFeedback()
    revealFeedback.value = null
    revealInFlight = true
    try {
      const result = await options.revealInExplorer(trackIds)
      if (!ownsMenu(origin) || revision !== revealRevision) return
      if (result.ok) {
        closeContextMenu()
        return
      }
      revealFeedback.value = {
        kind: 'error',
        message: options.t(`library.contextMenu.reveal.${result.reason}`),
      }
    } catch (error) {
      rendererDiagnostics.error({
        scope: 'library.context-menu',
        message: 'Failed to reveal tracks in Explorer',
        cause: error,
      })
      if (!ownsMenu(origin) || revision !== revealRevision) return
      revealFeedback.value = {
        kind: 'error',
        message: options.t('library.contextMenu.reveal.reveal-failed'),
      }
    } finally {
      if (revision === revealRevision) revealInFlight = false
    }
  }

  function dispose(): void {
    disposed = true
    revealRevision++
    revealInFlight = false
    contextMenu.value = null
    playlists.dispose()
    revealFeedback.value = null
  }

  return {
    contextMenu,
    contextSelectedTrackId,
    contextSelectedAlbumKey,
    contextMenuAnchor,
    contextMenuTrackTitle,
    contextMenuAlbumTitle,
    regularPlaylistItems: playlists.regularPlaylistItems,
    addToPlaylistFeedback: playlists.addToPlaylistFeedback,
    revealFeedback,
    playlistLoading: playlists.playlistLoading,
    playlistLoadError: playlists.playlistLoadError,
    isCreatingPlaylistFromMenu: playlists.isCreatingPlaylistFromMenu,
    closeContextMenu,
    onOpenContextMenu,
    onOpenAlbumArtworkContextMenu,
    onContextMenuPlay,
    onContextMenuInsert,
    onLocateCurrentTrack,
    onAddContextTracksToPlaylist: playlists.onAddContextTracksToPlaylist,
    onCreatePlaylistAndAddContextTracks: playlists.onCreatePlaylistAndAddContextTracks,
    onRevealInExplorer,
    loadRegularPlaylistItems: playlists.loadRegularPlaylistItems,
    dispose,
  }
}
