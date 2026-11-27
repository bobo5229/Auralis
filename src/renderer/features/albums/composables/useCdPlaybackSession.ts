import { computed, type Ref } from 'vue'
import type { PlaybackPublicApi } from '@renderer/features/playback/composables/usePlayback'
import type { CdAlbumInfo } from '../types/cdAlbumInfo'
import { buildCdPlaybackQueue } from '../utils/cdPlaybackQueue'

interface Options {
  albums: Readonly<Ref<CdAlbumInfo[]>>
  focusedAlbum: Readonly<Ref<CdAlbumInfo | null>>
  playback: Pick<PlaybackPublicApi, 'playTrackFromQueue' | 'togglePlayPause'> & {
    state: Pick<PlaybackPublicApi['state'], 'currentTrackId'>
  }
  isUnavailable: () => boolean
}

/** Translates CD-room actions into the shared player's explicit queue operations. */
export function useCdPlaybackSession(options: Options) {
  const { albums, focusedAlbum, playback } = options
  const browsingPlaybackAlbumIndex = computed(() => {
    const trackId = playback.state.currentTrackId
    if (trackId === null) return -1
    return albums.value.findIndex((album) => album.tracks.some((track) => track.id === trackId))
  })
  const ringTrackMatches = computed(() => {
    const trackId = playback.state.currentTrackId
    return (
      trackId !== null && Boolean(focusedAlbum.value?.tracks.some((track) => track.id === trackId))
    )
  })

  function playCdTrack(id: number): void {
    if (!focusedAlbum.value?.tracks.some((track) => track.id === id)) return
    const queue = buildCdPlaybackQueue(albums.value, id)
    if (!queue) return
    void playback.playTrackFromQueue(queue, id, {
      source: 'cd',
      playbackMode: 'sequential',
      replaceHistory: true,
    })
  }

  function toggleCdPlayback(): boolean {
    if (!ringTrackMatches.value || options.isUnavailable()) return false
    void playback.togglePlayPause()
    return true
  }

  return {
    browsingPlaybackAlbumIndex,
    ringTrackMatches,
    playCdTrack,
    toggleCdPlayback,
  }
}
