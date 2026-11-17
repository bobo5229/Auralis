import { afterEach, describe, expect, it, vi } from 'vitest'
import { createRenderer, createSSRApp, h, nextTick } from 'vue'
import { renderToString } from '@vue/server-renderer'
import type { AddPlaylistTracksResult, SidebarPlaylistItem } from '@shared/types/playlist'
import { useLibraryContextMenu } from '../composables/useLibraryContextMenu'
import LibraryContextMenu from './LibraryContextMenu.vue'

vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }))
vi.mock('@renderer/shared/floating/floatingPosition', () => ({
  pointReference: vi.fn(),
  startFloatingPosition: (options: {
    floating: TestNode
    onPosition: (position: { placement: string }, first: boolean) => void
  }) => {
    options.floating.style.visibility = 'visible'
    queueMicrotask(() => options.onPosition({ placement: 'right-start' }, true))
    return { update: vi.fn(), dispose: vi.fn() }
  },
}))
const cleanups: Array<() => void> = []
afterEach(() => {
  cleanups.splice(0).forEach((cleanup) => cleanup())
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

async function renderMenu(hideInsert: boolean, source: 'track' | 'album-artwork' = 'track') {
  vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() })
  const app = createSSRApp({
    render: () =>
      h(LibraryContextMenu, {
        open: true,
        source,
        trackTitle: 'Track',
        albumTitle: 'Album',
        anchor: { clientX: 10, clientY: 10, returnFocusTrackId: 1, openReason: 'pointer' },
        canLocateCurrent: true,
        canInsert: !hideInsert,
        hideInsert,
        currentViewMode: 'cover',
        playlists: [],
        playlistFeedback: null,
        playlistLoading: false,
        playlistLoadError: null,
        creatingPlaylist: false,
      }),
  })
  app.directive('tooltip', {})
  const context: { teleports?: Record<string, string> } = {}
  await renderToString(app, context)
  return context.teleports?.body ?? ''
}

describe('LibraryContextMenu insert visibility', () => {
  it('does not render the insert row for the current track, preserving later item indices', async () => {
    const html = await renderMenu(true)
    expect(html).not.toContain('library.contextMenu.insertTrack')
    expect(html).not.toContain('data-context-main-index="1"')
    expect(html).toContain('data-context-main-index="3"')
    expect(html).toContain('data-context-main-index="4"')
    expect(html).toContain('data-context-main-index="5"')
    expect(html).toContain('library.contextMenu.openInExplorer')
  })

  it('renders the insert row for another track', async () => {
    const html = await renderMenu(false)
    expect(html).toContain('library.contextMenu.insertTrack')
    expect(html).toContain('data-context-main-index="1"')
  })
})

// Mount the actual SFC and composable. Only floating geometry and IPC are simulated.
interface TestNode {
  props: Record<string, unknown>
  children: TestNode[]
  parent: TestNode | null
  text: string
  style: { visibility: string }
  focus: () => void
  contains: (target: unknown) => boolean
  querySelector: (selector: string) => TestNode | null
  querySelectorAll: (selector: string) => TestNode[]
}
let focused: TestNode | null = null
function findAll(root: TestNode, matches: (item: TestNode) => boolean): TestNode[] {
  return [
    ...(matches(root) ? [root] : []),
    ...root.children.flatMap((child) => findAll(child, matches)),
  ]
}
function node(text = ''): TestNode {
  const result: TestNode = {
    props: {},
    children: [],
    parent: null,
    text,
    style: { visibility: 'hidden' },
    focus: () => {
      focused = result
    },
    contains: (target) => findAll(result, (item) => item === target).length > 0,
    querySelectorAll: (selector) =>
      findAll(result, (item) => {
        const match = selector.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/)
        return (
          !!match &&
          Object.hasOwn(item.props, match[1]) &&
          (match[2] === undefined || String(item.props[match[1]]) === match[2])
        )
      }),
    querySelector: (selector) => result.querySelectorAll(selector)[0] ?? null,
  }
  return result
}
function textContent(root: TestNode): string {
  return root.text + root.children.map(textContent).join('')
}

