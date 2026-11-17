import { afterEach, describe, expect, it, vi } from 'vitest'
import { createCdStage } from './cdStageController'
import * as stageMaterial from './cdStageMaterial'
import type { CdDiscProjection } from './cdDiscProjection'

import { stageClock as clock, TestElement } from './cdStageTestSupport'

vi.mock('@renderer/shared/animation/motion', async () => {
  const { stageClock } = await import('./cdStageTestSupport')
  return {
    animateCdPress: stageClock.press,
    animateFrames: stageClock.animateFrames,
    animateProgress: stageClock.animateProgress,
  }
})

afterEach(() => {
  clock.reset()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
  vi.restoreAllMocks()
})

describe('CD stage lifetime', () => {
  function advance(frames: number): void {
    clock.advance(frames)
  }
  function settle(): void {
    advance(600)
    expect(clock.running).toBe(false)
  }
  function setup(
    count: number,
    focusChange?: (progress: number, settled: boolean) => void,
    togglePlayback?: () => boolean,
    targetChange?: (focused: boolean) => void,
    beforeMove?: (move: () => void) => () => void,
    projectionChange?: (projection: CdDiscProjection | null) => void,
  ) {
    const disconnect = vi.fn()
    const media = Object.assign(new EventTarget(), { matches: false })
    vi.stubGlobal('window', new EventTarget())
    vi.stubGlobal('matchMedia', () => media)
    // GPU preparation uses the browser's idle queue, independently of the
    // startup/interaction timers exercised by this state-only DOM fixture.
    vi.stubGlobal(
      'requestIdleCallback',
      vi.fn(() => 1),
    )
    vi.stubGlobal('cancelIdleCallback', vi.fn())
    const document = Object.assign(new EventTarget(), {
      hidden: false,
      createElement: () => new TestElement(),
      createElementNS: () => new TestElement(),
      elementFromPoint: vi.fn(() => null as TestElement | null),
    })
    vi.stubGlobal('document', document)
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe(): void {}
        disconnect = disconnect
      },
    )
    const stage = new TestElement()
    const select = vi.fn()
    const approach = vi.fn()
    const rapid = vi.fn()
    const controller = createCdStage(
      stage as unknown as HTMLElement,
      select,
      approach,
      undefined,
      rapid,
      focusChange
        ? {
            geometry: () => ({ cx: 600, cy: 360, rightBoundary: 940 }),
            change: focusChange,
            togglePlayback,
            targetChange,
            beforeMove,
            projectionChange,
          }
        : undefined,
    )
    const albums = Array.from({ length: count }, (_, index) => ({
      key: String(index),
      artworkUrl: null,
    }))
    controller.setAlbums(albums)
    return { stage, select, approach, rapid, controller, disconnect, albums, media, document }
  }

  function slotsLeftToRight(stage: TestElement): TestElement[] {
    const left = (slot: TestElement): number =>
      Number(slot.style.transform.match(/translate3d\(([-\d.]+)px/)?.[1])
    return [...stage.children].sort((first, second) => left(first) - left(second))
  }

  it('holds disc geometry until preparation completes and cancels superseded preparation', () => {
    const pending: (() => void)[] = []
    const cancel = vi.fn()
    const prepare = vi.fn((move: () => void) => {
      pending.push(move)
      return cancel
    })
    const change = vi.fn()
    const { controller, stage } = setup(8, change, undefined, undefined, prepare)
    const initial = stage.children.map((node) => node.style.transform)
    controller.setFocused(true)
    advance(12)
    expect(stage.children.map((node) => node.style.transform)).toEqual(initial)
    expect(change).not.toHaveBeenCalledWith(1, true)
    controller.setFocused(false)
    expect(cancel).toHaveBeenCalledOnce()
    pending[1]()
    settle()
    expect(change).toHaveBeenLastCalledWith(0, true)
    controller.setFocused(true)
    pending[2]()
    settle()
    expect(change).toHaveBeenLastCalledWith(1, true)
    controller.setFocused(false)
    controller.dispose()
    expect(cancel).toHaveBeenCalledTimes(2)
  })

  it('prepares coating only at rest and keeps its resolution fixed through focus zooms', () => {
    const coating = {
      sync: vi.fn(),
      prepare: vi.fn(),
      cancelPreparation: vi.fn(),
      releaseNode: vi.fn(),
      dispose: vi.fn(),
    }
    vi.spyOn(stageMaterial, 'createCdStageMaterial').mockReturnValue(coating)
    const { controller } = setup(8, vi.fn())
    expect(coating.prepare).toHaveBeenCalled()
    coating.prepare.mockClear()
    coating.sync.mockClear()
    controller.setFocused(true)
    advance(30)
    expect(coating.prepare).not.toHaveBeenCalled()
    const sizes = coating.sync.mock.calls.filter(([node]) => node).map(([, state]) => state.size)
    expect(sizes.length).toBeGreaterThan(20)
    expect(new Set(sizes).size).toBe(1)
    settle()
    expect(coating.prepare).toHaveBeenCalled()
    coating.prepare.mockClear()
    coating.sync.mockClear()
    controller.setFocused(false)
    advance(20)
    expect(coating.prepare).not.toHaveBeenCalled()
    const exitSizes = coating.sync.mock.calls
      .filter(([node]) => node)
      .map(([, state]) => state.size)
    expect(exitSizes.length).toBeGreaterThan(10)
    expect(new Set(exitSizes).size).toBe(1)
    settle()
    controller.dispose()
    expect(coating.dispose).toHaveBeenCalledOnce()
  })

  function discAt(stage: TestElement, index: number): TestElement {
    // Browse positions are spatial slots; focus uses the foreground layer explicitly.
    const slot =
      index === 5
        ? stage.children.find((node) => node.style.zIndex === '5')
        : slotsLeftToRight(stage)[index - 1]
    if (!slot) throw new Error(`Missing disc at position ${index}`)
    return slot.children[0].children[0]
  }

  it('keeps the main browsing disc above both neighbors before, during and after navigation', () => {
    const { stage, controller } = setup(8)
    const expectForeground = (): void => {
      const slots = slotsLeftToRight(stage)
      const mainLayer = Number(slots[2].style.zIndex)
      for (const neighbor of [slots[0], slots[1], slots[3]]) {
        expect(mainLayer).toBeGreaterThan(Number(neighbor.style.zIndex))
      }
    }
    expectForeground()
    for (const direction of [1, -1]) {
      controller.navigate(direction)
      for (let frame = 0; frame < 60 && clock.running; frame++) {
        advance(1)
        expectForeground()
      }
      settle()
      expectForeground()
      expect(slotsLeftToRight(stage)[2].attributes.get('data-selected')).toBe('true')
    }
    controller.dispose()
  })

  it('focuses only the resting centre and restores the same discs without changing selection', () => {
    const change = vi.fn()
    const { stage, document, controller, select } = setup(8, change)
    const original = stage.children.map((node) => node.style.transform)
    const discs = [...stage.children]
    tap(stage, document, discAt(stage, 3))
    advance(20)
    controller.navigate(1)
    settle()
    expect(change).toHaveBeenLastCalledWith(1, true)
    expect(stage.children[0].style.opacity).toBe('0')
    expect(stage.children[2].style.transform).not.toBe(original[2])
    expect(select).toHaveBeenCalledTimes(1)
    controller.setFocused(false)
    settle()
    expect(change).toHaveBeenLastCalledWith(0, true)
    expect(stage.children).toEqual(discs)
    expect(stage.children.map((node) => node.style.transform)).toEqual(original)
    controller.dispose()
  })

  it('supports focus reversal, reduced motion, catalog refresh and disposal', () => {
    const change = vi.fn()
    const target = vi.fn()
    const { controller, media, albums } = setup(8, change, undefined, target)
    controller.setFocused(true)
    expect(target).toHaveBeenLastCalledWith(true)
    advance(12)
    controller.setFocused(false)
    expect(target).toHaveBeenLastCalledWith(false)
    expect(change).not.toHaveBeenLastCalledWith(0, true)
    controller.setFocused(true)
    expect(target).toHaveBeenLastCalledWith(true)
    controller.setFocused(false)
    expect(target).toHaveBeenLastCalledWith(false)
    settle()
    expect(change).toHaveBeenLastCalledWith(0, true)
    media.matches = true
    controller.setFocused(true)
    expect(change).toHaveBeenLastCalledWith(1, true)
    expect(clock.running).toBe(false)
    controller.setAlbums(albums)
    expect(target).toHaveBeenLastCalledWith(false)
    expect(change).toHaveBeenLastCalledWith(0, true)
    media.matches = false
    controller.setFocused(true)
    controller.dispose()
    expect(target).toHaveBeenLastCalledWith(false)
    expect(clock.running).toBe(false)
    expect(change).toHaveBeenLastCalledWith(0, true)
  })

  it('publishes focused projection on pose changes, independently of bass and DOM transform strings', () => {
    const projectionChange = vi.fn<(projection: CdDiscProjection | null) => void>()
    const { controller, stage, albums, media } = setup(
      8,
      vi.fn(),
      undefined,
      undefined,
      undefined,
      projectionChange,
    )
    expect(projectionChange).toHaveBeenLastCalledWith(null)
    controller.setFocused(true)
    settle()
    const projection = projectionChange.mock.lastCall![0]!
    expect(projection).not.toBeNull()
    const before = projection.project(40, 252)
    const disc = discAt(stage, 5)
    const slot = stage.children.find((node) => node.attributes.get('data-selected') === 'true')!
    const calls = projectionChange.mock.calls.length
    controller.setVibrationOffset(4)
    controller.setVibrationOffset(-0.2)
    expect(projectionChange).toHaveBeenCalledTimes(calls)
    expect(projection.project(40, 252)).toEqual(before)
    // Consumers never have to parse the transform used to draw the slot.
    slot.style.transform = 'an unrelated visual serialization'
    stage.dispatchEvent(pointerEvent('pointerdown', disc, { button: 2 }))
    stage.dispatchEvent(
      pointerEvent('pointermove', stage, { buttons: 2, clientX: 280, clientY: 30 }),
    )
    stage.dispatchEvent(pointerEvent('pointerup', stage, { button: 2, clientX: 280, clientY: 30 }))
    settle()
    expect(projectionChange.mock.lastCall![0]!.project(40, 252)).not.toEqual(before)
    expect(projection.project(40, 252)).toEqual(before)
    media.matches = true
    media.dispatchEvent(new Event('change'))
    expect(projectionChange.mock.lastCall![0]).not.toBeNull()
    controller.setAlbums(albums)
    expect(projectionChange).toHaveBeenLastCalledWith(null)
    controller.setFocused(true)
    expect(projectionChange.mock.lastCall![0]).not.toBeNull()
    controller.dispose()
    expect(projectionChange).toHaveBeenLastCalledWith(null)
    const disposedCalls = projectionChange.mock.calls.length
    advance(20)
    expect(projectionChange).toHaveBeenCalledTimes(disposedCalls)
  })

  it('moves the entire focused slot without overwriting its pose and clears vibration on exit', () => {
    const { controller, stage, media, document } = setup(8, vi.fn())
    controller.setVibrationOffset(1)
    expect(stage.children.every((node) => !node.style.translate)).toBe(true)
    controller.setFocused(true)
    settle()
    const slot = stage.children.find((node) => node.attributes.get('data-selected') === 'true')!
    const pose = slot.style.transform
    controller.setVibrationOffset(100)
    expect(slot.style.transform.startsWith(pose)).toBe(true)
    expect(slot.style.transform).not.toBe(pose)
    document.hidden = true
    controller.setVibrationOffset(1)
    expect(slot.style.transform).toBe(pose)
    document.hidden = false
    controller.setVibrationOffset(-1)
    controller.setFocused(false)
    expect(slot.style.transform).not.toContain(') translate3d(')
    settle()
    controller.setFocused(true)
    settle()
    media.matches = true
    controller.setVibrationOffset(1)
    expect(slot.style.transform).not.toContain(') translate3d(')
    controller.dispose()
  })

  it('selects and focuses a requested album with reduced motion', () => {
    const change = vi.fn()
    const { controller, media, select } = setup(8, change)
    media.matches = true

    controller.focusAlbum(5)

    expect(select).toHaveBeenLastCalledWith(5)
    expect(change).toHaveBeenLastCalledWith(1, true)
    controller.dispose()
  })

  it('directly fades a requested album into focus', () => {
    const change = vi.fn()
    const { stage, controller, select } = setup(8, change)
    controller.focusAlbum(5)

    expect(select).toHaveBeenLastCalledWith(5)
    expect(change).toHaveBeenLastCalledWith(1, false)
    const selectedSlot = stage.children.find(
      (node) => node.attributes.get('data-selected') === 'true',
    )!
    const focusedTransform = selectedSlot.style.transform
    expect(selectedSlot.style.opacity).toBe('0')
    advance(12)
    expect(Number(selectedSlot.style.opacity)).toBeGreaterThan(0)
    expect(Number(selectedSlot.style.opacity)).toBeLessThan(1)
    expect(selectedSlot.style.transform).toBe(focusedTransform)
    settle()
    expect(change).toHaveBeenLastCalledWith(1, true)
    expect(selectedSlot.style.opacity).toBe('1')
    controller.dispose()
  })

  it('fades a requested album in at its final focused pose', () => {
    const change = vi.fn()
    const { stage, controller, albums, select } = setup(8, change)
    controller.setAlbums(albums, false, albums[5].key)
    expect(select).toHaveBeenLastCalledWith(5)
    controller.setFocused(true, 'fade')
    const selectedSlot = stage.children.find(
      (node) => node.attributes.get('data-selected') === 'true',
    )!
    const focusedTransform = selectedSlot.style.transform
    expect(selectedSlot.style.opacity).toBe('0')
    expect(change).toHaveBeenLastCalledWith(1, false)
    advance(12)
    expect(Number(selectedSlot.style.opacity)).toBeGreaterThan(0)
    expect(Number(selectedSlot.style.opacity)).toBeLessThan(1)
    expect(selectedSlot.style.transform).toBe(focusedTransform)
    settle()
    expect(selectedSlot.style.opacity).toBe('1')
    expect(change).toHaveBeenLastCalledWith(1, true)
    controller.dispose()
  })

  it('cleans up a direct focus fade when the user leaves before it finishes', () => {
    const change = vi.fn()
    const { stage, controller } = setup(8, change)
    controller.setFocused(true, 'fade')
    advance(8)
    controller.setFocused(false)
    settle()
    const selectedSlot = stage.children.find(
      (node) => node.attributes.get('data-selected') === 'true',
    )!
    expect(selectedSlot.style.opacity).toBe('1')
    expect(change).toHaveBeenLastCalledWith(0, true)
    controller.dispose()
  })

  it('shows, advances and pauses the focused playback wave', () => {
    const change = vi.fn()
    const { stage, controller } = setup(8, change)
    controller.setFocused(true)
    settle()
    const selectedSlot = stage.children.find((node) => node.style.zIndex === '5')!
    const waveRing = selectedSlot.children[0].children[1]
    const progressPath = waveRing.children[1]

    controller.setPlayback({ visible: true, playing: false, progress: 0.25, accent: '#123456' })
    expect(waveRing.style.opacity).toBe('1')
    expect(progressPath.attributes.get('stroke-dashoffset')).toBe('0.75')
    expect(progressPath.style.stroke).toBe('#123456')
    advance(180)
    expect(clock.running).toBe(false)
    const stillPath = progressPath.attributes.get('d')

    controller.setPlayback({ visible: true, playing: true, progress: 0.25, accent: '#123456' })
    advance(4)
    expect(progressPath.attributes.get('d')).not.toBe(stillPath)
    controller.setPlayback({ visible: true, playing: false, progress: 0.25, accent: '#123456' })
    expect(clock.running).toBe(false)
    controller.dispose()
  })

  it('keeps wave progress synchronized across seeks, visibility and reduced motion', () => {
    const { stage, controller, document, media } = setup(8, vi.fn())
    controller.setFocused(true)
    settle()
    const slot = stage.children.find((node) => node.style.zIndex === '5')!
    const ring = slot.children[0].children[1]
    const progress = ring.children[1]
    const playback = { visible: true, playing: true, progress: 0.25, accent: '#123456' }
    controller.setPlayback(playback)
    advance(240)
    expect(clock.running).toBe(true)

    document.hidden = true
    document.dispatchEvent(new Event('visibilitychange'))
    expect(clock.running).toBe(false)
    controller.setPlayback({ ...playback, progress: 0.8 })
    expect(Number(progress.attributes.get('stroke-dashoffset'))).toBeCloseTo(0.2)
    document.hidden = false
    document.dispatchEvent(new Event('visibilitychange'))
    expect(clock.running).toBe(true)

    controller.setPlayback({ ...playback, progress: 0, playing: false })
    expect(progress.attributes.get('stroke-dashoffset')).toBe('1')
    expect(clock.running).toBe(false)
    media.matches = true
    controller.setPlayback(playback)
    expect(clock.running).toBe(false)
    expect(ring.children).toHaveLength(2)
    controller.setPlayback({ ...playback, visible: false })
    expect(ring.style.opacity).toBe('0')
    media.matches = false
    controller.setPlayback(playback)
    expect(clock.running).toBe(true)
    controller.dispose()
    expect(clock.running).toBe(false)
  })

  it('restarts ring drawing after focus reversal and catalog replacement without orphan clocks', () => {
    const { stage, controller, albums } = setup(8, vi.fn())
    const track = (): TestElement =>
      stage.children.find((node) => node.style.zIndex === '5')!.children[0].children[1].children[0]
    controller.setFocused(true)
    settle()
    controller.setPlayback({ visible: true, playing: true, progress: 0.4, accent: '#123456' })
    advance(90)
    const oldTrack = track()
    expect(Number(oldTrack.getAttribute('stroke-dashoffset'))).toBeCloseTo(0.125)
    controller.setFocused(false)
    advance(12)
    expect(oldTrack.getAttribute('stroke-dashoffset')).toBe('1')
    controller.setFocused(true)
    advance(120)
    expect(clock.size).toBe(1)
    expect(Number(track().getAttribute('stroke-dashoffset'))).toBeGreaterThan(0)

    controller.setAlbums(albums.map((album) => ({ ...album, key: `new-${album.key}` })))
    expect(clock.size).toBe(0)
    const oldPath = oldTrack.getAttribute('d')
    advance(240)
    expect(oldTrack.getAttribute('d')).toBe(oldPath)
    controller.setFocused(true)
    advance(54)
    const newTrack = track()
    expect(newTrack).not.toBe(oldTrack)
    expect(Number(newTrack.getAttribute('stroke-dashoffset'))).toBeGreaterThan(0.9)
    expect(clock.size).toBe(1)
    controller.dispose()
    expect(clock.size).toBe(0)
    const finalPath = newTrack.getAttribute('d')
    advance(240)
    expect(newTrack.getAttribute('d')).toBe(finalPath)
  })

  function pointerEvent(
    type: string,
    target: TestElement,
    options: Partial<PointerEvent> = {},
  ): Event {
    const event = new Event(type, { cancelable: true })
    Object.assign(event, {
      pointerId: 1,
      isPrimary: true,
      button: 0,
      clientX: 100,
      clientY: 100,
      ...options,
    })
    Object.defineProperty(event, 'composedPath', { value: () => [target] })
    return event
  }

  function tap(
    stage: TestElement,
    document: { elementFromPoint: ReturnType<typeof vi.fn> },
    disc: TestElement,
    options: Partial<PointerEvent> = {},
  ): void {
    stage.dispatchEvent(pointerEvent('pointerdown', disc, options))
    document.elementFromPoint.mockReturnValue(disc)
    stage.dispatchEvent(pointerEvent('pointerup', stage, options))
  }

  it('keeps stage and ring clocks alive when concurrent hover or artwork animation ends', () => {
    vi.useFakeTimers()
    const { controller, stage, document } = setup(8, vi.fn())
    stage.dispatchEvent(
      pointerEvent('pointermove', discAt(stage, 3), {
        pointerType: 'mouse',
        buttons: 0,
        clientX: 350,
      }),
    )
    advance(2)
    controller.navigate(1)
    expect(clock.size).toBe(2)
    settle()
    controller.setFocused(true)
    settle()
    controller.setPlayback({ visible: true, playing: true, progress: 0.4, accent: '#abc' })
    const disc = discAt(stage, 5)
    const ring = disc.parent!.children[1]
    const track = ring.children[0]
    tap(stage, document, disc, { button: 2 })
    vi.advanceTimersByTime(320)
    expect(clock.size).toBe(2)
    advance(100)
    expect(clock.size).toBe(1)
    const wave = track.attributes.get('d')
    advance(3)
    expect(track.attributes.get('d')).not.toBe(wave)
    // A new spin survives ring cancellation and the focus transition.
    tap(stage, document, disc, { button: 2 })
    vi.advanceTimersByTime(320)
    controller.setFocused(false)
    expect(clock.size).toBe(2)
    const angle = disc.children[0].style.transform
    advance(10)
    expect(disc.children[0].style.transform).not.toBe(angle)
    settle()
    controller.dispose()
    expect(clock.size).toBe(0)
  })

  it('toggles playback only for left double-clicks on the settled focused disc', () => {
    const toggle = vi.fn(() => true)
    const { stage, controller } = setup(8, vi.fn(), toggle)
    const disc = discAt(stage, 3)
    const doubleClick = (target = disc, button = 0): void => {
      stage.dispatchEvent(pointerEvent('dblclick', target, { button }))
    }
    doubleClick()
    controller.setFocused(true)
    doubleClick()
    settle()
    doubleClick(stage)
    doubleClick(disc, 2)
    expect(toggle).not.toHaveBeenCalled()
    expect(clock.press).not.toHaveBeenCalled()
    doubleClick()
    expect(toggle).toHaveBeenCalledTimes(1)
    expect(clock.press).toHaveBeenLastCalledWith(disc.parent, false)
    const cancelPress = clock.press.mock.results[0].value
    doubleClick()
    expect(toggle).toHaveBeenCalledTimes(2)
    expect(cancelPress).toHaveBeenCalledOnce()
    const cancelSecondPress = clock.press.mock.results[1].value
    controller.setFocused(false)
    expect(cancelSecondPress).toHaveBeenCalledOnce()
    doubleClick()
    settle()
    doubleClick()
    controller.dispose()
    doubleClick()
    expect(toggle).toHaveBeenCalledTimes(2)
  })

  it('skips press feedback when playback is unavailable and cancels it on disposal', () => {
    const toggle = vi.fn(() => false)
    const { stage, controller, media } = setup(8, vi.fn(), toggle)
    const disc = discAt(stage, 3)
    media.matches = true
    controller.setFocused(true)
    stage.dispatchEvent(pointerEvent('dblclick', disc, { button: 0 }))
    expect(clock.press).not.toHaveBeenCalled()
    toggle.mockReturnValue(true)
    stage.dispatchEvent(pointerEvent('dblclick', disc, { button: 0 }))
    expect(clock.press).toHaveBeenLastCalledWith(disc.parent, true)
    const cancelPress = clock.press.mock.results[0].value
    controller.dispose()
    expect(cancelPress).toHaveBeenCalledOnce()
  })

  it('rotates only in focus, couples the ring, retains angles and leaves browsing unchanged', () => {
    const { stage, controller, media } = setup(8, vi.fn())
    media.matches = true
    const disc = discAt(stage, 3)
    const ring = disc.parent!.children[1]
    const sidewall = disc.parent!.children[2]
    const shadow = disc.parent!.parent!.children[1]
    const initial = disc.style.transform
    expect(sidewall.style.opacity).toBe('0')
    expect(shadow.style.opacity).toBe('0')
    const drag = (): void => {
      stage.dispatchEvent(pointerEvent('pointerdown', disc, { button: 2 }))
      stage.dispatchEvent(
        pointerEvent('pointermove', stage, { buttons: 2, clientX: 180, clientY: 140 }),
      )
      stage.dispatchEvent(pointerEvent('pointerup', stage, { button: 2 }))
    }
    drag()
    expect(disc.style.transform).toBe(initial)
    controller.setFocused(true)
    expect(sidewall.style.opacity).toBe('1')
    const initialEdge = sidewall.children[0].attributes.get('d')
    const initialShadow = shadow.children[0].attributes.get('d')
    expect(shadow.style.opacity).toBe('0.12')
    expect(initialShadow).toMatch(/^M/)
    expect(shadow.style.transform).toBeUndefined()
    expect(initialEdge).toMatch(/^M/)
    drag()
    const rotated = disc.style.transform
    expect(rotated).not.toBe(initial)
    expect(ring.style.transform).toBe(rotated)
    expect(sidewall.children[0].attributes.get('d')).not.toBe(initialEdge)
    expect(shadow.children[0].attributes.get('d')).not.toBe(initialShadow)
    expect(shadow.children[0].attributes.get('d')).not.toMatch(/NaN|Infinity/)
    expect(shadow.style.filter).toMatch(/^blur\(/)
    expect(sidewall.children.every((band) => !/NaN|Infinity/.test(band.attributes.get('d')!))).toBe(
      true,
    )
    const menu = pointerEvent('contextmenu', stage)
    stage.dispatchEvent(menu)
    expect(menu.defaultPrevented).toBe(true)
    media.matches = false
    stage.dispatchEvent(
      pointerEvent('pointermove', disc, { pointerType: 'mouse', buttons: 0, clientX: 350 }),
    )
    expect(clock.running).toBe(false)
    expect(disc.parent!.style.transform).toBe('perspective(1100px) rotateX(0deg) rotateY(0deg)')
    controller.setFocused(false)
    settle()
    expect(disc.style.transform).toBe(initial)
    expect(sidewall.style.opacity).toBe('0')
    expect(shadow.style.opacity).toBe('0')
    controller.setFocused(true)
    settle()
    expect(disc.style.transform).toBe(rotated)
    controller.dispose()
    const fresh = setup(8, vi.fn())
    fresh.media.matches = true
    fresh.controller.setFocused(true)
    expect(discAt(fresh.stage, 5).style.transform).toBe(initial)
    fresh.controller.dispose()
  })

  it('bounds focus rotation and ends dragging on cancellation, blur and capture loss', () => {
    const { stage, controller, media } = setup(8, vi.fn())
    media.matches = true
    controller.setFocused(true)
    const disc = discAt(stage, 5)
    for (const stop of ['pointercancel', 'lostpointercapture', 'blur']) {
      stage.dispatchEvent(pointerEvent('pointerdown', disc, { button: 2 }))
      stage.dispatchEvent(
        pointerEvent('pointermove', stage, { buttons: 2, clientX: 10000, clientY: -10000 }),
      )
      const transform = disc.style.transform
      const x = Number(transform.match(/rotateX\(([-\d.]+)deg\)/)![1])
      const y = Number(transform.match(/rotateY\(([-\d.]+)deg\)/)![1])
      expect(Math.hypot(x, y)).toBeLessThanOrEqual(75.000001)
      if (stop === 'blur') window.dispatchEvent(new Event(stop))
      else stage.dispatchEvent(new Event(stop))
      stage.dispatchEvent(
        pointerEvent('pointermove', stage, { buttons: 2, clientX: 0, clientY: 0 }),
      )
      expect(disc.style.transform).toBe(transform)
      expect(disc.style.cursor).toBe('grab')
    }
    controller.dispose()
  })

  function expectScreenUpright(disc: TestElement): void {
    const radians = Math.PI / 180
    const rotation = (axis: string): number =>
      Number(disc.style.transform.match(new RegExp(`rotate${axis}\\(([-\\d.]+)deg\\)`))![1]) *
      radians
    const x = rotation('X'),
      y = rotation('Y'),
      z = rotation('Z')
    const a = Number(disc.children[0].style.transform.match(/rotate\(([-\d.]+)deg\)/)![1]) * radians
    const ux = Math.sin(a),
      uy = -Math.cos(a)
    const rx = ux * Math.cos(y) + uy * Math.sin(x) * Math.sin(y)
    const ry = uy * Math.cos(x)
    expect(rx * Math.cos(z) - ry * Math.sin(z)).toBeCloseTo(0, 8)
    expect(rx * Math.sin(z) + ry * Math.cos(z)).toBeLessThan(0)
  }

  it('randomizes artwork on right click, straightens on double click and excludes dragging', () => {
    vi.useFakeTimers()
    const { stage, controller, media, document } = setup(8, vi.fn())
    media.matches = true
    controller.setFocused(true)
    const disc = discAt(stage, 5)
    const art = disc.children[0]
    const pose = disc.style.transform
    const initial = art.style.transform
    const click = (): void => tap(stage, document, disc, { button: 2 })
    click()
    expect(art.style.transform).toBe(initial)
    vi.advanceTimersByTime(320)
    expect(art.style.transform).not.toBe(initial)
    expect(disc.style.transform).toBe(pose)
    const random = art.style.transform
    click()
    vi.advanceTimersByTime(100)
    click()
    expectScreenUpright(disc)
    const upright = art.style.transform
    vi.advanceTimersByTime(500)
    expect(art.style.transform).toBe(upright)
    expect(random).not.toBe(initial)
    stage.dispatchEvent(pointerEvent('pointerdown', disc, { button: 2 }))
    stage.dispatchEvent(pointerEvent('pointermove', stage, { buttons: 2, clientX: 180 }))
    stage.dispatchEvent(pointerEvent('pointermove', stage, { buttons: 2, clientX: 100 }))
    stage.dispatchEvent(pointerEvent('pointerup', stage, { button: 2 }))
    vi.advanceTimersByTime(500)
    expect(art.style.transform).toBe(upright)
    click()
    controller.setFocused(false)
    vi.advanceTimersByTime(500)
    expect(art.style.transform).toBe(upright)
    controller.setFocused(true)
    click()
    controller.dispose()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('spins continuously to a random angle and smoothly returns upright', () => {
    vi.useFakeTimers()
    const { stage, controller, media, document } = setup(8, vi.fn())
    media.matches = true
    controller.setFocused(true)
    media.matches = false
    const disc = discAt(stage, 5)
    const art = disc.children[0]
    const pose = disc.style.transform
    const angle = (): number => Number(art.style.transform.match(/rotate\(([-\d.]+)deg\)/)![1])
    const initial = angle()
    const click = (): void => tap(stage, document, disc, { button: 2 })
    click()
    vi.advanceTimersByTime(320)
    expect(angle()).toBe(initial)
    advance(10)
    const early = angle()
    expect(early).toBeGreaterThan(initial)
    advance(20)
    expect(angle()).toBeGreaterThan(early)
    expect(disc.style.transform).toBe(pose)
    settle()
    const resting = angle()
    click()
    click()
    expect(angle()).toBe(resting)
    advance(10)
    expect(angle()).not.toBe(resting)
    settle()
    expectScreenUpright(disc)
    // Recompute compensation after changing the perspective, not just the default pose.
    stage.dispatchEvent(pointerEvent('pointerdown', disc, { button: 2 }))
    stage.dispatchEvent(
      pointerEvent('pointermove', stage, { buttons: 2, clientX: 280, clientY: 30 }),
    )
    stage.dispatchEvent(pointerEvent('pointerup', stage, { button: 2, clientX: 280, clientY: 30 }))
    click()
    click()
    settle()
    expectScreenUpright(disc)
    click()
    vi.advanceTimersByTime(320)
    advance(5)
    controller.dispose()
    expect(clock.running).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('continuously follows mouse position on the same disc and returns to neutral', () => {
    const { stage, controller } = setup(8)
    const disc = discAt(stage, 3)
    const plane = disc.parent!
    const move = (clientX: number, clientY: number): void => {
      stage.dispatchEvent(
        pointerEvent('pointermove', disc, { pointerType: 'mouse', buttons: 0, clientX, clientY }),
      )
    }
    move(50, 50)
    advance(4)
    const first = plane.style.transform
    const follower = clock.update
    move(350, 350)
    expect(clock.update).toBe(follower)
    expect(plane.style.transform).toBe(first)
    advance(4)
    expect(plane.style.transform).not.toBe(first)
    settle()
    expect(plane.style.transform).toBe('perspective(1100px) rotateX(-3deg) rotateY(3deg)')

    move(200, 200)
    settle()
    expect(plane.style.transform).toBe('perspective(1100px) rotateX(0deg) rotateY(0deg)')
    move(350, 50)
    settle()
    expect(plane.style.transform).toBe('perspective(1100px) rotateX(3deg) rotateY(3deg)')
    stage.dispatchEvent(new Event('pointerleave'))
    advance(1)
    expect(plane.style.transform).not.toBe('perspective(1100px) rotateX(0deg) rotateY(0deg)')
    settle()
    expect(plane.style.transform).toBe('perspective(1100px) rotateX(0deg) rotateY(0deg)')
    controller.dispose()
  })

  it('stops hover following for reduced motion and disposal', () => {
    const { stage, controller, media } = setup(8)
    const disc = discAt(stage, 3)
    const move = (): void => {
      stage.dispatchEvent(pointerEvent('pointermove', disc, { pointerType: 'mouse', buttons: 0 }))
    }
    move()
    advance(2)
    media.matches = true
    media.dispatchEvent(new Event('change'))
    expect(clock.running).toBe(false)
    expect(disc.parent!.style.transform).toBe('perspective(1100px) rotateX(0deg) rotateY(0deg)')
    move()
    expect(clock.running).toBe(false)
    media.matches = false
    move()
    advance(2)
    controller.dispose()
    expect(clock.running).toBe(false)
    move()
    expect(clock.running).toBe(false)
  })

  it('retargets without jumping and suppresses intermediate information until settling', () => {
    const { stage, select, approach, rapid, controller } = setup(8)
    controller.navigate(1)
    advance(12)
    const before = stage.children.map((node) => node.style.transform)
    controller.navigate(1)
    expect(stage.children.map((node) => node.style.transform)).toEqual(before)
    advance(12)
    controller.navigate(-1)
    advance(20)
    expect(approach).not.toHaveBeenCalled()
    expect(rapid).toHaveBeenCalledExactlyOnceWith(true)
    settle()
    expect(approach).not.toHaveBeenCalled()
    expect(rapid.mock.calls).toEqual([[true], [false]])
    expect(select).toHaveBeenLastCalledWith(1)
    controller.dispose()
  })

  it('prepares a bounded startup pool and hands off existing final nodes without allocating during motion', async () => {
    const { stage, albums, controller, select } = setup(20)
    controller.setAlbums(albums, true)
    expect(stage.children).toHaveLength(13)
    const prepared = [...stage.children]
    for (let step = 0; step < 30; step++) await Promise.resolve()
    expect(stage.children).toHaveLength(14)
    expect(stage.children.at(-1)?.style.background).toBe('var(--cd-bg-image, none) var(--cd-bg)')
    expect(stage.children.at(-1)?.style.opacity).toBe('0.999')
    advance(7)
    expect(stage.children).toEqual(prepared)
    expect(
      stage.children.filter((node) => node.style.willChange === 'transform, opacity'),
    ).toHaveLength(13)
    expect(stage.children.every((node) => node.children[0].children.length === 1)).toBe(true)
    controller.navigate(1)
    for (let frame = 0; frame < 180; frame++) {
      advance(1)
      if (!clock.running) break
      expect(stage.children).toEqual(prepared)
      expect(
        stage.children.filter((node) => Number(node.style.opacity) > 0).length,
      ).toBeLessThanOrEqual(4)
      expect(
        stage.children.filter((node) => node.style.willChange === 'transform, opacity').length,
      ).toBeLessThanOrEqual(13)
      expect(stage.children.every((node) => node.children[0].children.length === 1)).toBe(true)
    }
    expect(clock.running).toBe(false)
    settle()
    expect(stage.children).toHaveLength(4)
    expect(stage.children.every((node) => prepared.includes(node))).toBe(true)
    expect(stage.children.every((node) => node.style.willChange === '')).toBe(true)
    expect(stage.children.every((node) => node.children.length === 2)).toBe(true)
    expect(stage.children.every((node) => node.children[0].children.length === 3)).toBe(true)
    expect(select).toHaveBeenLastCalledWith(0)
    controller.navigate(1)
    settle()
    expect(select).toHaveBeenLastCalledWith(1)
    controller.dispose()
  })

  it('cancels pending startup on catalog replacement and disposal', async () => {
    const { stage, albums, controller } = setup(8)
    controller.setAlbums(albums, true)
    controller.setAlbums(albums.slice(0, 2))
    await Promise.resolve()
    expect(stage.children).toHaveLength(2)
    expect(stage.children.every((node) => node.style.opacity === '1')).toBe(true)
    controller.setAlbums(albums, true)
    controller.dispose()
    await Promise.resolve()
    expect(stage.children).toHaveLength(0)
  })

  it('bounds cover preparation and does not insert late images during rapid motion', async () => {
    vi.useFakeTimers()
    const { stage, albums, controller } = setup(8)
    const finishDecode: Array<() => void> = []
    vi.stubGlobal(
      'Image',
      class extends TestElement {
        decode(): Promise<void> {
          return new Promise((resolve) => finishDecode.push(resolve))
        }
      },
    )
    controller.setAlbums(
      albums.map((album) => ({ ...album, artworkUrl: `cover:${album.key}` })),
      true,
    )
    const artLayers = stage.children.map((slot) => slot.children[0].children[0].children[0])
    expect(artLayers.every((art) => art.children.length === 0)).toBe(true)
    vi.advanceTimersByTime(1200)
    expect(artLayers.every((art) => art.children.length === 0)).toBe(true)
    advance(150)
    const before = stage.children.map((node) => node.style.transform)
    finishDecode.forEach((resolve) => resolve())
    await Promise.resolve()
    await Promise.resolve()
    expect(stage.children.map((node) => node.style.transform)).toEqual(before)
    expect(artLayers.every((art) => art.children.length === 0)).toBe(true)
    controller.dispose()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('freezes every cover before motion and never inserts a late decode', async () => {
    vi.useFakeTimers()
    const resolvers = new Map<string, () => void>()
    vi.stubGlobal(
      'Image',
      class extends TestElement {
        decode(): Promise<void> {
          return new Promise((resolve) => {
            resolvers.set(this.src, resolve)
          })
        }
      },
    )
    const { stage, albums, controller } = setup(20)
    controller.setAlbums(
      albums.map((album) => ({ ...album, artworkUrl: `cover:${album.key}` })),
      true,
    )
    expect(resolvers.size).toBe(4)
    resolvers.forEach((resolve) => resolve())
    for (let step = 0; step < 6; step++) await Promise.resolve()
    const artOf = (slot: TestElement): TestElement => slot.children[0].children[0].children[0]
    expect(stage.children.filter((slot) => artOf(slot).children.length === 1)).toHaveLength(0)
    expect(resolvers.size).toBe(6)
    vi.advanceTimersByTime(1200)
    advance(7)
    expect(stage.children.filter((slot) => artOf(slot).children.length === 1)).toHaveLength(4)
    for (let frame = 0; frame < 150; frame++) advance(1)
    expect(clock.running).toBe(true)
    const exposed = stage.children.filter(
      (slot) => Number(slot.style.opacity) > 0 && artOf(slot).children.length === 0,
    )
    expect(exposed.length).toBeGreaterThan(0)
    resolvers.forEach((resolve) => resolve())
    for (let step = 0; step < 30; step++) await Promise.resolve()
    await Promise.resolve()
    advance(3)
    expect(clock.running).toBe(true)
    for (const slot of exposed) expect(artOf(slot).children.length).toBe(0)
    settle()
    expect(stage.children.every((slot) => artOf(slot).children.length === 1)).toBe(true)
    controller.dispose()
  })

  it('restores timed-out covers on the existing visible nodes only after startup finishes', async () => {
    vi.useFakeTimers()
    const images: TestElement[] = []
    const finishDecode: Array<() => void> = []
    vi.stubGlobal(
      'Image',
      class extends TestElement {
        constructor() {
          super()
          images.push(this)
        }
        decode(): Promise<void> {
          return new Promise((resolve) => finishDecode.push(resolve))
        }
      },
    )
    const { stage, albums, controller, media } = setup(8)
    controller.setAlbums(
      albums.map((album) => ({ ...album, artworkUrl: `cover:${album.key}` })),
      true,
    )
    const prepared = [...stage.children]
    const startupImages = [...images]
    const artOf = (slot: TestElement): TestElement => slot.children[0].children[0].children[0]
    vi.advanceTimersByTime(1200)
    advance(150)
    finishDecode.forEach((resolve) => resolve())
    for (let step = 0; step < 6; step++) await Promise.resolve()
    expect(clock.running).toBe(true)
    expect(prepared.every((slot) => artOf(slot).children.length === 0)).toBe(true)
    expect(images).toHaveLength(startupImages.length)
    settle()
    expect(stage.children).toHaveLength(4)
    for (const slot of stage.children) {
      expect(prepared).toContain(slot)
      expect(artOf(slot).children).toHaveLength(1)
      expect(artOf(slot).children[0].src).toMatch(/^cover:/)
      expect(startupImages).not.toContain(artOf(slot).children[0])
    }
    // An error from a released request cannot remove its restored replacement.
    startupImages.forEach((image) => image.dispatchEvent(new Event('error')))
    expect(stage.children.every((slot) => artOf(slot).children.length === 1)).toBe(true)
    const failedArt = artOf(stage.children[0])
    failedArt.children[0].dispatchEvent(new Event('error'))
    const allocations = images.length
    media.matches = true
    media.dispatchEvent(new Event('change'))
    expect(failedArt.children).toHaveLength(0)
    expect(images).toHaveLength(allocations)
    controller.dispose()
  })

  it.each(['preparation', 'motion'])(
    'restores pending covers when startup is canceled during %s',
    async (phase) => {
      vi.useFakeTimers()
      const finishDecode: Array<() => void> = []
      vi.stubGlobal(
        'Image',
        class extends TestElement {
          decode(): Promise<void> {
            return new Promise((resolve) => finishDecode.push(resolve))
          }
        },
      )
      const { stage, albums, controller, media } = setup(8)
      controller.setAlbums(
        albums.map((album) => ({ ...album, artworkUrl: `cover:${album.key}` })),
        true,
      )
      if (phase === 'motion') {
        vi.advanceTimersByTime(1200)
        advance(150)
      }
      media.matches = true
      media.dispatchEvent(new Event('change'))
      const visible = [...stage.children]
      expect(visible).toHaveLength(4)
      const covers = visible.map((slot) => slot.children[0].children[0].children[0].children)
      expect(
        covers.every((images) => images.length === 1 && images[0].src.startsWith('cover:')),
      ).toBe(true)
      finishDecode.forEach((resolve) => resolve())
      for (let step = 0; step < 6; step++) await Promise.resolve()
      expect(stage.children).toEqual(visible)
      expect(visible.map((slot) => slot.children[0].children[0].children[0].children)).toEqual(
        covers,
      )
      expect(clock.running).toBe(false)
      expect(vi.getTimerCount()).toBe(0)
      controller.dispose()
    },
  )

  it('does not retry failed or absent startup covers when returning to rest', async () => {
    const images: TestElement[] = []
    vi.stubGlobal(
      'Image',
      class extends TestElement {
        constructor() {
          super()
          images.push(this)
        }
        decode(): Promise<void> {
          return Promise.reject(new Error('Invalid cover'))
        }
      },
    )
    const { stage, albums, controller, media } = setup(2)
    controller.setAlbums([{ ...albums[0], artworkUrl: 'broken:cover' }, albums[1]], true)
    for (let step = 0; step < 30; step++) await Promise.resolve()
    settle()
    expect(images).toHaveLength(1)
    expect(
      stage.children.every(
        (slot) => slot.children[0].children[0].children[0].children.length === 0,
      ),
    ).toBe(true)
    media.matches = true
    media.dispatchEvent(new Event('change'))
    expect(images).toHaveLength(1)
    controller.dispose()
  })

  it('keeps released startup requests from mutating a replacement catalog or disposed stage', async () => {
    vi.useFakeTimers()
    const finishDecode: Array<() => void> = []
    const images: TestElement[] = []
    vi.stubGlobal(
      'Image',
      class extends TestElement {
        constructor() {
          super()
          images.push(this)
        }
        decode(): Promise<void> {
          return new Promise((resolve) => finishDecode.push(resolve))
        }
      },
    )
    const { stage, albums, controller } = setup(8)
    const covered = albums.map((album) => ({ ...album, artworkUrl: `cover:${album.key}` }))
    controller.setAlbums(covered, true)
    vi.advanceTimersByTime(1200)
    advance(7)
    const released = [...images]
    controller.setAlbums([{ key: 'replacement', artworkUrl: 'cover:replacement' }])
    finishDecode.forEach((resolve) => resolve())
    released.forEach((image) => image.dispatchEvent(new Event('error')))
    for (let step = 0; step < 6; step++) await Promise.resolve()
    expect(stage.children).toHaveLength(1)
    expect(stage.children[0].children[0].children[0].children[0].children[0].src).toBe(
      'cover:replacement',
    )
    controller.setAlbums(covered, true)
    controller.dispose()
    const allocations = images.length
    finishDecode.forEach((resolve) => resolve())
    for (let step = 0; step < 6; step++) await Promise.resolve()
    expect(stage.children).toHaveLength(0)
    expect(images).toHaveLength(allocations)
    expect(clock.running).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('removes raster preparation on replacement, reduced motion and disposal', async () => {
    const { stage, albums, controller, media } = setup(20)
    const prepare = async (): Promise<void> => {
      controller.setAlbums(albums, true)
      for (let step = 0; step < 30; step++) await Promise.resolve()
      advance(3)
      expect(stage.children).toHaveLength(14)
    }
    await prepare()
    controller.setAlbums(albums.slice(0, 2))
    expect(stage.children).toHaveLength(2)
    expect(clock.running).toBe(false)
    await prepare()
    media.matches = true
    media.dispatchEvent(new Event('change'))
    expect(stage.children).toHaveLength(4)
    expect(stage.children.every((node) => node.style.opacity === '1')).toBe(true)
    expect(clock.running).toBe(false)
    media.matches = false
    await prepare()
    controller.dispose()
    expect(stage.children).toHaveLength(0)
    expect(clock.running).toBe(false)
  })

  it('skips startup for reduced motion and unfolds small catalogs without duplicates', async () => {
    const { stage, albums, controller, media } = setup(3)
    media.matches = true
    controller.setAlbums(albums, true)
    expect(stage.children).toHaveLength(2)
    media.matches = false
    controller.setAlbums(albums, true)
    expect(stage.children).toHaveLength(2)
    await Promise.resolve()
    advance(100)
    media.matches = true
    media.dispatchEvent(new Event('change'))
    expect(clock.running).toBe(false)
    expect(stage.children.every((node) => node.style.opacity === '1')).toBe(true)
    controller.dispose()
  })

  it('respects small catalog boundaries and settles directly for reduced motion', () => {
    const { controller, select, media } = setup(2)
    select.mockClear()
    controller.navigate(-1)
    expect(select).not.toHaveBeenCalled()
    controller.navigate(1)
    advance(5)
    controller.navigate(1)
    media.matches = true
    media.dispatchEvent(new Event('change'))
    expect(select).toHaveBeenLastCalledWith(1)
    expect(clock.running).toBe(false)
    controller.navigate(-1)
    expect(select).toHaveBeenLastCalledWith(0)
    expect(clock.running).toBe(false)
    controller.dispose()
  })

  function releaseArrow(key: 'ArrowLeft' | 'ArrowRight'): void {
    window.dispatchEvent(Object.assign(new Event('keyup'), { key }))
  }

  it('keeps a short arrow press to one album and cancels the hold delay on keyup', () => {
    vi.useFakeTimers()
    const { controller, select, rapid } = setup(64)
    select.mockClear()
    controller.startKeyboardNavigation(1)
    advance(10)
    releaseArrow('ArrowRight')
    vi.advanceTimersByTime(1000)
    settle()
    expect(select).toHaveBeenCalledExactlyOnceWith(1)
    expect(rapid).not.toHaveBeenCalled()
    controller.dispose()
  })

  it('cruises while held and settles nearby on release without queuing repeated requests', () => {
    vi.useFakeTimers()
    const { controller, select, rapid, stage } = setup(64)
    select.mockClear()
    controller.startKeyboardNavigation(1)
    advance(21)
    vi.advanceTimersByTime(350)
    for (let index = 0; index < 50; index++) controller.startKeyboardNavigation(1)
    advance(180)
    expect(clock.running).toBe(true)
    expect(select).not.toHaveBeenCalled()
    expect(stage.children).toHaveLength(4)
    expect(rapid).toHaveBeenCalledExactlyOnceWith(true)
    releaseArrow('ArrowRight')
    settle()
    const landed = select.mock.lastCall![0] as number
    expect(landed).toBeGreaterThan(4)
    expect(landed).toBeLessThan(14)
    expect(rapid.mock.calls).toEqual([[true], [false]])
    const transforms = stage.children.map((node) => node.style.transform)
    vi.advanceTimersByTime(5000)
    advance(120)
    expect(select).toHaveBeenCalledTimes(1)
    expect(stage.children.map((node) => node.style.transform)).toEqual(transforms)
    controller.dispose()
  })

  it('switches held directions and ignores release of the previous direction', () => {
    vi.useFakeTimers()
    const { controller, select } = setup(64)
    controller.startKeyboardNavigation(1)
    advance(21)
    vi.advanceTimersByTime(350)
    advance(120)
    controller.startKeyboardNavigation(-1)
    advance(21)
    vi.advanceTimersByTime(350)
    releaseArrow('ArrowRight')
    advance(60)
    expect(clock.running).toBe(true)
    select.mockClear()
    releaseArrow('ArrowLeft')
    settle()
    expect(select).toHaveBeenCalledTimes(1)
    expect(select.mock.lastCall![0]).toBeLessThan(7)
    controller.dispose()
  })

  it.each(['blur', 'hidden', 'pointerdown', 'refresh', 'reduced-motion', 'dispose'] as const)(
    'cancels both a pending and an active keyboard hold on %s',
    (reason) => {
      vi.useFakeTimers()
      for (const holding of [false, true]) {
        const { controller, document, albums, stage, select, media } = setup(64)
        controller.startKeyboardNavigation(1)
        if (holding) {
          advance(21)
          vi.advanceTimersByTime(350)
          advance(60)
        }
        if (reason === 'blur') window.dispatchEvent(new Event('blur'))
        else if (reason === 'hidden') {
          document.hidden = true
          document.dispatchEvent(new Event('visibilitychange'))
        } else if (reason === 'pointerdown') window.dispatchEvent(new Event('pointerdown'))
        else if (reason === 'refresh') controller.setAlbums(albums)
        else if (reason === 'reduced-motion') {
          media.matches = true
          media.dispatchEvent(new Event('change'))
        } else controller.dispose()
        vi.advanceTimersByTime(5000)
        settle()
        const selections = select.mock.calls.length
        vi.advanceTimersByTime(1000)
        advance(120)
        expect(select).toHaveBeenCalledTimes(selections)
        expect(stage.children).toHaveLength(reason === 'dispose' ? 0 : 4)
        controller.dispose()
      }
    },
  )

  it('bounds held navigation in a small catalog and excludes focused browsing', () => {
    vi.useFakeTimers()
    const { controller, select } = setup(2)
    controller.startKeyboardNavigation(1)
    advance(21)
    vi.advanceTimersByTime(350)
    settle()
    expect(select).toHaveBeenLastCalledWith(1)
    releaseArrow('ArrowRight')
    controller.dispose()
    const focused = setup(8, vi.fn())
    focused.controller.setFocused(true)
    settle()
    focused.select.mockClear()
    focused.controller.startKeyboardNavigation(1)
    vi.advanceTimersByTime(1000)
    expect(clock.running).toBe(false)
    expect(focused.select).not.toHaveBeenCalled()
    focused.controller.dispose()
  })

  it('repeats discrete selections for reduced motion and stops on release', () => {
    vi.useFakeTimers()
    const { controller, select, rapid, media } = setup(8)
    media.matches = true
    controller.startKeyboardNavigation(1)
    expect(select).toHaveBeenLastCalledWith(1)
    vi.advanceTimersByTime(350)
    expect(select).toHaveBeenLastCalledWith(2)
    vi.advanceTimersByTime(180)
    expect(select).toHaveBeenLastCalledWith(3)
    releaseArrow('ArrowRight')
    vi.advanceTimersByTime(1000)
    expect(select).toHaveBeenLastCalledWith(3)
    expect(clock.running).toBe(false)
    expect(rapid).not.toHaveBeenCalled()
    controller.dispose()
  })

  it('announces the approaching album after a delay and before settling', () => {
    const { controller, select, approach } = setup(8)
    for (const [direction, target] of [
      [1, 1],
      [-1, 0],
    ]) {
      select.mockClear()
      approach.mockClear()
      controller.navigate(direction)
      advance(20)
      expect(approach).not.toHaveBeenCalled()
      advance(5)
      expect(approach).toHaveBeenCalledExactlyOnceWith(target)
      expect(select).not.toHaveBeenCalled()
      settle()
      expect(approach).toHaveBeenCalledTimes(1)
      expect(select).toHaveBeenCalledExactlyOnceWith(target)
    }
    controller.dispose()
  })

  it('settles queued switches with four nodes and cancels on disposal', () => {
    const { stage, select, controller, disconnect } = setup(8)
    for (let index = 0; index < 12; index++) controller.navigate(1)
    for (let step = 0; step < 600 && clock.running; step++) {
      advance(1)
      expect(stage.children).toHaveLength(4)
    }
    expect(clock.running).toBe(false)
    expect(select).toHaveBeenLastCalledWith(4)
    controller.navigate(-1)
    controller.dispose()
    expect(clock.cancel).toHaveBeenCalled()
    expect(disconnect).toHaveBeenCalledOnce()
    expect(stage.children).toHaveLength(0)
  })

  it('drops the forward backlog on reversal and restores information on cancellation', () => {
    const { controller, select, rapid, approach, albums, media } = setup(40)
    for (let index = 0; index < 20; index++) controller.navigate(1)
    advance(30)
    controller.navigate(-1)
    settle()
    expect(select.mock.lastCall![0]).toBeLessThan(5)
    expect(approach).not.toHaveBeenCalled()
    expect(rapid.mock.calls).toEqual([[true], [false]])
    controller.navigate(1)
    controller.navigate(1)
    expect(rapid).toHaveBeenLastCalledWith(true)
    controller.setAlbums(albums)
    expect(rapid).toHaveBeenLastCalledWith(false)
    controller.navigate(1)
    controller.navigate(1)
    media.matches = true
    media.dispatchEvent(new Event('change'))
    expect(rapid).toHaveBeenLastCalledWith(false)
    expect(clock.running).toBe(false)
    controller.dispose()
  })

  it('does not hide information for invalid small-catalog inputs or reduced motion', () => {
    const { controller, rapid, media } = setup(2)
    controller.navigate(1)
    controller.navigate(1)
    expect(rapid).not.toHaveBeenCalled()
    settle()
    media.matches = true
    controller.navigate(-1)
    controller.navigate(1)
    expect(rapid).not.toHaveBeenCalled()
    controller.dispose()
  })

  it('assigns distinct disc-plane angles and retains them through movement and refresh', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5)
    const { stage, controller, albums } = setup(8)
    const angles = () =>
      slotsLeftToRight(stage).map(
        (slot) => slot.children[0].children[0].children[0].style.transform,
      )
    const initial = angles()
    expect(new Set(initial).size).toBe(4)
    for (const transform of initial) {
      const degrees = Number(transform.match(/rotate\((\d+)deg\)/)?.[1])
      expect(degrees).toBeGreaterThanOrEqual(0)
      expect(degrees).toBeLessThan(360)
    }
    controller.navigate(1)
    advance(2)
    expect(angles()).toEqual(initial)
    settle()
    controller.navigate(-1)
    settle()
    expect(angles()).toEqual(initial)
    controller.setAlbums(albums)
    expect(angles()).toEqual(initial)
    controller.dispose()
  })

  it('preserves the selected album across catalog reorder and handles an empty catalog', () => {
    const { controller, select, stage, albums } = setup(5)
    controller.navigate(1)
    settle()
    controller.setAlbums([...albums].reverse())
    expect(select).toHaveBeenLastCalledWith(3)
    controller.setAlbums([])
    expect(stage.children).toHaveLength(0)
    controller.navigate(1)
    expect(stage.children).toHaveLength(0)
    controller.dispose()
  })

  it('moves the clicked visible instance directly, including the second disc on the left', () => {
    const { stage, select, controller, document } = setup(8)
    select.mockClear()
    // Initial layers are positions -2, -1, 0, 1. Selecting -2 must not pause at -1.
    tap(stage, document, discAt(stage, 1))
    expect(clock.running).toBe(true)
    settle()
    expect(select).toHaveBeenCalledExactlyOnceWith(6)
    controller.dispose()
  })

  it('keeps one-disc catalog inert and selects visible discs in a three-disc catalog', () => {
    const one = setup(1)
    one.select.mockClear()
    tap(one.stage, one.document, discAt(one.stage, 1))
    expect(clock.running).toBe(false)
    expect(one.select).not.toHaveBeenCalled()
    one.controller.dispose()

    const three = setup(3)
    three.select.mockClear()
    tap(three.stage, three.document, discAt(three.stage, 2))
    settle()
    expect(three.select).toHaveBeenCalledExactlyOnceWith(1)
    three.controller.dispose()
  })

  it('keeps a centre or already-pending target as a no-op', () => {
    const { stage, select, approach, controller, document } = setup(8)
    select.mockClear()
    tap(stage, document, discAt(stage, 3))
    expect(clock.running).toBe(false)
    expect(select).not.toHaveBeenCalled()
    tap(stage, document, discAt(stage, 4))
    advance(2)
    const before = stage.children.map((node) => node.style.transform)
    tap(stage, document, discAt(stage, 4))
    expect(stage.children.map((node) => node.style.transform)).toEqual(before)
    settle()
    expect(approach).toHaveBeenCalledExactlyOnceWith(1)
    expect(select).toHaveBeenCalledExactlyOnceWith(1)
    controller.dispose()
  })

  it('retargets an in-flight click while preserving the current geometry', () => {
    const { stage, select, controller, document } = setup(8)
    controller.navigate(1)
    advance(2)
    const before = stage.children.map((node) => node.style.transform)
    tap(stage, document, discAt(stage, 1))
    expect(stage.children.map((node) => node.style.transform)).toEqual(before)
    settle()
    expect(select).toHaveBeenLastCalledWith(6)
    controller.dispose()
  })

  it('keeps clicking mutually exclusive with dragging, cancellation, and recycled discs', () => {
    const { stage, select, controller, document, albums } = setup(8)
    select.mockClear()
    const right = discAt(stage, 4)
    stage.dispatchEvent(pointerEvent('pointerdown', right))
    stage.dispatchEvent(pointerEvent('pointermove', right, { clientX: 107 }))
    stage.dispatchEvent(pointerEvent('pointermove', right, { clientX: 100 }))
    document.elementFromPoint.mockReturnValue(right)
    stage.dispatchEvent(pointerEvent('pointerup', stage))
    expect(clock.running).toBe(false)
    stage.dispatchEvent(pointerEvent('pointerdown', right))
    stage.dispatchEvent(pointerEvent('pointerup', stage, { clientX: 107 }))
    expect(clock.running).toBe(false)
    stage.dispatchEvent(pointerEvent('pointerdown', right))
    stage.dispatchEvent(new Event('pointercancel'))
    document.elementFromPoint.mockReturnValue(right)
    stage.dispatchEvent(pointerEvent('pointerup', stage))
    expect(clock.running).toBe(false)
    stage.dispatchEvent(pointerEvent('pointerdown', right))
    controller.setAlbums([...albums].reverse())
    document.elementFromPoint.mockReturnValue(right)
    stage.dispatchEvent(pointerEvent('pointerup', stage))
    expect(clock.running).toBe(false)
    expect(select).toHaveBeenLastCalledWith(7)
    controller.dispose()
  })

  it('uses direct selection without animation when reduced motion is enabled', () => {
    const { stage, select, controller, document, media } = setup(8)
    select.mockClear()
    media.matches = true
    tap(stage, document, discAt(stage, 4))
    expect(clock.running).toBe(false)
    expect(select).toHaveBeenCalledExactlyOnceWith(1)
    controller.dispose()
  })

  it('draws playback wave ring over 3 seconds with ease-out curve and resists pause', () => {
    const change = vi.fn()
    const { stage, controller } = setup(8, change)
    controller.setFocused(true)
    settle()
    expect(change).toHaveBeenLastCalledWith(1, true)

    const selectedSlot = stage.children.find(
      (node) => node.attributes.get('data-selected') === 'true',
    )!
    const hoverPlane = selectedSlot.children[0]
    const waveRing = hoverPlane.children[1]
    const waveTrack = waveRing.children[0]
    const waveProgress = waveRing.children[1]

    // Initially stroke-dashoffset is 1 (hidden)
    expect(waveTrack.attributes.get('stroke-dashoffset')).toBe('1')

    // Start playback: triggers 3-second ease-out draw animation
    controller.setPlayback({ visible: true, playing: true, progress: 0.05, accent: '#62625b' })
    expect(clock.running).toBe(true)
    expect(waveRing.style.opacity).toBe('1')
    expect(waveProgress.attributes.get('stroke-dashoffset')).toBe('0.95')

    // Advance 1.5 seconds (90 frames at 60fps) -> p = 0.5, eased = 1 - (1 - 0.5)^3 = 0.875
    advance(90)
    const midOffset = Number(waveTrack.attributes.get('stroke-dashoffset'))
    expect(midOffset).toBeCloseTo(0.125, 2)

    // Advance another 1.5 seconds (90 frames) -> p = 1.0, fully closed at 3 seconds
    advance(90)
    expect(waveTrack.attributes.get('stroke-dashoffset')).toBe('0')

    controller.dispose()
  })

  it('completes the 3-second draw even if paused, and preserves progress across track switches', () => {
    const change = vi.fn()
    const { stage, controller } = setup(8, change)
    controller.setFocused(true)
    settle()

    const selectedSlot = stage.children.find(
      (node) => node.attributes.get('data-selected') === 'true',
    )!
    const waveRing = selectedSlot.children[0].children[1]
    const waveTrack = waveRing.children[0]

    // Start playback in paused state (playing: false)
    controller.setPlayback({ visible: true, playing: false, progress: 0, accent: '#62625b' })
    expect(clock.running).toBe(true)

    // Advance 1 second (60 frames) -> p = 1/3, eased = 1 - (2/3)^3 = 19/27 ≈ 0.7037
    advance(60)
    const offsetAfter1s = Number(waveTrack.attributes.get('stroke-dashoffset'))
    expect(offsetAfter1s).toBeCloseTo(1 - 19 / 27, 2)

    // Switch track midway within the 3 seconds: does not reset draw progress
    controller.setPlayback({ visible: true, playing: false, progress: 0.02, accent: '#888888' })
    expect(Number(waveTrack.attributes.get('stroke-dashoffset'))).toBeCloseTo(offsetAfter1s, 2)

    // Complete the remaining 2 seconds (120 frames)
    advance(120)
    expect(waveTrack.attributes.get('stroke-dashoffset')).toBe('0')
    // Since playing is false, animation halts after 3 seconds drawing finishes
    expect(clock.running).toBe(false)

    // Exiting focus resets draw progress
    controller.setFocused(false)
    settle()
    expect(waveTrack.attributes.get('stroke-dashoffset')).toBe('1')

    controller.dispose()
  })

  it('immediately settles wave ring drawing when reduced motion is preferred', () => {
    const change = vi.fn()
    const { stage, controller, media } = setup(8, change)
    media.matches = true
    controller.setFocused(true)
    settle()

    const selectedSlot = stage.children.find(
      (node) => node.attributes.get('data-selected') === 'true',
    )!
    const waveRing = selectedSlot.children[0].children[1]
    const waveTrack = waveRing.children[0]

    controller.setPlayback({ visible: true, playing: false, progress: 0, accent: '#62625b' })
    // Directly settled to 0 without 3-second drawing animation
    expect(waveTrack.attributes.get('stroke-dashoffset')).toBe('0')

    controller.dispose()
  })
})
