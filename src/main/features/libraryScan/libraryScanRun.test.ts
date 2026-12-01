import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { IAudioMetadata } from 'music-metadata'
import { runLibraryScan } from './libraryScanRun'
import { getMetadataParserVersion } from '../metadata/metadataParserVersion'
import { LibraryScanArtwork } from './libraryScanArtwork'
import { LibraryScanTrackReader, type ReadTrackResult } from './libraryScanTrackReader'
import { resolveArtworkForFile } from '../artwork/resolveArtworkForFile'
import type { LibraryScanWorkerInput, LibraryScanWorkerMessage } from './libraryScanTypes'

const harness = vi.hoisted(() => ({
  readdir: vi.fn(),
  stat: vi.fn(),
  readFile: vi.fn(),
  parseFile: vi.fn(),
  writeArtwork: vi.fn(),
  input: {} as LibraryScanWorkerInput,
  messages: [] as LibraryScanWorkerMessage[],
}))

vi.mock('node:fs/promises', () => ({
  readdir: harness.readdir,
  stat: harness.stat,
  readFile: harness.readFile,
}))
vi.mock('node:os', () => ({ cpus: () => Array.from({ length: 4 }, () => ({})) }))
vi.mock('music-metadata', () => ({ parseFile: harness.parseFile }))
vi.mock('../artwork/artworkCache', () => ({ writeArtworkToCache: harness.writeArtwork }))
vi.mock('node:worker_threads', () => ({
  get workerData() {
    return harness.input
  },
  parentPort: {
    postMessage: (message: LibraryScanWorkerMessage) => harness.messages.push(message),
  },
}))

const rootPath = 'C:\\IsolatedScan'
const currentKey = `v2-${'a'.repeat(64)}.webp`
const metadata: IAudioMetadata = {
  format: { duration: 180, trackInfo: [], tagTypes: [] },
  native: {},
  quality: { warnings: [] },
  common: {
    title: 'Song',
    artist: 'Artist',
    album: 'Album',
    albumartist: 'Artist',
    track: { no: 1, of: null },
    disk: { no: 1, of: null },
    movementIndex: { no: null, of: null },
  },
}

function entry(name: string, kind: 'file' | 'directory' | 'link' = 'file') {
  return {
    name,
    isFile: () => kind === 'file',
    isDirectory: () => kind === 'directory',
  }
}

function knownFile(filePath: string): LibraryScanWorkerInput['knownFiles'][number] {
  return {
    filePath,
    fileSize: 100,
    fileFingerprint: { size: 100, mtimeMs: 100, ctimeMs: 1, dev: 1, ino: 1 },
    fileMtimeMs: 100,
    album: 'Album',
    albumArtist: 'Artist',
    artworkCacheKey: null,
    lyricsFormat: null,
    lyricsCheckedMtimeMs: 100,
    lyricsSidecarFingerprint: '[null,null,null,null]',
    metadataCheckedMtimeMs: 100,
    metadataParserVersion: getMetadataParserVersion(filePath),
  }
}

function checkedFile(filePath: string) {
  return {
    ...knownFile(filePath),
    artworkCheckedFingerprint: JSON.stringify([100, 100, 1, 1, 1]),
    embeddedArtworkCacheKey: currentKey,
    artworkCacheKey: currentKey,
  }
}

function missing(): Error {
  return Object.assign(new Error('missing'), { code: 'ENOENT' })
}

async function scan(input = harness.input): Promise<LibraryScanWorkerMessage[]> {
  const messages: LibraryScanWorkerMessage[] = []
  await runLibraryScan(input, (message) => messages.push(message))
  return messages
}

beforeEach(() => {
  vi.resetAllMocks()
  harness.messages = []
  harness.input = { jobId: 7, rootPath, knownFiles: [], artworkCacheDir: 'C:\\IsolatedCache' }
  harness.readdir.mockResolvedValue([entry('song.flac')])
  harness.stat.mockImplementation(async (filePath: string) => {
    if (filePath.endsWith('.flac')) return { size: 100, mtimeMs: 100, ctimeMs: 1, dev: 1, ino: 1 }
    throw missing()
  })
  harness.readFile.mockRejectedValue(missing())
  harness.parseFile.mockResolvedValue(metadata)
  harness.writeArtwork.mockResolvedValue(currentKey)
})

