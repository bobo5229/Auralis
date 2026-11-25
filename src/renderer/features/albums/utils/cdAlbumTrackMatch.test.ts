import { describe, expect, it } from 'vitest'
import type { TrackListItem } from '@shared/types/libraryScan'
import type { AlbumSummary } from '@shared/types/albumSummary'
import { isSameAlbumTrack } from './cdAlbumTrackMatch'

function mockTrack(id: number): TrackListItem {
  return {
    id,
    title: `Track ${id}`,
    artist: 'Artist',
    album: 'Album',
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
    createdAt: '2026-01-01T00:00:00.000Z',
  }
}

function album(
  albumArtist: string,
  title: string,
  releaseDate: string | null = null,
  trackCount = 0,
): AlbumSummary {
  return {
    key: `${albumArtist}\u0000${title}`,
    title,
    albumArtist,
    releaseDate,
    artworkCacheKey: null,
    tracks: Array.from({ length: trackCount }, (_, i) => mockTrack(i + 1)),
  }
}

describe('cd focused playback display conditions', () => {
  const focusedAlbum = album('Artist A', 'Album A', '2020-01-01', 3)
  const trackInFocusedAlbum = focusedAlbum.tracks[0]!
  const trackInOtherAlbum = mockTrack(999)
  trackInOtherAlbum.albumArtist = 'Artist B'
  trackInOtherAlbum.album = 'Album B'
  const trackNotInCatalog = mockTrack(888)
  trackNotInCatalog.albumArtist = 'Artist Unknown'
  trackNotInCatalog.album = 'Album Not In Catalog'

  it('determines whether a track belongs to the focused album', () => {
    // Matches by track ID
    expect(isSameAlbumTrack(trackInFocusedAlbum, focusedAlbum)).toBe(true)

    // Matches by albumArtist + album title even if track ID is not in album.tracks
    const trackWithSameAlbumMeta: TrackListItem = {
      ...mockTrack(1001),
      albumArtist: 'Artist A',
      album: 'Album A',
    }
    expect(isSameAlbumTrack(trackWithSameAlbumMeta, focusedAlbum)).toBe(true)

    // Belongs to another album
    expect(isSameAlbumTrack(trackInOtherAlbum, focusedAlbum)).toBe(false)

    // Belongs to an album not in catalog
    expect(isSameAlbumTrack(trackNotInCatalog, focusedAlbum)).toBe(false)
  })
})
