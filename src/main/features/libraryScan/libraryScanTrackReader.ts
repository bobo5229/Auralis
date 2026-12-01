import { stat } from 'node:fs/promises'
import type { Stats } from 'node:fs'
import { extname } from 'node:path'
import { parseAudioMetadata as parseFile } from '../metadata/parseAudioMetadata'
import { getMetadataParserVersion } from '../metadata/metadataParserVersion'
import { isCurrentArtworkCacheKey } from '@main/shared/artworkCachePolicy'
import {
  normalizeMetadata,
  normalizeIdentityText,
  buildMetadataSignature,
} from '../metadata/metadataNormalizer'
import {
  getLyricsSidecarFingerprint,
  readLyricsSnapshot,
  sameLyricsSidecarFingerprint,
} from '../metadata/resolveLyricsForFile'
import { LibraryScanArtwork } from './libraryScanArtwork'
import { readM4aTextMetadata } from './m4aTextTags'
import { hasSameScanFileFingerprint, scanFileFingerprint } from './libraryScanFileFingerprint'
import { encodeScanFileFingerprint } from '@shared/utils/trackFileFingerprint'
import { getDirectoryArtworkFingerprint } from '../artwork/directoryArtwork'
import type { FileMetadataSnapshot } from '@shared/types/trackMetadata'
import type {
  ScanFileFingerprint,
  ScannedTrackFile,
  ScannedTagPatch,
  ScannedLyricsPatch,
} from './libraryScanTypes'
import type { KnownTrackFile } from '@shared/types/trackFile'
import type { AlbumArtworkPatch } from '@shared/types/libraryScan'

export type ReadTrackResult =
  | { kind: 'track'; track: ScannedTrackFile }
  | { kind: 'tags'; patch: ScannedTagPatch; lyricsPatch: ScannedLyricsPatch | null }
  | { kind: 'artwork'; patch: AlbumArtworkPatch }
  | {
      kind: 'patches'
      artworkPatch: AlbumArtworkPatch | null
      lyricsPatch: ScannedLyricsPatch | null
    }
  | { kind: 'skip' }

interface ScanReadChecks {
  knownFile: KnownTrackFile | undefined
  fileUnchanged: boolean
  metadataChecked: boolean
  artworkChecked: boolean
  lyricsChecked: boolean
}
type ScanReadPlan =
  | { kind: 'skip' }
  | { kind: 'full' }
  | {
      kind: 'tags' | 'backfill'
      knownFile: KnownTrackFile
      needsLyricsBackfill: boolean
      needsArtworkBackfill: boolean
    }

function selectReadPlan(checks: ScanReadChecks): ScanReadPlan {
  const { knownFile, fileUnchanged, metadataChecked, artworkChecked, lyricsChecked } = checks
  // Historical recovery needs the complete parser even when the file is unchanged.
  if (!knownFile || !fileUnchanged || knownFile.requiresFullMetadataRead) return { kind: 'full' }
  if (metadataChecked && artworkChecked && lyricsChecked) return { kind: 'skip' }
  return {
    kind: metadataChecked ? 'backfill' : 'tags',
    knownFile,
    needsLyricsBackfill: !lyricsChecked,
    needsArtworkBackfill: !artworkChecked,
  }
}

export class LibraryScanTrackReader {
  private readonly findKnownFile: (filePath: string) => KnownTrackFile | undefined

  constructor(
    knownFiles: KnownTrackFile[] | ((filePath: string) => KnownTrackFile | undefined),
    private readonly artwork: LibraryScanArtwork,
    private readonly onFailure: (filePath: string, reason: string) => void,
    private readonly findCachedTrack?: (filePath: string) => ScannedTrackFile | undefined,
  ) {
    const files =
      typeof knownFiles === 'function'
        ? null
        : new Map(knownFiles.map((file) => [file.filePath, file]))
    this.findKnownFile = typeof knownFiles === 'function' ? knownFiles : (path) => files!.get(path)
  }

  async read(filePath: string): Promise<ReadTrackResult> {
    let fileStat: Stats
    try {
      fileStat = await stat(filePath)
    } catch (statError) {
      // File disappeared between readdir and stat — single-file failure, not fatal.
      this.onFailure(
        filePath,
        statError instanceof Error ? statError.message : 'Unable to stat file',
      )
      return { kind: 'skip' }
    }
    const knownFile = this.findKnownFile(filePath)
    if (!knownFile) {
      const cached = this.findCachedTrack?.(filePath)
      if (cached && hasSameScanFileFingerprint(fileStat, cached.fileFingerprint))
        return { kind: 'track', track: cached }
    }
    try {
      const plan = selectReadPlan(await this.collectReadChecks(filePath, fileStat, knownFile))
      if (plan.kind === 'skip') return { kind: 'skip' }
      const result = await this.executeReadPlan(filePath, fileStat, plan)
      await this.assertArtworkUnchanged(filePath, result)
      await this.assertUnchanged(filePath, fileStat)
      return result
    } catch (error) {
      this.onFailure(filePath, error instanceof Error ? error.message : 'Unable to parse metadata')
      // Leave failed reads unchecked so a later scan retries the required work.
      return { kind: 'skip' }
    }
  }

