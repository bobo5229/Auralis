import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import type { TrackListItem } from '@shared/types/libraryScan'
import type { AddPlaylistTracksResult, SidebarPlaylistItem } from '@shared/types/playlist'
import type { LibraryAlbumGroup } from '../types/libraryAlbumGroup'
import type { LibraryRevealRequest } from '../types/libraryInteraction'
import { useLibraryContextMenu } from './useLibraryContextMenu'

function createTrack(id: number, title = `Track ${id}`): TrackListItem {
  return {
    id,
    title,
    artist: null,
    album: `Album ${id}`,
    albumArtist: null,
    trackNo: null,
    discNo: null,
    releaseDate: null,
    copyright: null,
    composer: null,
    bitrateBps: null,
    durationSeconds: null,
    artworkCacheKey: null,
    genre: null,
    availability: 'available',
    playCount: 0,
    lastPlayedAt: null,
    createdAt: '2026-08-28T00:00:00.000Z',
  }
}

function createPlaylist(id: number, name = `List ${id}`): SidebarPlaylistItem {
  return {
    kind: 'playlist',
    id,
    name,
    viewMode: 'flat',
    sortOrder: 0,
    trackCount: 0,
    createdAt: '2026-08-28T00:00:00.000Z',
    updatedAt: '2026-08-28T00:00:00.000Z',
  }
}

function createMouseEvent(clientX = 12, clientY = 34): MouseEvent {
  return { clientX, clientY } as MouseEvent
}

function createMenu(splitAlbum = false) {
  const tracks = [createTrack(1), createTrack(2), createTrack(3)]
  const group: LibraryAlbumGroup = {
    key: 'album',
    album: 'Album 1',
    albumArtist: 'Artist',
    releaseDate: null,
    artworkCacheKey: null,
    tracks: [tracks[0], tracks[1]],
    firstTrackIndex: 0,
  }
  const selectedTrackId = ref<number | null>(null)
  const playTrackFromQueue = vi.fn(async () => undefined)
  const insertTrackAfterCurrent = vi.fn()
  const insertTracksAfterCurrent = vi.fn()
  const scrollToTrackById = vi.fn(async () => undefined)
  const setViewSwitchReturnTarget = vi.fn()
  const restoreFocus = vi.fn(async () => undefined)
  const onTrackActivated = vi.fn()
  const listSidebarItems = vi.fn(async () => [
    createPlaylist(9),
    { ...createPlaylist(8), kind: 'smart' as const },
  ])
  const createPlaylistApi = vi.fn(async () => ({ id: 11, name: 'New' }))
  const addTracksToPlaylist = vi.fn(
    async (): Promise<AddPlaylistTracksResult> => ({
      addedCount: 1,
      alreadyPresentCount: 0,
      unavailableCount: 0,
      playlistExists: true,
    }),
  )
  const revealInExplorer = vi.fn<LibraryRevealRequest>(async () => ({ ok: true }))
  const dispatchEvent = vi.fn()

  vi.stubGlobal(
    'CustomEvent',
    class CustomEvent<T = unknown> {
      readonly type: string
      readonly detail: T | undefined
      constructor(type: string, init?: { detail?: T }) {
        this.type = type
        this.detail = init?.detail
      }
    },
  )
  vi.stubGlobal('window', {
    clearTimeout,
    setTimeout,
    dispatchEvent,
  })

  const menu = useLibraryContextMenu({
    tracks: { value: tracks },
    isScopedPlaylist: () => false,
    getTrackById: (id) => tracks.find((track) => track.id === id) ?? null,
    getAlbumGroupByTrackId: (id) => (id === 1 || id === 2 ? group : null),
    getAlbumTracksByTrackId: splitAlbum ? (id) => (id === 1 ? tracks.slice(0, 2) : []) : undefined,
    currentTrackId: () => 2,
    onTrackActivated,
    playTrackFromQueue,
    insertTrackAfterCurrent,
    insertTracksAfterCurrent,
    scrollToTrackById,
    setViewSwitchReturnTarget,
    restoreFocus,
    t: (key, values) => (values ? `${key}:${JSON.stringify(values)}` : key),
    listSidebarItems,
    createPlaylist: createPlaylistApi,
    addTracksToPlaylist,
    revealInExplorer,
  })

  return {
    menu,
    tracks,
    group,
    selectedTrackId,
    playTrackFromQueue,
    insertTrackAfterCurrent,
    insertTracksAfterCurrent,
    scrollToTrackById,
    setViewSwitchReturnTarget,
    restoreFocus,
    onTrackActivated,
    listSidebarItems,
    addTracksToPlaylist,
    revealInExplorer,
    createPlaylistApi,
    dispatchEvent,
  }
}

