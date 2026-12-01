import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { h, nextTick, reactive, ref, type Component } from 'vue'
import {
  createPageParameters,
  providePageParameters,
  type PageParameters,
} from '@renderer/features/appearance/composables/usePageParameters'
import type { TrackListItem } from '@shared/types/libraryScan'
import {
  ShellTestElement,
  shellTestDocument as doc,
  shellTestRenderer as renderer,
} from '@renderer/testUtils/rendererTestHost'
import { libraryCatalogClient, playlistCatalogClient } from '../utils/libraryCatalogClient'
import { libraryNavigationViewportStore } from '../utils/libraryNavigationViewport'
import { useLibraryTrackSelection } from '../composables/useLibraryTrackSelection'
import { useSettingsDialog } from '@renderer/features/settings/composables/useSettingsDialog'
import LibraryPage from './LibraryPage.vue'
import zhHans from '../../../locales/zh-Hans.json'
import en from '../../../locales/en.json'

const folderApi = vi.hoisted(() => ({
  getRoots: vi.fn(),
  selectRoot: vi.fn(),
  startScan: vi.fn(),
  onScanProgress: vi.fn(),
}))

const fixture = vi.hoisted(() => ({
  tracks: [] as TrackListItem[],
  state: {
    currentTrackId: null as number | null,
    isPlaying: false,
  },
  play: vi.fn(),
  measure: vi.fn(),
  sizes: [] as Array<{
    target: { value: unknown }
    height: { value: number }
    width: { value: number }
  }>,
  leave: null as null | (() => void),
  route: { name: 'library', fullPath: '/songs', params: {}, query: {} },
}))
vi.mock('vue-router', () => ({
  useRoute: () => fixture.route,
  useRouter: () => ({ replace: vi.fn() }),
  onBeforeRouteLeave: (callback: () => void) => {
    fixture.leave = callback
  },
  onBeforeRouteUpdate: vi.fn(),
}))
vi.mock('vue-i18n', async (original) => {
  const actual = await original<typeof import('vue-i18n')>()
  const { ref } = await import('vue')
  return { ...actual, useI18n: () => ({ t: (key: string) => key, locale: ref('zh-Hans') }) }
})
vi.mock('@renderer/shared/diagnostics/rendererDiagnostics', () => ({
  rendererDiagnostics: { info: vi.fn(), error: vi.fn(), warn: vi.fn() },
}))
vi.mock('@renderer/features/playback/composables/usePlayback', () => ({
  usePlayback: () => ({
    state: fixture.state,
    playTrackFromQueue: fixture.play,
  }),
}))
vi.mock('@renderer/shared/ipc/client', () => ({
  auralis: {
    library: {
      ...folderApi,
      getTrackPage: async () => ({
        snapshotId: 'focus-fixture',
        totalTracks: fixture.tracks.length,
        tracks: fixture.tracks,
        nextCursor: null,
        diagnostics: { snapshotBuildMs: 0, pageSliceMs: 0 },
      }),
      onChanged: () => () => undefined,
    },
    playlists: { onChanged: () => () => undefined, listSidebarItems: async () => [] },
  },
}))
vi.mock('@vueuse/core', async () => {
  const { ref } = await import('vue')
  return {
    useWindowFocus: () => ref(true),
    useElementSize: (target: { value: unknown }) => {
      const height = ref(600)
      const width = ref(900)
      fixture.sizes.push({ target, height, width })
      return { width, height }
    },
  }
})
vi.mock('@tanstack/vue-virtual', async () => {
  const { computed } = await import('vue')
  return {
    useVirtualizer: (options: {
      value: { count: number; estimateSize: (index: number) => number }
    }) =>
      computed(() => ({
        measure: fixture.measure,
        getTotalSize: () =>
          Array.from({ length: options.value.count }, (_, i) =>
            options.value.estimateSize(i),
          ).reduce((sum, size) => sum + size, 0),
        getVirtualItems: () =>
          Array.from({ length: options.value.count }, (_, index) => ({
            index,
            key: index,
            start: index * options.value.estimateSize(index),
            size: options.value.estimateSize(index),
            end: (index + 1) * options.value.estimateSize(index),
          })),
      })),
  }
})
// Keep the page, rows, album groups and all library composables real. The visual
// menu/dialog engines and browser observation/transition timing are external.
vi.mock('../components/LibraryContextMenu.vue', () => ({
  default: {
    props: ['open'],
    emits: ['close', 'switch-view', 'play'],
    render(this: { open: boolean; $emit: (event: string, ...args: unknown[]) => void }) {
      return this.open
        ? h('div', { class: 'test-menu', role: 'menu' }, [
            h('button', { class: 'test-close-menu', onClick: () => this.$emit('close') }),
            h('button', { class: 'test-play-menu', onClick: () => this.$emit('play') }),
            h('button', {
              class: 'test-switch',
              onClick: () => this.$emit('switch-view', 'cover'),
            }),
          ])
        : null
    },
  },
}))
vi.mock('../components/FlatTrackColumnHeader.vue', () => ({
  default: {
    methods: { getResizeHandles: () => [] },
    render: () => h('div', { class: 'test-column-header' }),
  },
}))
vi.mock('../components/FlatTrackColumnMenu.vue', () => ({ default: { render: () => null } }))
vi.mock('vue', async (original) => {
  const actual = await original<typeof import('vue')>()
  return {
    ...actual,
    Transition: {
      setup: (_: unknown, { slots }: { slots: { default: () => unknown } }) => slots.default,
    },
  }
})

