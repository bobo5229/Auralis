import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'
import { createI18n } from 'vue-i18n'
import en from '@renderer/locales/en.json'
import type { TrackListItem } from '@shared/types/libraryScan'
import type { LibraryChangedEvent } from '@shared/types/libraryEvents'
import type { PlaybackAudioCallbacks } from '@renderer/features/playback/audio/playbackAudioRuntime'
import { createPlaybackController } from '@renderer/features/playback/runtime/playbackController'
import type { PlaybackDependencies } from '@renderer/features/playback/runtime/playbackDependencies'
import {
  shellTestDocument as doc,
  shellTestRenderer as renderer,
  type ShellTestElement,
} from '@renderer/testUtils/rendererTestHost'
import SearchPage from './SearchPage.vue'
import { searchSession } from './searchSession'
import { libraryCatalogClient } from '@renderer/shared/catalog/libraryCatalogClient'

const { libraryListeners, onChanged } = vi.hoisted(() => {
  const libraryListeners = new Set<(event: LibraryChangedEvent) => void>()
  const onChanged = (listener: (event: LibraryChangedEvent) => void) => {
    libraryListeners.add(listener)
    return () => libraryListeners.delete(listener)
  }
  return { libraryListeners, onChanged }
})

vi.mock('vue-router', () => ({ useRoute: () => ({ name: 'search' }), useRouter: () => ({}) }))
vi.mock('@vueuse/core', () => ({ useElementSize: () => ({ width: ref(320), height: ref(190) }) }))
vi.mock('@renderer/shared/diagnostics/rendererDiagnostics', () => ({
  rendererDiagnostics: { warn: vi.fn(), error: vi.fn() },
}))
vi.mock('@renderer/shared/ipc/client', () => ({
  auralis: {
    library: {
      onChanged,
      onScanProgress: () => () => {},
      getTrackPage: async () => ({
        snapshotId: 'search',
        totalTracks: availableTracks.length,
        tracks: availableTracks,
        nextCursor: null,
        diagnostics: { snapshotBuildMs: 0, pageSliceMs: 0 },
      }),
    },
  },
}))
vi.mock('@renderer/features/playback/composables/usePlayback', () => ({
  usePlayback: () => controller.api,
}))

function track(id: number, album: string): TrackListItem {
  return {
    id,
    title: `Track ${id}`,
    album,
    artist: 'Artist',
    albumArtist: 'Artist',
    trackNo: id,
    discNo: 1,
    releaseDate: null,
    copyright: null,
    composer: null,
    bitrateBps: null,
    durationSeconds: 180,
    artworkCacheKey: null,
    genre: null,
    availability: 'available',
    playCount: 0,
    lastPlayedAt: null,
    createdAt: '2026-01-01',
  }
}

const catalog = [
  track(1, 'Match'),
  track(2, 'Match'),
  track(3, 'Outside'),
  { ...track(4, ''), title: 'Untitled demo' },
]
let availableTracks = catalog
const prepareSource = vi.fn<(id: number) => Promise<{ url: string }>>()
const getRandomTrack = vi.fn<PlaybackDependencies['getRandomTrack']>()
const startAudio = vi.fn<(id: number) => Promise<void>>()
let controller: ReturnType<typeof createPlaybackController>
let audio: PlaybackAudioCallbacks
let unmount: () => void

function setQuery(value: string): void {
  const input = doc.body.querySelector('input')!
  Object.assign(input, { value })
  input.dispatchEvent(new Event('input'))
}

function click(button: ShellTestElement): void {
  const activate = button.props.onClick as (event: Event) => void
  activate(new Event('click'))
}

function playResult(kind: 'song' | 'album'): void {
  const song = kind === 'song'
  const button = doc.body.querySelector(song ? '.search-song-main' : '.album-card-play')!
  const activate = button.props[song ? 'onDblclick' : 'onClick'] as (event: Event) => void
  activate(new Event(song ? 'dblclick' : 'click'))
}

