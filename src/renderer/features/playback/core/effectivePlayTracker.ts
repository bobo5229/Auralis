import {
  DEFAULT_EFFECTIVE_PLAY_THRESHOLD_PERCENT,
  MAX_EFFECTIVE_PLAY_THRESHOLD_PERCENT,
} from './effectivePlayThreshold'

const PLAY_COUNT_TICK_MS = 1000
const MAX_REALTIME_DELTA_SECONDS = 2.5
const MIN_COUNTABLE_DURATION_SECONDS = 5
const MAX_COUNTABLE_DURATION_SECONDS = 24 * 60 * 60
const SEEK_FALLBACK_MS = 300
const RECORD_RETRY_BASE_MS = 1000
const RECORD_RETRY_MAX_MS = 30_000
export const PLAYBACK_STATISTICS_SHUTDOWN_TIMEOUT_MS = 2000

export interface EffectivePlayPayload {
  trackId: number
  sessionId: string
  playedAtIso: string
}

export interface EffectivePlayTrackerOptions {
  isPlaybackCountable: (trackId: number) => boolean
  getDurationSeconds: () => number | null
  getThresholdPercent?: () => number
  recordEffectivePlay: (payload: EffectivePlayPayload) => Promise<{ ok: boolean }>
  onRecordError?: (error: unknown) => void
  monotonicNow?: () => number
  epochNow?: () => number
  randomToken?: () => string
}

interface EffectivePlaySession {
  sessionId: string
  trackId: number
  lastSampleAt: number
  realPlayedSeconds: number
  durationSeconds: number | null
  thresholdPercent: number
  isPlaying: boolean
  hasPlayed: boolean
  hasSeeked: boolean
  counted: boolean
}

interface PendingEffectivePlay {
  payload: EffectivePlayPayload
  inFlight: Promise<boolean> | null
  attempts: number
  nextAttemptAt: number
}

export class EffectivePlayTracker {
  private readonly monotonicNow: () => number
  private readonly epochNow: () => number
  private readonly randomToken: () => string
  private session: EffectivePlaySession | null = null
  private suspendedSession: EffectivePlaySession | null = null
  private sampleTimer: ReturnType<typeof setInterval> | null = null
  private seekFallbackTimer: ReturnType<typeof setTimeout> | null = null
  private buffering = false
  private seeking = false
  private disposed = false
  private closing = false
  private shutdownTask: Promise<void> | null = null
  private readonly pendingRecords = new Map<string, PendingEffectivePlay>()
  private retryTimer: ReturnType<typeof setTimeout> | null = null

  constructor(private readonly options: EffectivePlayTrackerOptions) {
    this.monotonicNow = options.monotonicNow ?? (() => performance.now())
    this.epochNow = options.epochNow ?? (() => Date.now())
    this.randomToken = options.randomToken ?? (() => Math.random().toString(36).slice(2))
  }

  start(trackId: number): void {
    if (this.disposed) return
    this.end()
    const now = this.monotonicNow()
    const isPlaying = this.options.isPlaybackCountable(trackId)
    const session = {
      sessionId: `${trackId}-${this.epochNow()}-${this.randomToken()}`,
      trackId,
      lastSampleAt: now,
      realPlayedSeconds: 0,
      durationSeconds: this.readDuration(),
      thresholdPercent:
        this.options.getThresholdPercent?.() ?? DEFAULT_EFFECTIVE_PLAY_THRESHOLD_PERCENT,
      isPlaying,
      hasPlayed: isPlaying,
      hasSeeked: false,
      counted: false,
    }
    if (this.closing) {
      this.suspendedSession = session
      return
    }
    this.session = session
    this.sampleTimer = setInterval(() => this.sample(), PLAY_COUNT_TICK_MS)
  }

  end(naturallyEnded = false): void {
    const session = this.session ?? this.suspendedSession
    // The backend may already expose the next track (or idle). Use the old
    // session's duration and playback state to settle its final interval.
    if (session) {
      // An unseeked track reaching its natural end proves full playback even
      // when audio starts or ends between renderer notifications.
      if (
        naturallyEnded &&
        session.thresholdPercent === MAX_EFFECTIVE_PLAY_THRESHOLD_PERCENT &&
        session.hasPlayed &&
        !session.hasSeeked &&
        session.durationSeconds !== null
      ) {
        session.realPlayedSeconds = Math.max(session.realPlayedSeconds, session.durationSeconds)
      }
      this.accumulate(session, session === this.session)
    }
    this.suspendedSession = null
    this.clearSession()
  }

