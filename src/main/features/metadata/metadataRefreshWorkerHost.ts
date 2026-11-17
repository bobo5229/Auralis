import { Worker } from 'node:worker_threads'
import { join } from 'node:path'
import type { MetadataRefreshRepository } from '@main/repositories/metadataRefreshRepository'
import type { MetadataRefreshEvents } from './metadataRefreshEvents'
import type {
  MetadataRefreshWorkerInput,
  MetadataRefreshWorkerMessage,
} from './metadataRefreshTypes'
import { logger } from '@main/logging/logger'
import type { DatabaseWriteAdmission } from '@main/database/databaseWriteAdmission'
import { createMetadataRefreshCommitter } from './metadataRefreshCommitter'
import { createMetadataRefreshJobSettlement } from './metadataRefreshJobSettlement'
import {
  closeWorkerMessageCredits,
  createWorkerMessageCredits,
  releaseWorkerMessageCredit,
} from '@main/shared/workerMessageCredits'

function getWorkerPath(): string {
  return join(__dirname, 'features/metadata/metadataRefreshWorker.js')
}

export type { MetadataRefreshProgress } from './metadataRefreshTypes'

export class MetadataRefreshWorkerHost {
  private activeWorker: Worker | null = null
  private activeJobId: number | null = null
  private activeJobFinalizer:
    | ((reason: string, interrupted?: boolean) => void | Promise<void>)
    | null = null
  private readonly pendingMessages = new Set<Promise<void>>()
  private pendingFinalization: (() => void) | null = null
  private termination: Promise<number> | null = null
  private terminationFailed = false
  private readonly exitedWorkers = new WeakSet<Worker>()

  constructor(
    private readonly repository: MetadataRefreshRepository,
    private readonly events: MetadataRefreshEvents,
    private readonly onIdle: () => void,
    private readonly writeAdmission?: DatabaseWriteAdmission,
  ) {}

  get jobId(): number | null {
    return this.activeJobId
  }

  recoverPendingFinalizationAdmitted(): void {
    const finalize = this.pendingFinalization
    if (!finalize) return
    if (this.termination || this.terminationFailed)
      throw new Error('Metadata refresh termination is not confirmed')
    finalize()
    if (this.pendingFinalization === finalize) this.pendingFinalization = null
  }

  async shutdown(reason = 'Application shutdown interrupted refresh'): Promise<void> {
    const worker = this.activeWorker
    const jobId = this.activeJobId
    const finalize = this.activeJobFinalizer
    this.activeWorker = null
    this.activeJobId = null
    this.activeJobFinalizer = null
    if (worker) {
      try {
        await (this.termination ?? worker.terminate())
        this.termination = null
        this.terminationFailed = false
      } catch (error) {
        if (!this.exitedWorkers.has(worker)) {
          this.terminationFailed = true
          this.activeWorker = worker
          this.activeJobId = jobId
          this.activeJobFinalizer = finalize
          throw error
        }
        // Exit confirms the connection/worker is gone even if terminate rejected.
        // Results ignored during interruption cannot justify normal completion;
        // drain them, then persist the interrupted terminal below.
        this.termination = null
        this.terminationFailed = false
      }
    }
    while (this.pendingMessages.size > 0) await Promise.allSettled([...this.pendingMessages])
    try {
      if (this.pendingFinalization) {
        if (this.writeAdmission)
          await this.writeAdmission.runWrite(() => this.recoverPendingFinalizationAdmitted())
        else this.recoverPendingFinalizationAdmitted()
      } else await finalize?.(reason, true)
      if (!this.activeWorker && this.activeJobId === jobId) {
        this.activeJobId = null
        this.activeJobFinalizer = null
      }
    } catch (error) {
      // The worker is already terminated, but retain its finalizer for a safe retry.
      this.activeJobId = jobId
      this.activeJobFinalizer = finalize
      throw error
    }
  }

