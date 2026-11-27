import type { TrackListItem } from '@shared/types/libraryScan'

export function buildCdPlaybackQueue(
  albums: { tracks: readonly TrackListItem[] }[],
  trackId: number,
): TrackListItem[] | null {
  const albumIndex = albums.findIndex((album) => album.tracks.some((track) => track.id === trackId))
  return albumIndex === -1 ? null : albums.slice(albumIndex).flatMap((album) => album.tracks)
}