  private stopSampling(): void {
    if (this.sampleTimer) {
      clearInterval(this.sampleTimer)
      this.sampleTimer = null
    }
  }

  private clearSession(): void {
    this.stopSampling()
    this.clearSeekFallback()
    this.seeking = false
    this.buffering = false
    this.session = null
  }

  hasSession(trackId: number): boolean {
    return (this.session ?? this.suspendedSession)?.trackId === trackId
  }

  setPlaying(isPlaying: boolean): void {
    const session = this.session ?? this.suspendedSession
    if (!session || session.isPlaying === isPlaying) return
    if (this.session) this.accumulate(session)
    session.isPlaying = isPlaying
    if (isPlaying) session.hasPlayed = true
  }

  updateDuration(): void {
    const session = this.session
    if (!session) return
    const duration = this.readDuration()
    if (duration !== null) session.durationSeconds = duration
    this.checkThreshold(session)
  }

  setBuffering(buffering: boolean): void {
    if (this.buffering === buffering) return
    if (this.session) this.accumulate(this.session)
    this.buffering = buffering
  }

  beginSeekingWithFallback(): void {
    if (this.disposed) return
    const session = this.session ?? this.suspendedSession
    if (session) session.hasSeeked = true
    if (this.session) this.accumulate(this.session)
    this.seeking = true
    this.clearSeekFallback()
    this.seekFallbackTimer = setTimeout(() => {
      if (this.session) this.accumulate(this.session)
      this.seeking = false
      this.seekFallbackTimer = null
    }, SEEK_FALLBACK_MS)
  }

  endSeeking(): void {
    this.clearSeekFallback()
    if (this.session) this.accumulate(this.session)
    this.seeking = false
  }

  sample(): void {
    if (this.disposed) return
    const session = this.session
    if (session && !session.counted) {
      this.updateDuration()
      this.accumulate(session, this.options.isPlaybackCountable(session.trackId))
    }
    if (!this.closing) this.retryPendingRecords()
  }

  private accumulate(session: EffectivePlaySession, hasCurrentData = true): void {
    const now = this.monotonicNow()
    if (
      !session.counted &&
      session.isPlaying &&
      hasCurrentData &&
      !this.buffering &&
      !this.seeking
    ) {
      const deltaSeconds = Math.max(
        0,
        Math.min((now - session.lastSampleAt) / 1000, MAX_REALTIME_DELTA_SECONDS),
      )
      session.realPlayedSeconds += deltaSeconds
    }
    session.lastSampleAt = now

    this.checkThreshold(session)
  }

  private readDuration(): number | null {
    const duration = this.options.getDurationSeconds()
    if (
      duration === null ||
      !Number.isFinite(duration) ||
      duration < MIN_COUNTABLE_DURATION_SECONDS ||
      duration > MAX_COUNTABLE_DURATION_SECONDS
    ) {
      return null
    }
    return duration
  }

  private checkThreshold(session: EffectivePlaySession): void {
    const duration = session.durationSeconds
    if (session.counted || duration === null) return
    // Avoid delaying an exact threshold boundary because of floating-point rounding.
    if (session.realPlayedSeconds + 1e-9 < (duration * session.thresholdPercent) / 100) return

    session.counted = true
    const pending: PendingEffectivePlay = {
      payload: {
        trackId: session.trackId,
        sessionId: session.sessionId,
        playedAtIso: new Date(this.epochNow()).toISOString(),
      },
      inFlight: null,
      attempts: 0,
      nextAttemptAt: this.monotonicNow(),
    }
    this.pendingRecords.set(session.sessionId, pending)
    // A suspended natural end can arrive while another shutdown write is pending.
    // Leave its outcome for the drain (or the recovered retry scheduler) to observe.
    if (session !== this.suspendedSession) void this.persist(pending)
  }

  private clearSeekFallback(): void {
    if (!this.seekFallbackTimer) return
    clearTimeout(this.seekFallbackTimer)
    this.seekFallbackTimer = null
  }