  private async collectReadChecks(
    filePath: string,
    fileStat: Stats,
    knownFile: KnownTrackFile | undefined,
  ): Promise<ScanReadChecks> {
    // Size/mtime alone cannot establish a baseline for legacy technical metadata.
    const fileUnchanged = Boolean(
      knownFile?.fileFingerprint &&
      knownFile.fileSize === Number(fileStat.size) &&
      knownFile.fileMtimeMs === Number(fileStat.mtimeMs) &&
      hasSameScanFileFingerprint(fileStat, knownFile.fileFingerprint),
    )
    const metadataChecked = Boolean(
      knownFile &&
      knownFile.metadataCheckedMtimeMs !== null &&
      knownFile.metadataCheckedMtimeMs === Number(fileStat.mtimeMs) &&
      knownFile.metadataParserVersion === getMetadataParserVersion(filePath),
    )
    const artworkChecked = await this.hasCheckedArtwork(filePath, fileStat, knownFile)
    // Sidecar fingerprints are independent; legacy rows require one backfill.
    const lyricsChecked = Boolean(
      knownFile?.lyricsCheckedMtimeMs === Number(fileStat.mtimeMs) &&
      sameLyricsSidecarFingerprint(
        knownFile.lyricsSidecarFingerprint,
        await getLyricsSidecarFingerprint(filePath),
      ),
    )
    return { knownFile, fileUnchanged, metadataChecked, artworkChecked, lyricsChecked }
  }

  private async hasCheckedArtwork(
    filePath: string,
    fileStat: Stats,
    knownFile: KnownTrackFile | undefined,
  ): Promise<boolean> {
    const checked =
      knownFile?.artworkCheckedFingerprint ===
      encodeScanFileFingerprint(scanFileFingerprint(fileStat))
    if (!checked || knownFile?.embeddedArtworkCacheKey) return checked
    try {
      return (
        knownFile?.directoryArtworkFingerprint ===
        (await this.artwork.getDirectoryFingerprint(filePath))
      )
    } catch {
      return false
    }
  }

  private executeReadPlan(
    filePath: string,
    fileStat: Stats,
    plan: Exclude<ScanReadPlan, { kind: 'skip' }>,
  ): Promise<ReadTrackResult> {
    if (plan.kind === 'full') return this.readFullTrack(filePath, fileStat)
    const { knownFile, needsLyricsBackfill, needsArtworkBackfill } = plan
    if (plan.kind === 'tags')
      return this.readUnchangedTags(
        filePath,
        fileStat,
        knownFile,
        needsLyricsBackfill,
        needsArtworkBackfill,
      )
    return this.readBackfill(
      filePath,
      fileStat,
      knownFile,
      needsLyricsBackfill,
      needsArtworkBackfill,
    )
  }

  private async assertUnchanged(filePath: string, expected: ScanFileFingerprint): Promise<void> {
    const after = await stat(filePath)
    if (!hasSameScanFileFingerprint(after, expected)) {
      throw new Error('Audio file changed while metadata was being read')
    }
  }

  private async assertArtworkUnchanged(filePath: string, result: ReadTrackResult): Promise<void> {
    const state: FileMetadataSnapshot | undefined =
      result.kind === 'track'
        ? result.track
        : result.kind === 'tags'
          ? result.patch
          : result.kind === 'artwork'
            ? result.patch
            : result.kind === 'patches'
              ? (result.artworkPatch ?? undefined)
              : undefined
    if (
      state?.directoryArtworkFingerprint !== undefined &&
      state.directoryArtworkFingerprint !== (await getDirectoryArtworkFingerprint(filePath))
    )
      throw new Error('Directory artwork changed while being read')
  }

  private async readUnchangedTags(
    filePath: string,
    fileStat: Stats,
    knownFile: KnownTrackFile,
    needsLyricsBackfill: boolean,
    needsArtworkBackfill: boolean,
  ): Promise<ReadTrackResult> {
    const { size: fileSize, mtimeMs: fileMtimeMs } = fileStat
    const carriedArtworkKey = isCurrentArtworkCacheKey(knownFile.artworkCacheKey)
      ? knownFile.artworkCacheKey
      : null

    const metadata =
      extname(filePath).toLowerCase() === '.m4a' && !needsArtworkBackfill
        ? await readM4aTextMetadata(filePath)
        : await parseFile(filePath, { duration: false, skipCovers: !needsArtworkBackfill })
    const normalized = normalizeMetadata(metadata, filePath)
    const identity = normalizeIdentityText(metadata)
    const artwork = needsArtworkBackfill
      ? await this.artwork.readArtwork(filePath, metadata)
      : { artworkCacheKey: carriedArtworkKey }

    let lyricsPatch: ScannedLyricsPatch | null = null
    if (needsLyricsBackfill) {
      const { lyrics, lyricsSidecarFingerprint } = await readLyricsSnapshot(filePath, metadata)
      lyricsPatch = {
        filePath,
        fileFingerprint: scanFileFingerprint(fileStat),
        lyricsText: lyrics?.text ?? null,
        lyricsFormat: lyrics?.format ?? null,
        lyricsCheckedMtimeMs: fileMtimeMs,
        lyricsSidecarFingerprint,
      }
    }

    return {
      kind: 'tags',
      lyricsPatch,
      patch: {
        filePath,
        fileTags: normalized.fileTags,
        ...artwork,
        fileFingerprint: scanFileFingerprint(fileStat),
        fileMtimeMs,
        title: normalized.title,
        artist: normalized.artist,
        album: normalized.album,
        albumArtist: normalized.albumArtist,
        trackNo: normalized.trackNo,
        discNo: normalized.discNo,
        year: normalized.year,
        releaseDate: normalized.releaseDate,
        copyright: normalized.copyright,
        composer: normalized.composer,
        genre: normalized.genre,
        isrc: identity.isrc,
        metadataSignature: buildMetadataSignature(
          identity,
          knownFile.durationSeconds ?? null,
          fileSize,
        ),
        metadataParserVersion: getMetadataParserVersion(filePath),
        artworkCacheKey: artwork.artworkCacheKey,
      },
    }
  }