const alert = () => doc.body.querySelector('p[role]')?.text
const settlePlayback = async () => {
  await new Promise<void>((resolve) => setImmediate(resolve))
  await nextTick()
}

function deferMissingAudio(): () => void {
  let fail!: (reason: Error) => void
  prepareSource.mockReturnValueOnce(
    new Promise((_resolve, reject) => {
      fail = reject
    }),
  )
  return () => fail(new Error('Audio file is unavailable'))
}

beforeEach(async () => {
  availableTracks = catalog
  libraryCatalogClient.invalidate()
  prepareSource.mockReset().mockImplementation(async (id) => ({ url: `audio://${id}` }))
  getRandomTrack.mockReset().mockResolvedValue(catalog[2])
  vi.stubGlobal('document', doc)
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  let playingId: number | null = null
  startAudio.mockReset().mockImplementation(async (id) => {
    playingId = id
    audio.onPlayingChange(true)
  })
  controller = createPlaybackController({
    getRandomTrack,
    getAlbumTracks: async () => null,
    getRandomAlbumTracks: async () => null,
    onLibraryChanged: onChanged,
    recordEffectivePlay: async () => ({ ok: true }),
    storage: { getItem: () => null, setItem: () => {} },
    diagnostics: { warn: vi.fn(), error: vi.fn() },
    createAudioRuntime(callbacks) {
      audio = callbacks
      return {
        prepareStart: (id) => prepareSource(id),
        prepareNext: prepareSource,
        start: startAudio,
        clear: () => {
          playingId = null
        },
        getSnapshot: () => ({
          kind: 'html-audio',
          trackId: playingId,
          currentTime: 0,
          duration: 180,
          isPlaying: playingId !== null,
          hasCurrentData: playingId !== null,
        }),
        resume: async () => {},
        pause: () => {},
        seek: async () => {},
        setVolume: () => {},
        scheduleNext: async () => false,
        cancelScheduledNext: () => {},
        dispose: () => {},
      }
    },
  })
  searchSession.query = ''
  searchSession.category = 'all'
  const app = renderer.createApp(SearchPage)
  app.use(createI18n({ legacy: false, locale: 'en', messages: { en } }))
  app.directive('tooltip', {})
  app.mount(doc.body)
  unmount = () => app.unmount()
  setQuery('Match')
  await vi.waitFor(() => expect(doc.body.querySelector('.album-card-play')).toBeTruthy())
})

afterEach(() => {
  unmount()
  controller.dispose()
  doc.body.replaceChildren()
  vi.unstubAllGlobals()
})

describe('search category results', () => {
  it.each([
    {
      from: 'albums',
      query: 'Track',
      title: en.search.noAlbums,
      action: 'View 3 matching songs',
      to: 'songs',
    },
    {
      from: 'songs',
      query: 'Unknown Album',
      title: en.search.noSongs,
      action: 'View 1 matching album',
      to: 'albums',
    },
  ] as const)(
    'offers matching $to from an empty $from category and focuses the results',
    async ({ from, query, title, action, to }) => {
      const categories = doc.body.querySelector('.search-categories')!.querySelectorAll('button')
      click(categories[from === 'albums' ? 2 : 1])
      setQuery(query)
      await vi.waitFor(() => expect(doc.body.querySelector('h3')?.text).toBe(title))
      const button = doc.body.querySelector('.main-page-status')!.querySelector('button')!
      expect(button.text).toBe(action)
      click(button)
      await nextTick()
      expect(searchSession.category).toBe(to)
      expect(searchSession.query).toBe(query)
      expect(doc.activeElement).toBe(doc.body.querySelector('h2'))
      expect(
        doc.body.querySelector(to === 'songs' ? '.search-song-main' : '.album-card-play'),
      ).toBeTruthy()
    },
  )

  it('shows a library-wide empty state when there are no matches in any category', async () => {
    setQuery('missing')
    await vi.waitFor(() => expect(doc.body.querySelector('h3')?.text).toBe(en.search.noResults))
    expect(doc.body.querySelector('.main-page-status')!.querySelector('button')).toBeNull()
  })
})