async function mountInteractiveMenu(
  addResult: () => Promise<AddPlaylistTracksResult>,
  options: {
    canSwitchToCover?: boolean
    currentViewMode?: 'flat' | 'cover'
    hideInsert?: boolean
    canLocateCurrent?: boolean
  } = {},
) {
  vi.useFakeTimers()
  focused = null
  const body = node()
  vi.stubGlobal('document', {
    get activeElement() {
      return focused
    },
  })
  vi.stubGlobal('window', { setTimeout, clearTimeout, dispatchEvent: vi.fn() })
  vi.stubGlobal(
    'CustomEvent',
    class {
      constructor(public type: string) {}
    },
  )
  const playlist: SidebarPlaylistItem = {
    kind: 'playlist',
    id: 9,
    name: 'Night',
    viewMode: 'flat',
    sortOrder: 0,
    trackCount: 0,
    createdAt: '',
    updatedAt: '',
  }
  const menu = useLibraryContextMenu({
    tracks: { value: [] },
    isScopedPlaylist: () => false,
    getTrackById: () => null,
    getAlbumGroupByTrackId: () => null,
    currentTrackId: () => null,
    onTrackActivated: vi.fn(),
    playTrackFromQueue: vi.fn(),
    insertTrackAfterCurrent: vi.fn(),
    insertTracksAfterCurrent: vi.fn(),
    scrollToTrackById: async () => undefined,
    setViewSwitchReturnTarget: vi.fn(),
    restoreFocus: async () => undefined,
    t: (key) => key,
    listSidebarItems: async () => [playlist],
    createPlaylist: async () => ({ id: 10, name: 'New' }),
    addTracksToPlaylist: addResult,
    revealInExplorer: async () => ({ ok: true }),
  })
  const renderer = createRenderer<TestNode, TestNode>({
    createElement: () => node(),
    createText: node,
    createComment: () => node(),
    insert: (child, parent, anchor) => {
      if (child.parent) child.parent.children.splice(child.parent.children.indexOf(child), 1)
      child.parent = parent
      const index = anchor ? parent.children.indexOf(anchor) : -1
      if (index >= 0) parent.children.splice(index, 0, child)
      else parent.children.push(child)
    },
    remove: (child) => {
      if (child.parent) child.parent.children.splice(child.parent.children.indexOf(child), 1)
      child.parent = null
    },
    setText: (item, value) => {
      item.text = value
    },
    setElementText: (item, value) => {
      item.text = value
      item.children = []
    },
    parentNode: (item) => item.parent,
    nextSibling: (item) => item.parent?.children[item.parent.children.indexOf(item) + 1] ?? null,
    patchProp: (item, key, _old, value) => {
      item.props[key] = value
    },
    querySelector: () => body,
  })
  menu.onOpenContextMenu(1, { clientX: 10, clientY: 10 } as MouseEvent, 'track', 'keyboard')
  const play = vi.fn()
  const switchView = vi.fn()
  const openInExplorer = vi.fn()
  const app = renderer.createApp({
    render: () =>
      h(LibraryContextMenu, {
        open: menu.contextMenu.value !== null,
        source: 'track',
        anchor: menu.contextMenuAnchor.value,
        trackTitle: 'Track',
        albumTitle: 'Album',
        canLocateCurrent: options.canLocateCurrent ?? true,
        canInsert: true,
        hideInsert: options.hideInsert,
        currentViewMode: options.currentViewMode ?? 'flat',
        canSwitchToCover: options.canSwitchToCover,
        playlists: menu.regularPlaylistItems.value,
        playlistFeedback: menu.addToPlaylistFeedback.value,
        playlistLoading: menu.playlistLoading.value,
        playlistLoadError: menu.playlistLoadError.value,
        creatingPlaylist: menu.isCreatingPlaylistFromMenu.value,
        onClose: () => menu.closeContextMenu(),
        onPlay: play,
        onSwitchView: switchView,
        onAddToPlaylist: (item: SidebarPlaylistItem) => {
          void menu.onAddContextTracksToPlaylist(item)
        },
        onCreatePlaylist: () => {
          void menu.onCreatePlaylistAndAddContextTracks()
        },
        onOpenInExplorer: openInExplorer,
      }),
  })
  app.directive('tooltip', {})
  app.mount(node())
  cleanups.push(() => {
    app.unmount()
    menu.dispose()
  })
  async function settle() {
    await nextTick()
    await Promise.resolve()
    await nextTick()
  }
  await settle()
  async function key(key: string) {
    const backdrop = findAll(body, (item) => typeof item.props.onKeydown === 'function')[0]
    ;(backdrop.props.onKeydown as (event: object) => void)({
      key,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    })
    await settle()
  }
  async function openPlaylistSubmenu() {
    for (let i = 0; i < 2; i++) await key('ArrowDown')
    expect(focused?.props['data-context-main-index']).toBe('2')
    await key('ArrowRight')
    expect(textContent(focused!)).toContain('library.contextMenu.createPlaylist')
    await key('ArrowDown')
    expect(textContent(focused!)).toContain('Night')
  }
  return { body, menu, key, settle, openPlaylistSubmenu, play, switchView, openInExplorer }
}

