import { createRequire } from 'node:module'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type Database from 'better-sqlite3'
import type { IpcMainInvokeEvent } from 'electron'
import { expect, it, vi } from 'vitest'
import { migrateDatabase } from '@main/database/schema'
import { DatabaseWriteAdmission } from '@main/database/databaseWriteAdmission'
import { PlaylistRepository } from '@main/repositories/playlistRepository'
import { SmartPlaylistRepository } from '@main/repositories/smartPlaylistRepository'
import { TrackRepository } from '@main/repositories/trackRepository'
import { PlayStatsRepository } from '@main/repositories/playStatsRepository'
import { PlaylistService } from '@main/services/playlistService'
import { SmartPlaylistService } from '@main/services/smartPlaylistService'
import { PlayStatsService } from '@main/services/playStatsService'
import { ipcChannels } from '@shared/ipc/channels'
import { createValidatedIpcRegistrar } from './validatedIpcRegistrar'
import { createWriteAdmissionRegistrar } from './writeAdmissionRegistrar'
import { registerPlaylistIpcHandlers } from './registerPlaylistIpcHandlers'
import { registerPlaybackArchiveIpcHandlers } from './registerPlaybackArchiveIpcHandlers'

const DatabaseCtor = createRequire(import.meta.url)('better-sqlite3') as typeof Database

it('queues effective play writes without blocking archive reads or touching retired badge tables', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'auralis-admission-lock-'))
  const path = join(directory, 'isolated.sqlite')
  const db = new DatabaseCtor(path, { timeout: 10 })
  let other: Database.Database | undefined
  try {
    db.pragma('journal_mode = WAL')
    migrateDatabase(db)
    db.exec(`INSERT INTO tracks(id,file_path,title,duration_seconds) VALUES
      (1,'isolated.flac','Track',60),(2,'previous.flac','Previous',90);
      UPDATE badge_listening_epoch SET epoch=9 WHERE id=1;
      INSERT INTO badge_legacy_daily VALUES('2026-10-25',150);
      INSERT INTO badge_listening_daily VALUES('2026-10-26',100);
      INSERT INTO badge_listening_sessions VALUES('badge-session',2,1);
      INSERT INTO badge_track_coverage VALUES(2,'[[0,5]]',5);`)
    const readBadgeTables = () => ({
      epoch: db.prepare('SELECT * FROM badge_listening_epoch').all(),
      legacyDays: db.prepare('SELECT * FROM badge_legacy_daily').all(),
      days: db.prepare('SELECT * FROM badge_listening_daily').all(),
      sessions: db.prepare('SELECT * FROM badge_listening_sessions').all(),
      coverage: db.prepare('SELECT * FROM badge_track_coverage').all(),
    })
    const badgeTables = readBadgeTables()
    const stats = new PlayStatsRepository(db)
    const playStatsService = new PlayStatsService(stats)
    expect(
      playStatsService.recordEffectivePlay({
        trackId: 2,
        sessionId: 'previous-play',
        playedAtIso: '2026-10-26T12:00:00.000Z',
      }),
    ).toEqual({ ok: true, recorded: true })
    other = new DatabaseCtor(path, { timeout: 10 })
    const admission = new DatabaseWriteAdmission()
    const lease = await admission.acquireExclusive()
    other.exec('BEGIN IMMEDIATE')
    const handlers = new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown>()
    const registrar = createValidatedIpcRegistrar({
      register: (channel, handler) => handlers.set(channel, handler),
      isTrustedSender: () => true,
    })
    const writeRegistrar = createWriteAdmissionRegistrar(registrar, admission)
    const playlistChanges = vi.fn()
    const playlists = new PlaylistRepository(db)
    const smartPlaylists = new SmartPlaylistRepository(db)
    registerPlaylistIpcHandlers(writeRegistrar, {
      playlistService: new PlaylistService(playlists, smartPlaylists, playlistChanges),
      smartPlaylistService: new SmartPlaylistService(
        smartPlaylists,
        new TrackRepository(db),
        playlistChanges,
      ),
      getSmartTrackCounts: () => new Map(),
    })
    const playChanges = vi.fn()
    registerPlaybackArchiveIpcHandlers(writeRegistrar, {
      libraryService: {} as never,
      playStatsService,
      getAudioUrl: async () => null as never,
      notifyLibraryChanged: playChanges,
    })
    const event = {} as IpcMainInvokeEvent
    const playlist = handlers.get(ipcChannels.playlists.create)!(event)
    const smart = handlers.get(ipcChannels.smartPlaylists.create)!(event, {
      name: 'Queued smart',
      rule: { conditions: [{ field: 'genre', value: 'Rock' }] },
    })
    const play = handlers.get(ipcChannels.playback.recordEffectivePlay)!(event, {
      trackId: 1,
      sessionId: 'play',
      playedAtIso: '2026-10-28T12:00:00.000Z',
    })
    const annualCounts = () =>
      handlers.get(ipcChannels.archive.getAnnualPlayCounts)!(event, { year: 2026 })
    const annualSummary = () =>
      handlers.get(ipcChannels.archive.getAnnualSummary)!(event, { year: 2026 })
    const recent = () => smartPlaylists.getRecentPlayedTrackIds('2026-10-01', '2026-10-31')
    expect(annualCounts()).toEqual([expect.objectContaining({ playCount: 1 })])
    expect(annualSummary()).toMatchObject({ playCount: 1 })
    expect(recent()).toEqual([2])
    expect(smartPlaylists.getMostListenedTrackIds()).toEqual([2])
    expect(playlistChanges).not.toHaveBeenCalled()
    expect(playChanges).not.toHaveBeenCalled()
    expect(() => db.prepare('UPDATE tracks SET title=title WHERE id=1').run()).toThrow()
    other.exec('ROLLBACK')
    lease.release()
    await expect(playlist).resolves.toMatchObject({ id: expect.any(Number) })
    await expect(smart).resolves.toMatchObject({ created: true })
    await expect(play).resolves.toEqual({ ok: true, recorded: true })
    expect(playChanges).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'play-stats-updated' }),
    )
    expect(annualSummary()).toMatchObject({ playCount: 2 })
    expect(recent()).toEqual([1, 2])
    expect(smartPlaylists.getMostListenedTrackIds()).toEqual([1, 2])
    expect(readBadgeTables()).toEqual(badgeTables)

    await expect(handlers.get(ipcChannels.archive.resetPlayStats)!(event)).resolves.toEqual({
      ok: true,
    })
    expect(playChanges).toHaveBeenLastCalledWith(
      expect.objectContaining({ reason: 'play-stats-reset' }),
    )
    expect(annualCounts()).toEqual([])
    expect(annualSummary()).toMatchObject({ playCount: 0 })
    expect(recent()).toEqual([])
    expect(smartPlaylists.getMostListenedTrackIds()).toEqual([])
    expect(readBadgeTables()).toEqual(badgeTables)
    await registrar.shutdown()
  } finally {
    if (other?.inTransaction) other.exec('ROLLBACK')
    other?.close()
    db.close()
    rmSync(directory, { recursive: true, force: true })
  }
})