describe('scan orchestration boundaries', () => {
  it('reads discovered audio before traversal of a later directory finishes', async () => {
    let release!: () => void
    const blocked = new Promise<void>((resolve) => {
      release = resolve
    })
    harness.readdir.mockImplementation(async (path: string) => {
      if (path === rootPath) return [entry('first.flac'), entry('later', 'directory')]
      await blocked
      return [entry('last.flac')]
    })
    const running = scan()
    await vi.waitFor(() => expect(harness.parseFile).toHaveBeenCalled())
    expect(harness.parseFile.mock.calls[0][0]).toBe(join(rootPath, 'first.flac'))
    release()
    const messages = await running
    expect(messages.at(-1)).toEqual({
      type: 'complete',
      payload: {
        foundFilePaths: [join(rootPath, 'first.flac'), join(rootPath, 'later', 'last.flac')],
        unreadableDirectoryPaths: [],
      },
    })
    expect(messages.filter((message) => message.type === 'progress').at(-1)?.payload).toMatchObject(
      { totalFiles: 2, scannedFiles: 2, failedFiles: 0 },
    )
  })
  it.each(['ctimeMs', 'dev', 'ino'] as const)(
    'rejects a file replaced during parsing even when size and mtime match: %s',
    async (changedField) => {
      const filePath = join(rootPath, 'song.flac')
      const before = { size: 100, mtimeMs: 100, ctimeMs: 1, dev: 1, ino: 1 }
      let parsed = false
      harness.stat.mockImplementation(async (path: string) => {
        if (path === filePath) return parsed ? { ...before, [changedField]: 2 } : before
        throw missing()
      })
      harness.parseFile.mockImplementation(async () => {
        parsed = true
        return metadata
      })
      const messages = await scan()
      expect(messages).toContainEqual({
        type: 'failure',
        payload: {
          jobId: harness.input.jobId,
          filePath,
          reason: 'Audio file changed while metadata was being read',
        },
      })
      expect(messages.some((message) => message.type === 'tracks')).toBe(false)
      expect(messages.at(-2)).toMatchObject({ type: 'progress', payload: { failedFiles: 1 } })
    },
  )

  it('completes an empty inventory with forced progress and no empty batches', async () => {
    harness.readdir.mockResolvedValue([])
    const messages = await scan()
    expect(messages.map((message) => message.type)).toEqual([
      'progress',
      'progress',
      'progress',
      'complete',
    ])
    expect(messages.slice(0, 3).map((message) => message.payload)).toEqual([
      expect.objectContaining({
        totalFiles: 0,
        scannedFiles: 0,
        failedFiles: 0,
        message: 'Collecting audio files',
      }),
      expect.objectContaining({
        totalFiles: 0,
        scannedFiles: 0,
        failedFiles: 0,
        message: 'Scanning audio files',
      }),
      expect.objectContaining({
        totalFiles: 0,
        scannedFiles: 0,
        failedFiles: 0,
        message: 'Settling library scan',
      }),
    ])
    expect(messages.at(-1)).toEqual({
      type: 'complete',
      payload: { foundFilePaths: [], unreadableDirectoryPaths: [] },
    })
  })

  it('reports an unreadable root as fatal through the thread entry, without completion', async () => {
    harness.readdir.mockRejectedValue(new Error('root denied'))
    await import('./libraryScanWorker')
    await vi.waitFor(() => expect(harness.messages.at(-1)?.type).toBe('fatal'))
    expect(harness.messages.at(-1)).toEqual({
      type: 'fatal',
      payload: { jobId: 7, reason: 'root denied' },
    })
    expect(harness.messages.some((message) => message.type === 'complete')).toBe(false)
  })

  it('preserves failed file inventory and unreadable subtree exclusions', async () => {
    const denied = join(rootPath, 'denied')
    const nested = join(rootPath, 'nested')
    const vanished = join(nested, 'vanished.flac')
    const broken = join(nested, 'broken.flac')
    const good = join(rootPath, 'song.flac')
    harness.readdir.mockImplementation(async (directory: string) => {
      if (directory === denied) throw new Error('denied')
      if (directory === nested) return [entry('vanished.flac'), entry('broken.flac')]
      return [
        entry('denied', 'directory'),
        entry('nested', 'directory'),
        entry('song.flac'),
        entry('notes.txt'),
        entry('alias.flac', 'link'),
      ]
    })
    harness.stat.mockImplementation(async (filePath: string) => {
      if (filePath === vanished) throw new Error('vanished')
      if (filePath.endsWith('.flac')) return { size: 100, mtimeMs: 100, ctimeMs: 1, dev: 1, ino: 1 }
      throw missing()
    })
    harness.parseFile.mockImplementation(async (filePath: string) => {
      if (filePath === broken) throw new Error('broken metadata')
      return metadata
    })
    const messages = await scan()
    expect(
      messages.filter((message) => message.type === 'failure').map((message) => message.payload),
    ).toEqual([
      { jobId: 7, filePath: denied, reason: 'Unable to read directory' },
      { jobId: 7, filePath: vanished, reason: 'vanished' },
      { jobId: 7, filePath: broken, reason: 'broken metadata' },
    ])
    expect(messages.at(-2)).toMatchObject({
      type: 'progress',
      payload: { totalFiles: 3, scannedFiles: 3, failedFiles: 3 },
    })
    expect(messages.at(-1)).toMatchObject({
      type: 'complete',
      payload: {
        foundFilePaths: expect.arrayContaining([vanished, broken, good]),
        unreadableDirectoryPaths: [denied],
      },
    })
    const tracks = messages
      .filter((message) => message.type === 'tracks')
      .flatMap((message) => message.payload)
    expect(tracks.map((track) => track.filePath)).toEqual([good])
  })

  it('bounds concurrent reads, refills a freed slot and awaits all reads before completion', async () => {
    harness.readdir.mockResolvedValue(
      Array.from({ length: 9 }, (_, index) => entry(`${index}.flac`)),
    )
    const pending = new Map<string, () => void>()
    let active = 0
    let maximum = 0
    let drain = false
    harness.parseFile.mockImplementation(async (filePath: string) => {
      active += 1
      maximum = Math.max(maximum, active)
      if (!drain) await new Promise<void>((resolve) => pending.set(filePath, resolve))
      active -= 1
      return metadata
    })
    const messages: LibraryScanWorkerMessage[] = []
    const running = runLibraryScan(harness.input, (message) => messages.push(message))
    try {
      await vi.waitFor(() => expect(harness.parseFile).toHaveBeenCalledTimes(4))
      expect(messages.some((message) => message.type === 'complete')).toBe(false)
      const firstFinished = join(rootPath, '2.flac')
      pending.get(firstFinished)!()
      pending.delete(firstFinished)
      await vi.waitFor(() => expect(harness.parseFile).toHaveBeenCalledTimes(5))
      expect(messages.some((message) => message.type === 'complete')).toBe(false)
      drain = true
      for (const resolve of pending.values()) resolve()
      await running
      expect(maximum).toBe(4)
      expect(active).toBe(0)
      expect(messages.at(-1)).toMatchObject({
        type: 'complete',
        payload: {
          foundFilePaths: [firstFinished, ...Array.from({ length: 8 }, () => expect.any(String))],
        },
      })
      const tracks = messages
        .filter((message) => message.type === 'tracks')
        .flatMap((message) => message.payload)
      expect(new Set(tracks.map((track) => track.filePath)).size).toBe(9)
    } finally {
      drain = true
      for (const resolve of pending.values()) resolve()
      await running
    }
  })

  it('emits detached batches at 300 tracks and flushes the final remainder before completion', async () => {
    const paths = Array.from({ length: 601 }, (_, index) => join(rootPath, `${index}.flac`))
    harness.readdir.mockResolvedValue(paths.map((_, index) => entry(`${index}.flac`)))
    const messages = await scan()
    const batches = messages.filter((message) => message.type === 'tracks')
    expect(batches.map((message) => message.payload.length)).toEqual([300, 300, 1])
    const emittedPaths = batches.flatMap((message) =>
      message.payload.map((track) => track.filePath),
    )
    expect(new Set(emittedPaths)).toEqual(new Set(paths))
    const inventory = messages.filter(
      (message) => message.type === 'inventory' || message.type === 'complete',
    )
    expect(inventory.map((message) => message.payload.foundFilePaths.length)).toEqual([300, 300, 1])
    expect(new Set(inventory.flatMap((message) => message.payload.foundFilePaths))).toEqual(
      new Set(paths),
    )
    expect(messages.slice(-3).map((message) => message.type)).toEqual([
      'tracks',
      'progress',
      'complete',
    ])
    expect(messages.at(-2)).toMatchObject({
      payload: { totalFiles: 601, scannedFiles: 601, failedFiles: 0 },
    })
  })

  it('batches both lightweight patches and flushes artwork before lyrics at completion', async () => {
    const paths = Array.from({ length: 301 }, (_, index) => join(rootPath, `${index}.flac`))
    harness.readdir.mockResolvedValue(paths.map((_, index) => entry(`${index}.flac`)))
    harness.input.knownFiles = paths.map((filePath) => ({
      ...knownFile(filePath),
      lyricsCheckedMtimeMs: null,
    }))
    harness.readFile.mockImplementation(async (filePath: string) => {
      if (filePath.endsWith('cover.jpg')) return Buffer.from('directory cover')
      throw missing()
    })
    const messages = await scan()
    expect(
      messages
        .filter((message) => message.type === 'albumArtwork')
        .map((message) => message.payload.length),
    ).toEqual([300, 1])
    const lyricsBatches = messages.filter((message) => message.type === 'trackLyrics')
    expect(lyricsBatches.map((message) => message.payload.length)).toEqual([300, 1])
    expect(
      new Set(lyricsBatches.flatMap((message) => message.payload.map((patch) => patch.filePath))),
    ).toEqual(new Set(paths))
    expect(messages.slice(-4).map((message) => message.type)).toEqual([
      'albumArtwork',
      'trackLyrics',
      'progress',
      'complete',
    ])
    expect(messages.some((message) => message.type === 'tracks')).toBe(false)
    expect(
      harness.parseFile.mock.calls.every(
        ([, options]) => options.duration === false && options.skipCovers === false,
      ),
    ).toBe(true)
  })

  it('isolates artwork caches and counters across repeated runs of the same module', async () => {
    const audioStat = harness.stat.getMockImplementation()!
    harness.stat.mockImplementation(async (path: string) =>
      path.endsWith('cover.jpg')
        ? { size: 15, mtimeMs: 1, ctimeMs: 1, dev: 1, ino: 2 }
        : audioStat(path),
    )
    harness.readFile.mockImplementation(async (filePath: string) => {
      if (filePath.endsWith('cover.jpg')) return Buffer.from('directory cover')
      throw missing()
    })
    const first = await scan()
    harness.readFile.mockRejectedValue(missing())
    const second = await scan({ ...harness.input, jobId: 8 })
    expect(first.find((message) => message.type === 'tracks')).toMatchObject({
      payload: [{ artworkCacheKey: currentKey }],
    })
    expect(second.find((message) => message.type === 'tracks')).toMatchObject({
      payload: [{ artworkCacheKey: null }],
    })
    expect(second.at(-2)).toMatchObject({
      payload: { jobId: 8, totalFiles: 1, scannedFiles: 1, failedFiles: 0 },
    })
    expect(harness.parseFile.mock.calls.map(([, options]) => options)).toEqual([
      { duration: true },
      { duration: true },
    ])
  })

  it('rereads text tags for unchecked metadata without a full audio or artwork read', async () => {
    const filePath = join(rootPath, 'song.flac')
    harness.input.knownFiles = [
      {
        ...knownFile(filePath),
        artworkCheckedFingerprint: JSON.stringify([100, 100, 1, 1, 1]),
        embeddedArtworkCacheKey: currentKey,
        artworkCacheKey: currentKey,
        metadataCheckedMtimeMs: null,
      },
    ]
    const messages = await scan()
    expect(harness.parseFile).toHaveBeenCalledWith(filePath, {
      duration: false,
      skipCovers: true,
    })
    const tags = messages.find((message) => message.type === 'trackTags')
    expect(tags).toMatchObject({
      payload: [
        {
          filePath,
          title: 'Song',
          fileMtimeMs: 100,
          artworkCacheKey: currentKey,
          metadataParserVersion: getMetadataParserVersion(filePath),
        },
      ],
    })
    expect(tags?.type === 'trackTags' && tags.payload[0]).not.toHaveProperty('durationSeconds')
    expect(tags?.type === 'trackTags' && tags.payload[0]).not.toHaveProperty('bitrateBps')
    expect(messages.some((message) => message.type === 'tracks')).toBe(false)
    expect(messages.some((message) => message.type === 'trackLyrics')).toBe(false)
    expect(harness.writeArtwork).not.toHaveBeenCalled()
  })
})