describe('LibraryContextMenu cover-view availability', () => {
  it('retains the disabled cover-view item and skips it during keyboard navigation', async () => {
    const harness = await mountInteractiveMenu(vi.fn(), { canSwitchToCover: false })
    const item = findAll(harness.body, (node) => node.props['data-context-main-index'] === '4')[0]
    expect(textContent(item)).toContain('library.contextMenu.switchToCover')
    expect(item.props.disabled).toBe(true)
    expect(item.props.tabindex).toBe(-1)
    ;(item.props.onClick as () => void)()
    expect(harness.switchView).not.toHaveBeenCalled()
    expect(harness.menu.contextMenu.value).not.toBeNull()
    await harness.key('End')
    expect(focused?.props['data-context-main-index']).toBe('5')
    expect(textContent(focused!)).toContain('library.contextMenu.openInExplorer')
    await harness.key('ArrowDown')
    expect(focused?.props['data-context-main-index']).toBe('0')
    await harness.key('End')
    await harness.key('Enter')
    expect(harness.switchView).not.toHaveBeenCalled()
    expect(harness.openInExplorer).toHaveBeenCalledOnce()
    expect(harness.menu.contextMenu.value).not.toBeNull()
  })

  it.each([
    { currentViewMode: 'flat' as const, canSwitchToCover: undefined, target: 'cover' },
    { currentViewMode: 'cover' as const, canSwitchToCover: false, target: 'flat' },
  ])('allows the view switch when applicable: %j', async (options) => {
    const harness = await mountInteractiveMenu(vi.fn(), options)
    await harness.key('End')
    expect(focused?.props['data-context-main-index']).toBe('5')
    await harness.key('ArrowUp')
    expect(focused?.props['data-context-main-index']).toBe('4')
    await harness.key('Enter')
    expect(harness.switchView).toHaveBeenCalledExactlyOnceWith(options.target)
  })
})

describe('LibraryContextMenu submenu navigation', () => {
  it('wraps, jumps to endpoints, and skips the disabled create action', async () => {
    const harness = await mountInteractiveMenu(vi.fn())
    await harness.openPlaylistSubmenu()
    await harness.key('ArrowDown')
    expect(textContent(focused!)).toContain('library.contextMenu.createPlaylist')
    await harness.key('ArrowUp')
    expect(textContent(focused!)).toContain('Night')
    await harness.key('Home')
    expect(textContent(focused!)).toContain('library.contextMenu.createPlaylist')
    await harness.key('End')
    expect(textContent(focused!)).toContain('Night')

    harness.menu.isCreatingPlaylistFromMenu.value = true
    await harness.settle()
    for (const key of ['Home', 'ArrowDown', 'ArrowUp', 'End']) {
      await harness.key(key)
      expect(textContent(focused!)).toContain('Night')
    }
    await harness.key('ArrowLeft')
    expect(focused?.props['data-context-main-index']).toBe('2')
    expect(harness.menu.contextMenu.value).not.toBeNull()
  })

  it.each([
    ['ArrowDown', 'Night'],
    ['ArrowUp', 'Dawn'],
    ['Home', 'library.contextMenu.createPlaylist'],
    ['End', 'Dawn'],
  ])('preserves invalid-index recovery for %s after a late hover', async (key, expected) => {
    const harness = await mountInteractiveMenu(vi.fn())
    const night = harness.menu.regularPlaylistItems.value[0]
    harness.menu.regularPlaylistItems.value = [
      night,
      { ...night, id: 10, name: 'Dawn' },
      { ...night, id: 11, name: 'Old' },
    ]
    await harness.settle()
    await harness.openPlaylistSubmenu()
    await harness.key('End')
    const lateHover = focused!.props.onMouseenter as () => void
    harness.menu.regularPlaylistItems.value = harness.menu.regularPlaylistItems.value.slice(0, 2)
    await harness.settle()
    expect(textContent(focused!)).toContain('library.contextMenu.createPlaylist')
    // Simulate an already queued hover from the removed row before the next key.
    lateHover()
    await harness.key(key)
    expect(textContent(focused!)).toContain(expected)
  })

  it.each(['ArrowLeft', 'Escape'])(
    'can leave a submenu with no enabled items using %s',
    async (key) => {
      const harness = await mountInteractiveMenu(vi.fn())
      await harness.openPlaylistSubmenu()
      harness.menu.isCreatingPlaylistFromMenu.value = true
      harness.menu.playlistLoading.value = true
      await harness.settle()
      await harness.key('ArrowDown')
      await harness.key('Enter')
      expect(harness.menu.contextMenu.value).not.toBeNull()
      await harness.key(key)
      expect(focused?.props['data-context-main-index']).toBe('2')
      await harness.key('Escape')
      expect(harness.menu.contextMenu.value).toBeNull()
    },
  )
})

