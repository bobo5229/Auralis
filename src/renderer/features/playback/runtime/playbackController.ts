import { ListeningProgressTracker } from '../core/listeningProgressTracker'
import { reactive, readonly, ref, type DeepReadonly, type Ref } from 'vue'
import type { PlaybackMode, PlaybackState, PlaybackTrack } from '../types'
import type {
  PlaybackAudioCallbacks,
  PlaybackAudioRuntime,
  PlaybackSource,
} from '../audio/playbackAudioRuntime'
import {
  EffectivePlayTracker,
  PLAYBACK_STATISTICS_SHUTDOWN_TIMEOUT_MS,
} from '../core/effectivePlayTracker'
import { PlaybackNavigationSession } from '../core/playbackNavigationSession'
import { createMissingTrackFilter } from '../core/playbackQueueState'
import { getAlbumIdentity } from '../core/playbackAlbumIdentity'
import { getAlbumKey } from '../core/playbackTransitionPlanner'
import type {
  PlaybackAdvanceDecision,
  PlaybackAdvanceTrigger,
  PlaybackTransitionPlan,
  PlaybackTransitionSource,
} from '../core/playbackTransitionPlanner'
import { createPlaybackRequestGate, type PlaybackRequestToken } from '../utils/playbackRequestGate'
import { createPlaybackRequestLifecycle } from './playbackRequestLifecycle'
import { createGaplessPlaybackSession } from './gaplessPlaybackSession'
import { createPlaybackDataOwner } from './playbackDataOwner'
import { createPlaybackPreferences } from './playbackPreferences'
import { createPlaybackMetadataSync } from './playbackMetadataSync'
import type { PlaybackDependencies } from './playbackDependencies'

const VOLUME_KEY = 'auralis-volume'

function clampVolume(value: number): number {
  return Math.min(1, Math.max(0, value))
}

export interface PlaybackQueueSession {
  readonly id: number
  readonly source: 'cd' | 'default'
}

export interface PlayTrackFromQueueOptions {
  source?: 'cd'
  /** Notify the initiating surface only when its current request fails to start. */
  onStartError?: () => void
  shufflePool?: readonly PlaybackTrack[]
  shuffleCycle?: boolean
  playbackMode?: PlaybackMode
  replaceHistory?: boolean
}

export interface ReplaceCurrentPlaybackQueueOptions {
  expectedSessionId: number
  expectedTrackId: number
  expectedQueueTrackIds: readonly number[]
  queue: readonly PlaybackTrack[]
  playbackMode: PlaybackMode
  shufflePool?: readonly PlaybackTrack[]
  shuffleCycle?: boolean
}

export interface PlaybackPublicApi {
  readonly state: DeepReadonly<PlaybackState>
  readonly queueSession: Readonly<Ref<PlaybackQueueSession | null>>
  /** Changes on explicit transport/queue commands, independently of natural playback updates. */
  readonly commandRevision: Readonly<Ref<number>>
  readonly gaplessPlaybackEnabled: Readonly<Ref<boolean>>
  readonly skipDigitalSilenceEnabled: Readonly<Ref<boolean>>
  readonly softTransitionEnabled: Readonly<Ref<boolean>>
  readonly softTransitionDurationSeconds: Readonly<Ref<number>>
  readonly effectivePlayThresholdPercent: Readonly<Ref<number>>
  readonly isPlaybackPending: Readonly<Ref<boolean>>
  playTrackFromQueue(
    queue: readonly PlaybackTrack[],
    trackId: number,
    options?: PlayTrackFromQueueOptions,
  ): Promise<void>
  replaceCurrentPlaybackQueue(options: ReplaceCurrentPlaybackQueueOptions): boolean
  playTrackInCurrentQueue(trackId: number): Promise<void>
  insertTrackAfterCurrent(track: PlaybackTrack): void
  insertTracksAfterCurrent(tracks: readonly PlaybackTrack[]): void
  setPlaybackMode(mode: PlaybackMode): void
  setGaplessPlaybackEnabled(enabled: boolean): void
  setSkipDigitalSilenceEnabled(enabled: boolean): void
  setSoftTransitionEnabled(enabled: boolean): void
  setSoftTransitionDurationSeconds(seconds: number): void
  setEffectivePlayThresholdPercent(percent: number): void
  togglePlayPause(): Promise<void>
  play(): Promise<void>
  pause(): void
  playPrevious(): Promise<void>
  playNext(): Promise<void>
  seekByRatio(ratio: number): void
  seekTo(time: number): void
  setVolume(volume: number): void
  toggleMute(): void
  clearError(): void
}

export interface PlaybackController {
  readonly api: PlaybackPublicApi
  dispose(): void
}

