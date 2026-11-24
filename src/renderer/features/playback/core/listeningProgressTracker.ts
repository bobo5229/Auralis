import type { ListeningProgressBatch, ListeningSample } from '@shared/types/listeningEvidence'

interface Options {
  getEpoch: () => Promise<number>
  record: (batch: ListeningProgressBatch) => Promise<{ ok: boolean; epoch: number }>
  snapshot: () => {
    trackId: number | null
    position: number
    duration: number
    playing: boolean
    hasData: boolean
  }
  onError: (error: unknown) => void
  now?: () => number
  epochNow?: () => number
}
/** Tracks elapsed listening and content coverage independently of the 55% play-count rule. */
export class ListeningProgressTracker {
  private epoch: number | null = null
  private revision = 0
  private trackId: number | null = null
  private sessionId = ''
  private sequence = 0
  private baseline: { position: number; time: number; date: number } | null = null
  private playing = false
  private buffering = false
  private seeking = false
  private samples: ListeningSample[] = []
  private queue: Array<Omit<ListeningProgressBatch, 'epoch'> & { epoch: number | null }> = []
  private timer: ReturnType<typeof setInterval> | undefined
  private retry: ReturnType<typeof setTimeout> | undefined
  private seekTimer: ReturnType<typeof setTimeout> | undefined
  private sending = false
  private disposed = false
  private closing = false
  private persistenceFailed = false
  private shutdownTask: Promise<void> | null = null
  private inFlight: Promise<void> = Promise.resolve()
  private epochReady: Promise<void> = Promise.resolve()
  private readonly now: () => number
  private readonly epochNow: () => number
  constructor(private readonly options: Options) {
    this.now = options.now ?? (() => performance.now())
    this.epochNow = options.epochNow ?? (() => Date.now())
    void this.refreshEpoch()
  }
  private refreshEpoch(): Promise<void> {
    this.epochReady = this.loadEpoch()
    return this.epochReady
  }
  private async loadEpoch() {
    const owner = ++this.revision
    this.epoch = null
    try {
      const epoch = await this.options.getEpoch()
      if (this.disposed || owner !== this.revision) return
      this.epoch = epoch
      for (const batch of this.queue) if (batch.epoch === null) batch.epoch = epoch
      this.flush()
    } catch (error) {
      this.options.onError(error)
      if (!this.disposed && !this.closing && owner === this.revision)
        this.retry = setTimeout(() => void this.refreshEpoch(), 2000)
    }
  }
  start(trackId: number) {
    if (this.disposed) return
    this.end()
    this.trackId = trackId
    this.sessionId = crypto.randomUUID()
    this.sequence = 0
    this.playing = this.options.snapshot().playing
    if (this.closing) return
    this.resetBaseline()
    this.timer = setInterval(() => this.sample(), 1000)
  }
  private resetBaseline() {
    this.baseline = {
      position: this.options.snapshot().position,
      time: this.now(),
      date: this.epochNow(),
    }
  }
  sample(terminalPosition?: number) {
    if (this.disposed || this.closing || this.trackId === null) return
    const snapshot =
        terminalPosition === undefined
          ? this.options.snapshot()
          : {
              ...this.options.snapshot(),
              trackId: this.trackId,
              position: terminalPosition,
              duration: terminalPosition,
              hasData: true,
            },
      previous = this.baseline!
    const time = this.now(),
      date = this.epochNow(),
      elapsed = (time - previous.time) / 1000
    const distance = snapshot.position - previous.position
    if (
      this.playing &&
      !this.buffering &&
      !this.seeking &&
      snapshot.trackId === this.trackId &&
      snapshot.hasData &&
      snapshot.duration > 0 &&
      previous.position < snapshot.duration &&
      elapsed >= 0.001 &&
      elapsed <= 2.5 &&
      distance >= 0.001 &&
      distance <= elapsed + 0.35
    ) {
      this.samples.push({
        startedAtIso: new Date(previous.date).toISOString(),
        startSeconds: previous.position,
        endSeconds: Math.min(snapshot.position, snapshot.duration),
        playedSeconds: Math.min(elapsed, distance),
      })
    }
    this.baseline = { position: snapshot.position, time, date }
    if (this.samples.length >= 5) this.flush()
  }
  setPlaying(playing: boolean) {
    if (this.playing === playing) return
    const snapshot = this.options.snapshot()
    // Native ended publishes an idle snapshot before its onEnded callback.
    // Settle the old baseline before changing its playing state.
    if (
      !playing &&
      snapshot.trackId === null &&
      snapshot.duration > 0 &&
      snapshot.position >= snapshot.duration - 0.001
    )
      this.sample(snapshot.duration)
    else this.sample()
    this.playing = playing
    this.resetBaseline()
    if (!playing) this.flush()
  }
  setBuffering(buffering: boolean) {
    if (this.buffering === buffering) return
    this.sample()
    this.buffering = buffering
    this.resetBaseline()
    if (buffering) this.flush()
  }
  beginSeekingWithFallback() {
    if (this.disposed || this.closing) return
    this.sample()
    this.seeking = true
    this.flush()
    if (this.seekTimer) clearTimeout(this.seekTimer)
    this.seekTimer = setTimeout(() => this.endSeeking(), 300)
  }
  endSeeking() {
    if (this.seekTimer) clearTimeout(this.seekTimer)
    this.seekTimer = undefined
    this.resetBaseline()
    this.seeking = false
  }
  private flush() {
    while (this.samples.length) {
      this.queue.push({
        epoch: this.epoch,
        sessionId: this.sessionId,
        sequence: ++this.sequence,
        trackId: this.trackId!,
        samples: this.samples.splice(0, 32),
      })
    }
    if (!this.closing) void this.persist()
  }
  private persist(): Promise<void> {
    if (this.sending) return this.inFlight
    this.inFlight = this.persistBatch()
    return this.inFlight
  }
  private async persistBatch() {
    const pending = this.queue[0]
    if (this.sending || !pending || pending.epoch === null || this.disposed) return
    this.sending = true
    const revision = this.revision,
      batch: ListeningProgressBatch = { ...pending, epoch: pending.epoch }
    try {
      const result = await this.options.record(batch)
      if (revision !== this.revision) return
      if (result.epoch !== this.epoch) {
        if (this.closing) {
          // History was reset while the final batch was in flight; do not replay it.
          this.queue = []
          this.epoch = result.epoch
          this.persistenceFailed = false
        } else this.discardPendingRecords()
        return
      }
      this.persistenceFailed = !result.ok
      this.queue.shift()
      if (!result.ok) this.options.onError(new Error('Listening evidence was rejected'))
    } catch (error) {
      this.persistenceFailed = true
      this.options.onError(error)
      if (!this.disposed && !this.closing && revision === this.revision)
        this.retry = setTimeout(() => {
          this.retry = undefined
          void this.persist()
        }, 2000)
      return
    } finally {
      this.sending = false
      if (revision !== this.revision && !this.disposed && !this.closing) void this.persist()
    }
    if (!this.disposed && !this.closing) void this.persist()
  }
  finish(duration: number) {
    this.sample(duration)
    this.end()
  }
  end() {
    if (this.trackId !== null) {
      this.sample()
      this.flush()
    }
    this.stopSampling()
    this.trackId = null
    this.samples = []
    this.baseline = null
    this.buffering = this.seeking = false
  }
  private stopSampling() {
    if (this.timer) clearInterval(this.timer)
    if (this.seekTimer) clearTimeout(this.seekTimer)
    this.timer = this.seekTimer = undefined
    this.seeking = false
  }
  discardPendingRecords() {
    if (this.closing) return
    this.queue = []
    this.samples = []
    if (this.retry) clearTimeout(this.retry)
    this.retry = undefined
    this.resetBaseline()
    void this.refreshEpoch()
  }
  shutdown(): Promise<void> {
    if (this.shutdownTask) return this.shutdownTask
    const task = this.drainForShutdown()
    this.shutdownTask = task
    const clear = () => {
      this.shutdownTask = null
    }
    void task.then(clear, clear)
    return task
  }
  private async drainForShutdown(): Promise<void> {
    if (this.disposed) return
    // A previous failed attempt keeps its batches and may be retried explicitly.
    this.persistenceFailed = false
    this.sample()
    this.flush()
    this.closing = true
    this.stopSampling()
    if (this.retry) clearTimeout(this.retry)
    this.retry = undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    let active = true
    try {
      await Promise.race([
        this.drain(() => active && !this.disposed),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('Listening progress shutdown timed out')), 2000)
        }),
      ])
    } finally {
      // A timed-out drain must not dispatch more batches when its IPC settles later.
      active = false
      if (timer) clearTimeout(timer)
    }
  }
  resumeAfterFailedShutdown(): void {
    if (!this.closing || this.disposed) return
    this.closing = false
    if (this.trackId !== null && this.trackId === this.options.snapshot().trackId) {
      this.resetBaseline()
      this.timer = setInterval(() => this.sample(), 1000)
    } else {
      this.trackId = null
      this.baseline = null
    }
    if (this.epoch === null) void this.refreshEpoch()
    else if (this.queue.length && !this.sending)
      this.retry = setTimeout(() => {
        this.retry = undefined
        void this.persist()
      }, 2000)
  }
  private async drain(isActive: () => boolean) {
    await this.epochReady
    if (!isActive()) return
    if (this.epoch === null && this.queue.length) await this.refreshEpoch()
    if (!isActive()) return
    await this.inFlight
    if (!isActive()) return
    if (this.persistenceFailed) throw new Error('Unable to save final listening progress')
    while (this.queue.length) {
      const first = this.queue[0]
      await this.persist()
      if (!isActive()) return
      if (this.disposed || this.persistenceFailed || this.queue[0] === first)
        throw new Error('Unable to save final listening progress')
    }
  }
  dispose() {
    this.end()
    this.disposed = true
    this.revision++
    if (this.retry) clearTimeout(this.retry)
    this.queue = []
  }
}
