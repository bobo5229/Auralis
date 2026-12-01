import { afterEach, expect, it, vi } from 'vitest'
import type { LibraryRepository } from '@main/repositories/libraryRepository'
import type { TrackRepository } from '@main/repositories/trackRepository'
import { LibraryService } from './libraryService'
import type { TrackListItem } from '@shared/types/libraryScan'

afterEach(() => vi.useRealTimers())
it('serves a whole-library read at its starting revision while concurrent writes continue', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(0)
  let revision = 1
  const tracks = { getChangeToken: () => String(revision) }
  const load = vi.fn(async () => {
    const captured = revision++
    vi.setSystemTime(Date.now() + 6000)
    return { revision: String(captured), tracks: [{ id: captured } as TrackListItem] }
  })
  const service = new LibraryService(
    {} as LibraryRepository,
    tracks as unknown as TrackRepository,
    {
      load,
      shutdown: async () => {},
    },
  )
  try {
    const [first, next] = await Promise.all([service.getTracks(), service.getTracks()])
    expect(first.map((track) => track.id)).toEqual([1])
    expect(next.map((track) => track.id)).toEqual([2])
    expect(load).toHaveBeenCalledTimes(2)
  } finally {
    await service.dispose()
  }
})

it('disposes the catalog timer and prevents new snapshots during service shutdown', () => {
  vi.useFakeTimers()
  const tracks = { getAll: vi.fn(() => []), getChangeToken: vi.fn(() => '1') }
  const service = new LibraryService({} as LibraryRepository, tracks as unknown as TrackRepository)
  service.getTrackPage({ refresh: true })
  expect(vi.getTimerCount()).toBe(1)
  service.dispose()
  expect(vi.getTimerCount()).toBe(0)
  expect(() => service.getTrackPage({})).toThrow('disposed')
  expect(tracks.getAll).toHaveBeenCalledOnce()
})
