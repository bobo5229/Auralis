import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { h, nextTick, reactive } from 'vue'
import {
  shellTestDocument as doc,
  ShellTestElement,
  shellTestRenderer,
} from '@renderer/testUtils/rendererTestHost'
import FluidArtworkBackground from './FluidArtworkBackground.vue'

const fixture = vi.hoisted(() => ({
  instances: [] as Array<{
    canvas: EventTarget & { remove: ReturnType<typeof vi.fn> }
    setAlbum: ReturnType<typeof vi.fn>
    pause: ReturnType<typeof vi.fn>
    resume: ReturnType<typeof vi.fn>
    dispose: ReturnType<typeof vi.fn>
    setFPS: ReturnType<typeof vi.fn>
    setFlowSpeed: ReturnType<typeof vi.fn>
    setStaticMode: ReturnType<typeof vi.fn>
  }>,
  load: vi.fn(),
}))
vi.mock('./loadBackgroundArtwork', () => ({ loadBackgroundArtwork: fixture.load }))
vi.mock('@applemusic-like-lyrics/core', () => ({
  MeshGradientRenderer: class {},
  BackgroundRender: {
    new: () => {
      const canvas = Object.assign(new EventTarget(), { style: {}, remove: vi.fn() })
      const instance = {
        canvas,
        getElement: () => canvas,
        setAlbum: vi.fn(async () => {}),
        pause: vi.fn(),
        resume: vi.fn(),
        dispose: vi.fn(),
        setFPS: vi.fn(),
        setFlowSpeed: vi.fn(),
        setStaticMode: vi.fn(),
        setLowFreqVolume: vi.fn(),
        setRenderScale: vi.fn(),
      }
      fixture.instances.push(instance)
      return instance
    },
  },
}))
const cleanups: Array<() => void> = []
let motion: EventTarget & { matches: boolean }
beforeEach(() => {
  vi.useFakeTimers()
  fixture.instances.length = 0
  fixture.load.mockReset().mockImplementation(async (source, tone) => ({ source, tone }))
  doc.body.replaceChildren()
  motion = Object.assign(new EventTarget(), { matches: false })
  vi.stubGlobal('window', { matchMedia: () => motion })
  vi.stubGlobal('document', Object.assign(doc, { visibilityState: 'visible', hidden: false }))
  Object.defineProperty(ShellTestElement.prototype, 'prepend', {
    configurable: true,
    value() {},
  })
})
afterEach(() => {
  cleanups.splice(0).forEach((cleanup) => cleanup())
  Reflect.deleteProperty(ShellTestElement.prototype, 'prepend')
  vi.useRealTimers()
  vi.unstubAllGlobals()
})
async function flush() {
  await nextTick()
  await vi.advanceTimersByTimeAsync(0)
  await vi.dynamicImportSettled()
  await nextTick()
}
async function mount() {
  const state = reactive({
    artworkUrl: 'album-a',
    tone: null as { r: number; g: number; b: number } | null,
    active: true,
    playing: false,
    enabled: true,
    visible: true,
    windowVisible: true,
    deferInitialization: false,
    fps: 30,
    flowSpeed: 0.6,
  })
  const root = new ShellTestElement()
  doc.body.append(root)
  const unavailable = vi.fn()
  const app = shellTestRenderer.createApp({
    render: () =>
      h(FluidArtworkBackground, {
        ...state,
        target: doc.body as unknown as HTMLElement,
        onUnavailable: unavailable,
      }),
  })
  app.mount(root)
  const unmount = () => app.unmount()
  cleanups.push(unmount)
  await flush()
  return { state, renderer: fixture.instances[0], unavailable, unmount }
}

it('uses the requested browsing animation parameters and updates a custom color on the same cover', async () => {
  const { state, renderer } = await mount()
  expect(renderer.setFPS).toHaveBeenLastCalledWith(30)
  expect(renderer.setFlowSpeed).toHaveBeenLastCalledWith(0.6)
  expect(renderer.setAlbum).toHaveBeenLastCalledWith({ source: 'album-a', tone: null })
  state.tone = { r: 230, g: 60, b: 90 }
  await flush()
  expect(renderer.setAlbum).toHaveBeenLastCalledWith({ source: 'album-a', tone: state.tone })
  state.tone = null
  await flush()
  expect(renderer.setAlbum).toHaveBeenLastCalledWith({ source: 'album-a', tone: null })
  expect(fixture.instances).toHaveLength(1)
})

it('discards late image loads when returning to the previously committed album', async () => {
  const { state, renderer } = await mount()
  let resolve!: (image: unknown) => void
  fixture.load.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done
      }),
  )
  state.artworkUrl = 'album-b'
  await flush()
  state.artworkUrl = 'album-a'
  await flush()
  resolve({ source: 'album-b', tone: null })
  await flush()
  expect(renderer.setAlbum).toHaveBeenLastCalledWith({ source: 'album-a', tone: null })
  expect(renderer.setAlbum.mock.calls.some(([image]) => image.source === 'album-b')).toBe(false)
})

it('pauses for hidden windows, resumes, honors reduced motion and releases the canvas', async () => {
  const { state, renderer, unmount } = await mount()
  state.windowVisible = false
  await flush()
  expect(renderer.pause).toHaveBeenCalled()
  state.windowVisible = true
  await flush()
  expect(renderer.resume).toHaveBeenCalled()
  motion.matches = true
  motion.dispatchEvent(Object.assign(new Event('change'), { matches: true }))
  expect(renderer.setStaticMode).toHaveBeenLastCalledWith(true)
  unmount()
  cleanups.pop()
  await flush()
  expect(renderer.dispose).toHaveBeenCalledOnce()
  expect(renderer.canvas.remove).toHaveBeenCalledOnce()
})

it('rebuilds lost WebGL resources and reloads the current source', async () => {
  const { renderer } = await mount()
  const lost = new Event('webglcontextlost', { cancelable: true })
  renderer.canvas.dispatchEvent(lost)
  expect(lost.defaultPrevented).toBe(true)
  renderer.canvas.dispatchEvent(new Event('webglcontextrestored'))
  await flush()
  expect(renderer.dispose).toHaveBeenCalledOnce()
  expect(fixture.instances).toHaveLength(2)
  expect(fixture.instances[1].setAlbum).toHaveBeenLastCalledWith({ source: 'album-a', tone: null })
})

it.each(['reset tone', 'change cover'])('recovers from failed artwork on %s', async (action) => {
  const { state, renderer, unavailable } = await mount()
  const error = new Error('image unavailable')
  fixture.load.mockRejectedValueOnce(error).mockRejectedValueOnce(error)
  state.tone = { r: 120, g: 20, b: 60 }
  await flush()
  const surface = doc.body.querySelector('.fluid-artwork-background')!
  expect(unavailable).not.toHaveBeenCalled()
  expect(surface.style.visibility).toBe('hidden')
  expect(renderer.pause).toHaveBeenCalled()
  const attempts = fixture.load.mock.calls.length
  state.windowVisible = false
  await flush()
  state.windowVisible = true
  await flush()
  expect(fixture.load).toHaveBeenCalledTimes(attempts)
  renderer.resume.mockClear()
  if (action === 'reset tone') state.tone = null
  else state.artworkUrl = 'album-b'
  await flush()
  expect(renderer.setAlbum).toHaveBeenLastCalledWith({ source: state.artworkUrl, tone: state.tone })
  expect(surface.style.visibility).toBe('visible')
  expect(renderer.resume).toHaveBeenCalled()
})
