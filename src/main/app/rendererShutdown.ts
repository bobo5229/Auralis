interface Target {
  id: number
  isDestroyed(): boolean
  send(attempt: number): void
}

/** Keep IPC and storage open while renderers save pending effective play counts. */
export function createRendererShutdownBarrier(warn: (message: string) => void, timeoutMs = 3000) {
  const waiting = new Map<number, (ok: boolean) => void>()
  let attempt = 0
  return {
    acknowledge(id: number, sequence: number, ok: boolean) {
      if (sequence === attempt) waiting.get(id)?.(ok)
    },
    get attempt() {
      return attempt
    },
    async prepare(targets: Target[]) {
      attempt++
      const results = await Promise.all(
        targets
          .filter((target) => !target.isDestroyed())
          .map(
            (target) =>
              new Promise<boolean>((resolve) => {
                const finish = (ok: boolean) => {
                  clearTimeout(timer)
                  waiting.delete(target.id)
                  if (!ok)
                    warn('Renderer did not finish saving effective play counts before shutdown')
                  resolve(ok)
                }
                const timer = setTimeout(() => finish(false), timeoutMs)
                waiting.set(target.id, finish)
                try {
                  target.send(attempt)
                } catch {
                  finish(false)
                }
              }),
          ),
      )
      if (results.some((ok) => !ok)) throw new Error('Renderer did not finish shutdown')
    },
  }
}