  private persist(pending: PendingEffectivePlay): Promise<boolean> {
    if (pending.inFlight) return pending.inFlight
    const write = this.writeRecord(pending)
    pending.inFlight = write
    void write.then(() => {
      pending.inFlight = null
      this.scheduleRetry()
    })
    return write
  }

  private async writeRecord(pending: PendingEffectivePlay): Promise<boolean> {
    pending.attempts += 1
    try {
      const result = await this.options.recordEffectivePlay(pending.payload)
      if (this.pendingRecords.get(pending.payload.sessionId) !== pending) return true
      this.pendingRecords.delete(pending.payload.sessionId)
      // Main returns ok:false for invalid input or a deleted track. Only
      // transport/database exceptions are transient and should be retried.
      if (!result.ok) this.options.onRecordError?.(new Error('Effective play record was rejected'))
      return result.ok
    } catch (error: unknown) {
      if (this.pendingRecords.get(pending.payload.sessionId) !== pending) return true
      this.options.onRecordError?.(error)
      return false
    } finally {
      pending.nextAttemptAt =
        this.monotonicNow() +
        Math.min(RECORD_RETRY_BASE_MS * 2 ** Math.min(pending.attempts - 1, 5), RECORD_RETRY_MAX_MS)
    }
  }

  private retryPendingRecords(): void {
    const now = this.monotonicNow()
    for (const pending of this.pendingRecords.values()) {
      if (!pending.inFlight && pending.nextAttemptAt <= now) void this.persist(pending)
    }
    this.scheduleRetry()
  }

  discardPendingRecords(): void {
    this.pendingRecords.clear()
    if (this.retryTimer) clearTimeout(this.retryTimer)
    this.retryTimer = null
  }

  private scheduleRetry(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer)
    this.retryTimer = null
    if (this.disposed || this.closing) return
    let nextAttemptAt = Infinity
    for (const pending of this.pendingRecords.values()) {
      if (!pending.inFlight) nextAttemptAt = Math.min(nextAttemptAt, pending.nextAttemptAt)
    }
    if (!Number.isFinite(nextAttemptAt)) return
    this.retryTimer = setTimeout(
      () => {
        this.retryTimer = null
        this.retryPendingRecords()
      },
      Math.max(0, nextAttemptAt - this.monotonicNow()),
    )
  }

  shutdown(timeoutMs = PLAYBACK_STATISTICS_SHUTDOWN_TIMEOUT_MS): Promise<void> {
    if (this.shutdownTask) return this.shutdownTask
    const task = this.drainForShutdown(timeoutMs)
    this.shutdownTask = task
    const clear = () => {
      this.shutdownTask = null
    }
    void task.then(clear, clear)
    return task
  }

  private async drainForShutdown(timeoutMs: number): Promise<void> {
    if (this.disposed) return
    this.closing = true
    this.sample()
    if (this.session) {
      this.suspendedSession = this.session
      this.session = null
      this.stopSampling()
    }
    this.scheduleRetry()
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const flush = async () => {
        while (active && this.pendingRecords.size) {
          const saved = await Promise.all(
            Array.from(this.pendingRecords.values(), async (pending) => {
              if (pending.inFlight && (await pending.inFlight)) return true
              if (!active || this.pendingRecords.get(pending.payload.sessionId) !== pending)
                return false
              return this.persist(pending)
            }),
          )
          if (saved.includes(false)) throw new Error('Unable to save final effective play counts')
        }
      }
      await Promise.race([
        flush(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error('Effective play shutdown timed out')),
            timeoutMs,
          )
        }),
      ])
    } finally {
      active = false
      if (timer) clearTimeout(timer)
    }
  }

  resumeAfterFailedShutdown(): void {
    if (this.disposed || !this.closing) return
    this.closing = false
    this.session = this.suspendedSession
    this.suspendedSession = null
    if (this.session) {
      this.session.lastSampleAt = this.monotonicNow()
      if (this.options.isPlaybackCountable(this.session.trackId)) {
        this.session.isPlaying = true
        this.session.hasPlayed = true
      }
      this.sampleTimer = setInterval(() => this.sample(), PLAY_COUNT_TICK_MS)
    }
    this.scheduleRetry()
  }

  dispose(): void {
    if (this.disposed) return
    this.end()
    this.disposed = true
    this.discardPendingRecords()
  }
}
