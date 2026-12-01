import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ShellTestAnimation,
  ShellTestElement,
  ShellTestStyle,
} from '@renderer/testUtils/rendererTestHost'
import { createAlbumForegroundSynchronization } from './albumForegroundSynchronization'
import { parseSurfaceColor, planAlbumForeground } from './albumForegroundPlan'
import { getRelativeLuminance } from '@renderer/shared/color/colorMath'

class TestAnimation extends ShellTestAnimation {
  startTime: number | null = 100
  currentTime = 0
  playState = 'running'
  transitionProperty?: string
  private complete!: () => void
  private reject!: () => void
  override readonly finished = new Promise<void>((resolve, reject) => {
    this.complete = resolve
    this.reject = () => reject(new Error('Animation cancelled'))
  })
  constructor(frames: Keyframe[], options: KeyframeAnimationOptions) {
    super(frames, options)
    void this.finished.catch(() => undefined)
  }
  get effect() {
    return {
      getKeyframes: () => this.keyframes,
      getTiming: () => this.options,
    }
  }
  override finish(): void {
    this.playState = 'finished'
    this.complete()
  }
  override cancel(): void {
    this.cancelled = true
    this.playState = 'idle'
    this.reject()
  }
}

class TestStyle extends ShellTestStyle {
  private priorities = new Map<string, string>()
  override setProperty(token: string, value: string, priority = ''): void {
    super.setProperty(token, value)
    this.priorities.set(token, priority)
  }
  override getPropertyPriority(token = ''): string {
    return this.priorities.get(token) ?? ''
  }
  override removeProperty(token: string): void {
    super.removeProperty(token)
    this.priorities.delete(token)
  }
}

function surface(className: string) {
  const element = Object.assign(new ShellTestElement(), {
    style: new TestStyle(),
    computed: new ShellTestStyle(),
    references: [] as TestAnimation[],
    backgroundColor: 'rgb(26 26 26)',
    getAnimations(this: ShellTestElement & { references: TestAnimation[] }) {
      return [...this.references, ...this.animations]
    },
  })
  element.className = className
  vi.spyOn(element, 'animate').mockImplementation((frames, options) => {
    const animation = new TestAnimation(frames as Keyframe[], options as KeyframeAnimationOptions)
    element.animations.push(animation)
    return animation
  })
  return element
}

function transition(from = '#1a1a1a', to = 'rgb(190 238 179)', duration = 1000) {
  const animation = new TestAnimation(
    [{ '--album-surface-color': from }, { '--album-surface-color': to }],
    { duration },
  )
  animation.transitionProperty = '--album-surface-color'
  return animation
}

type Surface = ReturnType<typeof surface>
let shell: Surface
let main: Surface
let lyrics: Surface
let moreClock: Surface
let lyricsClock: Surface
let current: ReturnType<typeof createAlbumForegroundSynchronization> | undefined
const ready = vi.fn()

function start() {
  current = createAlbumForegroundSynchronization(
    shell as unknown as HTMLElement,
    main as unknown as HTMLElement,
    moreClock as unknown as HTMLElement,
    lyricsClock as unknown as HTMLElement,
    ready,
  )
  current.sync()
  return current
}
function expectedPlan() {
  return planAlbumForeground(
    parseSurfaceColor('#1a1a1a')!,
    parseSurfaceColor('rgb(190 238 179)')!,
    { r: 26, g: 26, b: 26 },
    {
      '--auralis-text': { target: { r: 32, g: 32, b: 32 }, preferred: { r: 216, g: 216, b: 216 } },
      '--album-detail-divider': {
        target: { r: 216, g: 216, b: 216 },
        preferred: { r: 216, g: 216, b: 216 },
      },
    },
  )
}
async function flush() {
  await Promise.resolve()
  await Promise.resolve()
}

