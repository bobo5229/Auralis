import { afterEach, expect, it, vi } from 'vitest'
import { createRendererShutdownBarrier } from './rendererShutdown'
afterEach(() => vi.useRealTimers())
it('waits for each target and ignores acknowledgements from other senders', async () => {
  const warn = vi.fn()
  const barrier = createRendererShutdownBarrier(warn)
  let done = false
  const pending = barrier.prepare([{ id: 1, isDestroyed: () => false, send: vi.fn() }]).then(() => {
    done = true
  })
  barrier.acknowledge(2, 1, true)
  await Promise.resolve()
  expect(done).toBe(false)
  barrier.acknowledge(1, 1, true)
  await pending
  expect(warn).not.toHaveBeenCalled()
})
it('fails shutdown for unresponsive renderers and skips destroyed targets', async () => {
  vi.useFakeTimers()
  const warn = vi.fn(),
    send = vi.fn()
  const barrier = createRendererShutdownBarrier(warn)
  const pending = barrier.prepare([
    { id: 1, isDestroyed: () => false, send },
    { id: 2, isDestroyed: () => true, send },
  ])
  const failure = expect(pending).rejects.toThrow('Renderer did not finish shutdown')
  await vi.advanceTimersByTimeAsync(3000)
  await failure
  expect(send).toHaveBeenCalledTimes(1)
  expect(warn).toHaveBeenCalledTimes(1)
})
it('fails shutdown when a renderer reports an unsuccessful drain', async () => {
  const warn = vi.fn()
  const barrier = createRendererShutdownBarrier(warn)
  await expect(
    barrier.prepare([
      {
        id: 1,
        isDestroyed: () => false,
        send: (attempt) => barrier.acknowledge(1, attempt, false),
      },
    ]),
  ).rejects.toThrow('Renderer did not finish shutdown')
  expect(warn).toHaveBeenCalledTimes(1)
})

it('rejects a late acknowledgement from a timed-out attempt while saving the next attempt', async () => {
  vi.useFakeTimers()
  const barrier = createRendererShutdownBarrier(vi.fn())
  const target = { id: 1, isDestroyed: () => false, send: vi.fn() }
  const failed = expect(barrier.prepare([target])).rejects.toThrow(
    'Renderer did not finish shutdown',
  )
  await vi.advanceTimersByTimeAsync(3000)
  await failed
  const finished = vi.fn()
  const retry = barrier.prepare([target]).then(finished)
  barrier.acknowledge(1, 1, true)
  await vi.advanceTimersByTimeAsync(0)
  expect(finished).not.toHaveBeenCalled()
  barrier.acknowledge(1, 2, true)
  await retry
  expect(finished).toHaveBeenCalledOnce()
})

it('retries an unsuccessful renderer and still prepares a newly added target', async () => {
  const barrier = createRendererShutdownBarrier(vi.fn())
  let ok = false
  const first = {
    id: 1,
    isDestroyed: () => false,
    send: vi.fn((attempt: number) => barrier.acknowledge(1, attempt, ok)),
  }
  await expect(barrier.prepare([first])).rejects.toThrow('Renderer did not finish shutdown')
  ok = true
  await barrier.prepare([first])
  const second = {
    id: 2,
    isDestroyed: () => false,
    send: vi.fn((attempt: number) => barrier.acknowledge(2, attempt, true)),
  }
  await barrier.prepare([first, second])
  expect(first.send).toHaveBeenCalledTimes(3)
  expect(second.send).toHaveBeenCalledOnce()
})
