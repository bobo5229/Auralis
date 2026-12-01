import { describe, expect, it, vi } from 'vitest'
import type { IpcMainInvokeEvent } from 'electron'
import { ipcChannels } from '@shared/ipc/channels'
import { DatabaseWriteAdmission } from '@main/database/databaseWriteAdmission'
import { createValidatedIpcRegistrar } from './validatedIpcRegistrar'
import { createWriteAdmissionRegistrar } from './writeAdmissionRegistrar'
import { registerPlaybackArchiveIpcHandlers } from './registerPlaybackArchiveIpcHandlers'

const event = {} as IpcMainInvokeEvent
const payload = {
  sessionId: 'one',
  trackId: 1,
  playedAtIso: '2026-10-28T12:00:00.000Z',
}
describe('IPC write admission', () => {
  it('delays the actual write and success event, while reads remain available', async () => {
    const gate = new DatabaseWriteAdmission()
    const lease = await gate.acquireExclusive()
    const handlers = new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown>()
    const registrar = createValidatedIpcRegistrar({
      register: (c, h) => handlers.set(c, h),
      isTrustedSender: () => true,
    })
    const record = vi.fn(() => ({ ok: true, recorded: true }))
    const changed = vi.fn()
    const counts = [{ date: '2026-10-27', playCount: 9, durationSeconds: 1800 }]
    registerPlaybackArchiveIpcHandlers(createWriteAdmissionRegistrar(registrar, gate), {
      libraryService: {
        getPlaybackTrack: vi.fn(),
        getPlaybackTracks: vi.fn(),
        getRandomTrack: vi.fn(),
        getRandomAlbumTracks: vi.fn(),
        getAlbumTracks: vi.fn(),
      },
      playStatsService: {
        recordEffectivePlay: record,
        getAnnualPlayCounts: () => counts,
        getDayTopTracks: vi.fn(),
        getDayTopAlbums: vi.fn(),
        resetAll: vi.fn(),
      },
      getAudioUrl: vi.fn(),
      notifyLibraryChanged: changed,
    })
    const pending = handlers.get(ipcChannels.playback.recordEffectivePlay)!(event, payload)
    expect(record).not.toHaveBeenCalled()
    expect(changed).not.toHaveBeenCalled()
    expect(handlers.get(ipcChannels.archive.getAnnualPlayCounts)!(event, { year: 2026 })).toEqual(
      counts,
    )
    lease.release()
    await expect(pending).resolves.toEqual({ ok: true, recorded: true })
    expect(record).toHaveBeenCalledOnce()
    expect(changed).toHaveBeenCalledOnce()
  })
})
