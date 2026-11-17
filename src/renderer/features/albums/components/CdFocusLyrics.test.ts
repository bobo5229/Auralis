import { afterEach, describe, expect, it, vi } from 'vitest'
import { h, nextTick, ref, shallowRef } from 'vue'
import {
  ShellTestElement,
  shellTestRenderer as renderer,
} from '@renderer/testUtils/rendererTestHost'
import { createCdDiscProjection, type CdDiscProjection } from '../utils/cdDiscProjection'
import CdFocusLyrics from './CdFocusLyrics.vue'

vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }))
vi.mock('@renderer/features/playback/composables/usePlayback', () => ({
  usePlayback: () => ({ state: { currentTrackId: 1 } }),
}))
vi.mock('@renderer/features/lyrics/composables/useTrackLyrics', async () => {
  const { ref } = await import('vue')
  return {
    useTrackLyrics: () => ({
      status: ref('lrc'),
      loadFailed: ref(false),
      rawLyrics: ref(''),
      parsedLines: ref([{ time: 0, text: 'A lyric line' }]),
      activeIndex: ref(0),
    }),
  }
})
vi.mock('@renderer/features/lyrics/composables/useReducedMotion', async () => {
  const { ref } = await import('vue')
  return { useReducedMotion: () => ({ matches: ref(true), dispose: vi.fn() }) }
})

let unmount: (() => void) | undefined
afterEach(() => {
  unmount?.()
  unmount = undefined
  vi.restoreAllMocks()
  Reflect.deleteProperty(ShellTestElement.prototype, 'getComputedTextLength')
  vi.unstubAllGlobals()
})
async function settle() {
  for (let index = 0; index < 12; index++) await nextTick()
}
async function setup() {
  const stage = new ShellTestElement('section')
  Object.defineProperties(stage, { clientWidth: { value: 1200 }, clientHeight: { value: 700 } })
  const selector = vi.spyOn(stage, 'querySelector').mockImplementation(() => {
    throw new Error('Lyrics must not inspect stage descendants')
  })
  const observers: { observe: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn> }[] =
    []
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn()
      disconnect = vi.fn()
      constructor() {
        observers.push(this)
      }
    },
  )
  vi.stubGlobal(
    'MutationObserver',
    class {
      constructor() {
        throw new Error('Stage styles must not be observed by lyrics')
      }
    },
  )
  vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: () => '', font: '24px sans-serif' }))
  vi.stubGlobal('document', { fonts: { load: async () => [] } })
  Object.defineProperty(ShellTestElement.prototype, 'getComputedTextLength', {
    configurable: true,
    value: () => 12,
  })
  const active = ref(true)
  const projection = shallowRef<CdDiscProjection | null>(
    createCdDiscProjection({
      cx: 600,
      cy: 350,
      scale: 1,
      rotation: { x: 9, y: -42, z: 24 },
      hover: { x: 0, y: 0 },
    }),
  )
  const root = new ShellTestElement('main')
  const app = renderer.createApp({
    render: () =>
      h(CdFocusLyrics, {
        active: active.value,
        stage: stage as unknown as HTMLElement,
        projection: projection.value,
        accent: 'red',
        information: null,
        tracks: null,
        playbackInformation: null,
      }),
  })
  app.mount(root)
  unmount = () => app.unmount()
  await settle()
  const arc = () => stage.children.find((node) => node.className === 'cd-lyric-arc')!
  return { stage, projection, selector, active, observers, arc }
}

describe('CD focus lyrics projection input', () => {
  it('renders from explicit projection without inspecting stage DOM or observing its styles', async () => {
    const f = await setup()
    expect(f.arc()).toBeDefined()
    expect(f.arc().props.viewBox).toBe('0 0 1200 700')
    expect(f.arc().querySelector('path')?.props.d).toContain('M')
    expect(f.selector).not.toHaveBeenCalled()
  })

  it('updates the arc when pose changes without recreating resize observers', async () => {
    const f = await setup()
    const path = f.arc().querySelector('path')!
    const previous = path.props.d
    const observerCount = f.observers.length
    f.projection.value = createCdDiscProjection({
      cx: 600,
      cy: 350,
      scale: 1,
      rotation: { x: 30, y: -15, z: 24 },
      hover: { x: 3, y: -2 },
    })
    await settle()
    expect(path.props.d).not.toBe(previous)
    expect(f.observers).toHaveLength(observerCount)
    expect(f.selector).not.toHaveBeenCalled()
  })

  it('clears the lyric target when projection disappears and releases observers on exit', async () => {
    const f = await setup()
    const initial = f.projection.value
    f.projection.value = null
    await settle()
    expect(f.arc()).toBeUndefined()
    f.projection.value = initial
    await settle()
    expect(f.arc()).toBeDefined()
    f.active.value = false
    await settle()
    expect(f.arc()).toBeUndefined()
    expect(f.observers.every((observer) => observer.disconnect.mock.calls.length > 0)).toBe(true)
  })
})
