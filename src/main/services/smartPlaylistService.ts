import type { PlaylistMembership } from '@shared/types/playlistMembership'
import type { PlaylistChangedEvent } from '@shared/types/playlistEvents'
import type { TrackListItem } from '@shared/types/libraryScan'
import type {
  CreateSmartPlaylistResult,
  SmartPlaylist,
  SmartPlaylistDetail,
  SmartPlaylistRule,
  SmartPlaylistTrackCount,
  SmartPlaylistViewMode,
} from '@shared/types/smartPlaylist'
import { parseSmartPlaylistQuery } from '@shared/smartPlaylists/queryParser'
import {
  assertRecentAddedDays,
  DEFAULT_RECENT_ADDED_DAYS,
} from '@shared/smartPlaylists/recentAdded'
import {
  assertRecentFrequentDays,
  DEFAULT_RECENT_FREQUENT_DAYS,
  isPlayStatsRule,
  isRecentFrequentRule,
  resolveRecentFrequentDateRange,
} from '@shared/smartPlaylists/recentFrequent'
import { assertValidSmartPlaylistRule, normalizeRule, canonicalRule } from './smartPlaylistRules'
import {
  compileRule,
  parseTrackCreatedAt,
  sortRecentAddedTracks,
  isRecentAddedSmartPlaylist,
} from './smartPlaylistMatching'

export { assertValidSmartPlaylistRule } from './smartPlaylistRules'

import { SmartPlaylistRepository } from '@main/repositories/smartPlaylistRepository'
import { TrackRepository } from '@main/repositories/trackRepository'

export class SmartPlaylistService {
  /**
   * In-process catalog cache owned by its database revision.
   * Database revisions invalidate this cache before an immediate post-change refresh.
   */
  private trackListCache: { tracks: TrackListItem[]; revision: string } | null = null

  constructor(
    private readonly smartPlaylistRepository: SmartPlaylistRepository,
    private readonly trackRepository: TrackRepository,
    private readonly publishChange: (event: PlaylistChangedEvent) => void = () => {},
    private readonly loadCatalog?: () => TrackListItem[] | Promise<TrackListItem[]>,
  ) {}

  list(): SmartPlaylist[] {
    return this.smartPlaylistRepository.list()
  }

  listTrackCounts(): SmartPlaylistTrackCount[] {
    const playlists = this.smartPlaylistRepository.list()
    if (playlists.length === 0) this.clearTrackListCache()
    return this.countTracks(
      playlists,
      playlists.some(({ rule }) => !isPlayStatsRule(rule)) ? this.getTracksCached() : [],
    )
  }

  async listTrackCountsAsync(scope?: 'playStats'): Promise<SmartPlaylistTrackCount[]> {
    const playlists = this.smartPlaylistRepository.list()
    if (playlists.length === 0) {
      this.clearTrackListCache()
      return []
    }
    if (scope === 'playStats')
      return this.countTracks(
        playlists.filter(({ rule }) => isPlayStatsRule(rule)),
        [],
      )
    if (playlists.every(({ rule }) => isPlayStatsRule(rule))) return this.countTracks(playlists, [])
    const tracks = await this.loadTracksCached()
    return this.countTracks(this.smartPlaylistRepository.list(), tracks)
  }

  private countTracks(
    playlists: SmartPlaylist[],
    tracks: TrackListItem[],
  ): SmartPlaylistTrackCount[] {
    const now = new Date()
    const presetTracks = new Map<string, TrackListItem[]>()
    let lifetimeCount: number | undefined
    const countsByDays = new Map<number, number>()
    return playlists.map((playlist) => {
      const { rule } = playlist
      let trackCount: number
      if (!isPlayStatsRule(rule)) {
        trackCount = this.getPlaylistTracks(playlist, tracks, now, presetTracks).length
      } else if (rule.preset === 'mostListened') {
        lifetimeCount ??= this.smartPlaylistRepository.countMostListenedTracks()
        trackCount = lifetimeCount
      } else {
        let count = countsByDays.get(rule.days)
        if (count === undefined) {
          const { startDate, endDate } = resolveRecentFrequentDateRange(rule.days, now)
          count = this.smartPlaylistRepository.countPlayedTracksInRange(startDate, endDate)
          countsByDays.set(rule.days, count)
        }
        trackCount = count
      }
      return { playlistId: playlist.id, trackCount }
    })
  }

  async getDetailAsync(id: number): Promise<SmartPlaylistDetail | null> {
    if (!this.smartPlaylistRepository.getById(id)) return null
    const tracks = await this.loadTracksCached()
    const playlist = this.smartPlaylistRepository.getById(id)
    return playlist ? { playlist, tracks: this.getDetailTracks(playlist, tracks) } : null
  }

