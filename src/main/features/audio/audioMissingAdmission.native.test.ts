import { createRequire } from 'node:module'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type Database from 'better-sqlite3'
import { expect, it, vi } from 'vitest'
import { migrateDatabase } from '@main/database/schema'
import { DatabaseWriteAdmission } from '@main/database/databaseWriteAdmission'
import { TrackRepository } from '@main/repositories/trackRepository'
import { LibraryRootRepository } from '@main/repositories/libraryRootRepository'
import { createAudioProtocolHandler } from './audioProtocol'
import { createAudioMissingHandler } from './audioMissingHandler'
import { PlaybackResourceService } from '@main/services/playbackResourceService'

const DatabaseCtor = createRequire(import.meta.url)('better-sqlite3') as new (
  path: string,
) => Database.Database
it.each([false, true])(
  'serializes protocol and resource missing observations behind the same database lock; file returns=%s',
  async (returns) => {
    const directory = mkdtempSync(join(tmpdir(), 'auralis-audio-admission-'))
    const path = join(directory, 'library.sqlite')
    const file = join(directory, 'missing.wav')
    const db = new DatabaseCtor(path)
    db.pragma('journal_mode = WAL')
    db.pragma('busy_timeout = 0')
    migrateDatabase(db)
    const tracks = new TrackRepository(db),
      roots = new LibraryRootRepository(db)
    roots.upsertByPath(directory)
    db.prepare('INSERT INTO tracks(id,file_path,title) VALUES(1,?,?)').run(file, 'Missing')
    const writer = new DatabaseCtor(path)
    const admission = new DatabaseWriteAdmission()
    const runWrite = vi.spyOn(admission, 'runWrite')
    const changed = vi.fn()
    const getRootPaths = () => roots.list().map((root) => root.path)
    const onFileMissing = createAudioMissingHandler({ tracks, getRootPaths, admission, changed })
    const handler = createAudioProtocolHandler({
      getFilePathByTrackId: (id) => tracks.getFilePathById(id),
      getLibraryRootPaths: getRootPaths,
      onFileMissing,
    })
    const resources = new PlaybackResourceService({
      tracks,
      getRootPaths,
      onFileMissing,
      files: {
        acquireReadLease: async () => ({ leaseId: 'test', version: 1 }),
        releaseReadLease: vi.fn(),
      },
    })
    const lease = await admission.acquireExclusive()
    writer.exec('BEGIN IMMEDIATE')
    let finished = false
    const request = Promise.all([
      handler(new Request('auralis-audio://track/1')),
      resources.getAudioUrl(1),
    ]).then((result) => {
      finished = true
      return result
    })
    try {
      await vi.waitFor(() => expect(runWrite).toHaveBeenCalledTimes(2))
      expect(finished).toBe(false)
      expect(changed).not.toHaveBeenCalled()
      expect(db.prepare('SELECT availability FROM tracks WHERE id=1').pluck().get()).toBe(
        'available',
      )
      if (returns) writeFileSync(file, 'returned file')
      writer.exec('ROLLBACK')
      lease.release()
      const [response, resource] = await request
      expect(response.status).toBe(404)
      expect(resource).toBeNull()
      expect(db.prepare('SELECT availability FROM tracks WHERE id=1').pluck().get()).toBe(
        returns ? 'available' : 'missing',
      )
      expect(changed).toHaveBeenCalledTimes(returns ? 0 : 1)
    } finally {
      if (writer.inTransaction) writer.exec('ROLLBACK')
      lease.release()
      await request
      writer.close()
      db.close()
      rmSync(directory, { recursive: true, force: true })
    }
  },
)