  start(input: MetadataRefreshWorkerInput): void {
    const changedReason = this.getChangedReason(input.jobId)
    const messageCredits = createWorkerMessageCredits(32)
    const worker = new Worker(getWorkerPath(), {
      workerData: { ...input, messageCredits },
    })

    this.activeWorker = worker
    this.activeJobId = input.jobId

    let messages = Promise.resolve()
    const isCurrent = () => this.activeWorker === worker && this.activeJobId === input.jobId

    const cleanup = (): void => {
      closeWorkerMessageCredits(messageCredits)
      if (this.activeWorker === worker) {
        this.activeWorker = null
        this.activeJobId = null
        this.activeJobFinalizer = null
        queueMicrotask(() => this.onIdle())
      }
    }

    const write = <T>(operation: () => T): T | Promise<T> =>
      this.writeAdmission ? this.writeAdmission.runWriteMaybe(operation) : operation()
    const results = createMetadataRefreshCommitter({
      input,
      repository: this.repository,
      events: this.events,
      isWorkerCurrent: () => this.activeWorker === worker,
      isJobCurrent: isCurrent,
      writeAdmission: this.writeAdmission,
    })
    const settlement = createMetadataRefreshJobSettlement({
      jobId: input.jobId,
      totalTracks: input.tracks.length,
      changedReason,
      results,
      repository: this.repository,
      events: this.events,
      isCurrent,
      cleanup,
      write,
      enqueue: (operation) => enqueue(operation),
    })
    const finalize = (reason?: string, interrupted = false): void | Promise<void> => {
      if (this.pendingFinalization) return
      return write(() => settlement.finalizeNow(reason, interrupted))
    }
    this.activeJobFinalizer = finalize

    const handleMessage = async (message: MetadataRefreshWorkerMessage): Promise<void> => {
      if (
        this.pendingFinalization ||
        this.activeWorker !== worker ||
        this.activeJobId !== input.jobId
      )
        return
      switch (message.type) {
        case 'result': {
          await results.commitResult(message.payload)
          break
        }
        case 'failure': {
          await results.recordFailure(message.payload)
          break
        }
        case 'progress': {
          settlement.scheduleProgress()
          break
        }

        case 'complete': {
          await finalize()
          break
        }

        case 'fatal': {
          await finalize(message.payload.reason)
          break
        }
      }
    }

    const recoverMessageFailure = async (error: unknown): Promise<void> => {
      logger.error({ err: error, jobId: input.jobId }, 'Metadata message processing failed')
      try {
        await finalize(error instanceof Error ? error.message : 'Metadata commit failed')
      } catch (finalizeError) {
        logger.error(
          { err: finalizeError, jobId: input.jobId },
          'Unable to persist metadata refresh failure',
        )
        if (!settlement.terminal && isCurrent()) {
          settlement.cancelProgress()
          const reason = error instanceof Error ? error.message : 'Metadata commit failed'
          this.pendingFinalization = () => settlement.finalizeNow(reason, true)
          const termination = worker.terminate()
          this.termination = termination
          void termination.then(
            () => {
              if (this.termination === termination) this.termination = null
            },
            (terminateError: unknown) => {
              if (this.termination === termination) this.termination = null
              this.terminationFailed = true
              logger.error(
                { err: terminateError, jobId: input.jobId },
                'Unable to terminate metadata worker',
              )
            },
          )
          this.writeAdmission?.onAvailable(() => {
            void termination
              .then(async () => {
                if (this.pendingFinalization)
                  await this.writeAdmission!.runWrite(() =>
                    this.recoverPendingFinalizationAdmitted(),
                  )
              })
              .catch((recoveryError: unknown) =>
                logger.error(
                  { err: recoveryError, jobId: input.jobId },
                  'Unable to recover metadata refresh finalization',
                ),
              )
          })
        }
      }
    }

    const enqueue = (operation: () => Promise<void> | void): void => {
      messages = messages.then(operation).catch(recoverMessageFailure)
      const pending = messages
      this.pendingMessages.add(pending)
      void pending.then(
        () => this.pendingMessages.delete(pending),
        () => this.pendingMessages.delete(pending),
      )
    }
    worker.on('message', (message: MetadataRefreshWorkerMessage) =>
      enqueue(async () => {
        await handleMessage(message)
        if (message.sequence !== undefined) releaseWorkerMessageCredit(messageCredits)
      }),
    )

    worker.on('error', (error) =>
      enqueue(() => {
        return finalize(error.message)
      }),
    )

    worker.on('exit', (code) => {
      this.exitedWorkers.add(worker)
      enqueue(() => {
        // Only handle unexpected exit — normal completion is handled by the
        // 'complete' or 'fatal' message handlers which call cleanup() first.
        return finalize(`Worker exited unexpectedly (code ${code})`)
      })
    })
  }

  private getChangedReason(jobId: number): 'metadata-refresh' | 'file-change' {
    const job = this.repository.getJobById(jobId)

    return job?.scope === 'file-change' ? 'file-change' : 'metadata-refresh'
  }
}
