import {
  parseSurfaceColor,
  planAlbumForeground,
  type ForegroundChoice,
  type ForegroundStep,
} from './albumForegroundPlan'
import { getRelativeLuminance } from '@renderer/shared/color/colorMath'
import type { ForegroundReadiness } from '@renderer/shared/color/foregroundReadiness'
import { startAnimatedForeground, startTimedForeground } from './albumForegroundExecution'

interface SurfaceSpec {
  selector: string
  reference: () => HTMLElement | null
  tokens: Record<string, string>
}
interface ForegroundSource {
  reference: Animation | undefined
  backdropReference: Animation | undefined
  isFloatingLyrics: boolean
}
interface ActiveForeground extends ForegroundSource {
  reference: Animation
  restore: () => void
}
interface ForegroundPlan {
  duration: number
  steps: ForegroundStep[]
  choices: Record<string, ForegroundChoice>
}

function readColorTransition(reference: Animation | undefined) {
  const effect = reference?.effect as KeyframeEffect | null | undefined
  const frames = effect?.getKeyframes()
  const from = parseSurfaceColor(String(frames?.[0]?.['--album-surface-color'] ?? ''))
  const to = parseSurfaceColor(String(frames?.[frames.length - 1]?.['--album-surface-color'] ?? ''))
  const duration = effect?.getTiming().duration
  if (!from || !to || typeof duration !== 'number' || duration <= 0) return null
  return { from, to, duration }
}

function readForegroundChoices(
  targetStyle: CSSStyleDeclaration,
  shellStyle: CSSStyleDeclaration,
  tokens: Record<string, string>,
): Record<string, ForegroundChoice> {
  const choices: Record<string, ForegroundChoice> = {}
  for (const [token, fallback] of Object.entries(tokens)) {
    const desired =
      parseSurfaceColor(targetStyle.getPropertyValue(token)) ??
      parseSurfaceColor(shellStyle.getPropertyValue(fallback))
    const preferred = parseSurfaceColor(shellStyle.getPropertyValue(fallback)) ?? desired
    if (desired && preferred) choices[token] = { target: desired, preferred }
  }
  return choices
}

function readBackdropTransition(
  backdropReference: Animation | undefined,
  reference: Animation,
  duration: number,
) {
  const backdrop = readColorTransition(backdropReference)
  if (
    !backdrop ||
    typeof reference.startTime !== 'number' ||
    typeof backdropReference?.startTime !== 'number'
  )
    return undefined
  return {
    from: backdrop.from,
    to: backdrop.to,
    offset: (reference.startTime - backdropReference.startTime) / backdrop.duration,
    scale: duration / backdrop.duration,
  }
}

function resolveForegroundReadiness(
  plan: ForegroundPlan,
  reference: Animation,
): ForegroundReadiness | null {
  const desired = plan.choices['--auralis-text']?.target
  if (!desired || typeof reference.currentTime !== 'number') return null
  const targetIsDark = getRelativeLuminance(desired) < 0.18
  const matching = plan.steps.find((step) => {
    const color = parseSurfaceColor(step.colors['--auralis-text'] ?? '')
    return color && getRelativeLuminance(color) < 0.18 === targetIsDark
  })
  return matching
    ? {
        target: desired,
        readyAt:
          performance.now() +
          Math.max(0, matching.offset * plan.duration - reference.currentTime) +
          17,
      }
    : null
}

