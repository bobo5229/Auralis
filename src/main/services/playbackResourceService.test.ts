import type { Stats } from 'node:fs'
import { stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { probeAudioDecode } from '@main/features/audio/audioDecodeProbe'
import { PlaybackResourceService } from './playbackResourceService'
import { createAudioMissingHandler } from '@main/features/audio/audioMissingHandler'
import { DatabaseWriteAdmission } from '@main/database/databaseWriteAdmission'

vi.mock('electron', () => ({ protocol: {} }))
vi.mock('node:fs/promises', () => ({ stat: vi.fn() }))
vi.mock('@main/features/audio/audioDecodeProbe', () => ({ probeAudioDecode: vi.fn() }))
vi.mock('@main/logging/logger', () => ({ logger: { warn: vi.fn() } }))

const root = resolve('isolated-library')
const path = join(root, 'song.flac')
const probe = {
  fileSize: 100,
  fileMtimeMs: 200,
  durationSeconds: 3,
  numberOfChannels: 2,
  sampleRate: 48000,
}

function setup(
  admission = new DatabaseWriteAdmission(),
  pendingFileRecovery?: () => Promise<boolean> | undefined,
) {
  const dependencies = {
    tracks: {
      getFilePathById: vi.fn<() => string | null>(() => path),
      markMissingByFilePaths: vi.fn(() => [1, 2]),
    },
    getRootPaths: vi.fn(() => [root]),
    files: {
      acquireReadLease: vi.fn(async () => ({ leaseId: 'probe-lease', version: 1 })),
      releaseReadLease: vi.fn(),
    },
    libraryChanged: vi.fn(),
  }
  const onFileMissing = createAudioMissingHandler({
    tracks: dependencies.tracks,
    getRootPaths: dependencies.getRootPaths,
    admission,
    changed: dependencies.libraryChanged,
  })
  return {
    service: new PlaybackResourceService({ ...dependencies, onFileMissing, pendingFileRecovery }),
    ...dependencies,
  }
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(stat).mockResolvedValue({ isFile: () => true } as Stats)
  vi.mocked(probeAudioDecode).mockResolvedValue(probe)
})