describe('useLibraryContextMenu', () => {
  it.each(['replace', 'close-reopen', 'dispose'] as const)(
    'ignores delayed add feedback after %s without publishing UI-owned mutation events',
    async (action) => {
      const { menu, addTracksToPlaylist, dispatchEvent, restoreFocus } = createMenu()
      let finish!: (result: AddPlaylistTracksResult) => void
      addTracksToPlaylist.mockReturnValueOnce(
        new Promise<AddPlaylistTracksResult>((resolve) => {
          finish = resolve
        }),
      )
      menu.onOpenContextMenu(1, createMouseEvent())
      const pending = menu.onAddContextTracksToPlaylist(createPlaylist(9))
      if (action === 'dispose') menu.dispose()
      else {
        if (action === 'close-reopen') menu.closeContextMenu()
        menu.onOpenContextMenu(action === 'close-reopen' ? 1 : 2, createMouseEvent())
      }
      restoreFocus.mockClear()
      finish({ addedCount: 1, alreadyPresentCount: 0, unavailableCount: 0, playlistExists: true })
      await pending
      expect(dispatchEvent).not.toHaveBeenCalled()
      expect(menu.addToPlaylistFeedback.value).toBeNull()
      expect(vi.getTimerCount()).toBe(0)
      vi.advanceTimersByTime(1200)
      expect(menu.contextMenu.value?.trackId ?? null).toBe(
        action === 'dispose' ? null : action === 'replace' ? 2 : 1,
      )
      expect(restoreFocus).not.toHaveBeenCalled()
      menu.dispose()
    },
  )

  it('clears an existing feedback timer when another menu opens', async () => {
    const { menu } = createMenu()
    menu.onOpenContextMenu(1, createMouseEvent())
    await menu.onAddContextTracksToPlaylist(createPlaylist(9))
    expect(vi.getTimerCount()).toBe(1)
    menu.onOpenContextMenu(2, createMouseEvent())
    expect(menu.addToPlaylistFeedback.value).toBeNull()
    expect(vi.getTimerCount()).toBe(0)
    vi.advanceTimersByTime(1200)
    expect(menu.contextMenu.value?.trackId).toBe(2)
    menu.dispose()
  })

  it('keeps the original tracks when playlist creation finishes after opening another menu', async () => {
    const { menu, createPlaylistApi, addTracksToPlaylist, listSidebarItems } = createMenu()
    let finish!: (playlist: { id: number; name: string }) => void
    createPlaylistApi.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve
      }),
    )
    menu.onOpenContextMenu(1, createMouseEvent())
    const pending = menu.onCreatePlaylistAndAddContextTracks()
    menu.onOpenContextMenu(2, createMouseEvent())
    finish({ id: 12, name: 'Created' })
    await pending
    expect(addTracksToPlaylist).toHaveBeenCalledWith(12, [1])
    expect(menu.contextMenu.value?.trackId).toBe(2)
    expect(menu.addToPlaylistFeedback.value).toBeNull()
    expect(menu.isCreatingPlaylistFromMenu.value).toBe(false)
    expect(listSidebarItems).toHaveBeenCalledTimes(2)
    expect(vi.getTimerCount()).toBe(0)
    menu.dispose()
  })

  it('does not overwrite a newer playlist load with an old response', async () => {
    const { menu, listSidebarItems } = createMenu()
    let finish!: (items: SidebarPlaylistItem[]) => void
    listSidebarItems.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve
      }),
    )
    menu.onOpenContextMenu(1, createMouseEvent())
    menu.onOpenContextMenu(2, createMouseEvent())
    await Promise.resolve()
    finish([createPlaylist(99)])
    await Promise.resolve()
    expect(menu.regularPlaylistItems.value.map((item) => item.id)).toEqual([9])
    menu.dispose()
  })

  it.each(['close', 'dispose'] as const)(
    'discards pending playlist load failures and cancels feedback on %s',
    async (action) => {
      const { menu, listSidebarItems, restoreFocus } = createMenu()
      menu.onOpenContextMenu(1, createMouseEvent())
      await menu.onAddContextTracksToPlaylist(createPlaylist(9))
      expect(vi.getTimerCount()).toBe(1)
      let reject!: (error: Error) => void
      listSidebarItems.mockReturnValueOnce(
        new Promise((_resolve, fail) => {
          reject = fail
        }),
      )
      const pending = menu.loadRegularPlaylistItems()
      expect(menu.playlistLoading.value).toBe(true)
      if (action === 'close') menu.closeContextMenu()
      else menu.dispose()
      restoreFocus.mockClear()
      expect(menu.playlistLoading.value).toBe(false)
      expect(menu.addToPlaylistFeedback.value).toBeNull()
      expect(vi.getTimerCount()).toBe(0)
      reject(new Error('late load failure'))
      await pending
      expect(menu.playlistLoadError.value).toBeNull()
      vi.advanceTimersByTime(1200)
      expect(restoreFocus).not.toHaveBeenCalled()
      menu.dispose()
    },
  )

  it('does not let an old creation clear the newer menu creation state', async () => {
    const { menu, createPlaylistApi, addTracksToPlaylist } = createMenu()
    let finishOld!: (playlist: { id: number; name: string }) => void
    let finishNew!: (playlist: { id: number; name: string }) => void
    createPlaylistApi
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finishOld = resolve
        }),
      )
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finishNew = resolve
        }),
      )
    menu.onOpenContextMenu(1, createMouseEvent())
    const old = menu.onCreatePlaylistAndAddContextTracks()
    menu.closeContextMenu()
    menu.onOpenContextMenu(2, createMouseEvent())
    const current = menu.onCreatePlaylistAndAddContextTracks()
    finishOld({ id: 20, name: 'Old' })
    await old
    expect(addTracksToPlaylist).toHaveBeenCalledWith(20, [1])
    expect(menu.isCreatingPlaylistFromMenu.value).toBe(true)
    expect(menu.addToPlaylistFeedback.value).toBeNull()
    finishNew({ id: 21, name: 'New' })
    await current
    expect(addTracksToPlaylist).toHaveBeenCalledWith(21, [2])
    expect(menu.isCreatingPlaylistFromMenu.value).toBe(false)
    expect(menu.addToPlaylistFeedback.value).toMatchObject({ playlistId: 21, kind: 'success' })
    menu.dispose()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('clears playlist feedback and its close timer when file reveal starts', async () => {
    const { menu, revealInExplorer, restoreFocus } = createMenu()
    menu.onOpenContextMenu(1, createMouseEvent())
    await menu.onAddContextTracksToPlaylist(createPlaylist(9))
    expect(vi.getTimerCount()).toBe(1)
    revealInExplorer.mockResolvedValueOnce({ ok: false, reason: 'not-found' })
    await menu.onRevealInExplorer()
    expect(menu.addToPlaylistFeedback.value).toBeNull()
    expect(menu.revealFeedback.value?.kind).toBe('error')
    expect(vi.getTimerCount()).toBe(0)
    vi.advanceTimersByTime(1200)
    expect(menu.contextMenu.value?.trackId).toBe(1)
    expect(restoreFocus).not.toHaveBeenCalled()
    menu.dispose()
  })

  it('invalidates a pending file reveal when a playlist operation starts', async () => {
    const { menu, revealInExplorer } = createMenu()
    let finish!: (result: { ok: true }) => void
    revealInExplorer.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve
      }),
    )
    menu.onOpenContextMenu(1, createMouseEvent())
    const pending = menu.onRevealInExplorer()
    await menu.onAddContextTracksToPlaylist(createPlaylist(9))
    finish({ ok: true })
    await pending
    expect(menu.contextMenu.value?.trackId).toBe(1)
    expect(menu.addToPlaylistFeedback.value?.kind).toBe('success')
    vi.advanceTimersByTime(1200)
    expect(menu.contextMenu.value).toBeNull()
    menu.dispose()
  })

  it.each(['replace', 'close-reopen', 'dispose'] as const)(
    'handles a delayed add rejection without changing feedback after %s',
    async (action) => {
      const { menu, addTracksToPlaylist, dispatchEvent } = createMenu()
      let reject!: (error: Error) => void
      addTracksToPlaylist.mockReturnValueOnce(
        new Promise((_resolve, fail) => {
          reject = fail
        }),
      )
      menu.onOpenContextMenu(1, createMouseEvent())
      const pending = menu.onAddContextTracksToPlaylist(createPlaylist(9))
      if (action === 'dispose') menu.dispose()
      else {
        if (action === 'close-reopen') menu.closeContextMenu()
        menu.onOpenContextMenu(2, createMouseEvent())
      }
      reject(new Error('fixture delayed write failure'))
      await expect(pending).resolves.toBeUndefined()
      expect(menu.addToPlaylistFeedback.value).toBeNull()
      expect(dispatchEvent).not.toHaveBeenCalled()
      expect(vi.getTimerCount()).toBe(0)
      menu.dispose()
    },
  )

  it('keeps newer operation feedback when an older add finishes in the same menu', async () => {
    const { menu, addTracksToPlaylist } = createMenu()
    let finish!: (result: AddPlaylistTracksResult) => void
    addTracksToPlaylist.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve
      }),
    )
    menu.onOpenContextMenu(1, createMouseEvent())
    const old = menu.onAddContextTracksToPlaylist(createPlaylist(9))
    addTracksToPlaylist.mockResolvedValueOnce({
      addedCount: 0,
      alreadyPresentCount: 0,
      unavailableCount: 1,
      playlistExists: true,
    })
    await menu.onAddContextTracksToPlaylist(createPlaylist(10))
    finish({ addedCount: 1, alreadyPresentCount: 0, unavailableCount: 0, playlistExists: true })
    await old
    expect(menu.addToPlaylistFeedback.value).toMatchObject({ playlistId: 10, kind: 'error' })
    expect(vi.getTimerCount()).toBe(0)
    menu.dispose()
  })

  it('handles creation failure and permits retry without closing the menu', async () => {
    const { menu, createPlaylistApi, addTracksToPlaylist } = createMenu()
    menu.onOpenContextMenu(1, createMouseEvent())
    createPlaylistApi.mockRejectedValueOnce(new Error('fixture creation failure'))
    await expect(menu.onCreatePlaylistAndAddContextTracks()).resolves.toBeUndefined()
    expect(menu.addToPlaylistFeedback.value).toMatchObject({ kind: 'error' })
    expect(menu.isCreatingPlaylistFromMenu.value).toBe(false)
    expect(addTracksToPlaylist).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
    await menu.onCreatePlaylistAndAddContextTracks()
    expect(menu.addToPlaylistFeedback.value).toMatchObject({ kind: 'success' })
    menu.dispose()
  })

  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('opens a track menu and loads regular playlists', async () => {
    const { menu, onTrackActivated, listSidebarItems } = createMenu()

    menu.onOpenContextMenu(1, createMouseEvent(), 'track', 'keyboard')
    await Promise.resolve()

    expect(onTrackActivated).toHaveBeenCalledWith(1)
    expect(menu.contextMenu.value?.trackId).toBe(1)
    expect(menu.contextMenuAnchor.value.openReason).toBe('keyboard')
    expect(listSidebarItems).toHaveBeenCalledOnce()
    expect(menu.regularPlaylistItems.value).toEqual([
      expect.objectContaining({ id: 9, kind: 'playlist' }),
    ])
  })

  it('restores focus when closing a keyboard menu, without metadata or view-switch handoff', () => {
    const { menu, restoreFocus, setViewSwitchReturnTarget } = createMenu()
    menu.onOpenContextMenu(1, createMouseEvent(), 'track', 'keyboard')

    menu.closeContextMenu()

    expect(menu.contextMenu.value).toBeNull()
    expect(restoreFocus).toHaveBeenCalledWith(
      { trackId: 1, source: 'track', openReason: 'keyboard' },
      true,
    )
    expect(setViewSwitchReturnTarget).not.toHaveBeenCalled()
  })

  it('clears the temporary right-click highlight when the menu closes', () => {
    const { menu, selectedTrackId } = createMenu()
    menu.onOpenContextMenu(1, createMouseEvent())
    expect(menu.contextSelectedTrackId.value).toBe(1)
    expect(selectedTrackId.value).toBeNull()

    menu.closeContextMenu()
    expect(menu.contextSelectedTrackId.value).toBeNull()

    menu.onOpenContextMenu(3, createMouseEvent())
    expect(menu.contextSelectedTrackId.value).toBe(3)
    menu.closeContextMenu()
    expect(menu.contextSelectedTrackId.value).toBeNull()
  })

  it.each(['pointer', 'keyboard'] as const)(
    'highlights the artwork instead of its first track for a %s menu',
    (openReason) => {
      const { menu, group, selectedTrackId, restoreFocus } = createMenu()
      selectedTrackId.value = 3
      menu.onOpenAlbumArtworkContextMenu(1, createMouseEvent(), openReason)
      expect(menu.contextSelectedAlbumKey.value).toBe(group.key)
      expect(menu.contextSelectedTrackId.value).toBeNull()
      expect(selectedTrackId.value).toBe(3)

      menu.closeContextMenu()
      expect(menu.contextSelectedAlbumKey.value).toBeNull()
      expect(selectedTrackId.value).toBe(3)
      expect(restoreFocus).toHaveBeenCalledWith(
        { trackId: 1, source: 'album-artwork', openReason },
        openReason === 'keyboard',
      )
    },
  )

  it('moves temporary highlighting between artwork and track menus and clears it on disposal', () => {
    const { menu, group } = createMenu()
    menu.onOpenAlbumArtworkContextMenu(1, createMouseEvent())
    expect(menu.contextSelectedAlbumKey.value).toBe(group.key)
    expect(menu.contextSelectedTrackId.value).toBeNull()

    menu.onOpenContextMenu(2, createMouseEvent())
    expect(menu.contextSelectedAlbumKey.value).toBeNull()
    expect(menu.contextSelectedTrackId.value).toBe(2)

    menu.onOpenAlbumArtworkContextMenu(1, createMouseEvent())
    menu.dispose()
    expect(menu.contextSelectedAlbumKey.value).toBeNull()
    expect(menu.contextSelectedTrackId.value).toBeNull()
  })

  it('preserves explicit selection while menu highlights follow their own lifecycle', () => {
    const { menu, selectedTrackId } = createMenu()
    selectedTrackId.value = 2
    menu.onOpenContextMenu(1, createMouseEvent())
    expect(menu.contextSelectedTrackId.value).toBe(1)
    menu.closeContextMenu()
    expect(selectedTrackId.value).toBe(2)

    menu.onOpenContextMenu(3, createMouseEvent())
    menu.closeContextMenu('view-switch')
    expect(selectedTrackId.value).toBe(2)
  })

  it('keeps an explicitly selected track selected when its context menu is reopened', () => {
    const { menu, selectedTrackId } = createMenu()
    selectedTrackId.value = 2

    for (let attempt = 0; attempt < 2; attempt++) {
      menu.onOpenContextMenu(2, createMouseEvent())
      expect(menu.contextMenu.value?.trackId).toBe(2)
      expect(menu.contextSelectedTrackId.value).toBe(2)
      expect(selectedTrackId.value).toBe(2)
      menu.closeContextMenu()
      expect(menu.contextSelectedTrackId.value).toBeNull()
      expect(selectedTrackId.value).toBe(2)
    }

    menu.onOpenContextMenu(1, createMouseEvent())
    expect(menu.contextSelectedTrackId.value).toBe(1)
    expect(selectedTrackId.value).toBe(2)
    menu.closeContextMenu()
    expect(selectedTrackId.value).toBe(2)
  })

  it('hands the return target to view-switch without restoring focus', () => {
    const { menu, restoreFocus, setViewSwitchReturnTarget } = createMenu()
    menu.onOpenContextMenu(1, createMouseEvent(), 'track', 'keyboard')
    menu.closeContextMenu('view-switch')
    expect(setViewSwitchReturnTarget).toHaveBeenCalledWith({
      trackId: 1,
      source: 'track',
      openReason: 'keyboard',
    })
    expect(restoreFocus).not.toHaveBeenCalled()
  })

  it('uses the full album for actions on a split presentation group', async () => {
    const { menu, group, tracks, playTrackFromQueue, insertTracksAfterCurrent, revealInExplorer } =
      createMenu(true)
    group.tracks = [tracks[0]]
    menu.onOpenContextMenu(1, createMouseEvent(), 'album-artwork')
    menu.onContextMenuPlay()
    expect(playTrackFromQueue).toHaveBeenCalledWith(tracks.slice(0, 2), 1, {
      shufflePool: undefined,
    })
    menu.onOpenContextMenu(1, createMouseEvent(), 'album-artwork')
    menu.onContextMenuInsert()
    expect(insertTracksAfterCurrent).toHaveBeenCalledWith(tracks.slice(0, 2))
    menu.onOpenContextMenu(1, createMouseEvent(), 'album-artwork')
    await menu.onRevealInExplorer()
    expect(revealInExplorer).toHaveBeenCalledWith([1, 2])
  })

  it('plays the album queue when the artwork menu is used', async () => {
    const { menu, playTrackFromQueue, group } = createMenu()
    menu.onOpenContextMenu(1, createMouseEvent(), 'album-artwork')
    await menu.onContextMenuPlay()

    expect(playTrackFromQueue).toHaveBeenCalledWith(group.tracks, 1, { shufflePool: undefined })
    expect(menu.contextMenu.value).toBeNull()
  })

  it('adds context tracks to a playlist and closes after the feedback timer', async () => {
    const { menu, addTracksToPlaylist, dispatchEvent } = createMenu()
    menu.onOpenContextMenu(1, createMouseEvent(), 'track')
    await menu.onAddContextTracksToPlaylist(createPlaylist(9, 'Night'))

    expect(addTracksToPlaylist).toHaveBeenCalledWith(9, [1])
    expect(dispatchEvent).not.toHaveBeenCalled()
    expect(menu.addToPlaylistFeedback.value?.playlistId).toBe(9)

    vi.advanceTimersByTime(1200)
    expect(menu.contextMenu.value).toBeNull()
  })

  it('reveals the selected track and closes the menu', async () => {
    const { menu, revealInExplorer } = createMenu()
    menu.onOpenContextMenu(2, createMouseEvent(), 'track')
    await menu.onRevealInExplorer()

    expect(revealInExplorer).toHaveBeenCalledExactlyOnceWith([2])
    expect(menu.contextMenu.value).toBeNull()
    expect(menu.revealFeedback.value).toBeNull()
  })

  it('shows a not-found notice when album artwork has no tracks', async () => {
    const { menu, revealInExplorer } = createMenu()
    menu.onOpenContextMenu(3, createMouseEvent(), 'album-artwork')
    await menu.onRevealInExplorer()

    expect(revealInExplorer).not.toHaveBeenCalled()
    expect(menu.contextMenu.value?.trackId).toBe(3)
    expect(menu.revealFeedback.value).toEqual({
      kind: 'error',
      message: 'library.contextMenu.reveal.not-found',
    })
  })

  it('reveals album artwork tracks in their existing order', async () => {
    const { menu, revealInExplorer } = createMenu()
    menu.onOpenContextMenu(1, createMouseEvent(), 'album-artwork')
    await menu.onRevealInExplorer()

    expect(revealInExplorer).toHaveBeenCalledExactlyOnceWith([1, 2])
    expect(menu.contextMenu.value).toBeNull()
  })

  it('keeps the menu open and shows a failure when Explorer cannot open the file', async () => {
    const { menu, revealInExplorer } = createMenu()
    revealInExplorer.mockResolvedValueOnce({ ok: false, reason: 'unavailable' })
    menu.onOpenContextMenu(1, createMouseEvent(), 'track')
    await menu.onRevealInExplorer()

    expect(menu.contextMenu.value?.trackId).toBe(1)
    expect(menu.revealFeedback.value).toEqual({
      kind: 'error',
      message: 'library.contextMenu.reveal.unavailable',
    })
  })

  it('ignores a reveal result after the menu has closed', async () => {
    const { menu, revealInExplorer } = createMenu()
    let finish!: (result: { ok: true }) => void
    revealInExplorer.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve
      }),
    )
    menu.onOpenContextMenu(1, createMouseEvent(), 'track')
    const pending = menu.onRevealInExplorer()
    menu.closeContextMenu()
    finish({ ok: true })
    await pending

    expect(menu.contextMenu.value).toBeNull()
    expect(menu.revealFeedback.value).toBeNull()
  })
})
