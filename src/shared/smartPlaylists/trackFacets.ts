import type { TrackListItem } from '@shared/types/libraryScan'
import { normalizeDelimitedValue, splitDelimitedValues } from '@shared/utils/delimitedValues'

/** Query fields supported by smart-playlist expressions. */
export type TrackValueField = 'genre' | 'artist' | 'albumArtist' | 'albumArtistOrArtist'
export function getRawTrackValue(track: TrackListItem, field: TrackValueField): string | null {
  if (field === 'albumArtistOrArtist') return track.albumArtist || track.artist
  return track[field]
}

/** Normalized match values for a track field; empty means the facet is unknown/empty. */
export function getTrackFacetMatchValues(track: TrackListItem, field: TrackValueField): string[] {
  return splitDelimitedValues(getRawTrackValue(track, field)).map(normalizeDelimitedValue)
}
