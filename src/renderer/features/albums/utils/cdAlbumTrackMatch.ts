import type { TrackListItem } from '@shared/types/libraryScan'
import type { AlbumSummary } from '@shared/types/albumSummary'
import {
  albumIdentityKey,
  resolveAlbumArtist,
  resolveAlbumTitle,
} from '@shared/utils/albumIdentity'

export function isSameAlbumTrack(
  track: Pick<TrackListItem, 'id' | 'album' | 'artist' | 'albumArtist'>,
  album: Pick<AlbumSummary, 'key'> & { tracks?: readonly Pick<TrackListItem, 'id'>[] },
): boolean {
  if (album.tracks?.some((item) => item.id === track.id)) return true
  const trackArtist = resolveAlbumArtist(track)
  const trackTitle = resolveAlbumTitle(track)
  return albumIdentityKey(trackArtist, trackTitle) === album.key
}