const frames = new Map<number, FrameRequestCallback>()
let frameId = 0
let unmount: (() => void) | null = null
const storage = new Map<string, string>()
function track(id: number): TrackListItem {
  return {
    id,
    title: `Track ${id}`,
    artist: 'Artist',
    albumArtist: 'Artist',
    album: 'Album',
    trackNo: id,
    discNo: 1,
    releaseDate: '2026',
    copyright: null,
    composer: null,
    bitrateBps: null,
    durationSeconds: 180,
    artworkCacheKey: null,
    genre: null,
    availability: 'available',
    playCount: 0,
    lastPlayedAt: null,
    createdAt: '2026-01-01',
  }
}
async function settle() {
  for (let i = 0; i < 20; i++) {
    await nextTick()
    const pending = [...frames.values()]
    frames.clear()
    pending.forEach((callback) => callback(i))
    await Promise.resolve()
  }
}
function find(selector: string) {
  return doc.body.querySelector(selector)!
}
function text(node: ShellTestElement): string {
  return node.text + node.children.map(text).join(' ')
}
function statusChild(selector: string): ShellTestElement {
  return find('.library-status-state').querySelector(selector)!
}
function row(id: number) {
  return find(`[data-track-id="${id}"]`)
}
function fire(element: ShellTestElement, name: string, event: unknown = {}) {
  const handler = element.props[name] as ((event: unknown) => void) | undefined
  handler?.(event)
}
function bubbleFocus(element: ShellTestElement) {
  for (let node: ShellTestElement | null = element; node; node = node.parent)
    fire(node, 'onFocusin', { currentTarget: node })
}
function key(element: ShellTestElement, value: string) {
  const event = {
    key: value,
    target: element,
    currentTarget: element,
    defaultPrevented: false,
    preventDefault() {
      this.defaultPrevented = true
    },
  }
  for (let node: ShellTestElement | null = element; node; node = node.parent)
    fire(node, 'onKeydown', event)
  return event
}
function context(element: ShellTestElement) {
  fire(element, 'onContextmenu', { preventDefault: vi.fn(), clientX: 30, clientY: 30 })
}
async function mount(withParameters = false) {
  const container = new ShellTestElement('main')
  doc.body.append(container)
  let parameters: PageParameters | undefined
  const app = renderer.createApp({
    setup() {
      if (withParameters) {
        parameters = createPageParameters(ref(fixture.route.name), ref(false))
        providePageParameters(parameters)
      }
      return () => h(LibraryPage as Component)
    },
  })
  app.directive('tooltip', {})
  app.mount(container)
  unmount = () => app.unmount()
  await settle()
  return parameters
}
beforeEach(() => {
  useSettingsDialog().closeSettings()
  fixture.route = { name: 'library', fullPath: '/songs', params: {}, query: {} }
  folderApi.getRoots.mockReset().mockResolvedValue([{ id: 1, path: 'D:\\Music' }])
  folderApi.selectRoot.mockReset().mockResolvedValue({ canceled: true })
  folderApi.startScan.mockReset().mockResolvedValue({ jobId: 1 })
  folderApi.onScanProgress.mockReset().mockReturnValue(() => undefined)
  fixture.tracks = [track(1), track(2), track(3)]
  fixture.state = reactive({ currentTrackId: null, isPlaying: false })
  useLibraryTrackSelection().selectTrack(null)
  fixture.play.mockReset()
  fixture.measure.mockClear()
  fixture.sizes = []
  fixture.leave = null
  storage.clear()
  frames.clear()
  libraryCatalogClient.invalidate('strong')
  vi.spyOn(libraryNavigationViewportStore, 'get').mockReturnValue(undefined)
  doc.body.replaceChildren()
  doc.activeElement = null
  const requestFrame = (callback: FrameRequestCallback) => {
    frames.set(++frameId, callback)
    return frameId
  }
  vi.stubGlobal('requestAnimationFrame', requestFrame)
  vi.stubGlobal('HTMLElement', ShellTestElement)
  vi.stubGlobal('Node', ShellTestElement)
  vi.stubGlobal('document', doc)
  vi.stubGlobal(
    'window',
    Object.assign(new EventTarget(), {
      requestAnimationFrame: requestFrame,
      cancelAnimationFrame: (id: number) => frames.delete(id),
      setTimeout,
      clearTimeout,
      matchMedia: () => ({ matches: false }),
    }),
  )
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  })
  const originalMatches = ShellTestElement.prototype.matches
  vi.spyOn(ShellTestElement.prototype, 'matches').mockImplementation(function (
    this: ShellTestElement,
    selector,
  ) {
    const attributes = [...selector.matchAll(/\[([\w-]+)="([^"]*)"\]/gu)]
    const stripped = selector.replace(/\[([\w-]+)="([^"]*)"\]/gu, '[$1]')
    return (
      attributes.every(([, name, value]) => String(this.props[name]) === value) &&
      originalMatches.call(this, stripped)
    )
  })
  vi.spyOn(ShellTestElement.prototype, 'focus').mockImplementation(function (
    this: ShellTestElement,
  ) {
    doc.activeElement = this
    fire(this, 'onFocus')
    bubbleFocus(this)
  })
  Object.defineProperties(ShellTestElement.prototype, {
    clientHeight: { configurable: true, get: () => 600 },
    clientWidth: { configurable: true, get: () => 900 },
    scrollHeight: { configurable: true, get: () => 5000 },
  })
})

