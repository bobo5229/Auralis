import { describe, expect, it } from 'vitest'
import type { TrackListItem } from '@shared/types/libraryScan'
import { buildCdPlaybackQueue } from './cdPlaybackQueue'

function createFakeTrack(id: number, title: string): TrackListItem {
  return {
    id,
    title,
    artist: 'Artist',
    album: 'Album',
    albumArtist: 'Artist',
    discNo: 1,
    trackNo: id,
    releaseDate: '2026',
    copyright: null,
    composer: null,
    bitrateBps: null,
    durationSeconds: 180,
    artworkCacheKey: null,
    genre: null,
    availability: 'available',
    playCount: 0,
    lastPlayedAt: null,
    createdAt: '2026-09-26T00:00:00.000Z',
  }
}

describe('cdPlaybackQueue', () => {
  const albumA = {
    tracks: [createFakeTrack(1, 'A1'), createFakeTrack(2, 'A2')],
  }
  const albumB = {
    tracks: [createFakeTrack(3, 'B1'), createFakeTrack(4, 'B2'), createFakeTrack(5, 'B3')],
  }
  const albumC = {
    tracks: [createFakeTrack(6, 'C1')],
  }
  const albums = [albumA, albumB, albumC]

  it('returns null if track does not belong to any album', () => {
    const queue = buildCdPlaybackQueue(albums, 999)
    expect(queue).toBeNull()
  })

  it('builds sequential queue from starting album to end of catalog', () => {
    const queue = buildCdPlaybackQueue(albums, 4)
    expect(queue?.map((t) => t.id)).toEqual([3, 4, 5, 6])
  })

  it('builds sequential queue for the last album', () => {
    const queue = buildCdPlaybackQueue(albums, 6)
    expect(queue?.map((t) => t.id)).toEqual([6])
  })
})
