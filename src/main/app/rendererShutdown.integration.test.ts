import { afterEach, expect, it, vi } from 'vitest'
import { EffectivePlayTracker } from '../../renderer/features/playback/core/effectivePlayTracker'
import { createRendererShutdownBarrier } from './rendererShutdown'

afterEach(() => vi.useRealTimers())

it('retries the same effective play record before allowing a previously blocked exit', async () => {
  vi.useFakeTimers()
  const record = vi
    .fn()
    .mockRejectedValueOnce(new Error('database temporarily busy'))
    .mockRejectedValueOnce(new Error('database temporarily busy'))
    .mockResolvedValue({ ok: true })
  const tracker = new EffectivePlayTracker({
    isPlaybackCountable: () => true,
    getDurationSeconds: () => 10,
    recordEffectivePlay: record,
  })
  const barrier = createRendererShutdownBarrier(vi.fn())
  const acknowledgements: boolean[] = []
  const acknowledge = (attempt: number, ok: boolean) => {
    acknowledgements.push(ok)
    barrier.acknowledge(1, attempt, ok)
  }
  const target = {
    id: 1,
    isDestroyed: () => false,
    send: vi.fn((attempt: number) => {
      void tracker.shutdown().then(
        () => acknowledge(attempt, true),
        () => acknowledge(attempt, false),
      )
    }),
  }
  try {
    tracker.start(1)
    await vi.advanceTimersByTimeAsync(6_000)
    await expect(barrier.prepare([target])).rejects.toThrow('Renderer did not finish shutdown')
    tracker.resumeAfterFailedShutdown()
    await expect(barrier.prepare([target])).resolves.toBeUndefined()
    expect(acknowledgements).toEqual([false, true])
    expect(record).toHaveBeenCalledTimes(3)
    expect(record.mock.calls.map(([payload]) => payload)).toEqual(
      Array(3).fill(record.mock.calls[0][0]),
    )
    expect(target.send).toHaveBeenCalledTimes(2)
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    tracker.dispose()
  }
})