export function createPlaybackController(deps: PlaybackDependencies): PlaybackController {
  function readPersistedVolume(): number {
    const raw = deps.storage.getItem(VOLUME_KEY)
    if (!raw) return 0.8
    const num = Number(raw)
    return Number.isFinite(num) && num >= 0 && num <= 1 ? num : 0.8
  }

  const preferences = createPlaybackPreferences(deps.storage, deps.diagnostics)
  const {
    gaplessPlaybackEnabled,
    skipDigitalSilenceEnabled,
    softTransitionEnabled,
    softTransitionDurationSeconds,
    effectivePlayThresholdPercent,
  } = preferences
  const playbackRequests = createPlaybackRequestLifecycle()
  const seekRequests = createPlaybackRequestGate()
  const navigationSession = new PlaybackNavigationSession()
  const { track: playbackTrack, queue: playbackQueue } = createPlaybackDataOwner()
  function preparePlaybackPlan(plan: PlaybackTransitionPlan): PlaybackTransitionPlan {
    plan.track = playbackTrack(plan.track)
    plan.queue = playbackQueue(plan.queue)
    if (plan.nextAlbumShuffleContext) {
      plan.nextAlbumShuffleContext = {
        ...plan.nextAlbumShuffleContext,
        tracks: playbackQueue(plan.nextAlbumShuffleContext.tracks),
      }
    }
    return plan
  }
  const queueSession = ref<PlaybackQueueSession | null>(null)
  const commandRevision = ref(0)
  let nextQueueSessionId = 0

  const transitionSource: PlaybackTransitionSource = {
    getRandomTrack: (excludeTrackId) => deps.getRandomTrack(excludeTrackId),
    getAlbumTracks: (albumKey) => deps.getAlbumTracks(albumKey),
    getRandomAlbumTracks: (excludeAlbumKey) => deps.getRandomAlbumTracks(excludeAlbumKey),
  }

  const state = reactive<PlaybackState>({
    queue: [],
    currentIndex: -1,
    currentTrack: null,
    currentTrackId: null,
    playbackMode: 'repeat-all',
    isPlaying: false,
    isMuted: false,
    currentTime: 0,
    duration: 0,
    volume: readPersistedVolume(),
    error: null,
  })

  let lastAudibleVolume = state.volume > 0 ? state.volume : 0.8
  let isDisposed = false
  let pausedByUser = false
  let audioBuffering = false
  const missingTrackIds = new Set<number>()
  let removeMissing = createMissingTrackFilter(missingTrackIds, playbackQueue)

  function setPlaybackError(err: unknown): void {
    seekRequests.invalidate()
    effectivePlayTracker.setPlaying(false)
    listeningProgress?.setPlaying(false)
    state.isPlaying = false
    state.error = err instanceof Error ? err.message : String(err)
  }

  const audioCallbacks: PlaybackAudioCallbacks = {
    onTimeUpdate: ({ currentTime, duration }) => {
      state.currentTime = currentTime
      state.duration = duration
      effectivePlayTracker.updateDuration()
    },
    onDurationChange: (duration) => {
      state.duration = duration
      effectivePlayTracker.updateDuration()
    },
    onPlayingChange: (isPlaying) => {
      const recoveredFromBuffering = audioBuffering && isPlaying
      state.isPlaying = isPlaying && !pausedByUser
      effectivePlayTracker.setPlaying(state.isPlaying)
      listeningProgress?.setPlaying(state.isPlaying)
      if (recoveredFromBuffering && state.currentTrackId !== null) {
        void gaplessSession.refresh(state.currentTrackId)
      }
    },
    onEnded: (nextTrackId) => {
      void commitBoundary(nextTrackId).catch(setPlaybackError)
    },
    onError: (error) => {
      playbackRequests.notifyStartError()
      seekRequests.invalidate()
      effectivePlayTracker.end()
      listeningProgress?.end()
      audioRuntime.clear()
      state.isPlaying = false
      state.error = `Audio error: ${error.detail}`
      deps.diagnostics.error({
        scope: 'playback.audio',
        message: 'Audio playback failed',
        context: {
          trackId: state.currentTrackId,
          errorCode: error.errorCode,
          errorDetail: error.detail,
          networkState: error.networkState,
          readyState: error.readyState,
        },
      })
    },
    onSeeking: () => {
      effectivePlayTracker.beginSeekingWithFallback()
      listeningProgress?.beginSeekingWithFallback()
    },
    onSeeked: () => {
      effectivePlayTracker.endSeeking()
      listeningProgress?.endSeeking()
    },
    onBufferingChange: (buffering) => {
      audioBuffering = buffering
      effectivePlayTracker.setBuffering(buffering)
      listeningProgress?.setBuffering(buffering)
    },
  }
  const audioRuntime: PlaybackAudioRuntime = deps.createAudioRuntime(audioCallbacks)

  audioRuntime.setVolume(state.volume, state.isMuted)

  const listeningProgress =
    deps.getListeningEpoch && deps.recordListeningProgress
      ? new ListeningProgressTracker({
          getEpoch: deps.getListeningEpoch,
          record: deps.recordListeningProgress,
          snapshot: () => {
            const snapshot = audioRuntime.getSnapshot()
            return {
              trackId: snapshot.trackId,
              position: snapshot.currentTime,
              duration: snapshot.duration,
              playing: snapshot.isPlaying,
              hasData: snapshot.hasCurrentData,
            }
          },
          onError: (cause) =>
            deps.diagnostics.warn({
              scope: 'playback.achievements',
              message: 'Failed to record listening evidence',
              cause,
            }),
        })
      : undefined
  const effectivePlayTracker = new EffectivePlayTracker({
    getThresholdPercent: () => effectivePlayThresholdPercent.value,
    isPlaybackCountable: (trackId) => {
      if (trackId !== state.currentTrackId) return false
      const snapshot = audioRuntime.getSnapshot()
      return snapshot.trackId === trackId && snapshot.isPlaying && snapshot.hasCurrentData
    },
    getDurationSeconds: () => {
      const snapshot = audioRuntime.getSnapshot()
      const audioDuration = snapshot.duration
      const trackDuration =
        state.currentTrack?.durationSeconds &&
        Number.isFinite(state.currentTrack.durationSeconds) &&
        state.currentTrack.durationSeconds > 0
          ? state.currentTrack.durationSeconds
          : 0

      return Number.isFinite(audioDuration) && audioDuration > 0
        ? audioDuration
        : trackDuration || null
    },
    recordEffectivePlay: (payload) => deps.recordEffectivePlay(payload),
    onRecordError: (error) => {
      deps.diagnostics.warn({
        scope: 'playback.statistics',
        message: 'Failed to record play count',
        cause: error,
      })
    },
  })

  function getQueueContainingCurrentTrack(track: PlaybackTrack): PlaybackTrack[] {
    return state.queue.some((queuedTrack) => queuedTrack.id === track.id) ? state.queue : [track]
  }

  function commitCurrentTrack(
    track: PlaybackTrack,
    queue: readonly PlaybackTrack[],
    duration: number,
    index = queue.findIndex((item) => item.id === track.id),
  ): void {
    seekRequests.invalidate()
    audioBuffering = false
    state.queue = playbackQueue(queue)
    state.currentIndex = index
    state.currentTrack = playbackTrack(track)
    state.currentTrackId = track.id
    state.currentTime = 0
    state.duration = duration
    state.error = null
  }

  function applyTransitionPlan(plan: PlaybackTransitionPlan): void {
    navigationSession.applyPlan(plan, state.currentTrack, state.queue)
    commitCurrentTrack(plan.track, plan.queue, audioRuntime.getSnapshot().duration)
    effectivePlayTracker.start(plan.track.id)
    listeningProgress?.start(plan.track.id)
  }

  function resolveNavigationAdvance(trigger: PlaybackAdvanceTrigger, isCurrent: () => boolean) {
    return state.playbackMode === 'album-shuffle'
      ? resolveAlbumAdvance(trigger, isCurrent)
      : navigationSession.resolveAdvance(state, transitionSource, trigger)
  }

  async function resolveAlbumAdvance(
    trigger: PlaybackAdvanceTrigger,
    isCurrent: () => boolean,
  ): Promise<PlaybackAdvanceDecision> {
    while (isCurrent()) {
      const pending = metadataSync.pendingRefresh()
      if (pending) {
        await pending
        continue
      }
      const revision = navigationSession.albumGroupingRevision
      let deferredAlbumSelection = false
      const canSelectAlbum = () => {
        deferredAlbumSelection = metadataSync.hasPendingRefresh()
        return (
          isCurrent() &&
          revision === navigationSession.albumGroupingRevision &&
          !deferredAlbumSelection
        )
      }
      let decision: PlaybackAdvanceDecision | { kind: 'error'; cause: unknown }
      try {
        decision = await navigationSession.resolveAdvance(
          state,
          transitionSource,
          trigger,
          Math.random,
          canSelectAlbum,
        )
      } catch (cause) {
        decision = { kind: 'error', cause }
      }
      // Keep an already chosen song on display-only edits. A changed grouping
      // requires a new lookup after the refreshed copies are available.
      while (isCurrent() && metadataSync.hasPendingRefresh()) await metadataSync.pendingRefresh()
      if (!isCurrent()) break
      if (deferredAlbumSelection || revision !== navigationSession.albumGroupingRevision) continue
      if (decision.kind === 'error') throw decision.cause
      return decision
    }
    return { kind: 'noop' }
  }

  async function resolveTransitionPlan(
    fromTrackId: number,
    isCurrent: () => boolean,
  ): Promise<PlaybackTransitionPlan | null> {
    if (state.currentTrackId !== fromTrackId) return null
    const decision = await resolveNavigationAdvance('gapless-prefetch', isCurrent)
    return decision.kind === 'play' ? preparePlaybackPlan(decision.plan) : null
  }

  const gaplessSession = createGaplessPlaybackSession({
    audio: audioRuntime,
    getPlayback: () => ({
      currentTrackId: state.currentTrackId,
      currentTrack: state.currentTrack,
      paused: pausedByUser,
    }),
    getSettings: () => ({
      enabled: gaplessPlaybackEnabled.value,
      skipDigitalSilence: skipDigitalSilenceEnabled.value,
      softTransition: softTransitionEnabled.value,
      softTransitionDurationSeconds: softTransitionDurationSeconds.value,
    }),
    resolvePlan: resolveTransitionPlan,
    filterPlan: filterMissingFromPlan,
  })

  function invalidateNavigationDecision(resetContext = false): void {
    gaplessSession.navigationChanged(resetContext)
    playbackRequests.invalidatePlanning()
    gaplessSession.cancelPreload()
  }

  async function commitBoundary(nextTrackId: number | null): Promise<void> {
    const boundary = gaplessSession.acceptBoundary(nextTrackId)
    if (boundary.kind === 'ignore') return
    effectivePlayTracker.end(true)
    listeningProgress?.finish(state.duration)
    seekRequests.invalidate()
    if (boundary.kind === 'entered') {
      if (missingTrackIds.has(boundary.plan.track.id)) {
        stopMissingCurrentTrack()
        return
      }
      playbackRequests.invalidate()
      const plan = !boundary.navigationStale
        ? filterMissingFromPlan(boundary.plan)
        : navigationSession.rebaseEnteredPlan(
            filterMissingFromPlan(boundary.plan) ?? boundary.plan,
            {
              queue: state.queue,
              currentIndex: state.currentIndex,
              currentTrackId: state.currentTrackId,
              currentTrack: state.currentTrack,
              playbackMode: state.playbackMode,
            },
            !boundary.contextStale,
          )
      if (!plan) return
      applyTransitionPlan(plan)
      if (!pausedByUser) void gaplessSession.refresh(plan.track.id)
      return
    }
    state.isPlaying = false
    if (pausedByUser) return
    await advanceTrack('natural-ended')
  }

  // --- Internal track switch ---

  async function playTrackFromResolvedQueue(
    queue: readonly PlaybackTrack[],
    trackId: number,
    options?: {
      knownIndex?: number
      recordHistory?: boolean
      onStartError?: () => void
      resetShuffleContext?: { shufflePool?: PlaybackTrack[]; shuffleCycle?: boolean }
    },
    requestToken?: PlaybackRequestToken,
  ): Promise<void> {
    const known = options?.knownIndex
    const index =
      known !== undefined && queue[known]?.id === trackId
        ? known
        : queue.findIndex((t) => t.id === trackId)
    if (index === -1) return
    const pendingToken = requestToken ?? playbackRequests.begin('loading', options?.onStartError)
    if (!playbackRequests.transition(pendingToken, 'loading')) return
    pausedByUser = false

    try {
      gaplessSession.endAudioLifetime()
      effectivePlayTracker.end()
      listeningProgress?.end()
      audioRuntime.clear({ replacing: true })

      if (options?.recordHistory !== false) {
        navigationSession.pushHistory(state.currentTrack, trackId, state.queue)
      }

      if (options?.resetShuffleContext) {
        navigationSession.resetForTrackSwitch(options.resetShuffleContext)
      }

      commitCurrentTrack(queue[index], queue, 0, index)
      state.isPlaying = false

      let preferGapless: boolean
      let source: PlaybackSource
      do {
        preferGapless = gaplessPlaybackEnabled.value
        source = await audioRuntime.prepareStart(trackId, preferGapless)
        if (!playbackRequests.isCurrent(pendingToken)) return
      } while (preferGapless !== gaplessPlaybackEnabled.value)

      effectivePlayTracker.start(trackId)
      await audioRuntime.start(trackId, source, { preferGapless })

      if (!playbackRequests.isCurrent(pendingToken)) {
        return
      }

      const snapshot = audioRuntime.getSnapshot()
      state.duration = snapshot.duration
      state.currentTime = snapshot.currentTime
      effectivePlayTracker.updateDuration()
      effectivePlayTracker.setPlaying(snapshot.trackId === trackId && snapshot.isPlaying)
      listeningProgress?.start(trackId)
      void gaplessSession.refresh(trackId)
    } catch (err) {
      if (!playbackRequests.isCurrent(pendingToken)) {
        return
      }

      effectivePlayTracker.end()
      audioRuntime.clear()
      setPlaybackError(err)
      playbackRequests.notifyStartError()
    } finally {
      playbackRequests.finish(pendingToken)
    }
  }

  // --- Mode-aware advance ---

  async function applyAdvanceDecision(
    decision: PlaybackAdvanceDecision,
    trigger: PlaybackAdvanceTrigger,
    pendingToken: PlaybackRequestToken,
  ): Promise<void> {
    if (decision.kind === 'noop') return
    if (decision.kind === 'stop') {
      effectivePlayTracker.end()
      listeningProgress?.end()
      audioRuntime.pause()
      state.isPlaying = false
      if (decision.resetTime) state.currentTime = 0
      return
    }

    const plan = preparePlaybackPlan(decision.plan)
    if (
      state.playbackMode === 'repeat-one' &&
      trigger === 'natural-ended' &&
      audioRuntime.getSnapshot().kind === 'html-audio'
    ) {
      playbackRequests.transition(pendingToken, 'resuming')
      await audioRuntime.seek(0)
      if (!playbackRequests.isCurrent(pendingToken)) return
      state.currentTime = 0
      effectivePlayTracker.start(plan.track.id)
      listeningProgress?.start(plan.track.id)
      await audioRuntime.resume()
      return
    }

    navigationSession.applyPlan(plan, state.currentTrack, state.queue)
    await playTrackFromResolvedQueue(
      plan.queue,
      plan.track.id,
      { recordHistory: false },
      pendingToken,
    )
  }

  async function advanceTrack(trigger: PlaybackAdvanceTrigger): Promise<void> {
    const pendingToken = playbackRequests.begin('planning')
    const skippedMissing = new Set<number>()
    try {
      for (;;) {
        const planningQueue = state.queue
        let decision: PlaybackAdvanceDecision | { kind: 'error'; cause: unknown }
        try {
          decision = await resolveNavigationAdvance(trigger, () =>
            playbackRequests.isCurrent(pendingToken),
          )
        } catch (cause) {
          decision = { kind: 'error', cause }
        }
        if (!playbackRequests.isCurrent(pendingToken)) return
        if (decision.kind === 'error') {
          if (planningQueue !== state.queue) continue
          // Selecting the next song has not taken ownership of the audio transport.
          state.error =
            decision.cause instanceof Error ? decision.cause.message : String(decision.cause)
          return
        }
        if (decision.kind === 'play' && !filterMissingFromPlan(decision.plan)) {
          const missingId = decision.plan.track.id
          if (skippedMissing.has(missingId)) return
          skippedMissing.add(missingId)
          continue
        }
        await applyAdvanceDecision(decision, trigger, pendingToken)
        return
      }
    } catch (err) {
      if (playbackRequests.isCurrent(pendingToken)) setPlaybackError(err)
    } finally {
      playbackRequests.finish(pendingToken)
    }
  }

  // --- Actions ---

  function setPlaybackMode(mode: PlaybackMode): void {
    if (state.playbackMode === mode) return
    commandRevision.value += 1
    queueSession.value = null
    invalidateNavigationDecision(true)
    state.playbackMode = mode
    navigationSession.setMode(mode)
    if (state.currentTrackId && state.isPlaying) {
      void gaplessSession.refresh(state.currentTrackId)
    }
  }

  function setGaplessPlaybackEnabled(enabled: boolean): void {
    if (!preferences.setGaplessPlaybackEnabled(enabled)) return

    if (!enabled) {
      gaplessSession.cancelPreload()
      return
    }

    if (state.currentTrackId && state.isPlaying) {
      void gaplessSession.refresh(state.currentTrackId)
    }
  }

  function setSkipDigitalSilenceEnabled(enabled: boolean): void {
    preferences.setSkipDigitalSilenceEnabled(enabled)
    gaplessSession.cancelPreload()
    if (state.currentTrackId && state.isPlaying) void gaplessSession.refresh(state.currentTrackId)
  }

  function setSoftTransitionEnabled(enabled: boolean): void {
    if (!preferences.setSoftTransitionEnabled(enabled)) return
    gaplessSession.cancelPreload()
    if (state.currentTrackId && state.isPlaying) void gaplessSession.refresh(state.currentTrackId)
  }

  function setSoftTransitionDurationSeconds(seconds: number): void {
    if (!preferences.setSoftTransitionDurationSeconds(seconds)) return
    if (softTransitionEnabled.value && state.currentTrackId && state.isPlaying) {
      gaplessSession.cancelPreload()
      void gaplessSession.refresh(state.currentTrackId)
    }
  }

  async function playTrackFromQueue(
    queue: readonly PlaybackTrack[],
    trackId: number,
    options?: PlayTrackFromQueueOptions,
  ): Promise<void> {
    const index = queue.findIndex((track) => track.id === trackId)
    if (index === -1) return
    commandRevision.value += 1
    // Explicit playback starts a new session even when the track IDs are unchanged.
    queueSession.value = { id: ++nextQueueSessionId, source: options?.source ?? 'default' }
    if (options?.replaceHistory) navigationSession.clearHistory()
    if (options?.playbackMode) {
      state.playbackMode = options.playbackMode
      navigationSession.setMode(options.playbackMode)
    }
    await playTrackFromResolvedQueue(queue, trackId, {
      knownIndex: index,
      recordHistory: !options?.replaceHistory,
      onStartError: options?.onStartError,
      resetShuffleContext: {
        shufflePool: options?.shufflePool && playbackQueue(options.shufflePool),
        shuffleCycle: options?.shuffleCycle,
      },
    })
  }

  async function playTrackInCurrentQueue(trackId: number): Promise<void> {
    if (!state.queue.some((track) => track.id === trackId)) return
    commandRevision.value += 1
    navigationSession.jumpWithinQueue(state, trackId)
    await playTrackFromResolvedQueue(state.queue, trackId, { recordHistory: false })
  }

  function replaceCurrentPlaybackQueue(options: ReplaceCurrentPlaybackQueueOptions): boolean {
    if (queueSession.value?.id !== options.expectedSessionId) return false
    if (state.currentTrackId !== options.expectedTrackId) {
      return false
    }
    if (
      state.queue.length !== options.expectedQueueTrackIds.length ||
      state.queue.some((track, index) => track.id !== options.expectedQueueTrackIds[index])
    ) {
      return false
    }
    const newIndex = options.queue.findIndex((track) => track.id === options.expectedTrackId)
    if (newIndex === -1) {
      return false
    }

    commandRevision.value += 1
    invalidateNavigationDecision(true)
    state.queue = playbackQueue(options.queue)
    state.currentIndex = newIndex
    state.playbackMode = options.playbackMode
    navigationSession.resetQueueContext({
      mode: options.playbackMode,
      shufflePool: options.shufflePool && playbackQueue(options.shufflePool),
      shuffleCycle: options.shuffleCycle,
    })

    if (state.currentTrackId && state.isPlaying) {
      void gaplessSession.refresh(state.currentTrackId)
    }

    return true
  }

  function insertTrackAfterCurrent(track: PlaybackTrack): void {
    if (!state.currentTrack || state.currentIndex < 0) return
    const currentQueue = state.queue.length > 0 ? state.queue : [state.currentTrack]
    const insertion = navigationSession.insertSingleTrack(
      currentQueue,
      state.currentTrack.id,
      playbackTrack(track),
    )
    if (!insertion) return

    commandRevision.value += 1
    invalidateNavigationDecision()
    queueSession.value = null
    state.queue = playbackQueue(insertion.queue)
    state.currentIndex = insertion.currentIndex
    if (state.currentTrackId) {
      void gaplessSession.refresh(state.currentTrackId)
    }
  }

  function insertTracksAfterCurrent(tracks: readonly PlaybackTrack[]): void {
    if (!state.currentTrack || state.currentIndex < 0) return
    const currentQueue = state.queue.length > 0 ? state.queue : [state.currentTrack]
    const insertion = navigationSession.insertMultipleTracks(
      currentQueue,
      state.currentTrack.id,
      playbackQueue(tracks),
    )
    if (!insertion) return

    commandRevision.value += 1
    invalidateNavigationDecision()
    queueSession.value = null
    state.queue = playbackQueue(insertion.queue)
    state.currentIndex = insertion.currentIndex
    if (state.currentTrackId) {
      void gaplessSession.refresh(state.currentTrackId)
    }
  }

  async function resumeCurrentTrack(track: PlaybackTrack): Promise<void> {
    const snapshot = audioRuntime.getSnapshot()
    if (
      snapshot.kind === 'idle' ||
      snapshot.trackId !== track.id ||
      !effectivePlayTracker.hasSession(track.id)
    ) {
      await playTrackFromResolvedQueue(getQueueContainingCurrentTrack(track), track.id, {
        recordHistory: false,
      })
      return
    }

    const pendingToken = playbackRequests.begin('resuming')
    pausedByUser = false
    try {
      await audioRuntime.resume()

      if (!playbackRequests.isCurrent(pendingToken) || state.currentTrackId !== track.id) {
        return
      }

      void gaplessSession.refresh(track.id)
    } catch (err) {
      if (!playbackRequests.isCurrent(pendingToken) || state.currentTrackId !== track.id) {
        return
      }

      setPlaybackError(err)
    } finally {
      playbackRequests.finish(pendingToken)
    }
  }

  async function togglePlayPause(): Promise<void> {
    commandRevision.value += 1
    if (!state.currentTrack) return

    if (state.isPlaying) {
      pause()
      return
    }

    if (playbackRequests.pending.value) return
    await resumeCurrentTrack(state.currentTrack)
  }

  async function play(): Promise<void> {
    commandRevision.value += 1
    if (!state.currentTrack || state.isPlaying || playbackRequests.pending.value) return
    await resumeCurrentTrack(state.currentTrack)
  }

  function pause(): void {
    commandRevision.value += 1
    pausedByUser = true
    seekRequests.invalidate()
    playbackRequests.invalidate()
    gaplessSession.cancelPreload()
    effectivePlayTracker.setPlaying(false)
    listeningProgress?.setPlaying(false)
    audioRuntime.pause()
    state.isPlaying = false
  }

  async function playPrevious(): Promise<void> {
    seekRequests.invalidate()
    commandRevision.value += 1
    playbackRequests.invalidate()
    gaplessSession.navigationChanged(true)
    const decision = navigationSession.resolvePrevious({
      queue: state.queue,
      currentIndex: state.currentIndex,
      playbackMode: state.playbackMode,
    })

    if (decision.kind === 'restore-history') {
      await playTrackFromResolvedQueue(decision.entry.queue, decision.entry.track.id, {
        recordHistory: false,
      })
      return
    }

    if (decision.kind === 'play-queue-track') {
      await playTrackFromResolvedQueue(state.queue, decision.track.id, { recordHistory: false })
      return
    }

    if (decision.kind === 'seek-to-start') {
      await seekCurrentTrack(0)
      return
    }
  }

  async function playNext(): Promise<void> {
    seekRequests.invalidate()
    commandRevision.value += 1
    await advanceTrack('manual-next')
  }

  function seekToClampedTime(targetTime: number): void {
    if (!state.currentTrack || !Number.isFinite(targetTime)) return

    const snapshot = audioRuntime.getSnapshot()
    const duration =
      snapshot.duration ||
      (state.currentTrack?.durationSeconds && state.currentTrack.durationSeconds > 0
        ? state.currentTrack.durationSeconds
        : 0)

    if (!duration) return

    commandRevision.value += 1
    const nextTime = Math.min(duration, Math.max(0, targetTime))
    void seekCurrentTrack(nextTime)
    state.currentTime = nextTime
  }

  async function seekCurrentTrack(time: number): Promise<void> {
    const trackId = state.currentTrackId
    if (isDisposed || trackId === null) return
    const request = seekRequests.begin()
    effectivePlayTracker.beginSeekingWithFallback()
    listeningProgress?.beginSeekingWithFallback()
    gaplessSession.cancelPreload()
    const isCurrentSeek = () =>
      !isDisposed &&
      seekRequests.isCurrent(request) &&
      state.currentTrackId === trackId &&
      audioRuntime.getSnapshot().trackId === trackId
    try {
      await audioRuntime.seek(time)
      if (!isCurrentSeek()) return
      state.currentTime = time
      void gaplessSession.refresh(trackId)
    } catch (error) {
      if (isCurrentSeek()) setPlaybackError(error)
    } finally {
      seekRequests.finish(request)
    }
  }

  function seekByRatio(ratio: number): void {
    if (!state.currentTrack || !Number.isFinite(ratio)) return
    const snapshot = audioRuntime.getSnapshot()
    const duration =
      snapshot.duration ||
      (state.currentTrack?.durationSeconds && state.currentTrack.durationSeconds > 0
        ? state.currentTrack.durationSeconds
        : 0)

    if (!duration) return
    const clampedRatio = Math.min(1, Math.max(0, ratio))
    seekToClampedTime(duration * clampedRatio)
  }

  function seekTo(time: number): void {
    seekToClampedTime(time)
  }

  function setVolume(volume: number): void {
    const clamped = clampVolume(volume)
    state.volume = clamped
    audioRuntime.setVolume(clamped, state.isMuted)
    if (clamped > 0) {
      lastAudibleVolume = clamped
    }
    if (state.isMuted) {
      state.isMuted = false
      audioRuntime.setVolume(state.volume, false)
    }
    deps.storage.setItem(VOLUME_KEY, String(clamped))
  }

  function toggleMute(): void {
    if (state.isMuted) {
      state.isMuted = false

      if (state.volume <= 0) {
        setVolume(lastAudibleVolume)
      } else {
        audioRuntime.setVolume(state.volume, false)
      }

      return
    }

    if (state.volume > 0) {
      lastAudibleVolume = state.volume
    }

    state.isMuted = true
    audioRuntime.setVolume(state.volume, true)
  }

  function clearError(): void {
    state.error = null
  }

  function pruneMissingFromPlan(
    plan: PlaybackTransitionPlan,
    removeMissing: (queue: PlaybackTrack[]) => PlaybackTrack[],
  ): void {
    const previousQueue = plan.queue
    plan.queue = removeMissing(previousQueue)
    const album = plan.nextAlbumShuffleContext
    if (album) {
      const tracks = album.tracks === previousQueue ? plan.queue : removeMissing(album.tracks)
      if (tracks !== album.tracks) plan.nextAlbumShuffleContext = { ...album, tracks }
    }
    const cycle = plan.nextShuffleCycle
    if (cycle && cycle.remaining.some((id) => missingTrackIds.has(id))) {
      plan.nextShuffleCycle = {
        ...cycle,
        remaining: cycle.remaining.filter((id) => !missingTrackIds.has(id)),
      }
    }
  }

  function filterMissingFromPlan(plan: PlaybackTransitionPlan): PlaybackTransitionPlan | null {
    if (missingTrackIds.size === 0) return plan
    if (missingTrackIds.has(plan.track.id)) return null
    pruneMissingFromPlan(plan, removeMissing)
    return plan
  }

  function refreshRelocatedNext(trackIds: number[]): void {
    if (!state.currentTrackId) return
    // Re-resolve only the affected prepared file, preserving a random choice.
    // If the backend has already entered it, the pending boundary owns adoption.
    if (audioRuntime.getSnapshot().trackId !== state.currentTrackId) return
    const relocated = new Set(trackIds)
    const plan = gaplessSession.getPreparingPlan()
    if (!plan || (!relocated.has(plan.track.id) && !relocated.has(state.currentTrackId))) return
    void gaplessSession.refresh(state.currentTrackId, plan)
  }

  function stopMissingCurrentTrack(): void {
    playbackRequests.notifyStartError()
    seekRequests.invalidate()
    pausedByUser = true
    playbackRequests.invalidate()
    effectivePlayTracker.end()
    listeningProgress?.end()
    gaplessSession.endAudioLifetime()
    audioRuntime.clear()
    state.currentIndex = -1
    state.currentTrack = null
    state.currentTrackId = null
    state.currentTime = 0
    state.duration = 0
    state.isPlaying = false
    state.error = 'Audio file is unavailable. Please rescan the music library.'
  }

  function removeMissingTracksFromPlayback(trackIds: number[]): void {
    const missingIds = new Set(trackIds)
    if (missingIds.size === 0) return

    const previousSize = missingTrackIds.size
    for (const id of missingIds) missingTrackIds.add(id)
    if (missingTrackIds.size !== previousSize) {
      removeMissing = createMissingTrackFilter(missingTrackIds, playbackQueue)
    }
    const preparingPlan = gaplessSession.getPreparingPlan()
    const nextMissing = preparingPlan !== null && missingIds.has(preparingPlan.track.id)
    const remainingQueue = removeMissing(state.queue)
    const queueChanged = state.queue !== remainingQueue
    gaplessSession.visitPlans((plan) => pruneMissingFromPlan(plan, removeMissing))
    // A boundary can start resolving the next plan just before the library event.
    // Supersede that lookup so the shortened queue gets its own preparation.
    if (nextMissing || (queueChanged && gaplessSession.isResolvingPlan())) {
      gaplessSession.navigationChanged()
      gaplessSession.cancelPreload()
    }
    const { currentTrackMissing } = navigationSession.removeMissingTracks(
      missingIds,
      state.currentTrackId,
      removeMissing,
    )
    if (queueChanged) state.queue = remainingQueue

    if (currentTrackMissing) {
      stopMissingCurrentTrack()
      return
    }

    state.currentIndex = state.currentTrackId
      ? state.queue.findIndex((track) => track.id === state.currentTrackId)
      : -1
    if (state.currentTrackId && state.isPlaying && (nextMissing || queueChanged)) {
      void gaplessSession.refresh(state.currentTrackId)
    }
  }

  function refreshAlbumGrouping(changedAlbums: ReadonlySet<string | null>): void {
    navigationSession.invalidateAlbumGrouping('all')
    if (state.playbackMode !== 'album-shuffle') return
    gaplessSession.visitPlans((plan) => {
      if (plan.nextAlbumShuffleContext && changedAlbums.has(getAlbumIdentity(plan.track))) {
        plan.nextAlbumShuffleContext = null
      }
    })
    const prepared = gaplessSession.getPreparingPlan()
    if (
      prepared &&
      state.currentTrack &&
      !changedAlbums.has(getAlbumIdentity(state.currentTrack)) &&
      !changedAlbums.has(getAlbumIdentity(prepared.track))
    )
      return
    gaplessSession.navigationChanged(true)
    gaplessSession.cancelPreload()
    if (state.currentTrackId !== null && state.isPlaying) {
      void gaplessSession.refresh(state.currentTrackId)
    }
  }

  async function refreshCatalogAlbumMembership(unownedIds: ReadonlySet<number>): Promise<void> {
    if (!unownedIds.size) return
    const resolving = gaplessSession.isResolvingPlan()
    const catalogAlbum =
      state.playbackMode === 'album-shuffle' && navigationSession.getShuffleTrackPool() === null
    // Unseen members can enter a database album but never enter a scoped playlist.
    navigationSession.invalidateAlbumGrouping('catalog')
    if (!catalogAlbum) return
    // A decoder can already have entered a submitted album. Retain its queue
    // and history, but do not reinstall an unverified cached membership.
    gaplessSession.visitPlans((plan) => {
      if (plan.nextAlbumShuffleContext) plan.nextAlbumShuffleContext = null
    })
    if (resolving) {
      gaplessSession.navigationChanged(true)
      gaplessSession.cancelPreload()
      if (state.currentTrackId !== null && state.isPlaying)
        void gaplessSession.refresh(state.currentTrackId)
      return
    }
    const prepared = gaplessSession.getPreparingPlan()
    const current = state.currentTrack
    if (!current || !unownedIds.size || !prepared || prepared.consumeQueued) return
    const albums =
      getAlbumIdentity(current) === getAlbumIdentity(prepared.track)
        ? [current]
        : [current, prepared.track]
    try {
      // Only a song newly joining either album can affect this submitted choice.
      // Keep overlapping notifications valid while the same preparation owns it.
      const groups = await Promise.all(
        albums.map((track) => {
          const key = getAlbumKey(track)
          return key ? deps.getAlbumTracks(key) : null
        }),
      )
      if (gaplessSession.getPreparingPlan() !== prepared) return
      if (!groups.some((group) => group?.tracks.some((track) => unownedIds.has(track.id)))) return
      gaplessSession.navigationChanged(true)
      gaplessSession.cancelPreload()
      void gaplessSession.refresh(current.id)
    } catch {
      if (gaplessSession.getPreparingPlan() === prepared) gaplessSession.cancelPreload()
    }
  }

  const metadataSync = createPlaybackMetadataSync({
    getPlaybackTrack: deps.getPlaybackTrack && ((id) => deps.getPlaybackTrack!(id)),
    diagnostics: deps.diagnostics,
    onAlbumGroupingChanged: refreshAlbumGrouping,
    onCatalogRefresh: (unownedIds) => void refreshCatalogAlbumMembership(unownedIds),
    visitTargets: (visit, visitQueue) => {
      if (state.currentTrack) visit(state.currentTrack)
      visitQueue(state.queue)
      navigationSession.visitTracks(visit, visitQueue)
      gaplessSession.visitPlans((plan) => {
        visit(plan.track)
        visitQueue(plan.queue)
        if (plan.nextAlbumShuffleContext) visitQueue(plan.nextAlbumShuffleContext.tracks)
      })
    },
  })

  const unsubscribeLibraryChanged = deps.onLibraryChanged((event) => {
    if (event.reason === 'metadata-refresh' || event.reason === 'file-change') {
      void metadataSync.refresh(event.trackIds)
    }
    if (event.reason === 'play-stats-reset') {
      effectivePlayTracker.discardPendingRecords()
      listeningProgress?.discardPendingRecords()
    }
    if (event.reason === 'track-missing') removeMissingTracksFromPlayback(event.trackIds)
    if (['track-added', 'track-restored', 'track-relocated'].includes(event.reason)) {
      const previousSize = missingTrackIds.size
      for (const id of event.trackIds) missingTrackIds.delete(id)
      if (missingTrackIds.size !== previousSize) {
        removeMissing = createMissingTrackFilter(missingTrackIds, playbackQueue)
      }
    }
    if (event.reason === 'track-relocated') refreshRelocatedNext(event.trackIds)
  })

  const unsubscribeShutdown = deps.onPrepareShutdown?.(async () => {
    const deadline = performance.now() + PLAYBACK_STATISTICS_SHUTDOWN_TIMEOUT_MS
    const results = await Promise.allSettled([
      effectivePlayTracker.shutdown(),
      listeningProgress?.shutdown(),
    ])
    const failure = results.find((result) => result.status === 'rejected')
    try {
      if (failure) throw failure.reason
      // A track can finish while the listening batches are still being saved.
      await effectivePlayTracker.shutdown(Math.max(0, deadline - performance.now()))
    } catch (error) {
      effectivePlayTracker.resumeAfterFailedShutdown()
      listeningProgress?.resumeAfterFailedShutdown()
      throw error
    }
  })

  function dispose(): void {
    if (isDisposed) return
    isDisposed = true
    metadataSync.dispose()
    seekRequests.invalidate()
    queueSession.value = null
    playbackRequests.invalidate()
    gaplessSession.dispose()
    missingTrackIds.clear()
    effectivePlayTracker.dispose()
    listeningProgress?.dispose()
    audioRuntime.dispose()
    unsubscribeShutdown?.()
    unsubscribeLibraryChanged()
    navigationSession.clear()
  }

  const api: PlaybackPublicApi = {
    state: readonly(state),
    queueSession: readonly(queueSession),
    commandRevision: readonly(commandRevision),
    gaplessPlaybackEnabled,
    skipDigitalSilenceEnabled,
    softTransitionEnabled,
    softTransitionDurationSeconds,
    effectivePlayThresholdPercent,
    isPlaybackPending: playbackRequests.pending,
    playTrackFromQueue,
    replaceCurrentPlaybackQueue,
    playTrackInCurrentQueue,
    insertTrackAfterCurrent,
    insertTracksAfterCurrent,
    setPlaybackMode,
    setGaplessPlaybackEnabled,
    setSkipDigitalSilenceEnabled,
    setSoftTransitionEnabled,
    setSoftTransitionDurationSeconds,
    setEffectivePlayThresholdPercent: preferences.setEffectivePlayThresholdPercent,
    togglePlayPause,
    play,
    pause,
    playPrevious,
    playNext,
    seekByRatio,
    seekTo,
    setVolume,
    toggleMute,
    clearError,
  }

  return {
    api,
    dispose,
  }
}