describe('search result playback', () => {
  it('selects on a card click and starts the matching queue from its cover play button', async () => {
    const card = doc.body.querySelector('.search-song-main')!
    click(card)
    await nextTick()
    expect(card.props['aria-pressed']).toBe(true)
    expect(doc.body.querySelector('.search-song-check')).toBeNull()
    expect(startAudio).not.toHaveBeenCalled()

    const play = doc.body.querySelector('.search-song-play')!
    expect(play.props['aria-label']).toBe('Play Track 1 — Artist')
    click(play)
    await settlePlayback()
    expect(controller.api.state.currentTrackId).toBe(1)
    expect(controller.api.state.queue.map((song) => song.id)).toEqual([1, 2])
  })

  it.each(['next', 'ended'] as const)(
    'keeps shuffle within all matched songs on %s',
    async (trigger) => {
      controller.api.setPlaybackMode('shuffle')
      expect(doc.body.querySelectorAll('.search-song-main')).toHaveLength(1)
      playResult('song')
      await settlePlayback()
      expect(controller.api.state.queue.map((song) => song.id)).toEqual([1, 2])
      if (trigger === 'next') await controller.api.playNext()
      else audio.onEnded(null)
      await settlePlayback()
      expect(controller.api.state.currentTrackId).toBe(2)
      expect(getRandomTrack).not.toHaveBeenCalled()
    },
  )

  it.each(['song', 'album'] as const)(
    'shows an unavailable %s and clears the alert on retry',
    async (kind) => {
      prepareSource.mockRejectedValueOnce(new Error('Audio file is unavailable'))
      playResult(kind)
      await settlePlayback()
      expect(alert()).toBe(en.search.playbackFailed)
      playResult(kind)
      await settlePlayback()
      expect(controller.api.state.isPlaying).toBe(true)
      expect(alert()).toBeUndefined()
    },
  )

  it('keeps a newer successful play free of an older request failure', async () => {
    const finish = deferMissingAudio()
    playResult('album')
    playResult('song')
    await settlePlayback()
    finish()
    await settlePlayback()
    expect(controller.api.state.isPlaying).toBe(true)
    expect(alert()).toBeUndefined()
  })

  it('does not attach a pending playback failure to the next query', async () => {
    const finish = deferMissingAudio()
    playResult('song')
    setQuery('Outside')
    await vi.waitFor(() =>
      expect(doc.body.querySelector('.search-song-main')?.props.title).toContain('Track 3'),
    )
    finish()
    await settlePlayback()
    expect(alert()).toBeUndefined()
  })

  it('keeps the failure visible when track-missing removes the last result before the URL returns', async () => {
    setQuery('Track 2')
    await vi.waitFor(() =>
      expect(doc.body.querySelector('.search-song-main')?.props.title).toContain('Track 2'),
    )
    const finish = deferMissingAudio()
    playResult('song')
    expect(prepareSource).toHaveBeenCalledWith(2)
    availableTracks = catalog.filter((song) => song.id !== 2)
    for (const listener of libraryListeners) {
      listener({ reason: 'track-missing', trackIds: [2], filePaths: ['test/2.flac'] })
    }
    await vi.waitFor(() => expect(doc.body.querySelector('h3')?.text).toBe(en.search.noResults))
    finish()
    await settlePlayback()
    expect(alert()).toBe(en.search.playbackFailed)
  })

  it('shows a decoder startup error even when the start command resolves', async () => {
    startAudio.mockImplementationOnce(async () => {
      audio.onError({ detail: 'decode failed', errorCode: null })
    })
    playResult('song')
    await settlePlayback()
    expect(alert()).toBe(en.search.playbackFailed)
  })
})
