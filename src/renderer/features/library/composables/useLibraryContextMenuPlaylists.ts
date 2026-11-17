import { computed, ref } from 'vue'
import type { AddPlaylistTracksResult, SidebarPlaylistItem } from '@shared/types/playlist'
import { rendererDiagnostics } from '@renderer/shared/diagnostics/rendererDiagnostics'
import type { LibraryContextMenuState, LibraryPlaylistFeedback } from '../types/libraryInteraction'

export interface LibraryContextMenuPlaylistServices {
  t: (key: string, values?: Record<string, unknown>) => string
  listSidebarItems: () => Promise<SidebarPlaylistItem[]>
  createPlaylist: () => Promise<{ id: number; name: string }>
  addTracksToPlaylist: (playlistId: number, trackIds: number[]) => Promise<AddPlaylistTracksResult>
}

/** Owns playlist requests and feedback; the menu retains session identity and focus restoration. */
export function useLibraryContextMenuPlaylists(
  options: LibraryContextMenuPlaylistServices & {
    getMenu: () => LibraryContextMenuState | null
    ownsMenu: (origin: LibraryContextMenuState | null) => boolean
    getTrackIds: () => number[]
    onOperationStart: () => void
    closeMenu: () => void
  },
) {
  const regularPlaylistItems = ref<SidebarPlaylistItem[]>([])
  const feedbackSource = ref<{
    playlistId: number | null
    name: string
    kind: LibraryPlaylistFeedback['kind']
    key: string
    count?: number
    unavailable?: number
  } | null>(null)
  const addToPlaylistFeedback = computed<LibraryPlaylistFeedback | null>(() =>
    feedbackSource.value
      ? {
          playlistId: feedbackSource.value.playlistId,
          kind: feedbackSource.value.kind,
          message: options.t(`library.contextMenu.${feedbackSource.value.key}`, {
            name: feedbackSource.value.name,
            count: feedbackSource.value.count,
            unavailable: feedbackSource.value.unavailable,
          }),
        }
      : null,
  )
  const isCreatingPlaylistFromMenu = ref(false)
  const playlistLoading = ref(false)
  const playlistLoadFailed = ref(false)
  const playlistLoadError = computed(() =>
    playlistLoadFailed.value ? options.t('library.contextMenu.playlistLoadError') : null,
  )
  let addToPlaylistFeedbackTimer: number | null = null
  let disposed = false
  let playlistLoadRevision = 0
  let playlistOperationRevision = 0

  function clearAddToPlaylistFeedback(): void {
    if (addToPlaylistFeedbackTimer !== null) {
      window.clearTimeout(addToPlaylistFeedbackTimer)
      addToPlaylistFeedbackTimer = null
    }
    feedbackSource.value = null
  }

  async function loadRegularPlaylistItems(): Promise<void> {
    if (disposed) return
    const revision = ++playlistLoadRevision
    playlistLoading.value = true
    playlistLoadFailed.value = false
    try {
      const items = await options.listSidebarItems()
      if (disposed || revision !== playlistLoadRevision) return
      regularPlaylistItems.value = items.filter((item) => item.kind === 'playlist')
    } catch (error) {
      if (disposed || revision !== playlistLoadRevision) return
      rendererDiagnostics.error({
        scope: 'library.context-menu',
        message: 'Failed to load playlists',
        cause: error,
      })
      playlistLoadFailed.value = true
    } finally {
      if (!disposed && revision === playlistLoadRevision) playlistLoading.value = false
    }
  }

  async function addContextTracksToPlaylist(
    playlistId: number,
    playlistName: string,
    trackIds: number[],
    origin: LibraryContextMenuState | null,
    revision: number,
  ): Promise<void> {
    const result = await options.addTracksToPlaylist(playlistId, trackIds)
    if (!options.ownsMenu(origin) || revision !== playlistOperationRevision) return
    const key = !result.playlistExists
      ? 'playlistNotFound'
      : result.unavailableCount > 0
        ? result.addedCount > 0
          ? 'addedPartial'
          : 'tracksUnavailable'
        : result.addedCount > 0
          ? 'addedSuccess'
          : result.alreadyPresentCount > 0
            ? 'alreadyInPlaylist'
            : 'tracksUnavailable'
    const kind = key === 'addedSuccess' ? 'success' : key === 'alreadyInPlaylist' ? 'info' : 'error'
    feedbackSource.value = {
      playlistId,
      name: playlistName,
      kind,
      key,
      count: result.addedCount,
      unavailable: result.unavailableCount,
    }
    if (kind === 'error') {
      if (!result.playlistExists) await loadRegularPlaylistItems()
      return
    }
    addToPlaylistFeedbackTimer = window.setTimeout(() => {
      addToPlaylistFeedbackTimer = null
      if (options.ownsMenu(origin) && revision === playlistOperationRevision) options.closeMenu()
    }, 1200)
  }

  function reportPlaylistOperationError(
    error: unknown,
    origin: LibraryContextMenuState | null,
    revision: number,
  ): void {
    rendererDiagnostics.error({
      scope: 'library.context-menu',
      message: 'Failed to add tracks to playlist',
      cause: error,
    })
    if (!options.ownsMenu(origin) || revision !== playlistOperationRevision) return
    feedbackSource.value = { playlistId: null, name: '', kind: 'error', key: 'playlistAddError' }
  }

  async function onAddContextTracksToPlaylist(playlist: SidebarPlaylistItem): Promise<void> {
    const trackIds = options.getTrackIds()
    if (trackIds.length === 0) return
    const origin = options.getMenu()
    const revision = ++playlistOperationRevision
    clearAddToPlaylistFeedback()
    options.onOperationStart()
    try {
      await addContextTracksToPlaylist(playlist.id, playlist.name, trackIds, origin, revision)
    } catch (error) {
      reportPlaylistOperationError(error, origin, revision)
    }
  }

  async function onCreatePlaylistAndAddContextTracks(): Promise<void> {
    if (isCreatingPlaylistFromMenu.value) return

    const trackIds = options.getTrackIds()
    if (trackIds.length === 0) return

    const origin = options.getMenu()
    const revision = ++playlistOperationRevision
    clearAddToPlaylistFeedback()
    options.onOperationStart()
    isCreatingPlaylistFromMenu.value = true
    try {
      const playlist = await options.createPlaylist()
      await addContextTracksToPlaylist(playlist.id, playlist.name, trackIds, origin, revision)
      if (options.ownsMenu(origin) && revision === playlistOperationRevision)
        await loadRegularPlaylistItems()
    } catch (error) {
      reportPlaylistOperationError(error, origin, revision)
      if (options.ownsMenu(origin) && revision === playlistOperationRevision)
        await loadRegularPlaylistItems()
    } finally {
      if (options.ownsMenu(origin)) isCreatingPlaylistFromMenu.value = false
    }
  }

  function reset(): void {
    playlistLoadRevision++
    playlistOperationRevision++
    playlistLoading.value = false
    isCreatingPlaylistFromMenu.value = false
    clearAddToPlaylistFeedback()
  }

  function dispose(): void {
    disposed = true
    reset()
  }

  return {
    regularPlaylistItems,
    addToPlaylistFeedback,
    playlistLoading,
    playlistLoadError,
    isCreatingPlaylistFromMenu,
    loadRegularPlaylistItems,
    onAddContextTracksToPlaylist,
    onCreatePlaylistAndAddContextTracks,
    clearAddToPlaylistFeedback,
    reset,
    dispose,
  }
}
