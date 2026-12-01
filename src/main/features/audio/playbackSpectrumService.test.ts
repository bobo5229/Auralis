import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { performance } from 'node:perf_hooks'
import { PlaybackSpectrumService, type SpectrumSource } from './playbackSpectrumService'
import type { PlaybackSpectrumFrame, SpectrumSubscription } from '@shared/types/playbackSpectrum'

const executable = resolve('resources/audio/ffmpeg.exe')
let directory: string
const services: PlaybackSpectrumService[] = []

function waveFile(frequency: (time: number) => number, opposed = false): Buffer {
  const rate = 48000,
    count = rate * 10
  const channels = opposed ? 2 : 1
  const data = Buffer.alloc(44 + count * 2 * channels)
  data.write('RIFF')
  data.writeUInt32LE(data.length - 8, 4)
  data.write('WAVEfmt ', 8)
  data.writeUInt32LE(16, 16)
  data.writeUInt16LE(1, 20)
  data.writeUInt16LE(channels, 22)
  data.writeUInt32LE(rate, 24)
  data.writeUInt32LE(rate * 2 * channels, 28)
  data.writeUInt16LE(2 * channels, 32)
  data.writeUInt16LE(16, 34)
  data.write('data', 36)
  data.writeUInt32LE(count * 2 * channels, 40)
  for (let i = 0; i < count; i++) {
    const f = frequency(i / rate)
    const sample = f ? Math.round(6000 * Math.sin((2 * Math.PI * f * i) / rate)) : 0
    data.writeInt16LE(sample, 44 + i * 2 * channels)
    if (opposed) data.writeInt16LE(-sample, 44 + i * 2 * channels + 2)
  }
  return data
}

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'auralis-spectrum-'))
  await writeFile(
    join(directory, '1.wav'),
    waveFile((t) => (t < 2 ? 70 : t < 4 ? 1000 : t < 6 ? 0 : 70)),
  )
  await writeFile(
    join(directory, '2.wav'),
    waveFile(() => 8000),
  )
  await writeFile(
    join(directory, '3.wav'),
    waveFile(() => 70, true),
  )
})
afterEach(async () => {
  await Promise.all(services.splice(0).map((service) => service.dispose()))
  vi.restoreAllMocks()
})
afterAll(async () => {
  if (
    !resolve(directory).startsWith(resolve(tmpdir()) + sep) ||
    !directory.includes('auralis-spectrum-')
  )
    throw new Error('Unexpected test directory')
  await rm(directory, { recursive: true, force: true })
})

function create(resolveTrack = async (trackId: number) => join(directory, `${trackId}.wav`)) {
  const frames: PlaybackSpectrumFrame[] = [],
    warnings: unknown[] = []
  const leases = new Set<string>()
  let id = 0
  const service = new PlaybackSpectrumService({
    ffmpegPath: executable,
    resolveTrack,
    emit: (frame) => frames.push(frame),
    warn: (error) => warnings.push(error),
    coordinator: {
      isReadLeaseForTrack: () => true,
      acquireReadLease: async () => {
        const leaseId = String(++id)
        leases.add(leaseId)
        return { leaseId, version: 1 }
      },
      releaseReadLease: (leaseId) => {
        leases.delete(leaseId)
      },
    },
  })
  services.push(service)
  let revision = 0
  let request: SpectrumSubscription = {
    subscriptionId: 1,
    revision: 0,
    enabled: true,
    trackId: 1,
    currentTime: 0.7,
    isPlaying: true,
  }
  async function send(
    patch: Partial<SpectrumSubscription> = {},
    native: SpectrumSource | null = null,
  ) {
    request = { ...request, ...patch, revision: ++revision }
    return service.subscribe(request, native)
  }
  async function run(position: number, duration = 650) {
    const started = performance.now()
    while (performance.now() - started < duration) {
      await send({ currentTime: position + (performance.now() - started) / 1000, isPlaying: true })
      await delay(70)
    }
    return frames
      .filter((frame) => frame.status === 'ready' && frame.trackId === request.trackId)
      .at(-1)
  }
  return { service, frames, warnings, leases, send, run }
}