  async getMembership(id: number): Promise<PlaylistMembership<SmartPlaylist> | null> {
    if (!this.smartPlaylistRepository.getById(id)) return null
    for (let attempt = 0; attempt < 2; attempt++) {
      const tracks = await this.loadTracksCached()
      const cached = this.trackListCache
      if (!cached || cached.tracks !== tracks) continue
      const revision = cached.revision
      const playlist = this.smartPlaylistRepository.getById(id)
      if (!playlist) return null
      const trackIds = this.getDetailTracks(playlist, tracks).map((track) => track.id)
      if (this.trackRepository.getChangeToken() === revision)
        return { playlist, trackIds, libraryRevision: revision }
    }
    throw new Error('Library changed while resolving smart playlist membership')
  }

  private async loadTracksCached(): Promise<TrackListItem[]> {
    if (!this.loadCatalog) return this.getTracksCached()
    for (let attempt = 0; attempt < 2; attempt++) {
      const revision = this.trackRepository.getChangeToken()
      if (this.trackListCache?.revision === revision) return this.trackListCache.tracks
      const tracks = await this.loadCatalog()
      if (this.trackRepository.getChangeToken() === revision) {
        this.trackListCache = { tracks, revision }
        return tracks
      }
    }
    throw new Error('Library changed while loading smart playlist catalog')
  }

  getDetail(id: number): SmartPlaylistDetail | null {
    const playlist = this.smartPlaylistRepository.getById(id)
    if (!playlist) return null
    return { playlist, tracks: this.getDetailTracks(playlist, this.getTracksCached()) }
  }

  create(name: string, rule: SmartPlaylistRule): CreateSmartPlaylistResult {
    assertValidSmartPlaylistRule(rule)
    const normalizedRule = normalizeRule(rule)
    assertValidSmartPlaylistRule(normalizedRule)
    const canonical = canonicalRule(normalizedRule)
    const playlists = this.smartPlaylistRepository.list()
    const existing = playlists.find((playlist) => canonicalRule(playlist.rule) === canonical)

    if (existing) return { playlist: existing, created: false }

    const playlist = this.smartPlaylistRepository.create(
      this.getAvailableName(name, playlists),
      normalizedRule,
    )
    this.publishChange({ kind: 'smart', playlistId: playlist.id, reason: 'created' })
    return { playlist, created: true }
  }

  createFromQuery(query: string): CreateSmartPlaylistResult {
    const expression = parseSmartPlaylistQuery(query)
    const playlists = this.smartPlaylistRepository.list()
    return this.create(this.getAvailableManualName(playlists), { expression })
  }

  createRecentAdded(
    days = DEFAULT_RECENT_ADDED_DAYS,
    defaultName = '最近添加',
  ): CreateSmartPlaylistResult {
    return this.create(defaultName, { preset: 'recentAdded', days })
  }

  updateRecentAddedDays(id: number, days: number): SmartPlaylist | null {
    assertRecentAddedDays(days)
    const playlist = this.smartPlaylistRepository.getById(id)
    if (!playlist) return null
    if (!('preset' in playlist.rule) || playlist.rule.preset !== 'recentAdded') {
      throw new Error('仅最近添加歌单支持修改此时间范围')
    }
    const updated = this.smartPlaylistRepository.updateRule(id, { preset: 'recentAdded', days })
    if (updated) this.publishChange({ kind: 'smart', playlistId: id, reason: 'rule-updated' })
    return updated
  }

  createRecentFrequent(days = DEFAULT_RECENT_FREQUENT_DAYS): CreateSmartPlaylistResult {
    return this.create('最近常听', { preset: 'recentFrequent', days })
  }

  updateRecentFrequentDays(id: number, days: number): SmartPlaylist | null {
    assertRecentFrequentDays(days)
    const playlist = this.smartPlaylistRepository.getById(id)
    if (!playlist) return null
    if (!isRecentFrequentRule(playlist.rule)) {
      throw new Error('仅最近常听歌单支持修改时间范围')
    }
    const updated = this.smartPlaylistRepository.updateRule(id, { preset: 'recentFrequent', days })
    if (updated) this.publishChange({ kind: 'smart', playlistId: id, reason: 'rule-updated' })
    return updated
  }

  private getDetailTracks(playlist: SmartPlaylist, tracks: TrackListItem[]): TrackListItem[] {
    const selected = this.getPlaylistTracks(playlist, tracks, new Date())
    return isRecentAddedSmartPlaylist(playlist) ? sortRecentAddedTracks(selected) : selected
  }

