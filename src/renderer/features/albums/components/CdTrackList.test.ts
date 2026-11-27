import { afterEach, describe, expect, it, vi } from 'vitest'
import { h, nextTick, reactive } from 'vue'
import {
  ShellTestElement,
  shellTestRenderer as renderer,
} from '@renderer/testUtils/rendererTestHost'
import type { TrackListItem } from '@shared/types/libraryScan'
import CdTrackList from './CdTrackList.vue'

vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }))
vi.mock('@renderer/features/appearance/components/PlayingIndicator.vue', () => ({
  default: {
    props: ['playing'],
    setup(props: { playing: boolean }) {
      return () => h('svg', { 'data-playing': props.playing })
    },
  },
}))
let unmount: (() => void) | null = null
afterEach(() => {
  unmount?.()
  unmount = null
})

function mount() {
  const props = reactive({
    tracks: [1, 2].map(
      (id) => ({ id, title: `Track ${id}`, artist: 'Artist', trackNo: id }) as TrackListItem,
    ),
    albumArtist: 'Artist',
    currentTrackId: 1 as number | null,
    isPlaying: true,
  })
  const play = vi.fn()
  const root = new ShellTestElement('main')
  const app = renderer.createApp({ render: () => h(CdTrackList, { ...props, onPlay: play }) })
  app.directive('tooltip', {})
  app.mount(root)
  unmount = () => app.unmount()
  const rows = () => root.querySelectorAll('.cd-track')
  return { props, rows, play, root }
}

describe('CD playing track rows', () => {
  it('retains current-track identity and number geometry while paused, then moves the marker on track change', async () => {
    const view = mount()
    const first = view.rows()[0]
    expect(first.props['aria-current']).toBe('true')
    expect(first.querySelector('.cd-track-number')?.className).toContain('cd-track-number--hidden')
    view.props.isPlaying = false
    await nextTick()
    expect(view.rows()[0]).toBe(first)
    expect(first.props['aria-current']).toBe('true')
    expect(first.querySelector('.cd-playing-bars')?.props['data-playing']).toBe('false')
    view.props.currentTrackId = 2
    await nextTick()
    expect(first.props['aria-current']).toBeUndefined()
    expect(first.querySelector('.cd-playing-bars')).toBeNull()
    expect(view.rows()[1].props['aria-current']).toBe('true')
    expect(view.play).not.toHaveBeenCalled()
  })

  it('plays once on double-click and leaves single pointer clicks silent', async () => {
    const view = mount()
    view.props.currentTrackId = 99
    await nextTick()
    expect(view.root.querySelector('.cd-track-heading')?.querySelector('button')).toBeNull()
    expect(view.rows().every((row) => row.props['aria-current'] === undefined)).toBe(true)
    const song = view.rows()[1]
    const click = song.props.onClick as (event: { detail: number }) => void
    click({ detail: 1 })
    click({ detail: 2 })
    expect(view.play).not.toHaveBeenCalled()
    ;(song.props.onDblclick as () => void)()
    expect(view.play).toHaveBeenCalledExactlyOnceWith(2)
  })

  it('plays on keyboard or assistive technology activation of the row button', () => {
    const view = mount()
    const click = view.rows()[1].props.onClick as (event: { detail: number }) => void
    click({ detail: 0 })
    expect(view.play).toHaveBeenCalledExactlyOnceWith(2)
  })
})