describe('scan read strategy and consistency boundaries', () => {
  type KnownFile = LibraryScanWorkerInput['knownFiles'][number]
  const filePath = join(rootPath, 'song.flac')
  const audioStatCalls = () => harness.stat.mock.calls.filter(([path]) => path === filePath).length

  function reader(known: KnownFile | null = checkedFile(filePath)) {
    const failure = vi.fn()
    const artwork = new LibraryScanArtwork('C:\\IsolatedCache')
    return {
      failure,
      artwork,
      reader: new LibraryScanTrackReader(known ? [known] : [], artwork, failure),
    }
  }

  function strategyFile(strategy: string): KnownFile {
    const file = checkedFile(filePath)
    return {
      ...file,
      requiresFullMetadataRead: strategy === 'full',
      metadataCheckedMtimeMs: strategy === 'tags' ? null : file.metadataCheckedMtimeMs,
      lyricsCheckedMtimeMs: strategy === 'backfill' ? null : file.lyricsCheckedMtimeMs,
    }
  }

  it('skips a fully checked file without parsing or a second audio stat', async () => {
    const f = reader()
    expect(await f.reader.read(filePath)).toEqual({ kind: 'skip' })
    expect(harness.parseFile).not.toHaveBeenCalled()
    expect(audioStatCalls()).toBe(1)
    expect(f.failure).not.toHaveBeenCalled()
  })

  it.each([
    'new',
    'missing fingerprint',
    'changed size',
    'changed mtime',
    'changed ctime',
    'recovery',
  ])('fully reads a file with %s instead of taking a text-only path', async (scenario) => {
    let known: KnownFile | null = checkedFile(filePath)
    if (scenario === 'new') known = null
    else if (scenario === 'missing fingerprint') known.fileFingerprint = null
    else if (scenario === 'changed size') known.fileSize = 99
    else if (scenario === 'changed mtime') known.fileMtimeMs = 99
    else if (scenario === 'changed ctime')
      known.fileFingerprint = { ...known.fileFingerprint!, ctimeMs: 2 }
    else known.requiresFullMetadataRead = true
    const f = reader(known)
    expect(await f.reader.read(filePath)).toMatchObject({ kind: 'track' })
    expect(harness.parseFile).toHaveBeenCalledExactlyOnceWith(filePath, { duration: true })
    expect(audioStatCalls()).toBe(2)
    expect(f.failure).not.toHaveBeenCalled()
  })

  it.each([null, 'obsolete-parser'])(
    'backfills tags for parser version %s without overwriting technical metadata',
    async (version) => {
      const f = reader({ ...checkedFile(filePath), metadataParserVersion: version })
      const result = await f.reader.read(filePath)
      expect(result).toMatchObject({ kind: 'tags', lyricsPatch: null })
      expect(result.kind === 'tags' && result.patch).not.toHaveProperty('durationSeconds')
      expect(harness.parseFile).toHaveBeenCalledExactlyOnceWith(filePath, {
        duration: false,
        skipCovers: true,
      })
      expect(audioStatCalls()).toBe(2)
      expect(f.failure).not.toHaveBeenCalled()
    },
  )

  it.each(['full', 'tags', 'backfill'])(
    'rejects an audio change during %s and retries using the untouched known record',
    async (strategy) => {
      const known = strategyFile(strategy)
      const original = structuredClone(known)
      const f = reader(known)
      const statFile = harness.stat.getMockImplementation()!
      harness.parseFile.mockImplementationOnce(async () => {
        harness.stat.mockImplementation(async (path: string) => {
          const value = await statFile(path)
          return path === filePath ? { ...value, ctimeMs: 2 } : value
        })
        return metadata
      })
      expect(await f.reader.read(filePath)).toEqual({ kind: 'skip' })
      expect(f.failure).toHaveBeenCalledExactlyOnceWith(
        filePath,
        'Audio file changed while metadata was being read',
      )
      expect(known).toEqual(original)
      harness.stat.mockImplementation(statFile)
      expect(await f.reader.read(filePath)).toMatchObject({
        kind: strategy === 'full' ? 'track' : strategy === 'tags' ? 'tags' : 'patches',
      })
      expect(harness.parseFile).toHaveBeenCalledTimes(2)
    },
  )

  it.each(['full', 'tags', 'backfill'])(
    'checks directory artwork before the final audio fingerprint after %s',
    async (strategy) => {
      const f = reader({ ...strategyFile(strategy), artworkCheckedFingerprint: null })
      vi.spyOn(f.artwork, 'readArtwork').mockResolvedValue({
        artworkCacheKey: currentKey,
        directoryArtworkFingerprint: 'stale-directory-snapshot',
      })
      expect(await f.reader.read(filePath)).toEqual({ kind: 'skip' })
      expect(f.failure).toHaveBeenCalledExactlyOnceWith(
        filePath,
        'Directory artwork changed while being read',
      )
      expect(audioStatCalls()).toBe(1)
    },
  )

  it('falls back to artwork backfill when a directory fingerprint probe fails', async () => {
    const f = reader({ ...checkedFile(filePath), embeddedArtworkCacheKey: null })
    vi.spyOn(f.artwork, 'getDirectoryFingerprint').mockRejectedValue(new Error('Probe failed'))
    expect(await f.reader.read(filePath)).toMatchObject({ kind: 'patches' })
    expect(harness.parseFile).toHaveBeenCalledExactlyOnceWith(filePath, {
      duration: false,
      skipCovers: false,
    })
    expect(f.failure).not.toHaveBeenCalled()
  })

  it.each([true, false])(
    'uses a cached new track only when its full fingerprint matches: %s',
    async (matches) => {
      const initial = await reader(null).reader.read(filePath)
      if (initial.kind !== 'track') throw new Error('Expected a complete cache fixture')
      const cached = matches
        ? initial.track
        : {
            ...initial.track,
            fileFingerprint: { ...initial.track.fileFingerprint, ino: 2 },
          }
      harness.parseFile.mockClear()
      harness.stat.mockClear()
      const failure = vi.fn()
      const findCached = vi.fn(() => cached)
      const f = new LibraryScanTrackReader(
        [],
        new LibraryScanArtwork('C:\\IsolatedCache'),
        failure,
        findCached,
      )
      const result = await f.read(filePath)
      expect(result.kind).toBe('track')
      expect(findCached).toHaveBeenCalledExactlyOnceWith(filePath)
      if (matches) {
        expect(result.kind === 'track' && result.track).toBe(cached)
        expect(harness.parseFile).not.toHaveBeenCalled()
        expect(audioStatCalls()).toBe(1)
      } else {
        expect(harness.parseFile).toHaveBeenCalledExactlyOnceWith(filePath, { duration: true })
        expect(audioStatCalls()).toBe(2)
      }
      expect(failure).not.toHaveBeenCalled()
    },
  )
})