  private getPlaylistTracks(
    playlist: SmartPlaylist,
    tracks: TrackListItem[],
    now: Date,
    presetTracks = new Map<string, TrackListItem[]>(),
  ): TrackListItem[] {
    if (!('preset' in playlist.rule)) {
      return tracks.filter(compileRule(playlist.rule, now.getTime()))
    }
    const rule = playlist.rule
    const key = canonicalRule(rule)
    const cached = presetTracks.get(key)
    if (cached) return cached
    if (rule.preset === 'recentAdded') {
      const end = now.getTime()
      const start = end - rule.days * 86_400_000
      const result = sortRecentAddedTracks(
        tracks.filter((track) => {
          const added = parseTrackCreatedAt(track.createdAt)
          return added >= start && added <= end
        }),
      )
      presetTracks.set(key, result)
      return result
    }
    let ids: number[]
    if (rule.preset === 'mostListened') {
      ids = this.smartPlaylistRepository.getMostListenedTrackIds()
    } else {
      const { startDate, endDate } = resolveRecentFrequentDateRange(rule.days, now)
      ids =
        rule.preset === 'recentPlayed'
          ? this.smartPlaylistRepository.getRecentPlayedTrackIds(startDate, endDate)
          : this.smartPlaylistRepository.getRecentFrequentTrackIds(startDate, endDate)
    }
    const byId = new Map(tracks.map((track) => [track.id, track]))
    const result = ids.flatMap((id) => {
      const track = byId.get(id)
      return track ? [track] : []
    })
    presetTracks.set(key, result)
    return result
  }

  /** Release the retained catalog when there are no consumers. */
  clearTrackListCache(): void {
    this.trackListCache = null
  }

  /**
   * Synchronous domain callers share the same revision cache as the asynchronous IPC reader.
   */
  private getTracksCached(): TrackListItem[] {
    const revision = this.trackRepository.getChangeToken()
    if (this.trackListCache && this.trackListCache.revision === revision) {
      return this.trackListCache.tracks
    }

    const tracks = this.trackRepository.getAll()
    this.trackListCache = {
      tracks,
      revision,
    }
    return tracks
  }

  rename(id: number, name: string): SmartPlaylist | null {
    const playlist = this.smartPlaylistRepository.getById(id)
    if (!playlist) return null

    const others = this.smartPlaylistRepository.list().filter((item) => item.id !== id)
    const renamed = this.smartPlaylistRepository.rename(id, this.getAvailableName(name, others))
    if (renamed) this.publishChange({ kind: 'smart', playlistId: id, reason: 'renamed' })
    return renamed
  }

  updateViewMode(id: number, viewMode: SmartPlaylistViewMode): SmartPlaylist | null {
    const playlist = this.smartPlaylistRepository.updateViewMode(id, viewMode)
    if (playlist) this.publishChange({ kind: 'smart', playlistId: id, reason: 'view-mode-updated' })
    return playlist
  }

  delete(id: number): boolean {
    const deleted = this.smartPlaylistRepository.delete(id)
    if (deleted) this.publishChange({ kind: 'smart', playlistId: id, reason: 'deleted' })
    return deleted
  }

  reorder(ids: number[]): SmartPlaylist[] {
    const existing = this.smartPlaylistRepository.list()
    const existingIds = new Set(existing.map((playlist) => playlist.id))
    const uniqueIds = new Set(ids)

    if (
      ids.length !== existing.length ||
      uniqueIds.size !== ids.length ||
      ids.some((id) => !existingIds.has(id))
    ) {
      return existing
    }

    const reordered = this.smartPlaylistRepository.reorder(ids)
    this.publishChange({ kind: 'collection', reason: 'reordered' })
    return reordered
  }

  private getAvailableName(name: string, playlists: SmartPlaylist[]): string {
    const baseName = name.trim()
    const names = new Set(playlists.map((playlist) => playlist.name.trim().toLocaleLowerCase()))
    if (!names.has(baseName.toLocaleLowerCase())) return baseName

    let suffix = 2
    while (names.has(`${baseName} (${suffix})`.toLocaleLowerCase())) suffix += 1
    return `${baseName} (${suffix})`
  }

  private getAvailableManualName(playlists: SmartPlaylist[]): string {
    const names = new Set(playlists.map((playlist) => playlist.name.trim().toLocaleLowerCase()))
    let suffix = 1
    while (names.has(`智能歌单${suffix}`.toLocaleLowerCase())) suffix += 1
    return `智能歌单${suffix}`
  }
}
