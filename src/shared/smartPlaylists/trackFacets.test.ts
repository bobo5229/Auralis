import { describe, expect, it } from 'vitest'
import type { TrackListItem } from '@shared/types/libraryScan'
import { getRawTrackValue, getTrackFacetMatchValues } from './trackFacets'

function track(partial: Partial<TrackListItem>): TrackListItem {
  return partial as TrackListItem
}

describe('trackFacets', () => {
  it('splits and normalizes match values on "; " only', () => {
    const item = track({ genre: 'Rock; POP', artist: 'R&B/Soul', albumArtist: null })
    expect(getTrackFacetMatchValues(item, 'genre')).toEqual(['rock', 'pop'])
    // Slash compounds stay atomic.
    expect(getTrackFacetMatchValues(item, 'artist')).toEqual(['r&b/soul'])
    // Whitespace-only and null fields mean an empty facet.
    expect(getTrackFacetMatchValues(item, 'albumArtist')).toEqual([])
  })

  it('applies the album-artist→artist fallback only for the fallback field', () => {
    const item = track({ genre: 'Jazz', artist: 'Solo Artist', albumArtist: null })
    expect(getRawTrackValue(item, 'albumArtist')).toBeNull()
    expect(getRawTrackValue(item, 'albumArtistOrArtist')).toBe('Solo Artist')
    expect(getTrackFacetMatchValues(item, 'albumArtistOrArtist')).toEqual(['solo artist'])
  })
})