describe('most played magazine', () => {
  async function mountMostPlayed(count = 6) {
    fixture.route = {
      name: 'smart-playlist',
      fullPath: '/smart-playlists/1',
      params: { id: '1' },
      query: {},
    }
    fixture.tracks = Array.from({ length: count }, (_, index) => ({
      ...track(index + 1),
      playCount: 100 - index,
    }))
    vi.spyOn(playlistCatalogClient, 'getSmartPlaylistDetail').mockImplementation(async () => ({
      playlist: {
        id: 1,
        name: 'Most played',
        rule: { preset: 'mostListened' },
        viewMode: 'cover',
        sortOrder: 0,
        createdAt: '',
        updatedAt: '',
      },
      tracks: fixture.tracks,
    }))
    await mount()
  }

  it('shows the first three once, then the remaining ordinary rows; plays the complete queue', async () => {
    await mountMostPlayed()
    expect(doc.body.querySelectorAll('.most-played-track')).toHaveLength(3)
    expect(doc.body.querySelectorAll('.song-row')).toHaveLength(3)
    expect(doc.body.querySelectorAll('.test-column-header')).toHaveLength(0)
    expect(doc.body.querySelectorAll('.song-duration')).toHaveLength(0)
    expect(doc.body.querySelectorAll('.song-play-count-number')).toHaveLength(3)
    for (let id = 1; id <= 6; id++)
      expect(doc.body.querySelectorAll(`[data-track-id="${id}"]`)).toHaveLength(1)
    for (const id of [1, 4]) {
      fire(row(id), 'onClick')
      await nextTick()
      expect(row(id).props['aria-pressed']).toBe(true)
      expect(fixture.play).not.toHaveBeenCalled()
    }
    fire(row(2), 'onDblclick')
    expect(fixture.play).toHaveBeenCalledWith(fixture.tracks, 2, { shufflePool: fixture.tracks })
    row(3).focus()
    key(row(3), 'ArrowDown')
    await settle()
    expect(doc.activeElement).toBe(row(4))
    key(row(4), 'ArrowUp')
    await settle()
    expect(doc.activeElement).toBe(row(3))
    key(row(3), 'Enter')
    expect(fixture.play).toHaveBeenLastCalledWith(fixture.tracks, 3, {
      shufflePool: fixture.tracks,
    })
  })

  it('keeps selection and context-menu focus restoration on featured tracks', async () => {
    await mountMostPlayed()
    fire(row(2), 'onClick')
    await settle()
    expect(row(2).props['aria-pressed']).toBe(true)
    context(row(2))
    await settle()
    expect(find('.test-menu')).toBeTruthy()
    fire(find('.test-switch'), 'onClick')
    await settle()
    expect(doc.body.querySelectorAll('.most-played-track')).toHaveLength(3)
    fire(find('.test-close-menu'), 'onClick')
    await settle()
    expect(doc.activeElement).toBe(row(2))
  })

  it('returns focus to the featured track after clicking its play button', async () => {
    await mountMostPlayed()
    const button = row(3).querySelector('.most-played-play')!
    button.focus()
    fire(button, 'onClick', { stopPropagation: vi.fn() })
    expect(fixture.play).toHaveBeenCalledExactlyOnceWith(fixture.tracks, 3, {
      shufflePool: fixture.tracks,
    })
    expect(doc.activeElement).toBe(row(3))
    key(doc.activeElement!, 'ArrowDown')
    await settle()
    expect(doc.activeElement).toBe(row(4))
  })

  it('keeps the first ordinary track in place when stacking and unstacking the featured tracks', async () => {
    await mountMostPlayed(30)
    const scroll = find('.library-list-scroll')
    const size = fixture.sizes.find(({ target }) => target.value === scroll)!
    size.width.value = 570
    await settle()
    scroll.scrollTop = 332 + 15
    size.width.value = 550
    await settle()
    expect(scroll.scrollTop).toBe(464 + 15)
    size.width.value = 570
    await settle()
    expect(scroll.scrollTop).toBe(332 + 15)
  })

  it.each([1, 2, 3])('handles only %i tracks without duplicate rows', async (count) => {
    await mountMostPlayed(count)
    expect(doc.body.querySelectorAll('.most-played-track')).toHaveLength(count)
    expect(doc.body.querySelectorAll('.song-row')).toHaveLength(0)
  })
})

