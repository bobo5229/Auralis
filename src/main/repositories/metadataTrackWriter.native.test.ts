import { createRequire } from 'node:module'
import { afterEach, describe, expect, it } from 'vitest'
import type Database from 'better-sqlite3'
import { migrateDatabase } from '../database/schema'
import { MetadataRefreshRepository, type RefreshedTrackMetadata } from './metadataRefreshRepository'

const DatabaseCtor = createRequire(import.meta.url)('better-sqlite3') as new (
  path: string,
) => Database.Database
const databases: Database.Database[] = []
const path = 'C:\\isolated\\sample.flac'

function refreshed(): RefreshedTrackMetadata {
  return {
    trackId: 1,
    sourceFilePath: path,
    fileSize: 200,
    fileMtimeMs: 200,
    fileFingerprint: { size: 200, mtimeMs: 200, ctimeMs: 201, dev: 1, ino: 2 },
    title: 'Display title',
    artistDisplay: 'Display Artist',
    artists: ['Display Artist'],
    artist: 'Display Artist',
    albumTitle: 'Display Album',
    album: 'Display Album',
    albumArtistDisplay: 'Display Album Artist',
    albumArtists: ['Display Album Artist'],
    albumArtist: 'Display Album Artist',
    trackNo: 3,
    discNo: 2,
    durationSeconds: 180,
    bitrateBps: 320000,
    codec: 'FLAC',
    year: 2026,
    releaseDate: '2026',
    copyright: ' Label; Other ',
    composer: ' Composer; Other ',
    genres: ['Pop'],
    genre: 'Pop',
    lyricsText: 'New lyrics',
    lyricsFormat: 'plain',
    artworkCacheKey: null,
    isrc: 'ISRC',
    metadataSignature: 'new-signature',
    metadataParserVersion: 'new-parser',
  }
}

function setup(source: string | null = 'file_tag', mask = 0) {
  const db = new DatabaseCtor(':memory:')
  databases.push(db)
  migrateDatabase(db)
  db.prepare(
    `INSERT INTO tracks(id,file_path,title,artist,album,album_artist,
    file_size,file_mtime_ms,track_total,disc_total,lyrics_sidecar_fingerprint)
    VALUES(1,?,'Old title','Old Artist','Old Album','Old Album Artist',100,100,12,2,'old-sidecar')`,
  ).run(path)
  if (source !== null)
    db.prepare(
      `INSERT INTO track_metadata(track_id,title,artist_display,album_title,
      album_artist_display,source,override_mask) VALUES(1,'','Saved Artist','Saved Album','Saved Album Artist',?,?)`,
    ).run(source, mask)
  db.exec('INSERT INTO pending_tag_recovery_refresh(track_id) VALUES(1)')
  return { db, repository: new MetadataRefreshRepository(db) }
}

function artists(db: Database.Database) {
  return db
    .prepare(
      `SELECT ta.role,ta.position,a.name FROM track_artists ta
    JOIN artists a ON a.id=ta.artist_id WHERE ta.track_id=1 ORDER BY ta.role,ta.position`,
    )
    .all()
}

function snapshot(db: Database.Database) {
  return [
    'tracks',
    'track_metadata',
    'artists',
    'track_artists',
    'albums',
    'pending_tag_recovery_refresh',
    'library_catalog_revision',
  ].map((table) => db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all())
}

afterEach(() => {
  for (const db of databases.splice(0)) db.close()
})

