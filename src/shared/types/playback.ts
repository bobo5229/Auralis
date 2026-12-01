export const PLAYBACK_METADATA_BATCH_SIZE = 256

export interface PlaybackTrackDto {
  id: number
  title: string | null
  artist: string | null
  album: string | null
  albumArtist: string | null
  durationSeconds: number | null
  artworkCacheKey: string | null
}

export interface RandomAlbumTracksResult {
  albumArtist: string
  album: string
  tracks: PlaybackTrackDto[]
}

export type PlaybackMode = 'sequential' | 'repeat-all' | 'repeat-one' | 'shuffle' | 'album-shuffle'
