import { afterEach, describe, expect, it, vi } from 'vitest'
import { createRenderer, h, nextTick, ref, type Component } from 'vue'
import type { TrackListItem } from '@shared/types/libraryScan'
import SongRow from './SongRow.vue'
import AlbumCoverTrackRow from './AlbumCoverTrackRow.vue'
import { useChineseTextDisplay } from '@renderer/shared/preferences/useChineseTextDisplay'

vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    locale: ref('zh-Hans'),
    t: (key: string, values?: object) => {
      if (key === 'library.missing.title') return '未知标题'
      if (key === 'library.missing.artist') return '未知艺人'
      return key === 'library.a11y.songRow' ? `${key} ${JSON.stringify(values)}` : key
    },
  }),
}))

function createTrack(id: number): TrackListItem {
  return {
    id,
    title: `Track ${id}`,
    artist: `Artist ${id}`,
    album: `Album ${id}`,
    albumArtist: null,
    trackNo: 1,
    discNo: 1,
    releaseDate: '2026',
    copyright: null,
    composer: null,
    bitrateBps: null,
    durationSeconds: 180,
    artworkCacheKey: null,
    genre: 'Rock',
    availability: 'available',
    playCount: 0,
    lastPlayedAt: null,
    createdAt: '2026-01-01',
  }
}

// Mount the real component with Vue's renderer, without requiring a browser DOM.
type TestNode = {
  props: Record<string, unknown>
  children: TestNode[]
  parent?: TestNode
  text?: string
}
function node(): TestNode {
  return { props: {}, children: [] }
}
const renderer = createRenderer<TestNode, TestNode>({
  createElement: node,
  createText: (text) => ({ ...node(), text }),
  createComment: node,
  insert: (child, parent, anchor) => {
    if (child.parent) {
      child.parent.children.splice(child.parent.children.indexOf(child), 1)
    }
    child.parent = parent
    const index = anchor ? parent.children.indexOf(anchor) : -1
    parent.children.splice(index < 0 ? parent.children.length : index, 0, child)
  },
  remove: (child) => {
    if (child.parent) child.parent.children.splice(child.parent.children.indexOf(child), 1)
    child.parent = undefined
  },
  setText: (element, text) => {
    element.text = text
  },
  setElementText: (element, text) => {
    element.text = text
  },
  parentNode: (child) => child.parent ?? null,
  nextSibling: (child) => {
    const siblings = child.parent?.children
    return siblings?.[siblings.indexOf(child) + 1] ?? null
  },
  patchProp: (element, key, _previous, value) => {
    element.props[key] = value
  },
})
const cleanups: Array<() => void> = []
afterEach(() => {
  cleanups.splice(0).forEach((cleanup) => cleanup())
  useChineseTextDisplay().setSongInfoScript('simplified')
  vi.unstubAllGlobals()
})

function mountRows(component: Component, trackPatch: Partial<TrackListItem> = {}) {
  const selectedId = ref<number | null>(null)
  const focusedId = ref<number | null>(null)
  const play = vi.fn()
  const contextMenu = vi.fn()
  const app = renderer.createApp({
    render: () =>
      h(
        'div',
        [1, 2].map((id) =>
          h(component, {
            track: { ...createTrack(id), ...trackPatch },
            nowPlaying: false,
            isPlaying: false,
            selected: selectedId.value === id,
            focused: focusedId.value === id,
            index: id - 1,
            artworkUrl: null,
            onFocus: (trackId: number) => {
              focusedId.value = trackId
            },
            onSelect: (trackId: number) => {
              selectedId.value = trackId
            },
            onPlay: play,
            onOpenContextMenu: contextMenu,
          }),
        ),
      ),
  })
  app.directive('tooltip', {
    mounted: (element, binding) => {
      element.props.tooltip = binding.value
    },
    updated: (element, binding) => {
      element.props.tooltip = binding.value
    },
  })
  const container = node()
  app.mount(container)
  cleanups.push(() => app.unmount())
  const rows = container.children[0].children.map((entry) => entry.children[0])
  function fire(index: number, name: string, event = {}) {
    const handler = rows[index].props[name] as (event: object) => void
    handler?.(event)
  }
  return { selectedId, focusedId, play, contextMenu, rows, fire }
}