function deferredPath() {
  let resolve!: (path: string) => void
  let reject!: (error: Error) => void
  const promise = new Promise<string>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}

describe('timestamped playback spectrum using real FFmpeg', () => {
  it('ignores late fallback resolution after native playback takes over', async () => {
    const pending = deferredPath()
    const { service, send, warnings } = create(() => pending.promise)
    const old = send()
    await send(
      { currentTime: 0.9 },
      {
        trackId: 1,
        path: join(directory, '1.wav'),
        currentTime: 0.9,
        isPlaying: true,
        timelineOffset: 0,
      },
    )
    await vi.waitFor(() => expect(service.diagnostics.decoderStarts).toBe(1))
    const nativePid = service.decoderPid
    pending.resolve(join(directory, '2.wav'))
    expect(await old).toEqual({ accepted: false })
    expect(service.decoderPid).toBe(nativePid)
    expect(service.diagnostics.decoderStarts).toBe(1)
    expect(warnings).toEqual([])
  })

  it('adopts the latest position after a slow deduplicated path resolution', async () => {
    const pending = deferredPath()
    const resolveTrack = vi.fn(() => pending.promise)
    const { service, send, frames } = create(resolveTrack)
    const old = send()
    await send({ currentTime: 3 })
    expect(resolveTrack).toHaveBeenCalledOnce()
    pending.resolve(join(directory, '1.wav'))
    expect(await old).toEqual({ accepted: true })
    await vi.waitFor(() => expect(frames.some((frame) => frame.status === 'ready')).toBe(true))
    expect(frames.find((frame) => frame.status === 'ready')!.currentTime).toBeGreaterThanOrEqual(3)
    expect(service.diagnostics.decoderStarts).toBe(1)
  })

  it('ignores a late resolution error after the subscription has been disabled', async () => {
    const pending = deferredPath()
    const { service, send, frames, warnings } = create(() => pending.promise)
    const old = send()
    await send({ enabled: false })
    pending.reject(new Error('Late lookup failure'))
    expect(await old).toEqual({ accepted: true })
    expect(frames.some((frame) => frame.status === 'unavailable')).toBe(false)
    expect(warnings).toEqual([])
    expect(service.diagnostics.decoderStarts).toBe(0)
  })

  it('does not lose phase-opposed stereo music when analyzing its frequency content', async () => {
    const { send, run } = create()
    await send({ trackId: 3, currentTime: 0.7 })
    const frame = await run(0.7)
    expect(frame!.rms).toBeGreaterThan(0.08)
    expect(frame!.bass).toBeGreaterThan(0.08)
    expect(Math.max(...frame!.bands)).toBeGreaterThan(0.5)
  })
  it('fails once for unavailable sources and stays idle until the subscription changes', async () => {
    const resolveTrack = vi.fn(async () => {
      throw new Error('Unavailable track')
    })
    const frames: PlaybackSpectrumFrame[] = []
    const service = new PlaybackSpectrumService({
      ffmpegPath: executable,
      resolveTrack,
      emit: (frame) => frames.push(frame),
      warn: () => {},
    })
    services.push(service)
    const request = {
      subscriptionId: 1,
      revision: 1,
      enabled: true,
      trackId: 1,
      currentTime: 0,
      isPlaying: true,
    }
    await service.subscribe(request)
    await service.subscribe({ ...request, revision: 2, currentTime: 0.1 })
    expect(resolveTrack).toHaveBeenCalledOnce()
    expect(frames.at(-1)?.status).toBe('unavailable')
    expect(service.diagnostics.decoderStarts).toBe(0)
  })
  it('follows low/high/silent sections and seeks, with bounded buffers and no paused work', async () => {
    const { service, frames, warnings, leases, send, run } = create()
    const low = await run(0.5)
    expect(low).toBeDefined()
    expect(low!.bands.indexOf(Math.max(...low!.bands))).toBeLessThan(7)
    expect(low!.bass).toBeGreaterThan(0.08)
    const high = await run(2.3)
    expect(high!.epoch).toBeGreaterThan(low!.epoch)
    expect(high!.bands.indexOf(Math.max(...high!.bands))).toBeGreaterThan(15)
    expect(high!.bass).toBeLessThan(0.00025)
    expect(high!.currentTime).toBeGreaterThan(2.3)
    const silence = await run(4.3)
    expect(silence!.bands).toEqual(Array(32).fill(0))
    expect(silence!.rms).toBe(0)
    expect(silence!.bass).toBe(0)
    await send({ isPlaying: false })
    const analyzed = service.diagnostics.analyzedFrames,
      count = frames.length
    await delay(150)
    expect(service.diagnostics.analyzedFrames).toBe(analyzed)
    expect(frames.length).toBe(count)
    await service.dispose()
    expect(leases.size).toBe(0)
    expect(warnings).toEqual([])
    expect(service.diagnostics.maxBufferedFrames).toBeLessThan(64)
    expect(service.diagnostics.maxCarryBytes).toBeLessThanOrEqual(512 * 1024)
  }, 10000)

  it('drops replaced tracks, old revisions and disabled subscriptions', async () => {
    const { frames, warnings, leases, send, run, service } = create()
    await run(0.4, 350)
    await send({ trackId: 2, currentTime: 1 })
    const start = frames.length
    const next = await run(1, 500)
    expect(next!.trackId).toBe(2)
    expect(next!.bands.indexOf(Math.max(...next!.bands))).toBeGreaterThan(27)
    expect(
      frames
        .slice(start)
        .filter((frame) => frame.status === 'ready')
        .every((frame) => frame.trackId === 2),
    ).toBe(true)
    expect(
      await service.subscribe({
        subscriptionId: 1,
        revision: 0,
        enabled: true,
        trackId: 1,
        currentTime: 0,
        isPlaying: true,
      }),
    ).toEqual({ accepted: false })
    await send({ enabled: false })
    const count = service.diagnostics.analyzedFrames
    await delay(150)
    expect(service.diagnostics.analyzedFrames).toBe(count)
    await service.dispose()
    expect(leases.size).toBe(0)
    expect(warnings).toEqual([])
  }, 10000)

  it('deduplicates slow resolution and never starts decoding after cancellation', async () => {
    let complete!: (path: string) => void
    const resolveTrack = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          complete = resolve
        }),
    )
    const service = new PlaybackSpectrumService({
      ffmpegPath: executable,
      resolveTrack,
      emit: () => {},
      warn: () => {},
    })
    services.push(service)
    const base = {
      subscriptionId: 1,
      revision: 1,
      enabled: true,
      trackId: 1,
      currentTime: 0,
      isPlaying: true,
    }
    const first = service.subscribe(base)
    await service.subscribe({ ...base, revision: 2, currentTime: 0.1 })
    expect(resolveTrack).toHaveBeenCalledTimes(1)
    await service.subscribe({ ...base, revision: 3, enabled: false })
    complete(join(directory, '1.wav'))
    expect(await first).toEqual({ accepted: false })
    expect(service.diagnostics.decoderStarts).toBe(0)
  })

  it('expires the subscription despite native updates and resumes only for a newer revision', async () => {
    const { service, frames, leases, send } = create()
    const native = {
      trackId: 1,
      path: join(directory, '1.wav'),
      currentTime: 0.7,
      isPlaying: true,
      timelineOffset: 0,
    }
    await send()
    await vi.waitFor(() => expect(service.diagnostics.decoderStarts).toBe(1))
    await delay(1650)
    await vi.waitFor(() => expect(leases.size).toBe(0))
    const count = frames.length
    const starts = service.diagnostics.decoderStarts
    for (let i = 0; i < 5; i++) service.syncNative({ ...native, currentTime: i })
    await delay(100)
    expect(service.diagnostics.decoderStarts).toBe(starts)
    expect(frames).toHaveLength(count)
    expect(
      await service.subscribe(
        {
          subscriptionId: 1,
          revision: 1,
          enabled: true,
          trackId: 1,
          currentTime: 0,
          isPlaying: true,
        },
        native,
      ),
    ).toEqual({ accepted: false })
    expect(
      await service.subscribe(
        {
          subscriptionId: 2,
          revision: 2,
          enabled: true,
          trackId: 1,
          currentTime: 0,
          isPlaying: true,
        },
        native,
      ),
    ).toEqual({ accepted: true })
    await vi.waitFor(() => expect(service.diagnostics.decoderStarts).toBe(starts + 1))
    await service.dispose()
    expect(leases.size).toBe(0)
  }, 7000)

  it('discards late resolution after timeout, including after a new subscription with the same key', async () => {
    const pending: Array<(path: string) => void> = []
    const frames: PlaybackSpectrumFrame[] = []
    const resolveTrack = vi.fn(() => new Promise<string>((resolve) => pending.push(resolve)))
    const service = new PlaybackSpectrumService({
      ffmpegPath: executable,
      resolveTrack,
      emit: (frame) => frames.push(frame),
      warn: vi.fn(),
    })
    services.push(service)
    const request = {
      subscriptionId: 1,
      revision: 1,
      enabled: true,
      trackId: 1,
      currentTime: 0,
      isPlaying: true,
    }
    const old = service.subscribe(request)
    await delay(1650)
    const count = frames.length
    const fresh = service.subscribe({ ...request, revision: 2 })
    expect(resolveTrack).toHaveBeenCalledTimes(2)
    pending[0](join(directory, '1.wav'))
    expect(await old).toEqual({ accepted: false })
    expect(service.diagnostics.decoderStarts).toBe(0)
    expect(frames).toHaveLength(count)
    pending[1](join(directory, '1.wav'))
    expect(await fresh).toEqual({ accepted: true })
    await vi.waitFor(() => expect(service.diagnostics.decoderStarts).toBe(1))
  }, 7000)

  it('releases a lease arriving after timeout without starting a decoder', async () => {
    let complete!: (lease: { leaseId: string; version: number }) => void
    const acquireReadLease = vi.fn(
      () =>
        new Promise<{ leaseId: string; version: number }>((resolve) => {
          complete = resolve
        }),
    )
    const releaseReadLease = vi.fn()
    const frames: PlaybackSpectrumFrame[] = []
    const service = new PlaybackSpectrumService({
      ffmpegPath: executable,
      resolveTrack: async () => join(directory, '1.wav'),
      emit: (frame) => frames.push(frame),
      warn: vi.fn(),
      coordinator: { acquireReadLease, releaseReadLease, isReadLeaseForTrack: () => true },
    })
    services.push(service)
    await service.subscribe({
      subscriptionId: 1,
      revision: 1,
      enabled: true,
      trackId: 1,
      currentTime: 0,
      isPlaying: true,
    })
    expect(acquireReadLease).toHaveBeenCalledOnce()
    await delay(1650)
    const count = frames.length
    complete({ leaseId: 'late', version: 1 })
    await vi.waitFor(() => expect(releaseReadLease).toHaveBeenCalledExactlyOnceWith('late'))
    expect(service.diagnostics.decoderStarts).toBe(0)
    expect(frames).toHaveLength(count)
  }, 7000)

  it.each(['new subscription', 'disable and enable', 'track change'] as const)(
    'stops after decoder failure and recovers on %s',
    async (recovery) => {
      const clearTimer = vi.spyOn(globalThis, 'clearInterval')
      const frames: PlaybackSpectrumFrame[] = []
      const warnings: unknown[] = []
      const leases = new Set<string>()
      let leaseId = 0
      let resolvedPath = join(directory, 'missing.wav')
      const resolveTrack = vi.fn(async () => resolvedPath)
      const service = new PlaybackSpectrumService({
        ffmpegPath: executable,
        resolveTrack,
        emit: (frame) => frames.push(frame),
        warn: (error) => warnings.push(error),
        coordinator: {
          isReadLeaseForTrack: () => true,
          acquireReadLease: async () => {
            const lease = String(++leaseId)
            leases.add(lease)
            return { leaseId: lease, version: 1 }
          },
          releaseReadLease: (lease) => {
            leases.delete(lease)
          },
        },
      })
      services.push(service)
      const request = {
        subscriptionId: 1,
        revision: 1,
        enabled: true,
        trackId: 1,
        currentTime: 0,
        isPlaying: true,
      }
      await service.subscribe(request)
      await vi.waitFor(() =>
        expect(frames.filter((frame) => frame.status === 'unavailable')).toHaveLength(1),
      )
      await vi.waitFor(() => expect(leases.size).toBe(0))
      expect(clearTimer).toHaveBeenCalledOnce()
      expect(service.diagnostics.decoderStarts).toBe(1)
      const count = frames.length
      for (let revision = 2; revision <= 7; revision++) {
        await service.subscribe({ ...request, revision, currentTime: revision })
        service.syncNative({
          trackId: 1,
          path: resolvedPath,
          currentTime: revision,
          isPlaying: revision % 2 === 0,
          timelineOffset: 0,
        })
        await delay(40)
      }
      expect(frames).toHaveLength(count)
      expect(warnings).toHaveLength(1)
      expect(service.diagnostics.decoderStarts).toBe(1)
      expect(resolveTrack).toHaveBeenCalledOnce()
      resolvedPath = join(directory, '1.wav')
      if (recovery === 'new subscription') {
        await service.subscribe({ ...request, subscriptionId: 2, revision: 8 })
      } else if (recovery === 'disable and enable') {
        await service.subscribe({ ...request, revision: 8, enabled: false })
        await service.subscribe({ ...request, revision: 9 })
      } else {
        await service.subscribe({ ...request, revision: 8, trackId: 2 })
      }
      await vi.waitFor(() => expect(service.diagnostics.decoderStarts).toBe(2))
      await vi.waitFor(() => expect(frames.some((frame) => frame.status === 'ready')).toBe(true))
      await delay(200)
      expect(frames.filter((frame) => frame.status === 'unavailable')).toHaveLength(1)
      expect(resolveTrack).toHaveBeenCalledTimes(2)
      expect(warnings).toHaveLength(1)
      await service.dispose()
      expect(leases.size).toBe(0)
    },
    7000,
  )

  it('keeps a path resolution failure stable and retries on a track change', async () => {
    const frames: PlaybackSpectrumFrame[] = []
    const warn = vi.fn()
    const resolveTrack = vi.fn(async (trackId: number) => {
      if (trackId === 1) throw new Error('Missing')
      return join(directory, '2.wav')
    })
    const service = new PlaybackSpectrumService({
      ffmpegPath: executable,
      resolveTrack,
      emit: (frame) => frames.push(frame),
      warn,
    })
    services.push(service)
    const request = {
      subscriptionId: 1,
      revision: 1,
      enabled: true,
      trackId: 1,
      currentTime: 0,
      isPlaying: true,
    }
    await service.subscribe(request)
    expect(frames.filter((frame) => frame.status === 'unavailable')).toHaveLength(1)
    const count = frames.length
    for (let revision = 2; revision <= 6; revision++) {
      await service.subscribe({ ...request, revision })
      await delay(40)
    }
    expect(frames).toHaveLength(count)
    expect(resolveTrack).toHaveBeenCalledTimes(1)
    expect(warn).toHaveBeenCalledTimes(1)
    await service.subscribe({ ...request, revision: 7, trackId: 2 })
    await vi.waitFor(() => expect(service.diagnostics.decoderStarts).toBe(1))
  }, 7000)
})