describe('metadata refresh projection behavior', () => {
  it.each([true, false])(
    'writes display fields and artist relations once (complete tags: %s)',
    (complete) => {
      const { db, repository } = setup()
      db.exec(`CREATE TEMP TABLE writes(kind TEXT);
      CREATE TEMP TRIGGER track_display_write AFTER UPDATE OF title,artist,album,album_artist,genre,year,release_date ON tracks
        BEGIN INSERT INTO writes VALUES('track-display'); END;
      CREATE TEMP TRIGGER metadata_display_write AFTER UPDATE OF title,artist_display,album_title,album_artist_display,genre_display,year,release_date ON track_metadata
        BEGIN INSERT INTO writes VALUES('metadata-display'); END;
      CREATE TEMP TRIGGER artist_relation_write AFTER INSERT ON track_artists
        BEGIN INSERT INTO writes VALUES('artist-relation'); END;`)
      const result = refreshed()
      if (complete)
        result.fileTags = {
          title: null,
          artistDisplay: 'Artist',
          albumTitle: null,
          albumArtistDisplay: 'Album Artist',
          genreDisplay: null,
          year: null,
          releaseDate: null,
        }
      repository.updateTrackMetadata(result)
      expect(
        db.prepare('SELECT kind,COUNT(*) AS count FROM writes GROUP BY kind ORDER BY kind').all(),
      ).toEqual([
        { kind: 'artist-relation', count: 2 },
        { kind: 'metadata-display', count: 1 },
        { kind: 'track-display', count: 1 },
      ])
    },
  )

  it.each([null, 'file_tag', 'user_edit', 'legacy_user_edit'])(
    'uses complete raw tags and releases %s overrides in the same transaction',
    (source) => {
      const { db, repository } = setup(source, source === 'legacy_user_edit' ? 127 : 0)
      const result = refreshed()
      result.fileTags = {
        title: null,
        artistDisplay: 'AC/DC; Guest',
        albumTitle: null,
        albumArtistDisplay: null,
        genreDisplay: null,
        year: null,
        releaseDate: null,
        trackNo: null,
        trackTotal: null,
        composer: null,
      }
      repository.updateTrackMetadata(result)

      expect(
        db
          .prepare(
            `SELECT title,title_fallback,artist,album,album_artist,genre,year,
        release_date,track_no,track_total,disc_no,disc_total,composer,copyright,isrc,
        file_size,file_mtime_ms,lyrics_sidecar_fingerprint,metadata_parser_version
        FROM tracks WHERE id=1`,
          )
          .get(),
      ).toEqual({
        title: null,
        title_fallback: 'sample',
        artist: 'AC/DC; Guest',
        album: null,
        album_artist: null,
        genre: null,
        year: null,
        release_date: null,
        track_no: null,
        track_total: null,
        disc_no: 2,
        disc_total: 2,
        composer: null,
        copyright: 'Label; Other',
        isrc: 'ISRC',
        file_size: 200,
        file_mtime_ms: 200,
        lyrics_sidecar_fingerprint: null,
        metadata_parser_version: 'new-parser',
      })
      expect(
        db
          .prepare(
            `SELECT title,artist_display,album_title,album_artist_display,
        genre_display,year,release_date,source,override_mask,lyrics_text FROM track_metadata
        WHERE track_id=1`,
          )
          .get(),
      ).toEqual({
        title: null,
        artist_display: 'AC/DC; Guest',
        album_title: null,
        album_artist_display: null,
        genre_display: null,
        year: null,
        release_date: null,
        source: 'file_tag',
        override_mask: 0,
        lyrics_text: 'New lyrics',
      })
      expect(db.prepare('SELECT title FROM library_track_display WHERE id=1').get()).toEqual({
        title: 'sample',
      })
      expect(artists(db)).toEqual([
        { role: 'primary', position: 0, name: 'AC/DC' },
        { role: 'primary', position: 1, name: 'Guest' },
      ])
      expect(repository.listPendingTagRecoveryPaths()).toEqual([])
      // Existing artist IDs and album cache fallback records remain compatible,
      // even when raw tags differ from the older display-shaped payload.
      if (source === null || source === 'file_tag') {
        expect(db.prepare('SELECT name FROM artists ORDER BY id').pluck().all()).toEqual([
          'Display Artist',
          'Display Album Artist',
          'AC/DC',
          'Guest',
        ])
        expect(db.prepare('SELECT title,artist FROM albums').all()).toEqual([
          { title: 'Display Album', artist: 'Display Album Artist' },
        ])
      }
    },
  )

  it.each(['user_edit', 'legacy_user_edit'])(
    'preserves explicit empty overrides and recovery work for older %s payloads',
    (source) => {
      const { db, repository } = setup(source, 127)
      repository.updateTrackMetadata(refreshed())
      expect(
        db.prepare('SELECT title,artist,album FROM library_track_display WHERE id=1').get(),
      ).toEqual({ title: '', artist: 'Saved Artist', album: 'Saved Album' })
      expect(
        db.prepare('SELECT title,artist,lyrics_text,file_size FROM tracks WHERE id=1').get(),
      ).toEqual({
        title: 'Old title',
        artist: 'Old Artist',
        lyrics_text: 'New lyrics',
        file_size: 200,
      })
      expect(
        db.prepare('SELECT source,override_mask FROM track_metadata WHERE track_id=1').get(),
      ).toEqual({ source, override_mask: 127 })
      expect(artists(db)).toEqual([
        { role: 'album_artist', position: 0, name: 'Saved Album Artist' },
        { role: 'primary', position: 0, name: 'Saved Artist' },
      ])
      expect(repository.listPendingTagRecoveryPaths()).toEqual([path])
    },
  )

  it.each([0, 127])('keeps old display payload normalization with file_tag mask %s', (mask) => {
    const { db, repository } = setup('file_tag', mask)
    const result = refreshed()
    result.artists = [' AC/DC ', 'Guest', 'ac/dc']
    result.albumArtists = []
    result.albumArtistDisplay = ''
    result.albumArtist = ''
    repository.updateTrackMetadata(result)
    expect(db.prepare('SELECT artist,album_artist,composer FROM tracks WHERE id=1').get()).toEqual({
      artist: 'AC/DC; Guest',
      album_artist: 'AC/DC; Guest',
      composer: 'Composer; Other',
    })
    expect(
      db
        .prepare(
          'SELECT title,artist_display,source,override_mask FROM track_metadata WHERE track_id=1',
        )
        .get(),
    ).toEqual({
      title: 'Display title',
      artist_display: 'AC/DC; Guest',
      source: 'file_tag',
      override_mask: mask,
    })
    expect(artists(db)).toEqual([
      { role: 'album_artist', position: 0, name: 'AC/DC' },
      { role: 'album_artist', position: 1, name: 'Guest' },
      { role: 'primary', position: 0, name: 'AC/DC' },
      { role: 'primary', position: 1, name: 'Guest' },
    ])
    expect(repository.listPendingTagRecoveryPaths()).toEqual([path])
  })

  it('rolls back override release, recovery removal and raw tags if final projection fails', () => {
    const { db, repository } = setup('legacy_user_edit', 127)
    const before = snapshot(db)
    db.exec(`CREATE TRIGGER reject_projection BEFORE INSERT ON track_artists
      BEGIN SELECT RAISE(ABORT,'projection failed'); END`)
    const result = refreshed()
    result.fileTags = {
      title: 'Raw title',
      artistDisplay: 'Raw Artist',
      albumTitle: 'Raw Album',
      albumArtistDisplay: 'Raw Album Artist',
      genreDisplay: null,
      year: null,
      releaseDate: null,
    }
    expect(() => repository.updateTrackMetadata(result)).toThrow('projection failed')
    expect(snapshot(db)).toEqual(before)
    expect(db.inTransaction).toBe(false)
  })
})