beforeEach(() => {
  vi.useFakeTimers()
  ready.mockClear()
  shell = surface('app-shell')
  main = surface('app-main')
  lyrics = surface('now-playing-panel')
  moreClock = surface('album-more-color-clock')
  lyricsClock = surface('album-lyrics-color-clock')
  shell.append(main)
  shell.append(lyrics)
  shell.computed.setProperty('--auralis-main-bg', '#1a1a1a')
  shell.computed.setProperty('--auralis-text', 'rgb(216 216 216)')
  main.computed.setProperty('--auralis-text', 'rgb(32 32 32)')
  lyrics.computed.setProperty('--auralis-text', 'rgb(32 32 32)')
  vi.stubGlobal('getComputedStyle', (element: Surface) => ({
    getPropertyValue: (token: string) =>
      element.style.getPropertyValue(token) || element.computed.getPropertyValue(token),
    backgroundColor: element.backgroundColor,
  }))
})
afterEach(() => {
  current?.dispose()
  current = undefined
  expect(vi.getTimerCount()).toBe(0)
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('album foreground synchronization', () => {
  it('joins an elapsed transition at the current threshold and applies only future steps', async () => {
    const reference = transition()
    const steps = expectedPlan()
    reference.currentTime = steps[1].offset * 1000 + 1
    main.references = [reference]
    main.style.setProperty('--auralis-text', 'rgb(32 32 32)', 'important')
    const sync = start()
    expect(main.style.getPropertyValue('--auralis-text')).toBe(steps[1].colors['--auralis-text'])
    const timers = vi.getTimerCount()
    sync.sync()
    expect(vi.getTimerCount()).toBe(timers)
    expect(main.animate).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1000)
    expect(main.style.getPropertyValue('--auralis-text')).toBe(
      steps.at(-1)!.colors['--auralis-text'],
    )
    reference.finish()
    await flush()
    expect(main.style.getPropertyValue('--auralis-text')).toBe('rgb(32 32 32)')
    expect(main.style.getPropertyPriority('--auralis-text')).toBe('important')
    expect(ready).toHaveBeenLastCalledWith(null)
  })

  it('restores timed tokens and cancels future steps when the source transition is cancelled', async () => {
    const reference = transition()
    main.references = [reference]
    start()
    expect(vi.getTimerCount()).toBeGreaterThan(0)
    reference.cancel()
    await flush()
    expect(main.style.getPropertyValue('--auralis-text')).toBe('')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('keeps replacement timers alive when the old source finishes late', async () => {
    const previous = transition()
    main.references = [previous]
    const sync = start()
    const replacement = transition('#eeeeee', '#1a1a1a')
    main.references = [replacement]
    sync.sync()
    const timers = vi.getTimerCount()
    expect(timers).toBeGreaterThan(0)
    previous.finish()
    await flush()
    expect(vi.getTimerCount()).toBe(timers)
    vi.advanceTimersByTime(1000)
    expect(main.style.getPropertyValue('--auralis-text')).toBe('rgb(216 216 216)')
    replacement.finish()
    await flush()
    expect(main.style.getPropertyValue('--auralis-text')).toBe('')
  })

  it.each(['pending start', 'invalid color', 'zero duration'])(
    'leaves CSS in control for a source with %s',
    (condition) => {
      const reference = transition(
        condition === 'invalid color' ? 'invalid' : '#1a1a1a',
        '#eeeeee',
        condition === 'zero duration' ? 0 : 1000,
      )
      if (condition === 'pending start') reference.startTime = null
      main.references = [reference]
      start()
      expect(main.animate).not.toHaveBeenCalled()
      expect(main.style.getPropertyValue('--auralis-text')).toBe('')
      expect(vi.getTimerCount()).toBe(0)
    },
  )

  it('aligns discrete WAAPI frames and main readiness with the source clock', async () => {
    shell.classList.add('has-album-detail-color')
    const reference = transition()
    reference.currentTime = 50
    main.references = [reference]
    start()
    const steps = expectedPlan()
    expect(main.animate).toHaveBeenCalledWith(
      steps.map((step) => ({ ...step.colors, offset: step.offset, easing: 'steps(1, end)' })),
      { duration: 1000, easing: 'linear', fill: 'both' },
    )
    const animation = main.animations[0] as TestAnimation
    expect(animation.startTime).toBe(reference.startTime)
    const matching = steps.find(
      (step) => getRelativeLuminance(parseSurfaceColor(step.colors['--auralis-text'])!) < 0.18,
    )!
    expect(ready).toHaveBeenLastCalledWith({
      target: { r: 32, g: 32, b: 32, a: 1 },
      readyAt: Math.max(0, matching.offset * 1000 - 50) + 17,
    })
    animation.finish()
    await flush()
    expect(animation.cancelled).toBe(true)
    expect(ready).toHaveBeenLastCalledWith(null)
  })

  it('does not let a finished old animation clear a replacement with the same source clock', async () => {
    shell.classList.add('is-lyrics-floating')
    const reference = transition()
    lyricsClock.references = [reference]
    main.references = [transition('#1a1a1a', '#eeeeee')]
    const sync = start()
    const old = lyrics.animations[0] as TestAnimation
    old.finish()
    main.references = [transition('#eeeeee', '#111111')]
    sync.sync()
    const replacement = lyrics.animations[1] as TestAnimation
    await flush()
    sync.sync()
    expect(lyrics.animations).toHaveLength(2)
    sync.dispose()
    expect(replacement.cancelled).toBe(true)
  })

  it('returns to light text when the album surface transitions from light to dark', () => {
    shell.classList.add('has-album-detail-color')
    main.computed.setProperty('--auralis-text', 'rgb(216 216 216)')
    main.references = [transition('#eeeeee', '#1a1a1a')]
    start()
    const frames = main.animations[0].keyframes as Keyframe[]
    expect(frames[0]['--auralis-text']).toBe('rgb(0 0 0)')
    expect(frames.at(-1)!['--auralis-text']).toBe('rgb(216 216 216)')
    expect(ready).toHaveBeenLastCalledWith({
      target: { r: 216, g: 216, b: 216, a: 1 },
      readyAt: expect.any(Number),
    })
  })

  it('plans floating lyrics against the moving main backdrop', () => {
    shell.classList.add('is-lyrics-floating')
    const foreground = transition('rgba(20, 20, 20, 0.3)', 'rgba(240, 240, 240, 0.1)', 500)
    foreground.startTime = 350
    lyricsClock.references = [foreground]
    main.references = [transition('#1a1a1a', '#eeeeee')]
    start()
    const steps = planAlbumForeground(
      parseSurfaceColor('rgba(20, 20, 20, 0.3)')!,
      parseSurfaceColor('rgba(240, 240, 240, 0.1)')!,
      { r: 26, g: 26, b: 26 },
      {
        '--auralis-text': {
          target: { r: 32, g: 32, b: 32 },
          preferred: { r: 216, g: 216, b: 216 },
        },
      },
      {
        from: parseSurfaceColor('#1a1a1a')!,
        to: parseSurfaceColor('#eeeeee')!,
        offset: 0.25,
        scale: 0.5,
      },
    )
    expect(lyrics.animate).toHaveBeenCalledWith(
      steps.map((step) => ({ ...step.colors, offset: step.offset, easing: 'steps(1, end)' })),
      { duration: 500, easing: 'linear', fill: 'both' },
    )
  })

  it.each([false, true])(
    'releases removed targets and remaining work on disposal (WAAPI: %s)',
    async (waapi) => {
      shell.classList.toggle('has-album-detail-color', waapi)
      const reference = transition()
      main.references = [reference]
      const sync = start()
      main.remove()
      sync.sync()
      expect(vi.getTimerCount()).toBe(0)
      if (waapi) expect(main.animations[0].cancelled).toBe(true)
      else expect(main.style.getPropertyValue('--auralis-text')).toBe('')
      sync.dispose()
      reference.finish()
      await flush()
      const calls = vi.mocked(main.animate).mock.calls.length
      sync.sync()
      expect(main.animate).toHaveBeenCalledTimes(calls)
    },
  )

  it.each([false, true])('releases active work on disposal (WAAPI: %s)', async (waapi) => {
    shell.classList.toggle('has-album-detail-color', waapi)
    main.references = [transition()]
    const sync = start()
    sync.dispose()
    expect(vi.getTimerCount()).toBe(0)
    if (waapi) expect(main.animations[0].cancelled).toBe(true)
    else expect(main.style.getPropertyValue('--auralis-text')).toBe('')
    await flush()
  })
})