  private async readFullTrack(filePath: string, fileStat: Stats): Promise<ReadTrackResult> {
    // A different track in the same album cannot establish whether this file embeds artwork.
    const metadata = await parseFile(filePath, { duration: true })
    return {
      kind: 'track',
      track: await this.createScannedTrack(filePath, fileStat, metadata),
    }
  }

  private async readBackfill(
    filePath: string,
    fileStat: Stats,
    knownFile: KnownTrackFile,
    needsLyricsBackfill: boolean,
    needsArtworkBackfill: boolean,
  ): Promise<ReadTrackResult> {
    let artworkPatch: AlbumArtworkPatch | null = null
    let lyricsPatch: ScannedLyricsPatch | null = null

    // Only this unchanged file's current key can skip embedded artwork parsing.
    const knownKey = knownFile.artworkCacheKey
    const skipCovers = !needsArtworkBackfill
    const metadata = await parseFile(filePath, { duration: false, skipCovers })

    if (needsLyricsBackfill) {
      const { lyrics, lyricsSidecarFingerprint } = await readLyricsSnapshot(filePath, metadata)
      lyricsPatch = {
        filePath,
        fileFingerprint: scanFileFingerprint(fileStat),
        lyricsText: lyrics?.text ?? null,
        lyricsFormat: lyrics?.format ?? null,
        lyricsCheckedMtimeMs: fileStat.mtimeMs,
        lyricsSidecarFingerprint,
      }
    }

    // Reuse only a CURRENT v2 key; legacy keys must be re-resolved so the
    // artwork cache is upgraded even when the audio file itself is unchanged.
    const artwork = skipCovers
      ? { artworkCacheKey: knownKey, artworkRead: { status: 'unread' as const } }
      : await this.artwork.readArtwork(filePath, metadata)
    const artworkCacheKey = artwork.artworkCacheKey

    if (!skipCovers || artworkCacheKey) {
      artworkPatch = {
        filePath,
        fileFingerprint: scanFileFingerprint(fileStat),
        ...artwork,
        album: knownFile.album || 'Unknown Album',
        artist: knownFile.albumArtist || 'Unknown Artist',
        artworkCacheKey,
      }
    }

    if (artworkPatch || lyricsPatch) {
      return {
        kind: 'patches',
        artworkPatch,
        lyricsPatch,
      }
    }

    return { kind: 'skip' }
  }

  private async createScannedTrack(
    filePath: string,
    fileStat: Stats,
    metadata: Awaited<ReturnType<typeof parseFile>>,
  ): Promise<ScannedTrackFile> {
    const normalized = normalizeMetadata(metadata, filePath)
    const artwork = await this.artwork.readArtwork(filePath, metadata)
    const { lyrics, lyricsSidecarFingerprint } = await readLyricsSnapshot(filePath, metadata)
    const identity = normalizeIdentityText(metadata)

    return {
      filePath,
      fileTags: normalized.fileTags,
      ...artwork,
      fileFingerprint: scanFileFingerprint(fileStat),
      metadataParserVersion: getMetadataParserVersion(filePath),
      fileSize: Number(fileStat.size),
      fileMtimeMs: Number(fileStat.mtimeMs),
      title: normalized.title,
      artist: normalized.artist,
      album: normalized.album,
      albumArtist: normalized.albumArtist,
      trackNo: normalized.trackNo,
      discNo: normalized.discNo,
      durationSeconds: normalized.durationSeconds,
      bitrateBps: normalized.bitrateBps,
      codec: normalized.codec,
      year: normalized.year,
      releaseDate: normalized.releaseDate,
      copyright: normalized.copyright,
      composer: normalized.composer,
      genre: normalized.genre,
      artworkCacheKey: artwork.artworkCacheKey,
      lyricsText: lyrics?.text ?? null,
      lyricsFormat: lyrics?.format ?? null,
      lyricsSidecarFingerprint,
      isrc: identity.isrc,
      metadataSignature: buildMetadataSignature(
        identity,
        normalized.durationSeconds,
        Number(fileStat.size),
      ),
    }
  }
}