describe('LibraryPage initial folder entry', () => {
  it('shows a translated folder action only when no root is configured', async () => {
    expect(zhHans.settings.library.selectFolder).toBe('选择文件夹')
    expect(en.settings.library.selectFolder).toBe('Choose folder')
    fixture.tracks = []
    folderApi.getRoots.mockResolvedValue([])
    await mount()
    expect(text(statusChild('h3'))).toBe('library.status.emptyAll')
    expect(text(statusChild('button'))).toBe('settings.library.selectFolder')
    expect(find('.library-status-state--initial')).toBeTruthy()
  })

  it('selects once and starts the initial scan with the selected root', async () => {
    fixture.tracks = []
    folderApi.getRoots.mockResolvedValue([])
    let resolveSelection!: (value: { canceled: false; root: { id: number; path: string } }) => void
    folderApi.selectRoot.mockReturnValue(new Promise((resolve) => (resolveSelection = resolve)))
    await mount()
    const action = statusChild('button')
    fire(action, 'onClick')
    fire(action, 'onClick')
    await settle()
    expect(action.props.disabled).toBe(true)
    expect(folderApi.selectRoot).toHaveBeenCalledTimes(1)
    resolveSelection({ canceled: false, root: { id: 8, path: 'D:\\Next' } })
    await settle()
    expect(folderApi.startScan).toHaveBeenCalledExactlyOnceWith(8)
    expect(find('.library-status-state').querySelector('button')).toBeNull()
  })

  it('keeps the action after cancellation without starting a scan', async () => {
    fixture.tracks = []
    folderApi.getRoots.mockResolvedValue([])
    await mount()
    fire(statusChild('button'), 'onClick')
    await settle()
    expect(folderApi.startScan).not.toHaveBeenCalled()
    expect(text(statusChild('button'))).toBe('settings.library.selectFolder')
  })

  it.each(['leave-and-return', 'unmount'])(
    'does not scan a late folder selection after %s',
    async (action) => {
      fixture.route = reactive({ ...fixture.route })
      fixture.tracks = []
      folderApi.getRoots.mockResolvedValue([])
      let resolveSelection!: (value: unknown) => void
      folderApi.selectRoot.mockReturnValue(new Promise((resolve) => (resolveSelection = resolve)))
      await mount()
      fire(statusChild('button'), 'onClick')
      expect(folderApi.selectRoot).toHaveBeenCalledOnce()
      if (action === 'unmount') {
        unmount?.()
        unmount = null
      } else {
        fixture.route.name = 'albums'
        fixture.route.name = 'library'
      }
      resolveSelection({ canceled: false, root: { id: 8, path: 'D:\\Next' } })
      await settle()
      expect(folderApi.startScan).not.toHaveBeenCalled()
    },
  )

  it('keeps the selected root when an older settings-close root read finishes later', async () => {
    fixture.tracks = []
    folderApi.getRoots.mockResolvedValue([])
    folderApi.selectRoot.mockResolvedValue({ canceled: false, root: { id: 8, path: 'D:\\Next' } })
    await mount()
    let resolveRoots!: (value: unknown) => void
    folderApi.getRoots.mockReturnValueOnce(new Promise((resolve) => (resolveRoots = resolve)))
    useSettingsDialog().openSettings()
    await settle()
    useSettingsDialog().closeSettings()
    await settle()
    expect(folderApi.getRoots).toHaveBeenCalledTimes(2)
    fire(statusChild('button'), 'onClick')
    await settle()
    expect(folderApi.startScan).toHaveBeenCalledExactlyOnceWith(8)
    resolveRoots([])
    await settle()
    expect(find('.library-status-state').querySelector('button')).toBeNull()
  })

  it('shows a retryable selection error', async () => {
    fixture.tracks = []
    folderApi.getRoots.mockResolvedValue([])
    folderApi.selectRoot.mockRejectedValueOnce(new Error('picker failed'))
    await mount()
    fire(statusChild('button'), 'onClick')
    await settle()
    expect(text(statusChild('p'))).toBe('settings.library.errors.selectFolder')
    fire(statusChild('button'), 'onClick')
    await settle()
    expect(folderApi.selectRoot).toHaveBeenCalledTimes(2)
  })

  it('retries a failed root lookup before offering the folder picker', async () => {
    fixture.tracks = []
    folderApi.getRoots.mockRejectedValueOnce(new Error('roots unavailable')).mockResolvedValue([])
    await mount()
    expect(text(statusChild('p'))).toBe('settings.library.errors.loadState')
    expect(text(statusChild('button'))).toBe('library.status.retry')
    fire(statusChild('button'), 'onClick')
    await settle()
    expect(text(statusChild('button'))).toBe('settings.library.selectFolder')
    expect(find('.library-status-state').querySelector('p')).toBeNull()
  })

  it('retries a failed scan without selecting another root', async () => {
    fixture.tracks = []
    folderApi.getRoots.mockResolvedValue([])
    folderApi.selectRoot.mockResolvedValue({ canceled: false, root: { id: 8, path: 'D:\\Next' } })
    folderApi.startScan.mockRejectedValueOnce(new Error('scan failed'))
    await mount()
    fire(statusChild('button'), 'onClick')
    await settle()
    expect(text(statusChild('p'))).toBe('settings.library.errors.startScan')
    expect(text(statusChild('button'))).toBe('settings.library.scanLibrary')
    fire(statusChild('button'), 'onClick')
    await settle()
    expect(folderApi.selectRoot).toHaveBeenCalledTimes(1)
    expect(folderApi.startScan).toHaveBeenCalledTimes(2)
    expect(folderApi.startScan).toHaveBeenLastCalledWith(8)
  })

  it('clears a failed-scan retry when settings replace the root', async () => {
    fixture.tracks = []
    folderApi.getRoots.mockResolvedValue([])
    folderApi.selectRoot.mockResolvedValue({ canceled: false, root: { id: 8, path: 'D:\\Next' } })
    folderApi.startScan.mockRejectedValueOnce(new Error('scan failed'))
    await mount()
    fire(statusChild('button'), 'onClick')
    await settle()
    expect(text(statusChild('button'))).toBe('settings.library.scanLibrary')
    folderApi.getRoots.mockResolvedValue([{ id: 9, path: 'D:\\Replacement' }])
    useSettingsDialog().openSettings()
    await settle()
    useSettingsDialog().closeSettings()
    await settle()
    expect(find('.library-status-state').querySelector('button')).toBeNull()
    expect(find('.library-status-state').querySelector('p')).toBeNull()
    expect(folderApi.startScan).toHaveBeenCalledOnce()
  })

  it('does not offer root replacement for an already configured empty library', async () => {
    fixture.tracks = []
    await mount()
    expect(text(statusChild('h3'))).toBe('library.status.emptyAll')
    expect(find('.library-status-state').querySelector('button')).toBeNull()
  })

  it('shows imported tracks after the initial scan completes', async () => {
    fixture.tracks = []
    folderApi.getRoots.mockResolvedValue([])
    folderApi.selectRoot.mockResolvedValue({ canceled: false, root: { id: 8, path: 'D:\\Next' } })
    await mount()
    fire(statusChild('button'), 'onClick')
    await settle()
    fixture.tracks = [track(1)]
    const onProgress = folderApi.onScanProgress.mock.calls[0][0] as (progress: {
      status: string
    }) => Promise<void>
    await onProgress({ status: 'completed' })
    await settle()
    expect(doc.body.querySelector('[data-track-id="1"]')).toBeTruthy()
    expect(doc.body.querySelector('.library-status-state')).toBeNull()
  })
})
afterEach(async () => {
  unmount?.()
  unmount = null
  await settle()
  for (const name of ['clientHeight', 'clientWidth', 'scrollHeight'])
    Reflect.deleteProperty(ShellTestElement.prototype, name)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('LibraryPage focus wiring', () => {
  it('moves DOM focus without selecting or playing, then selects/plays the focused track once', async () => {
    await mount()
    const shell = find('.library-list-shell')
    key(shell, 'ArrowDown')
    await settle()
    expect(doc.activeElement).toBe(row(2))
    expect(row(2).props.tabindex).toBe(0)
    expect(row(2).props['aria-pressed']).toBe(false)
    expect(fixture.play).not.toHaveBeenCalled()
    key(row(2), ' ')
    await nextTick()
    expect(row(2).props['aria-pressed']).toBe(true)
    key(row(2), 'Enter')
    expect(fixture.play).toHaveBeenCalledExactlyOnceWith(fixture.tracks, 2, {
      shufflePool: undefined,
    })
  })
  it('uses row focus events for shell shortcuts and keeps interactive targets isolated', async () => {
    await mount()
    row(3).focus()
    key(find('.library-list-shell'), ' ')
    await nextTick()
    expect(row(3).props['aria-pressed']).toBe(true)
    const input = new ShellTestElement('input')
    find('.library-list-shell').append(input)
    expect(key(input, 'Enter').defaultPrevented).toBe(false)
    expect(fixture.play).not.toHaveBeenCalled()
  })
  it('suppresses shell keys while the menu is open and restores pointer focus without scrolling', async () => {
    await mount()
    const scroll = find('.library-list-scroll')
    scroll.scrollTop = 190
    context(row(2))
    await settle()
    expect(key(find('.library-list-shell'), 'Enter').defaultPrevented).toBe(false)
    expect(fixture.play).not.toHaveBeenCalled()
    fire(find('.test-close-menu'), 'onClick')
    await settle()
    expect(doc.activeElement).toBe(row(2))
    expect(scroll.scrollTop).toBe(190)
    expect(row(2).props['aria-pressed']).toBe(false)
  })
  it.each(['flat', 'cover'])(
    'keeps persistent selection separate from the %s menu target',
    async (mode) => {
      storage.set('auralis-library-view-mode', mode)
      await mount()
      key(row(1), ' ')
      await settle()
      context(row(2))
      await settle()
      expect(row(1).props['aria-pressed']).toBe(true)
      expect(row(2).props['aria-pressed']).toBe(false)
      expect(String(row(2).props.class)).toContain('library-track-context-selected')
      fire(find('.test-close-menu'), 'onClick')
      await settle()
      expect(row(1).props['aria-pressed']).toBe(true)
      expect(row(2).props['aria-pressed']).toBe(false)
      expect(String(row(2).props.class)).not.toContain('library-track-context-selected')
    },
  )
  it.each(['flat', 'cover'])(
    'keeps the selected row when playback advances and the %s list remounts',
    async (mode) => {
      storage.set('auralis-library-view-mode', mode)
      fixture.state.currentTrackId = 1
      fixture.state.isPlaying = true
      await mount()
      key(row(3), ' ')
      await nextTick()
      expect(row(1).props['aria-current']).toBe('true')
      expect(row(3).props['aria-pressed']).toBe(true)

      fixture.state.currentTrackId = 2
      await nextTick()
      expect(row(1).props['aria-current']).toBeUndefined()
      expect(row(2).props['aria-current']).toBe('true')
      expect(row(2).props['aria-pressed']).toBe(false)
      expect(row(3).props['aria-pressed']).toBe(true)
      expect(fixture.play).not.toHaveBeenCalled()

      unmount?.()
      await mount()
      expect(row(3).props['aria-pressed']).toBe(true)
    },
  )
  it('selects the target of explicit row and context-menu playback', async () => {
    await mount()
    fire(row(1), 'onDblclick')
    await nextTick()
    expect(row(1).props['aria-pressed']).toBe(true)
    context(row(2))
    await nextTick()
    expect(row(2).props['aria-pressed']).toBe(false)
    fire(find('.test-play-menu'), 'onClick')
    await settle()
    expect(fixture.play).toHaveBeenLastCalledWith(fixture.tracks, 2, { shufflePool: undefined })
    expect(row(1).props['aria-pressed']).toBe(false)
    expect(row(2).props['aria-pressed']).toBe(true)
  })
  it.each([
    ['library', 'flat'],
    ['library', 'cover'],
    ['playlist', 'flat'],
    ['playlist', 'cover'],
    ['smart-playlist', 'flat'],
    ['smart-playlist', 'cover'],
  ] as const)(
    'keeps selection separate from playback and plays the scoped queue once in %s %s rows',
    async (scope, mode) => {
      fixture.tracks.push({ ...track(4), albumArtist: 'Other artist' })
      const scoped = scope !== 'library'
      const queue = scoped
        ? [fixture.tracks[2], fixture.tracks[0], fixture.tracks[1]]
        : fixture.tracks
      const shufflePool = scoped ? queue : undefined
      if (scope === 'library') {
        storage.set('auralis-library-view-mode', mode)
      } else {
        fixture.route = {
          name: scope,
          fullPath: `/${scope}s/1`,
          params: { id: '1' },
          query: {},
        }
        const playlist = {
          id: 1,
          name: 'Mix',
          viewMode: mode,
          sortOrder: 0,
          createdAt: '',
          updatedAt: '',
        }
        if (scope === 'playlist') {
          vi.spyOn(playlistCatalogClient, 'getPlaylistDetail').mockResolvedValue({
            playlist,
            tracks: queue,
          })
        } else {
          vi.spyOn(playlistCatalogClient, 'getSmartPlaylistDetail').mockResolvedValue({
            playlist: {
              ...playlist,
              rule: { conditions: [{ field: 'albumArtist', value: 'Artist' }] },
            },
            tracks: queue,
          })
        }
      }
      fixture.state.currentTrackId = 1
      fixture.state.isPlaying = true
      await mount()
      const indicatorCell = mode === 'flat' ? '.song-cover' : '.cover-track-index'
      const indicator = (id: number) =>
        row(id).querySelector(indicatorCell)!.querySelector('.playing-indicator')
      fire(row(2), 'onClick')
      await nextTick()
      expect(row(2).props['aria-pressed']).toBe(true)
      expect(indicator(1)).toBeTruthy()
      expect(indicator(2)).toBeNull()
      expect(fixture.play).not.toHaveBeenCalled()

      fire(row(3), 'onClick')
      await nextTick()
      const button = row(2).parent!.querySelector(
        mode === 'flat' ? '.song-cover-play' : '.cover-track-play',
      )!
      function clickPlayButton(name: 'onClick' | 'onDblclick', detail: number) {
        const stopPropagation = vi.fn()
        for (let node: ShellTestElement | null = button; node; node = node.parent) {
          fire(node, name, { currentTarget: node, target: button, detail, stopPropagation })
          if (stopPropagation.mock.calls.length) break
        }
      }
      button.focus()
      clickPlayButton('onClick', 1)
      await nextTick()
      expect(fixture.play).toHaveBeenCalledExactlyOnceWith(queue, 2, { shufflePool })
      expect(row(2).props['aria-pressed']).toBe(true)
      expect(doc.activeElement).toBe(row(2))
      clickPlayButton('onClick', 2)
      clickPlayButton('onDblclick', 2)
      expect(fixture.play).toHaveBeenCalledTimes(1)
      fixture.state.currentTrackId = 2
      await nextTick()
      expect(indicator(2)).toBeTruthy()
      expect(indicator(1)).toBeNull()

      fire(row(3), 'onDblclick')
      await nextTick()
      expect(fixture.play).toHaveBeenCalledTimes(2)
      expect(fixture.play).toHaveBeenLastCalledWith(queue, 3, { shufflePool })
      expect(row(3).props['aria-pressed']).toBe(true)
    },
  )
  it('updates the real cover row focus and plays the full queue on Enter', async () => {
    storage.set('auralis-library-view-mode', 'cover')
    await mount()
    key(find('.library-list-shell'), 'End')
    await settle()
    expect(doc.activeElement).toBe(row(3))
    expect(row(3).props.tabindex).toBe(0)
    key(row(3), 'Enter')
    expect(fixture.play).toHaveBeenCalledExactlyOnceWith(fixture.tracks, 3, {
      shufflePool: undefined,
    })
  })
  it('preserves the existing navigation viewport capture on route leave', async () => {
    await mount()
    find('.library-list-scroll').scrollTop = 125
    const save = vi.spyOn(libraryNavigationViewportStore, 'save')
    fixture.leave?.()
    expect(save).toHaveBeenCalledWith(
      { kind: 'library' },
      expect.objectContaining({ scrollTop: 125 }),
    )
  })
})

describe('artist index', () => {
  it('jumps to the selected row below the sticky header and disables missing letters', async () => {
    fixture.tracks = [
      { ...track(1), albumArtist: 'Adele' },
      { ...track(2), albumArtist: 'Beyoncé', album: 'Second' },
    ]
    await mount()
    const index = find('.main-artist-index')
    const buttons = index.querySelectorAll('button')
    expect(buttons[2].props.disabled).toBe(true)
    expect(buttons[0].props['aria-current']).toBe('location')
    fire(buttons[1], 'onClick')
    const scroll = find('.library-list-scroll')
    expect(scroll.scrollTop).toBeGreaterThan(0)
    fire(scroll, 'onScroll', { target: scroll })
    await settle()
    expect(buttons[1].props['aria-current']).toBe('location')
  })

  it('jumps to an album group in cover view', async () => {
    storage.set('auralis-library-view-mode', 'cover')
    fixture.tracks = [
      { ...track(1), albumArtist: 'Adele' },
      { ...track(2), albumArtist: 'Beyoncé', album: 'Second' },
    ]
    await mount()
    fire(find('.main-artist-index').querySelectorAll('button')[1], 'onClick')
    expect(find('.library-list-scroll').scrollTop).toBeGreaterThan(0)
  })
})

describe('LibraryPage artist index parameter entry', () => {
  it.each(['flat', 'cover'])('places parameters after the last letter in %s view', async (view) => {
    storage.set('auralis-library-view-mode', view)
    fixture.tracks = [track(1)]
    const parameters = (await mount(true))!
    expect(doc.body.querySelector('.library-search-input')).toBeNull()
    const trigger = find('[data-page-parameters-trigger]')
    const buttons = find('.main-artist-index').querySelectorAll('button')
    expect(buttons.at(-1)).toBe(trigger)
    expect(buttons.at(-2)?.text).toBe('#')
    expect(doc.body.querySelectorAll('[data-page-parameters-trigger]')).toHaveLength(1)
    expect(doc.body.querySelector('.page-parameter-tools')).toBeNull()
    fire(trigger, 'onClick', { currentTarget: trigger })
    expect(parameters.open.value).toBe(true)
    parameters.close()
    await settle()
    expect(doc.activeElement).toBe(trigger)
  })
  it('keeps parameters accessible for an empty library', async () => {
    fixture.tracks = []
    const parameters = (await mount(true))!
    const trigger = find('[data-page-parameters-trigger]')
    expect(find('.main-artist-index').querySelectorAll('button').at(-1)).toBe(trigger)
    expect(doc.body.querySelector('.library-list-scroll')).toBeNull()
    fire(trigger, 'onClick', { currentTarget: trigger })
    expect(parameters.open.value).toBe(true)
  })
})

describe('cover column measurements', () => {
  function measureColumn(index: number, height: number) {
    const observed = fixture.sizes.filter(({ target }) =>
      (target.value as ShellTestElement | null)?.matches('.album-cover-aside'),
    )[index]
    const element = observed.target.value as ShellTestElement
    element.rect.height = height
    observed.height.value = height
  }
  it('does not rebuild list geometry or rescan disc numbers when tracks still determine the height', async () => {
    storage.set('auralis-library-view-mode', 'cover')
    let discReads = 0
    fixture.tracks = Array.from({ length: 80 }, (_, index) => ({
      ...track(index + 1),
      album: index < 40 ? 'First' : 'Second',
      get discNo() {
        discReads++
        return 1
      },
    }))
    await mount()
    fixture.measure.mockClear()
    discReads = 0
    measureColumn(0, 620)
    measureColumn(1, 640)
    await settle()
    expect(fixture.measure).not.toHaveBeenCalled()
    expect(discReads).toBe(0)
    expect(row(80)).toBeTruthy()
  })
  it('preserves the scroll anchor when a preceding cover really grows', async () => {
    storage.set('auralis-library-view-mode', 'cover')
    fixture.tracks = [
      { ...track(1), album: 'First' },
      { ...track(2), album: 'Second' },
    ]
    await mount()
    measureColumn(0, 610)
    await settle()
    const scroll = find('.library-list-scroll')
    scroll.scrollTop = 800
    fixture.measure.mockClear()
    measureColumn(0, 710)
    await settle()
    expect(fixture.measure).toHaveBeenCalled()
    expect(scroll.scrollTop).toBe(900)
  })

  it.each(['user-scroll', 'leave-and-return', 'unmount'])(
    'does not restore a cover anchor after %s during measurement',
    async (action) => {
      fixture.route = reactive({ ...fixture.route })
      storage.set('auralis-library-view-mode', 'cover')
      fixture.tracks = [
        { ...track(1), album: 'First' },
        { ...track(2), album: 'Second' },
      ]
      await mount()
      measureColumn(0, 610)
      await settle()
      const scroll = find('.library-list-scroll')
      scroll.scrollTop = 800
      fixture.measure.mockClear()
      fixture.measure.mockImplementationOnce(() => {
        // Interrupt after the anchor capture, before its nextTick restoration.
        if (action === 'user-scroll') {
          scroll.dispatchEvent(new Event('wheel'))
          scroll.scrollTop = 1200
        } else if (action === 'unmount') {
          unmount?.()
          unmount = null
        } else {
          fixture.route.name = 'albums'
          fixture.route.name = 'library'
        }
      })
      measureColumn(0, 710)
      await settle()
      expect(fixture.measure).toHaveBeenCalled()
      expect(scroll.scrollTop).toBe(action === 'user-scroll' ? 1200 : 800)
    },
  )

  it('cancels a pending container-width frame when the page unmounts', async () => {
    await mount()
    const size = fixture.sizes.find(({ target }) =>
      (target.value as ShellTestElement | null)?.matches('.library-list-scroll'),
    )!
    size.width.value = 750
    await nextTick()
    expect(frames.size).toBeGreaterThan(0)
    fixture.measure.mockClear()
    unmount?.()
    unmount = null
    expect(frames.size).toBe(0)
    await settle()
    expect(fixture.measure).not.toHaveBeenCalled()
  })
})
