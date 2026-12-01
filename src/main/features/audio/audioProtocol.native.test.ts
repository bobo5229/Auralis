import { mkdtemp, mkdir, rm, writeFile, stat } from 'node:fs/promises'
import { AUDIO_FILE_SIZE_HEADER, AUDIO_FILE_MTIME_HEADER } from '@shared/types/audioDecode'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createAudioProtocolHandler, type AudioProtocolResolver } from './audioProtocol'
import { DatabaseWriteAdmission } from '@main/database/databaseWriteAdmission'
import type { Stats } from 'node:fs'

vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>()
  return { ...fs, stat: vi.fn(fs.stat) }
})

const tempDirs: string[] = []

async function createFixture(): Promise<{ root: string; filePath: string }> {
  const root = await mkdtemp(join(tmpdir(), 'auralis-audio-protocol-'))
  tempDirs.push(root)
  const filePath = join(root, 'track.mp3')
  await writeFile(filePath, '0123456789')
  return { root, filePath }
}

function resolver(
  filePath: string | null,
  roots: string[],
  onFileMissing?: AudioProtocolResolver['onFileMissing'],
): AudioProtocolResolver {
  return {
    getFilePathByTrackId: () => filePath,
    getLibraryRootPaths: () => roots,
    onFileMissing,
  }
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

describe('audio protocol handler', () => {
  it.each(['restored', 'relocated', 'root-removed', 'still-missing'] as const)(
    'serves the first request across startup recovery only for its current file (%s)',
    async (outcome) => {
      const { root, filePath } = await createFixture()
      const pendingPath = join(root, 'pending.mp3')
      const absence = await stat(pendingPath).catch((error: NodeJS.ErrnoException) => error)
      expect(absence).toMatchObject({ code: 'ENOENT' })
      const firstStat = Promise.withResolvers<Stats>()
      vi.mocked(stat).mockReturnValueOnce(firstStat.promise as ReturnType<typeof stat>)
      const recovery = Promise.withResolvers<boolean>()
      let pending: Promise<boolean> | undefined = recovery.promise
      const onFileMissing = vi.fn()
      const getPath = vi.fn((id: number) => (id === 1 ? pendingPath : filePath))
      const getRoots = vi.fn(() => [root])
      const handler = createAudioProtocolHandler({
        getFilePathByTrackId: getPath,
        getLibraryRootPaths: getRoots,
        onFileMissing,
        pendingFileRecovery: () => pending,
      })
      const response = handler(new Request('auralis-audio://track/1'))
      const healthy = await handler(new Request('auralis-audio://track/2'))
      expect(await healthy.text()).toBe('0123456789')
      if (outcome !== 'still-missing') await writeFile(pendingPath, 'restored audio')
      if (outcome === 'relocated') getPath.mockReturnValue(filePath)
      if (outcome === 'root-removed') getRoots.mockReturnValue([])
      pending = undefined
      recovery.resolve(true)
      firstStat.reject(absence)
      const result = await response
      expect(result.status).toBe(outcome === 'restored' ? 200 : 404)
      expect(await result.text()).toBe(outcome === 'restored' ? 'restored audio' : '')
      expect(onFileMissing).toHaveBeenCalledTimes(outcome === 'still-missing' ? 1 : 0)
    },
  )

  it('rejects a stale decode fingerprint before returning the body', async () => {
    const { root, filePath } = await createFixture()
    const info = await stat(filePath)
    const handler = createAudioProtocolHandler(resolver(filePath, [root]))
    const headers = {
      [AUDIO_FILE_SIZE_HEADER]: String(info.size),
      [AUDIO_FILE_MTIME_HEADER]: String(info.mtimeMs),
    }
    const preflight = await handler(new Request('auralis-audio://track/1', { method: 'OPTIONS' }))
    expect(preflight.status).toBe(204)
    expect(preflight.headers.get('Access-Control-Allow-Headers')).toContain(AUDIO_FILE_MTIME_HEADER)
    const response = await handler(new Request('auralis-audio://track/1', { headers }))
    expect(response.status).toBe(200)
    await response.arrayBuffer()
    await writeFile(filePath, 'changed contents')
    const stale = await handler(new Request('auralis-audio://track/1', { headers }))
    expect(stale.status).toBe(412)
    expect(await stale.text()).toBe('')
  })
  it('rejects invalid hosts, paths, and unsupported extensions', async () => {
    const handler = createAudioProtocolHandler(resolver('C:\\Music\\track.txt', ['C:\\Music']))

    expect((await handler(new Request('auralis-audio://other/1'))).status).toBe(400)
    expect((await handler(new Request('auralis-audio://track/not-an-id'))).status).toBe(400)
    expect((await handler(new Request('auralis-audio://track/1'))).status).toBe(415)
  })

  it('rejects files outside every configured library root', async () => {
    const { root } = await createFixture()
    const handler = createAudioProtocolHandler(resolver(join(root, '..', 'outside.mp3'), [root]))

    expect((await handler(new Request('auralis-audio://track/1'))).status).toBe(403)
  })

  it('reports missing files after path authorization', async () => {
    const { root } = await createFixture()
    const missingPath = join(root, 'missing.mp3')
    const onFileMissing = vi.fn()
    const handler = createAudioProtocolHandler(resolver(missingPath, [root], onFileMissing))

    expect((await handler(new Request('auralis-audio://track/7'))).status).toBe(404)
    expect(onFileMissing).toHaveBeenCalledWith(7, missingPath)
  })

  it('waits for missing-file admission and reports temporary overload as 503', async () => {
    const { root } = await createFixture()
    const gate = new DatabaseWriteAdmission(1, 20)
    const lease = await gate.acquireExclusive()
    const mark = vi.fn()
    const handler = createAudioProtocolHandler(
      resolver(join(root, 'missing.mp3'), [root], () => gate.runWrite(mark)),
    )
    const response = await handler(new Request('auralis-audio://track/7'))
    expect(response.status).toBe(503)
    lease.release()
    expect(mark).not.toHaveBeenCalled()
  })

  it('returns byte ranges with media headers', async () => {
    const { root, filePath } = await createFixture()
    const handler = createAudioProtocolHandler(resolver(filePath, [root]))
    const response = await handler(
      new Request('auralis-audio://track/1', { headers: { Range: 'bytes=2-5' } }),
    )

    expect(response.status).toBe(206)
    expect(response.headers.get('Content-Range')).toBe('bytes 2-5/10')
    expect(response.headers.get('Content-Length')).toBe('4')
    expect(Buffer.from(await response.arrayBuffer()).toString('utf-8')).toBe('2345')
  })

  it('returns 416 for ranges beyond the end of the file', async () => {
    const { root, filePath } = await createFixture()
    const handler = createAudioProtocolHandler(resolver(filePath, [root]))
    const response = await handler(
      new Request('auralis-audio://track/1', { headers: { Range: 'bytes=10-' } }),
    )

    expect(response.status).toBe(416)
    expect(response.headers.get('Content-Range')).toBe('bytes */10')
  })

  it('rejects directories even when their names use an audio extension', async () => {
    const { root } = await createFixture()
    const directoryPath = join(root, 'folder.mp3')
    await mkdir(directoryPath)
    const onFileMissing = vi.fn()
    const handler = createAudioProtocolHandler(resolver(directoryPath, [root], onFileMissing))

    expect((await handler(new Request('auralis-audio://track/9'))).status).toBe(404)
    expect(onFileMissing).toHaveBeenCalledWith(9, directoryPath)
  })
})
