import { beforeEach, describe, expect, it, vi } from 'vitest'

const { invoke, exposeInMainWorld, on, removeListener } = vi.hoisted(() => ({
  invoke: vi.fn(async (): Promise<unknown> => ({ ok: true })),
  exposeInMainWorld: vi.fn(),
  on: vi.fn(),
  removeListener: vi.fn(),
}))

vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld },
  ipcRenderer: { invoke, on, removeListener },
}))

import { auralisApi } from './index'

it('forwards typed playlist changes without exposing the Electron event and unsubscribes', () => {
  const changed = vi.fn()
  const unsubscribe = auralisApi.playlists.onChanged(changed)
  expect(on).toHaveBeenLastCalledWith('playlists:changed', expect.any(Function))
  const listener = on.mock.calls.at(-1)![1]
  const payload = { kind: 'smart', playlistId: 7, reason: 'created' }
  listener({ sender: 'private Electron event' }, payload)
  expect(changed).toHaveBeenCalledExactlyOnceWith(payload)
  unsubscribe()
  expect(removeListener).toHaveBeenLastCalledWith('playlists:changed', listener)
})

describe('archive preload capabilities', () => {
  beforeEach(() => invoke.mockClear())

  it('exposes only the typed close preference query and update', async () => {
    await auralisApi.window.getCloseBehavior()
    expect(invoke).toHaveBeenLastCalledWith('window:get-close-behavior')
    await auralisApi.window.setCloseBehavior('tray')
    expect(invoke).toHaveBeenLastCalledWith('window:set-close-behavior', { behavior: 'tray' })
  })

  it('exposes annual counts and reset without reviving retired queries', () => {
    expect(exposeInMainWorld).toHaveBeenCalledExactlyOnceWith('auralis', auralisApi)
    expect(Object.keys(auralisApi.archive)).toEqual([
      'getAnnualPlayCounts',
      'getDayTopTracks',
      'getDayTopAlbums',
      'resetPlayStats',
    ])
  })

  it('reads a playback snapshot through the explicit track query', async () => {
    const track = { id: 42, artworkCacheKey: 'new-cover' }
    invoke.mockResolvedValueOnce(track)
    await expect(auralisApi.playback.getTrack(42)).resolves.toBe(track)
    expect(invoke).toHaveBeenCalledExactlyOnceWith('playback:get-track', { trackId: 42 })
  })

  it('forwards a playback metadata batch in a single invoke', async () => {
    const tracks = [{ id: 42 }, { id: 73 }]
    invoke.mockResolvedValueOnce(tracks)
    await expect(auralisApi.playback.getTracks([42, 73])).resolves.toBe(tracks)
    expect(invoke).toHaveBeenCalledExactlyOnceWith('playback:get-tracks', { trackIds: [42, 73] })
  })

  it('routes the requested year and returns counts through the explicit query channel', async () => {
    const counts = [{ date: '2026-01-01', playCount: 5, durationSeconds: 900 }]
    invoke.mockResolvedValueOnce(counts)
    await expect(auralisApi.archive.getAnnualPlayCounts(2026)).resolves.toEqual(counts)
    expect(invoke).toHaveBeenCalledExactlyOnceWith('archive:get-annual-play-counts', { year: 2026 })
  })

  it('continues routing reset through its explicit IPC channel', async () => {
    await expect(auralisApi.archive.resetPlayStats()).resolves.toEqual({ ok: true })
    expect(invoke).toHaveBeenCalledExactlyOnceWith('archive:reset-play-stats')
  })

  it('routes only the selected local date through the explicit daily top tracks channel', async () => {
    invoke.mockResolvedValueOnce([])
    await expect(auralisApi.archive.getDayTopTracks('2026-10-09')).resolves.toEqual([])
    expect(invoke).toHaveBeenCalledExactlyOnceWith('archive:get-day-top-tracks', {
      date: '2026-10-09',
    })
  })

  it('routes only the selected local date through the explicit daily top albums channel', async () => {
    invoke.mockResolvedValueOnce([])
    await expect(auralisApi.archive.getDayTopAlbums('2026-10-09')).resolves.toEqual([])
    expect(invoke).toHaveBeenCalledExactlyOnceWith('archive:get-day-top-albums', {
      date: '2026-10-09',
    })
  })
})