describe('per-file artwork priority', () => {
  it('shares simultaneous directory fingerprint probes and observes later file changes', async () => {
    let release!: (value: unknown) => void
    harness.stat.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = resolve
        }),
    )
    const artwork = new LibraryScanArtwork('C:\\IsolatedCache')
    const probes = Array.from({ length: 8 }, (_, i) =>
      artwork.getDirectoryFingerprint(join(rootPath, `${i}.flac`)),
    )
    expect(harness.stat).toHaveBeenCalledTimes(1)
    release({ size: 100, mtimeMs: 1, ctimeMs: 1, dev: 1, ino: 1 })
    const first = await Promise.all(probes)
    expect(new Set(first).size).toBe(1)
    harness.stat.mockResolvedValue({ size: 101, mtimeMs: 2, ctimeMs: 2, dev: 1, ino: 1 })
    expect(await artwork.getDirectoryFingerprint(join(rootPath, 'later.flac'))).not.toBe(first[0])
    expect(harness.stat).toHaveBeenCalledTimes(2)
  })
  const embeddedKey = `v2-${'b'.repeat(64)}.webp`
  const otherEmbeddedKey = `v2-${'c'.repeat(64)}.webp`
  const withPicture = (name: string): IAudioMetadata => ({
    ...metadata,
    common: { ...metadata.common, picture: [{ format: 'image/png', data: Buffer.from(name) }] },
  })

  function provideDirectoryCover() {
    const audioStat = harness.stat.getMockImplementation()!
    harness.stat.mockImplementation(async (path: string) =>
      path.endsWith('cover.jpg')
        ? { size: 15, mtimeMs: 1, ctimeMs: 1, dev: 1, ino: 2 }
        : audioStat(path),
    )
    harness.readFile.mockImplementation(async (filePath: string) => {
      if (filePath.endsWith('cover.jpg')) return Buffer.from('directory cover')
      throw missing()
    })
  }

  beforeEach(() => {
    harness.writeArtwork.mockImplementation(async (_dir, source) =>
      source.data.toString() === 'embedded'
        ? embeddedKey
        : source.data.toString() === 'other'
          ? otherEmbeddedKey
          : currentKey,
    )
  })

  it('uses each new file’s embedded picture even after a same-album directory fallback', async () => {
    const files = ['fallback.flac', 'embedded.flac', 'other.flac']
    provideDirectoryCover()
    harness.parseFile.mockImplementation(async (filePath: string) =>
      filePath.endsWith('embedded.flac')
        ? withPicture('embedded')
        : filePath.endsWith('other.flac')
          ? withPicture('other')
          : metadata,
    )
    const reader = new LibraryScanTrackReader(
      [],
      new LibraryScanArtwork('C:\\IsolatedCache'),
      vi.fn(),
    )
    const results: ReadTrackResult[] = []
    for (const file of files) results.push(await reader.read(join(rootPath, file)))
    expect(
      results.map((result) => result.kind === 'track' && result.track.artworkCacheKey),
    ).toEqual([currentKey, embeddedKey, otherEmbeddedKey])
    expect(harness.parseFile.mock.calls.every(([, options]) => !options.skipCovers)).toBe(true)
    expect(harness.readFile.mock.calls.filter(([path]) => path.endsWith('cover.jpg'))).toHaveLength(
      1,
    )
  })

  it('does not give a bare file another same-album file’s embedded artwork', async () => {
    harness.parseFile.mockResolvedValueOnce(withPicture('embedded')).mockResolvedValueOnce(metadata)
    const reader = new LibraryScanTrackReader(
      [],
      new LibraryScanArtwork('C:\\IsolatedCache'),
      vi.fn(),
    )
    expect(await reader.read(join(rootPath, 'first.flac'))).toMatchObject({
      kind: 'track',
      track: { artworkCacheKey: embeddedKey },
    })
    expect(await reader.read(join(rootPath, 'bare.flac'))).toMatchObject({
      kind: 'track',
      track: { artworkCacheKey: null },
    })
    expect(await reader.read(join(rootPath, 'also-bare.flac'))).toMatchObject({
      kind: 'track',
      track: { artworkCacheKey: null },
    })
    expect(harness.readFile.mock.calls.filter(([path]) => path.endsWith('cover.jpg'))).toHaveLength(
      0,
    )
    expect(harness.stat).toHaveBeenCalledWith(join(rootPath, 'cover.jpg'))
  })

  it('preserves the shared resolver’s null result when embedded conversion fails', async () => {
    provideDirectoryCover()
    const embedded = withPicture('embedded')
    harness.parseFile.mockResolvedValue(embedded)
    harness.writeArtwork.mockResolvedValue(null)
    const filePath = join(rootPath, 'song.flac')
    const reader = new LibraryScanTrackReader(
      [],
      new LibraryScanArtwork('C:\\IsolatedCache'),
      vi.fn(),
    )
    expect(await reader.read(filePath)).toMatchObject({
      kind: 'track',
      track: { artworkCacheKey: null },
    })
    expect(await resolveArtworkForFile(filePath, embedded, 'C:\\IsolatedCache')).toBeNull()
    expect(harness.readFile.mock.calls.some(([path]) => path.endsWith('cover.jpg'))).toBe(false)
  })

  it('deduplicates concurrent directory reads and conversions in one scan', async () => {
    provideDirectoryCover()
    harness.readdir.mockResolvedValue([entry('a.flac'), entry('b.flac'), entry('c.flac')])
    const messages = await scan()
    expect(
      messages.filter((message) => message.type === 'tracks').flatMap((message) => message.payload),
    ).toHaveLength(3)
    expect(harness.writeArtwork).toHaveBeenCalledTimes(1)
    expect(harness.readFile.mock.calls.filter(([path]) => path.endsWith('cover.jpg'))).toHaveLength(
      1,
    )
  })

  it.each([null, 'legacy.jpg'])(
    'reads embedded pictures during artwork backfill for %s even with a directory cover',
    async (key) => {
      provideDirectoryCover()
      harness.parseFile.mockResolvedValue(withPicture('embedded'))
      const filePath = join(rootPath, 'song.flac')
      const reader = new LibraryScanTrackReader(
        [{ ...knownFile(filePath), artworkCacheKey: key }],
        new LibraryScanArtwork('C:\\IsolatedCache'),
        vi.fn(),
      )
      expect(await reader.read(filePath)).toMatchObject({
        kind: 'patches',
        artworkPatch: { artworkCacheKey: embeddedKey },
        lyricsPatch: null,
      })
      expect(harness.parseFile).toHaveBeenCalledWith(filePath, {
        duration: false,
        skipCovers: false,
      })
      expect(harness.readFile.mock.calls.some(([path]) => path.endsWith('cover.jpg'))).toBe(false)
    },
  )

  it('keeps an unchanged file’s v2 artwork during lyrics backfill', async () => {
    provideDirectoryCover()
    harness.parseFile.mockResolvedValue(withPicture('embedded'))
    const filePath = join(rootPath, 'song.flac')
    const reader = new LibraryScanTrackReader(
      [
        {
          ...knownFile(filePath),
          artworkCheckedFingerprint: JSON.stringify([100, 100, 1, 1, 1]),
          embeddedArtworkCacheKey: currentKey,
          artworkCacheKey: currentKey,
          lyricsCheckedMtimeMs: null,
        },
      ],
      new LibraryScanArtwork('C:\\IsolatedCache'),
      vi.fn(),
    )
    expect(await reader.read(filePath)).toMatchObject({
      kind: 'patches',
      artworkPatch: { artworkCacheKey: currentKey },
      lyricsPatch: { filePath, lyricsCheckedMtimeMs: 100 },
    })
    expect(harness.parseFile).toHaveBeenCalledWith(filePath, { duration: false, skipCovers: true })
    expect(harness.writeArtwork).not.toHaveBeenCalled()
  })
})
