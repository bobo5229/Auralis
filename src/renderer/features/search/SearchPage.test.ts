import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'
import type { TrackListItem } from '@shared/types/libraryScan'
import type { LibraryChangedEvent } from '@shared/types/libraryEvents'
import type { PlaybackAudioCallbacks } from '@renderer/features/playback/audio/playbackAudioRuntime'
import { createPlaybackController } from '@renderer/features/playback/runtime/playbackController'
import type { PlaybackDependencies } from '@renderer/features/playback/runtime/playbackDependencies'
import {
  shellTestDocument as doc,
  shellTestRenderer as renderer,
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
vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }))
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

const catalog = [track(1, 'Match'), track(2, 'Match'), track(3, 'Outside')]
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

describe('search result playback', () => {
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
      expect(alert()).toBe('search.playbackFailed')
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
    await vi.waitFor(() => expect(doc.body.querySelector('h3')?.text).toBe('search.noResults'))
    finish()
    await settlePlayback()
    expect(alert()).toBe('search.playbackFailed')
  })

  it('shows a decoder startup error even when the start command resolves', async () => {
    startAudio.mockImplementationOnce(async () => {
      audio.onError({ detail: 'decode failed', errorCode: null })
    })
    playResult('song')
    await settlePlayback()
    expect(alert()).toBe('search.playbackFailed')
  })
})