describe('LibraryContextMenu add result events and keyboard navigation', () => {
  it.each([
    {
      addedCount: 0,
      alreadyPresentCount: 0,
      unavailableCount: 1,
      playlistExists: true,
      message: 'tracksUnavailable',
    },
    {
      addedCount: 0,
      alreadyPresentCount: 0,
      unavailableCount: 0,
      playlistExists: false,
      message: 'playlistNotFound',
    },
    {
      addedCount: 1,
      alreadyPresentCount: 0,
      unavailableCount: 1,
      playlistExists: true,
      message: 'addedPartial',
    },
  ])(
    'renders $message after the real submenu event and leaves retry/escape usable',
    async ({ message, ...result }) => {
      const harness = await mountInteractiveMenu(async () => result)
      await harness.openPlaylistSubmenu()
      await harness.key('Enter')
      const alerts = findAll(harness.body, (item) => item.props.role === 'alert')
      expect(alerts).toHaveLength(1)
      expect(textContent(alerts[0])).toContain(`library.contextMenu.${message}`)
      expect(textContent(harness.body)).not.toContain('library.contextMenu.addedSuccess')
      vi.advanceTimersByTime(1500)
      expect(harness.menu.contextMenu.value).not.toBeNull()
      expect(focused?.props['data-context-main-index']).toBe('2')
      await harness.key('ArrowRight')
      await harness.key('End')
      expect(textContent(focused!)).toContain('Night')
      await harness.key('Escape')
      await harness.key('Escape')
      expect(harness.menu.contextMenu.value).toBeNull()
    },
  )

  it('handles a real click rejection, then renders duplicate feedback on keyboard retry', async () => {
    const add = vi
      .fn<() => Promise<AddPlaylistTracksResult>>()
      .mockRejectedValueOnce(new Error('fixture write error'))
      .mockResolvedValue({
        addedCount: 0,
        alreadyPresentCount: 1,
        unavailableCount: 0,
        playlistExists: true,
      })
    const harness = await mountInteractiveMenu(add)
    await harness.openPlaylistSubmenu()
    ;(focused!.props.onClick as (event: object) => void)({ stopPropagation: vi.fn() })
    await harness.settle()
    expect(textContent(harness.body)).toContain('library.contextMenu.playlistAddError')
    vi.advanceTimersByTime(1500)
    expect(harness.menu.contextMenu.value).not.toBeNull()
    await harness.key('ArrowRight')
    await harness.key('End')
    await harness.key('Enter')
    const status = findAll(harness.body, (item) => item.props.role === 'status')
    expect(status).toHaveLength(1)
    expect(textContent(status[0])).toContain('library.contextMenu.alreadyInPlaylist')
    expect(findAll(harness.body, (item) => item.props.role === 'alert')).toHaveLength(0)
    vi.advanceTimersByTime(1200)
    await harness.settle()
    expect(harness.menu.contextMenu.value).toBeNull()
  })
})

describe('LibraryContextMenu functional grouping', () => {
  it.each(['track', 'album-artwork'] as const)(
    'groups %s actions with only two dividers',
    async (source) => {
      const html = await renderMenu(false, source)
      const rows = [...html.matchAll(/data-context-main-index="(\d)"|role="separator"/g)].map(
        (match) => match[1] ?? '|',
      )
      expect(rows).toEqual(['0', '1', '2', '|', '3', '4', '|', '5'])
      expect(html.indexOf('library.contextMenu.play')).toBeLessThan(
        html.indexOf('library.contextMenu.locateCurrent'),
      )
      expect(html.indexOf('library.contextMenu.switchToFlat')).toBeLessThan(
        html.indexOf('library.contextMenu.openInExplorer'),
      )
    },
  )

  it('preserves groups when next-play is hidden, and navigates only enabled visible items', async () => {
    const html = await renderMenu(true)
    const rows = [...html.matchAll(/data-context-main-index="(\d)"|role="separator"/g)].map(
      (match) => match[1] ?? '|',
    )
    expect(rows).toEqual(['0', '2', '|', '3', '4', '|', '5'])
    const harness = await mountInteractiveMenu(vi.fn(), {
      hideInsert: true,
      canLocateCurrent: false,
    })
    expect(focused?.props['data-context-main-index']).toBe('0')
    await harness.key('ArrowDown')
    expect(focused?.props['data-context-main-index']).toBe('2')
    await harness.key('ArrowDown')
    expect(focused?.props['data-context-main-index']).toBe('4')
    await harness.key('Home')
    await harness.key('Enter')
    expect(harness.play).toHaveBeenCalledOnce()
    expect(harness.menu.contextMenu.value).toBeNull()
  })
})