describe.each([
  ['SongRow', SongRow],
  ['AlbumCoverTrackRow', AlbumCoverTrackRow],
] as const)('%s', (_name, component) => {
  it('updates real row text, tooltips and accessible metadata without changing selection or playback', async () => {
    vi.stubGlobal('localStorage', { setItem: vi.fn() })
    const trackPatch = Object.freeze({
      title: '头发与音乐',
      artist: '萧敬腾; 郁可唯',
      album: '看着你',
      genre: '节奏布鲁斯',
    })
    const original = { ...trackPatch }
    const view = mountRows(component, trackPatch)
    const preference = useChineseTextDisplay()
    const texts = (element: TestNode): string[] => [
      element.text ?? '',
      ...element.children.flatMap(texts),
    ]
    const tooltips = (element: TestNode): unknown[] => [
      element.props.tooltip,
      ...element.children.flatMap(tooltips),
    ]
    expect(texts(view.rows[0])).toContain('头发与音乐')
    preference.setSongInfoScript('traditional')
    await nextTick()
    expect(texts(view.rows[0])).toContain('頭髮與音樂')
    expect(texts(view.rows[0])).toContain('蕭敬騰 & 鬱可唯')
    expect(tooltips(view.rows[0])).toContain('頭髮與音樂')
    expect(view.rows[0].props['aria-label']).toContain('頭髮與音樂')
    expect(view.rows[0].props['aria-label']).toContain('蕭敬騰')
    expect(view.selectedId.value).toBeNull()
    expect(view.play).not.toHaveBeenCalled()
    expect(trackPatch).toEqual(original)
    preference.setSongInfoScript('simplified')
    await nextTick()
    expect(texts(view.rows[0])).toContain('头发与音乐')
  })
  it.each([null, '', '   '])('shows the missing-title fallback for %j', (title) => {
    vi.stubGlobal('localStorage', { setItem: vi.fn() })
    useChineseTextDisplay().setSongInfoScript('traditional')
    const view = mountRows(component, { title })
    const texts = (element: TestNode): string[] => [
      element.text ?? '',
      ...element.children.flatMap(texts),
    ]
    expect(texts(view.rows[0])).toContain('未知标题')
    expect(texts(view.rows[0])).not.toContain('未知標題')
  })

  it.each([{ isComposing: true }, { keyCode: 229 }, { defaultPrevented: true }])(
    'does not activate during composition or after another handler: %j',
    (flags) => {
      const view = mountRows(component)
      const preventDefault = vi.fn()
      view.fire(0, 'onKeydown', { key: 'Enter', preventDefault, ...flags })
      view.fire(0, 'onKeydown', { key: ' ', preventDefault, ...flags })
      expect(view.play).not.toHaveBeenCalled()
      expect(view.selectedId.value).toBeNull()
      expect(preventDefault).not.toHaveBeenCalled()
    },
  )

  it('selects a row on a single click without starting playback', async () => {
    const view = mountRows(component)
    view.fire(1, 'onClick')
    await nextTick()
    expect(view.rows[1].props['aria-pressed']).toBe(true)
    expect(view.rows[0].props['aria-pressed']).toBe(false)
    expect(view.play).not.toHaveBeenCalled()
  })

  it('keeps the selected track when another row opens its context menu', async () => {
    const view = mountRows(component)
    const event = { preventDefault: vi.fn() }
    view.fire(1, 'onClick')
    view.fire(0, 'onContextmenu', event)
    await nextTick()
    expect(event.preventDefault).toHaveBeenCalled()
    expect(view.contextMenu).toHaveBeenCalledWith(1, event, 'pointer')
    expect(view.selectedId.value).toBe(2)
    expect(view.rows[0].props['aria-pressed']).toBe(false)
    expect(view.rows[1].props['aria-pressed']).toBe(true)
  })

  it('preserves space selection and Enter playback', () => {
    const view = mountRows(component)
    const preventDefault = vi.fn()
    view.fire(1, 'onKeydown', { key: ' ', preventDefault })
    expect(view.selectedId.value).toBe(2)
    expect(preventDefault).toHaveBeenCalledOnce()
    view.fire(1, 'onKeydown', { key: 'Enter', preventDefault })
    expect(view.play).toHaveBeenCalledExactlyOnceWith(2)
  })

  it('plays once on double-click after selecting the track', () => {
    const view = mountRows(component)
    view.fire(1, 'onClick')
    view.fire(1, 'onClick')
    expect(view.selectedId.value).toBe(2)
    expect(view.play).not.toHaveBeenCalled()
    view.fire(1, 'onDblclick')
    expect(view.play).toHaveBeenCalledExactlyOnceWith(2)
  })
})
