import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { h, nextTick, reactive } from 'vue'
import {
  shellTestDocument as doc,
  ShellTestElement,
  shellTestRenderer,
} from '@renderer/testUtils/rendererTestHost'
import {
  usePlayerDisplayMode,
  _resetDisplayModeStateForTesting,
} from '@renderer/features/playback/composables/usePlayerDisplayMode'
import { setAlbumColorPreference } from '../albumColorPreferences'
import AlbumDetailBackground from './AlbumDetailBackground.vue'

vi.mock('@renderer/shared/artwork/background/FluidArtworkBackground.vue', () => ({
  default: {
    inheritAttrs: false,
    setup: (_props: unknown, { attrs }: { attrs: Record<string, unknown> }) =>
      () => h('div', { class: 'flow-probe', ...attrs }),
  },
}))
const cleanups: Array<() => void> = []
beforeEach(() => {
  doc.body.replaceChildren()
  _resetDisplayModeStateForTesting()
  const storage = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  })
  vi.stubGlobal('window', {})
  vi.stubGlobal('document', Object.assign(doc, { hidden: false }))
})
afterEach(() => {
  cleanups.splice(0).forEach((cleanup) => cleanup())
  vi.unstubAllGlobals()
})
async function mount() {
  const state = reactive({
    artworkUrl: 'browsed-album' as string | null,
    active: true,
    anchors: [{ id: 9191, createdAt: 'test-album-a' }],
  })
  const root = new ShellTestElement()
  doc.body.append(root)
  const app = shellTestRenderer.createApp({ render: () => h(AlbumDetailBackground, state) })
  app.mount(root)
  cleanups.push(() => app.unmount())
  await nextTick()
  const probe = () => root.querySelector('.flow-probe')!.props
  return { state, probe }
}

it('passes the viewed cover and uses a browsing flow independent of playback', async () => {
  const { state, probe } = await mount()
  expect(probe()['artwork-url']).toBe('browsed-album')
  expect(probe().fps).toBe(30)
  expect(probe()['flow-speed']).toBe(0.6)
  expect(probe().playing).toBe(false)
  expect(probe().vignette).toBe(false)
  state.artworkUrl = 'next-browsed-album'
  await nextTick()
  expect(probe()['artwork-url']).toBe('next-browsed-album')
})

it('updates custom tone immediately, clears it on reset and changes preference with the album', async () => {
  const { state, probe } = await mount()
  const tone = { r: 120, g: 180, b: 210 }
  expect(setAlbumColorPreference(state.anchors, tone)).toBe(true)
  await nextTick()
  expect(probe().tone).toEqual(tone)
  expect(setAlbumColorPreference(state.anchors, null)).toBe(true)
  await nextTick()
  expect(probe().tone).toBe(null)
  const nextAnchors = [{ id: 9192, createdAt: 'test-album-b' }]
  expect(setAlbumColorPreference(nextAnchors, tone)).toBe(true)
  state.anchors = nextAnchors
  await nextTick()
  expect(probe().tone).toEqual(tone)
})

it('defers entering pages and pauses while fullscreen is displayed', async () => {
  const { state, probe } = await mount()
  state.active = false
  await nextTick()
  expect(probe()['defer-initialization']).toBe(true)
  expect(probe().active).toBe(false)
  state.active = true
  usePlayerDisplayMode().showFullscreenPlayer()
  await nextTick()
  expect(probe().active).toBe(false)
  expect(probe()['defer-initialization']).toBe(true)
  usePlayerDisplayMode().showNormalPlayer()
  await nextTick()
  expect(probe().active).toBe(true)
})

it('uses the existing solid surface when no cover is available', async () => {
  const { state } = await mount()
  state.artworkUrl = null
  await nextTick()
  expect(doc.body.querySelector('.flow-probe')).toBe(null)
  expect(doc.body.querySelector('.album-detail-background')).not.toBe(null)
})