/** Switch foreground tokens only at precomputed contrast thresholds. */
export function createAlbumForegroundSynchronization(
  shell: HTMLElement,
  main: HTMLElement,
  moreClock: HTMLElement,
  lyricsClock: HTMLElement,
  onMainReadiness?: (readiness: ForegroundReadiness | null) => void,
): { sync: () => void; dispose: () => void } {
  const specs: SurfaceSpec[] = [
    {
      selector: '.app-main',
      reference: () => main,
      tokens: {
        '--auralis-text': '--auralis-text',
        '--auralis-text-muted': '--auralis-text-muted',
        '--auralis-text-faint': '--auralis-text-faint',
        '--auralis-text-subtle': '--auralis-text-faint',
        '--album-detail-divider': '--auralis-text',
      },
    },
    {
      selector: '.app-sidebar',
      reference: () => shell.querySelector<HTMLElement>('.app-sidebar'),
      tokens: {
        '--auralis-text': '--auralis-text',
        '--auralis-text-muted': '--auralis-text-muted',
        '--auralis-text-faint': '--auralis-text-faint',
        '--auralis-text-subtle': '--auralis-text-faint',
        '--auralis-sidebar-active-text': '--auralis-text',
        '--auralis-sidebar-brand-text': '--auralis-text',
      },
    },
    {
      selector: '.now-playing-panel',
      reference: () => lyricsClock,
      tokens: {
        '--auralis-lyrics-active': '--auralis-lyrics-active',
        '--auralis-lyrics-inactive': '--auralis-lyrics-inactive',
        '--auralis-text': '--auralis-text',
        '--auralis-text-muted': '--auralis-text-muted',
        '--auralis-text-faint': '--auralis-text-faint',
      },
    },
    {
      selector: '.album-more-gallery',
      reference: () => moreClock,
      tokens: {
        '--album-detail-more-text': '--auralis-text',
        '--album-detail-more-faint': '--auralis-text-faint',
      },
    },
  ]
  const active = new Map<HTMLElement, ActiveForeground>()
  let disposed = false

  function referenceFor(element: HTMLElement): Animation | undefined {
    return element
      .getAnimations()
      .find(
        (animation) =>
          'transitionProperty' in animation &&
          animation.transitionProperty === '--album-surface-color' &&
          animation.playState === 'running',
      )
  }

  function readSource(target: HTMLElement, spec: SurfaceSpec): ForegroundSource {
    const referenceNode = spec.reference()
    const isFloatingLyrics =
      target.matches('.now-playing-panel') && shell.classList.contains('is-lyrics-floating')
    return {
      reference: referenceNode ? referenceFor(referenceNode) : undefined,
      backdropReference: isFloatingLyrics ? referenceFor(main) : undefined,
      isFloatingLyrics,
    }
  }

  function readForegroundPlan(
    target: HTMLElement,
    spec: SurfaceSpec,
    source: ForegroundSource,
    reference: Animation,
  ): ForegroundPlan | null {
    const transition = readColorTransition(reference)
    if (!transition) return null
    const targetStyle = getComputedStyle(target)
    const shellStyle = getComputedStyle(shell)
    const backdrop = parseSurfaceColor(shellStyle.getPropertyValue('--auralis-main-bg')) ?? {
      r: 26,
      g: 26,
      b: 26,
      a: 1,
    }
    const choices = readForegroundChoices(targetStyle, shellStyle, spec.tokens)
    if (!Object.keys(choices).length) return null
    // Floating lyrics reveal a moving main surface instead of a static shell color.
    const currentMain = source.isFloatingLyrics
      ? (parseSurfaceColor(getComputedStyle(main).backgroundColor) ?? backdrop)
      : backdrop
    const backdropTransition = readBackdropTransition(
      source.backdropReference,
      reference,
      transition.duration,
    )
    return {
      duration: transition.duration,
      choices,
      steps: planAlbumForeground(
        transition.from,
        transition.to,
        currentMain,
        choices,
        backdropTransition,
      ),
    }
  }

  function releaseTarget(target: HTMLElement): void {
    const previous = active.get(target)
    if (!previous) return
    previous.restore()
    active.delete(target)
    if (target === main) onMainReadiness?.(null)
  }

  function syncTarget(target: HTMLElement, spec: SurfaceSpec): void {
    const source = readSource(target, spec)
    const { reference, backdropReference, isFloatingLyrics } = source
    const previous = active.get(target)
    if (
      previous &&
      previous.reference === reference &&
      previous.backdropReference === backdropReference &&
      previous.isFloatingLyrics === isFloatingLyrics
    )
      return
    releaseTarget(target)
    if (
      !reference ||
      reference.startTime === null ||
      (backdropReference && backdropReference.startTime === null) ||
      disposed
    )
      return
    const plan = readForegroundPlan(target, spec, source, reference)
    if (!plan) return
    const timed = !shell.classList.contains('has-album-detail-color') && !isFloatingLyrics
    const execution = timed
      ? startTimedForeground(target, reference, plan.steps, plan.duration)
      : startAnimatedForeground(target, reference, plan.steps, plan.duration)
    if (!timed && target === main && onMainReadiness)
      onMainReadiness(resolveForegroundReadiness(plan, reference))
    const entry: ActiveForeground = { ...source, reference, restore: execution.restore }
    active.set(target, entry)
    execution.onComplete(() => {
      // One source clock may serve successive tasks when the backdrop or layout changes.
      if (active.get(target) !== entry) return
      releaseTarget(target)
    })
  }

  function sync(): void {
    if (disposed) return
    const seen = new Set<HTMLElement>()
    for (const spec of specs)
      for (const target of shell.querySelectorAll<HTMLElement>(spec.selector)) {
        seen.add(target)
        syncTarget(target, spec)
      }
    for (const [target, state] of active)
      if (!seen.has(target)) {
        state.restore()
        active.delete(target)
      }
  }
  function dispose(): void {
    disposed = true
    for (const state of active.values()) state.restore()
    active.clear()
    onMainReadiness?.(null)
  }
  return { sync, dispose }
}
