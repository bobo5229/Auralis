import type { ForegroundStep } from './albumForegroundPlan'

export interface ForegroundExecution {
  restore(): void
  onComplete(callback: () => void): void
}

/** Apply only threshold changes; inherited theme tokens need no per-frame animation. */
export function startTimedForeground(
  target: HTMLElement,
  reference: Animation,
  steps: readonly ForegroundStep[],
  duration: number,
): ForegroundExecution {
  const saved = Object.keys(steps[0].colors).map((token) => ({
    token,
    value: target.style.getPropertyValue(token),
    priority: target.style.getPropertyPriority(token),
  }))
  const timers: ReturnType<typeof setTimeout>[] = []
  const elapsed = typeof reference.currentTime === 'number' ? reference.currentTime : 0
  const apply = (colors: Record<string, string>) => {
    for (const [token, value] of Object.entries(colors)) target.style.setProperty(token, value)
  }
  let current = steps[0]
  for (const step of steps) {
    const delay = step.offset * duration - elapsed
    if (delay <= 0) current = step
    else timers.push(setTimeout(() => apply(step.colors), delay))
  }
  apply(current.colors)
  return {
    restore() {
      for (const timer of timers) clearTimeout(timer)
      for (const { token, value, priority } of saved) {
        if (value) target.style.setProperty(token, value, priority)
        else target.style.removeProperty(token)
      }
    },
    onComplete(callback) {
      // Both completion and cancellation restore the saved inline theme tokens.
      void reference.finished.then(callback, callback)
    },
  }
}

/** Keep album foreground changes on the same timeline as their surface transition. */
export function startAnimatedForeground(
  target: HTMLElement,
  reference: Animation,
  steps: readonly ForegroundStep[],
  duration: number,
): ForegroundExecution {
  const animation = target.animate(
    steps.map((step) => ({ ...step.colors, offset: step.offset, easing: 'steps(1, end)' })),
    { duration, easing: 'linear', fill: 'both' },
  )
  animation.startTime = reference.startTime
  return {
    restore: () => animation.cancel(),
    onComplete(callback) {
      // Replacement/disposal owns cancellation; it must not finish a newer task.
      void animation.finished.then(callback, () => {})
    },
  }
}