describe('playback resource resolution', () => {
  it.each(['restored', 'relocated', 'root-removed', 'still-missing'] as const)(
    'rechecks an in-flight ENOENT observed across startup recovery (%s)',
    async (outcome) => {
      const firstStat = Promise.withResolvers<Stats>()
      const recovery = Promise.withResolvers<boolean>()
      let recovering = true
      const f = setup(undefined, () => (recovering ? recovery.promise : undefined))
      const missing = Object.assign(new Error('Missing'), { code: 'ENOENT' })
      vi.mocked(stat).mockReturnValueOnce(firstStat.promise as ReturnType<typeof stat>)
      const result = f.service.getAudioUrl(1)
      await vi.waitFor(() => expect(stat).toHaveBeenCalledOnce())
      if (outcome === 'relocated') f.tracks.getFilePathById.mockReturnValue(join(root, 'new.flac'))
      if (outcome === 'root-removed') f.getRootPaths.mockReturnValue([])
      if (outcome === 'still-missing') vi.mocked(stat).mockRejectedValue(missing)
      recovering = false
      recovery.resolve(true)
      firstStat.reject(missing)
      expect((await result)?.url ?? null).toBe(
        outcome === 'restored' ? 'auralis-audio://track/1' : null,
      )
      expect(f.libraryChanged).toHaveBeenCalledTimes(outcome === 'still-missing' ? 1 : 0)
    },
  )
  it('rechecks the current path after waiting to mark a missing file', async () => {
    const admission = new DatabaseWriteAdmission()
    const f = setup(admission)
    const lease = await admission.acquireExclusive()
    vi.mocked(stat).mockRejectedValue(Object.assign(new Error('Missing'), { code: 'ENOENT' }))
    const result = f.service.getAudioUrl(1)
    await vi.waitFor(() => expect(stat).toHaveBeenCalled())
    f.tracks.getFilePathById.mockReturnValue(join(root, 'replacement.flac'))
    lease.release()
    await expect(result).resolves.toBeNull()
    expect(f.tracks.markMissingByFilePaths).not.toHaveBeenCalled()
    expect(f.libraryChanged).not.toHaveBeenCalled()
    expect(f.files.releaseReadLease).toHaveBeenCalledOnce()
  })
  it('keeps the read lease until the decode probe completes', async () => {
    let finish!: (value: typeof probe) => void
    vi.mocked(probeAudioDecode).mockReturnValue(
      new Promise((resolve) => {
        finish = resolve
      }),
    )
    const f = setup()
    const result = f.service.getAudioUrl(1)
    await vi.waitFor(() => expect(probeAudioDecode).toHaveBeenCalledWith(path))
    expect(f.files.acquireReadLease).toHaveBeenCalledWith(path, 'audio-probe')
    expect(f.files.releaseReadLease).not.toHaveBeenCalled()
    finish(probe)
    await expect(result).resolves.toEqual({
      url: 'auralis-audio://track/1',
      decodeProbe: probe,
    })
    expect(f.files.releaseReadLease).toHaveBeenCalledExactlyOnceWith('probe-lease')
    expect(f.libraryChanged).not.toHaveBeenCalled()
  })

  it.each([null, join(root, 'notes.txt'), resolve(root, '..', 'other-library', 'song.flac')])(
    'rejects an unavailable, unsupported or unauthorized path before file access: %s',
    async (filePath) => {
      const f = setup()
      f.tracks.getFilePathById.mockReturnValue(filePath)
      await expect(f.service.getAudioUrl(1)).resolves.toBeNull()
      expect(f.files.acquireReadLease).not.toHaveBeenCalled()
      expect(stat).not.toHaveBeenCalled()
      expect(f.tracks.markMissingByFilePaths).not.toHaveBeenCalled()
    },
  )

  it('checks the current roots for each request', async () => {
    const f = setup()
    await f.service.getAudioUrl(1)
    f.getRootPaths.mockReturnValue([])
    await expect(f.service.getAudioUrl(1)).resolves.toBeNull()
    expect(f.files.acquireReadLease).toHaveBeenCalledOnce()
  })

  it.each(['ENOENT', 'ENOTDIR'])(
    'marks missing tracks only for confirmed absence (%s)',
    async (code) => {
      vi.mocked(stat).mockRejectedValue(Object.assign(new Error('Unavailable'), { code }))
      const f = setup()
      await expect(f.service.getAudioUrl(1)).resolves.toBeNull()
      expect(f.tracks.markMissingByFilePaths).toHaveBeenCalledWith([path])
      expect(f.libraryChanged).toHaveBeenCalledExactlyOnceWith({
        reason: 'track-missing',
        trackIds: [1, 2],
        filePaths: [path],
      })
      expect(f.files.releaseReadLease).toHaveBeenCalledWith('probe-lease')
    },
  )

  it('treats a non-file as missing without probing it', async () => {
    vi.mocked(stat).mockResolvedValue({ isFile: () => false } as Stats)
    const f = setup()
    await expect(f.service.getAudioUrl(1)).resolves.toBeNull()
    expect(f.tracks.markMissingByFilePaths).toHaveBeenCalledWith([path])
    expect(probeAudioDecode).not.toHaveBeenCalled()
    expect(f.files.releaseReadLease).toHaveBeenCalledWith('probe-lease')
  })

  it('does not notify when no track was marked missing', async () => {
    vi.mocked(stat).mockRejectedValue(Object.assign(new Error('Missing'), { code: 'ENOENT' }))
    const f = setup()
    f.tracks.markMissingByFilePaths.mockReturnValue([])
    await f.service.getAudioUrl(1)
    expect(f.libraryChanged).not.toHaveBeenCalled()
  })

  it('releases the lease after an access failure without marking tracks missing', async () => {
    vi.mocked(stat).mockRejectedValue(Object.assign(new Error('Denied'), { code: 'EACCES' }))
    const f = setup()
    await expect(f.service.getAudioUrl(1)).resolves.toBeNull()
    expect(f.tracks.markMissingByFilePaths).not.toHaveBeenCalled()
    expect(f.files.releaseReadLease).toHaveBeenCalledWith('probe-lease')
  })

  it('retains an unknown decode probe as a playable resource', async () => {
    vi.mocked(probeAudioDecode).mockResolvedValue(null)
    await expect(setup().service.getAudioUrl(1)).resolves.toEqual({
      url: 'auralis-audio://track/1',
      decodeProbe: null,
    })
  })

  it('propagates lease acquisition failures without releasing an unowned lease', async () => {
    const f = setup()
    f.files.acquireReadLease.mockRejectedValue(new Error('Stopping'))
    await expect(f.service.getAudioUrl(1)).rejects.toThrow('Stopping')
    expect(stat).not.toHaveBeenCalled()
    expect(f.files.releaseReadLease).not.toHaveBeenCalled()
  })

  it('resolves the native track only after resource validation', async () => {
    const f = setup()
    await expect(f.service.resolveTrack(1)).resolves.toBe(path)
    expect(f.tracks.getFilePathById).toHaveBeenCalledTimes(2)
    expect(probeAudioDecode).not.toHaveBeenCalled()
  })

  it('rejects a track removed during native path validation', async () => {
    const f = setup()
    f.tracks.getFilePathById.mockReturnValueOnce(path).mockReturnValueOnce(null)
    await expect(f.service.resolveTrack(1)).rejects.toThrow('Audio file is unavailable')
  })

  it.each([
    ['valid replacement', join(root, 'replacement.flac')],
    ['missing replacement', join(root, 'missing.flac')],
    ['unsupported replacement', join(root, 'notes.txt')],
    ['outside replacement', resolve(root, '..', 'other-library', 'song.flac')],
    ['removed track', null],
  ])(
    'rejects %s during native file checking without returning an unvalidated path',
    async (_name, replacement) => {
      let finish!: (value: Stats) => void
      vi.mocked(stat).mockReturnValue(
        new Promise((resolve) => {
          finish = resolve
        }),
      )
      const f = setup()
      const pending = f.service.resolveTrack(1)
      await vi.waitFor(() => expect(stat).toHaveBeenCalledWith(path))
      f.tracks.getFilePathById.mockReturnValue(replacement)
      finish({ isFile: () => true } as Stats)
      await expect(pending).rejects.toThrow('Audio file is unavailable')
      expect(probeAudioDecode).not.toHaveBeenCalled()
      expect(stat).toHaveBeenCalledExactlyOnceWith(path)
      expect(f.tracks.markMissingByFilePaths).not.toHaveBeenCalled()
      expect(f.files.releaseReadLease).toHaveBeenCalledExactlyOnceWith('probe-lease')
    },
  )

  it('rejects a resource when its root is removed during the probe', async () => {
    let finish!: (value: typeof probe) => void
    vi.mocked(probeAudioDecode).mockReturnValue(
      new Promise((resolve) => {
        finish = resolve
      }),
    )
    const f = setup()
    const pending = f.service.getAudioUrl(1)
    await vi.waitFor(() => expect(probeAudioDecode).toHaveBeenCalledWith(path))
    f.getRootPaths.mockReturnValue([])
    finish(probe)
    await expect(pending).resolves.toBeNull()
    expect(f.files.releaseReadLease).toHaveBeenCalledExactlyOnceWith('probe-lease')
    expect(f.tracks.markMissingByFilePaths).not.toHaveBeenCalled()
  })

  it('rejects the native path if roots change while stat is pending', async () => {
    let finish!: (value: Stats) => void
    vi.mocked(stat).mockReturnValue(
      new Promise((resolve) => {
        finish = resolve
      }),
    )
    const f = setup()
    const pending = f.service.resolveTrack(1)
    await vi.waitFor(() => expect(stat).toHaveBeenCalledWith(path))
    f.getRootPaths.mockReturnValue([])
    finish({ isFile: () => true } as Stats)
    await expect(pending).rejects.toThrow('Audio file is unavailable')
    expect(probeAudioDecode).not.toHaveBeenCalled()
    expect(f.files.releaseReadLease).toHaveBeenCalledExactlyOnceWith('probe-lease')
  })

  it('rejects the renderer resource if the track changes while probing', async () => {
    let finish!: (value: typeof probe) => void
    vi.mocked(probeAudioDecode).mockReturnValue(
      new Promise((resolve) => {
        finish = resolve
      }),
    )
    const f = setup()
    const pending = f.service.getAudioUrl(1)
    await vi.waitFor(() => expect(probeAudioDecode).toHaveBeenCalledWith(path))
    f.tracks.getFilePathById.mockReturnValue(join(root, 'replacement.flac'))
    finish(probe)
    await expect(pending).resolves.toBeNull()
    expect(f.files.releaseReadLease).toHaveBeenCalledExactlyOnceWith('probe-lease')
  })

  it.each(['ENOENT', 'ENOTDIR', 'EACCES'])(
    'preserves native file error classification for %s',
    async (code) => {
      vi.mocked(stat).mockRejectedValue(Object.assign(new Error('Unavailable'), { code }))
      const f = setup()
      await expect(f.service.resolveTrack(1)).rejects.toThrow('Audio file is unavailable')
      expect(f.tracks.markMissingByFilePaths).toHaveBeenCalledTimes(code === 'EACCES' ? 0 : 1)
      expect(probeAudioDecode).not.toHaveBeenCalled()
      expect(f.files.releaseReadLease).toHaveBeenCalledExactlyOnceWith('probe-lease')
    },
  )
})
