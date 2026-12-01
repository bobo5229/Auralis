import { nextTick, type Ref } from 'vue'
import {
  createLyricsAlbumTransitionCoordinator,
  type LyricsAlbumTransitionTicket,
} from './lyricsAlbumTransitionCoordinator'
import type { AlbumLayoutTransitionParticipant } from '@renderer/shared/animation/albumLayoutTransition'
import { createSidebarLayoutTransition } from './sidebarLayoutTransition'
import { createPlayerBarLayoutTransition } from './createPlayerBarLayoutTransition'
import {
  animateLyricsPanelSlide,
  animateLyricsPlayerTranslation,
  getLyricsSlideDuration,
} from './lyricsPanelSlideMotion'
import { MODERN_PLAYER_BAR_MAX_WIDTH_PX } from '@renderer/features/playback/utils/modernPlayerBarLayout'
import { ALBUM_GRID_REFLOW_DURATION_MS } from '@renderer/features/albums/utils/albumGridReflowMotion'

export interface AppLyricsLayoutState {
  lyricsProgress: Ref<number>
  shouldMountLyrics: Ref<boolean>
  isLyricsCollapsed: Ref<boolean>
  isLyricsInteractive: Ref<boolean>
  isLyricsResizing: Ref<boolean>
  isAlbumLayoutTransitioning: Ref<boolean>
  renderedSidebarRail: Ref<boolean>
}
interface AppLyricsLayoutTransitionOptions {
  state: AppLyricsLayoutState
  shellRef: Ref<HTMLElement | null>
  activeAlbumsPage: Ref<AlbumLayoutTransitionParticipant | null>
  canLayoutLyricsPanel: Readonly<Ref<boolean>>
  isFloatingLyrics: Readonly<Ref<boolean>>
  canAnimateAlbums: Readonly<Ref<boolean>>
  isReducedMotion(): boolean
  prepareForDisplay(): Promise<void> | undefined
}

interface AlbumTransitionStart {
  from: number
  opacity: number
  panelRect: DOMRect | undefined
  translation: number
  islandRect: DOMRect | null
}
interface AlbumTransitionSession {
  ticket: LyricsAlbumTransitionTicket
  participant: AlbumLayoutTransitionParticipant
  start: AlbumTransitionStart
  animatesSidebar: boolean
  translatesPlayerBar: boolean
}

export function createAppLyricsLayoutTransition({
  state,
  shellRef,
  activeAlbumsPage,
  canLayoutLyricsPanel,
  isFloatingLyrics,
  canAnimateAlbums,
  isReducedMotion,
  prepareForDisplay,
}: AppLyricsLayoutTransitionOptions) {
  const {
    lyricsProgress,
    shouldMountLyrics,
    isLyricsCollapsed,
    isLyricsInteractive,
    isLyricsResizing,
    isAlbumLayoutTransitioning,
    renderedSidebarRail,
  } = state
  const initialLyricsActive = shouldMountLyrics.value
  const playerBar = createPlayerBarLayoutTransition(shellRef)
  const lyricsAlbumTransition = createLyricsAlbumTransitionCoordinator()
  const sidebarLayoutTransition = createSidebarLayoutTransition()
  let activeAlbumTransition: AlbumTransitionSession | null = null
  let lyricsVisualProgress = initialLyricsActive ? 1 : 0
  let lyricsPanelTravelPx = 0
  let activeLyricsPanel: HTMLElement | null = null
  let stopLyricsAnimation: (() => void) | null = null
  let genericLyricsTransitionRevision = 0
  let isGenericLyricsTransitioning = false
  function clearPlayerBarTransition(): void {
    playerBar.clear()
    activeLyricsPanel = null
  }
  function beginLyricsResize(): void {
    isLyricsResizing.value = true
  }

  function cancelLyricsAnimation(): void {
    genericLyricsTransitionRevision += 1
    stopLyricsAnimation?.()
    stopLyricsAnimation = null
  }

  function positionLyricsPanel(panel: HTMLElement, rect: DOMRect): void {
    // Floating lyrics stay in the main grid area, which already provides their bounds.
    if (isFloatingLyrics.value) return
    const shellRect = shellRef.value?.getBoundingClientRect()
    if (!shellRect) return
    Object.assign(panel.style, {
      position: 'absolute',
      right: 'auto',
      bottom: 'auto',
      left: `${rect.left - shellRect.left}px`,
      top: `${rect.top - shellRect.top}px`,
      width: `${rect.width}px`,
      height: `${rect.height}px`,
      zIndex: '24',
      transformOrigin: 'left center',
    })
  }

  function resetLyricsPanelPosition(panel: HTMLElement | null): void {
    if (!panel) return
    for (const property of [
      'position',
      'right',
      'bottom',
      'left',
      'top',
      'width',
      'height',
      'z-index',
      'transform-origin',
      'transform',
      'opacity',
      'visibility',
      'will-change',
    ]) {
      panel.style.removeProperty(property)
    }
    panel.querySelector<HTMLElement>('.now-playing-panel-content')?.style.removeProperty('opacity')
  }

  function setLyricsVisualProgress(progress: number): void {
    lyricsVisualProgress = Math.max(0, Math.min(1, progress))
    const panel = activeLyricsPanel
    if (panel) {
      panel.style.opacity = String(lyricsVisualProgress)
    }
  }

  function onTransitionPointerDown(event: PointerEvent): void {
    const target = event.target
    if (target instanceof Element && target.closest('[data-lyrics-toggle], [data-sidebar-toggle]'))
      return
    const button = target instanceof Element ? target.closest('button') : null
    if (button && playerBar.activeIsland?.contains(button)) {
      // Keep pointerup/click on the pressed control while the live island moves.
      button.setPointerCapture(event.pointerId)
      return
    }
    void settleAlbumLyricsTransition()
  }

  function onTransitionClick(event: MouseEvent): void {
    if (
      event.target instanceof Element &&
      event.target.closest('[data-lyrics-toggle], [data-sidebar-toggle]')
    )
      return
    // Bubble after the control has handled its click, before clearing its transform.
    void settleAlbumLyricsTransition()
  }

  function removeTransitionPointerListener(): void {
    document.removeEventListener('pointerdown', onTransitionPointerDown, { capture: true })
    document.removeEventListener('click', onTransitionClick)
  }

  function usesAlbumLayoutTransition(): boolean {
    return canAnimateAlbums.value && activeAlbumsPage.value !== null
  }

  function setLyricsTargetState(expanded: boolean): void {
    lyricsProgress.value = expanded ? 1 : 0
    lyricsVisualProgress = expanded ? 1 : 0
    if (expanded) {
      shouldMountLyrics.value = true
      isLyricsCollapsed.value = false
      isLyricsInteractive.value = true
    } else {
      shouldMountLyrics.value = false
      isLyricsCollapsed.value = true
      isLyricsInteractive.value = false
    }
  }

  function clearTransitionVisuals(): void {
    sidebarLayoutTransition.clear()
    clearPlayerBarTransition()
    removeTransitionPointerListener()
    resetLyricsPanelPosition(
      shellRef.value?.querySelector<HTMLElement>('.now-playing-panel') ?? null,
    )
  }

  function cancelAlbumTransition(): void {
    const session = activeAlbumTransition
    if (!session) return
    lyricsAlbumTransition.cancel()
    session.participant.cancelLyricsLayoutTransition(session.ticket.revision)
    activeAlbumTransition = null
  }

  async function finishAlbumLyricsTransition(session: AlbumTransitionSession): Promise<void> {
    const { ticket, participant } = session
    if (!lyricsAlbumTransition.isCurrent(ticket)) return
    cancelLyricsAnimation()
    setLyricsVisualProgress(ticket.to)
    setLyricsTargetState(ticket.to >= 0.5)
    clearTransitionVisuals()
    await participant.finishLyricsLayoutTransition(ticket.revision)
    if (!lyricsAlbumTransition.complete(ticket)) return
    activeAlbumTransition = null
    isAlbumLayoutTransitioning.value = false
    isLyricsResizing.value = false
    isGenericLyricsTransitioning = false
  }

  function captureAlbumTransitionStart(): AlbumTransitionStart {
    // Read painted geometry before cancelling compositor animations on reversal.
    const panelRect = activeLyricsPanel?.getBoundingClientRect()
    const style = activeLyricsPanel ? getComputedStyle(activeLyricsPanel) : null
    const translation = style ? new DOMMatrixReadOnly(style.transform).m41 : 0
    return {
      from:
        panelRect && panelRect.width > 0
          ? Math.max(0, Math.min(1, 1 - translation / panelRect.width))
          : lyricsVisualProgress,
      opacity: style ? Number(style.opacity) : shouldMountLyrics.value ? 1 : 0,
      panelRect,
      translation,
      islandRect: playerBar.getIsland()?.getBoundingClientRect() ?? null,
    }
  }

  function prepareAlbumPanel(expanded: boolean, start: AlbumTransitionStart): void {
    const panel = shellRef.value?.querySelector<HTMLElement>('.now-playing-panel')
    if (!panel) return
    const painted = start.panelRect ?? panel.getBoundingClientRect()
    if (expanded) {
      resetLyricsPanelPosition(panel)
      panel.style.visibility = 'hidden'
    } else if (painted.width > 0) {
      panel.style.visibility = 'hidden'
      panel.style.removeProperty('transform')
      positionLyricsPanel(
        panel,
        new DOMRect(painted.left - start.translation, painted.top, painted.width, painted.height),
      )
    }
  }

  function prepareAlbumLayout(session: AlbumTransitionSession, sidebarRail?: boolean): boolean {
    const { ticket, participant, start, animatesSidebar, translatesPlayerBar } = session
    activeLyricsPanel = null
    isLyricsResizing.value = true
    isAlbumLayoutTransitioning.value = true
    playerBar.prepare(start.islandRect, translatesPlayerBar)
    if (animatesSidebar) {
      const sidebar = shellRef.value?.querySelector<HTMLElement>('.app-sidebar')
      if (sidebar) sidebarLayoutTransition.prepare(sidebar)
    }
    const expanded = ticket.to === 1
    prepareAlbumPanel(expanded, start)
    if (expanded) {
      shouldMountLyrics.value = true
      isLyricsCollapsed.value = false
    }
    isLyricsInteractive.value = false
    if (!participant.prepareLyricsLayoutTransition(ticket.revision)) {
      if (sidebarRail !== undefined) renderedSidebarRail.value = sidebarRail
      applyImmediateState(expanded)
      return false
    }
    document.addEventListener('pointerdown', onTransitionPointerDown, { capture: true })
    document.addEventListener('click', onTransitionClick)
    // Commit the final shell column while the album grid keeps its geometry locked.
    if (sidebarRail !== undefined) renderedSidebarRail.value = sidebarRail
    return true
  }

  async function commitAlbumLayout(session: AlbumTransitionSession): Promise<boolean> {
    const { ticket, participant } = session
    await nextTick()
    if (!lyricsAlbumTransition.isCurrent(ticket)) return false
    const panel = shellRef.value?.querySelector<HTMLElement>('.now-playing-panel')
    if (panel) panel.style.visibility = 'hidden'
    lyricsProgress.value = ticket.to
    await nextTick()
    if (!lyricsAlbumTransition.isCurrent(ticket)) return false
    const committed = await participant.commitLyricsLayoutTransition(ticket.revision)
    if (!committed || !lyricsAlbumTransition.isCurrent(ticket)) return false
    if (session.animatesSidebar) sidebarLayoutTransition.commit()
    return true
  }

  function stageAlbumPanel(session: AlbumTransitionSession): void {
    const panel = shellRef.value?.querySelector<HTMLElement>('.now-playing-panel')
    const target = panel?.getBoundingClientRect()
    if (!panel || !target || !(target.width > 0)) return
    activeLyricsPanel = panel
    panel.style.visibility = 'hidden'
    positionLyricsPanel(panel, target)
    lyricsPanelTravelPx = target.width
    panel.style.opacity = String(session.start.opacity)
    panel.style.willChange = 'transform, opacity'
    panel
      .querySelector<HTMLElement>('.now-playing-panel-content')
      ?.style.setProperty('opacity', '1')
    panel.style.transform = `translate3d(${target.width * (1 - session.ticket.from)}px, 0, 0)`
    panel.style.visibility = 'visible'
  }

  async function animateAlbumLayout(session: AlbumTransitionSession): Promise<void> {
    const { ticket, participant } = session
    const duration = ALBUM_GRID_REFLOW_DURATION_MS
    const slide = activeLyricsPanel
      ? animateLyricsPanelSlide(
          activeLyricsPanel,
          ticket.from,
          ticket.to,
          session.start.opacity,
          lyricsPanelTravelPx,
          duration,
        )
      : null
    const playerMotion = playerBar.animate(duration, session.translatesPlayerBar)
    stopLyricsAnimation = () => {
      slide?.cancel()
      playerMotion.cancel()
    }
    await Promise.all([
      participant.animateLyricsLayoutTransition(ticket.revision, duration),
      sidebarLayoutTransition.animate(duration),
      slide?.movement.finished.catch(() => undefined),
      playerMotion.finished,
    ])
  }

  async function runAlbumLyricsTransition(expanded: boolean, sidebarRail?: boolean): Promise<void> {
    const participant = activeAlbumsPage.value
    if (!participant || !usesAlbumLayoutTransition()) return
    const start = captureAlbumTransitionStart()
    cancelLyricsAnimation()
    const animatesSidebar = sidebarRail !== undefined || sidebarLayoutTransition.isActive()
    const session: AlbumTransitionSession = {
      ticket: lyricsAlbumTransition.begin(start.from, expanded ? 1 : 0),
      participant,
      start,
      animatesSidebar,
      translatesPlayerBar:
        animatesSidebar ||
        (start.islandRect !== null &&
          Math.abs(start.islandRect.width - MODERN_PLAYER_BAR_MAX_WIDTH_PX) < 1),
    }
    activeAlbumTransition = session
    // Zero-distance reversals must still restore the columns while the grid is locked.
    if (!prepareAlbumLayout(session, sidebarRail)) return
    if (!(await commitAlbumLayout(session))) {
      if (lyricsAlbumTransition.isCurrent(session.ticket)) await settleAlbumLyricsTransition()
      return
    }
    if (expanded) {
      await prepareForDisplay()
      if (!lyricsAlbumTransition.isCurrent(session.ticket)) return
    }
    stageAlbumPanel(session)
    if (!playerBar.commit(start.islandRect, session.translatesPlayerBar)) clearPlayerBarTransition()
    lyricsVisualProgress = start.from
    // Allow initial paint before starting the compositor animations.
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    )
    if (!lyricsAlbumTransition.start(session.ticket)) return
    await animateAlbumLayout(session)
    if (lyricsAlbumTransition.isCurrent(session.ticket)) await finishAlbumLyricsTransition(session)
  }

  async function settleAlbumLyricsTransition(): Promise<void> {
    const session = activeAlbumTransition
    if (!session) return
    cancelLyricsAnimation()
    cancelAlbumTransition()
    const expanded = session.ticket.to >= 0.5 && canLayoutLyricsPanel.value
    setLyricsTargetState(expanded)
    setLyricsVisualProgress(expanded ? 1 : 0)
    clearTransitionVisuals()
    isAlbumLayoutTransitioning.value = false
    isLyricsResizing.value = false
  }

  function applyImmediateState(expanded: boolean): void {
    isGenericLyricsTransitioning = false
    cancelAlbumTransition()
    clearTransitionVisuals()
    isAlbumLayoutTransitioning.value = false
    cancelLyricsAnimation()
    isLyricsResizing.value = false
    setLyricsTargetState(expanded)
    setLyricsVisualProgress(expanded ? 1 : 0)
  }

  async function runGenericLyricsTransition(expanded: boolean): Promise<void> {
    const panel = shellRef.value?.querySelector<HTMLElement>('.now-playing-panel')
    if (!panel) {
      applyImmediateState(expanded)
      return
    }
    // Capture the current painted position before cancelling a reversed animation.
    const panelStyle = getComputedStyle(panel)
    const from = isGenericLyricsTransitioning
      ? Math.max(
          0,
          Math.min(
            1,
            1 -
              new DOMMatrixReadOnly(panelStyle.transform).m41 / panel.getBoundingClientRect().width,
          ),
        )
      : lyricsVisualProgress
    const fromOpacity = shouldMountLyrics.value ? Number(panelStyle.opacity) : 0
    const startingIslandRect = playerBar.getIsland()?.getBoundingClientRect() ?? null
    cancelLyricsAnimation()
    const revision = genericLyricsTransitionRevision
    clearPlayerBarTransition()
    resetLyricsPanelPosition(panel)
    isGenericLyricsTransitioning = true
    beginLyricsResize()
    shouldMountLyrics.value = true
    isLyricsCollapsed.value = false
    isLyricsInteractive.value = false
    // Measure the full panel once; layout commits to the destination before motion starts.
    panel.style.visibility = 'hidden'
    lyricsProgress.value = 1
    await nextTick()
    if (revision !== genericLyricsTransitionRevision) return
    const rect = panel.getBoundingClientRect()
    positionLyricsPanel(panel, rect)
    const to = expanded ? 1 : 0
    const fromTransform = `translate3d(${rect.width * (1 - from)}px, 0, 0)`
    panel.style.transform = fromTransform
    panel.style.opacity = String(fromOpacity)
    panel.style.willChange = 'transform, opacity'
    panel
      .querySelector<HTMLElement>('.now-playing-panel-content')
      ?.style.setProperty('opacity', '1')
    lyricsProgress.value = to
    await nextTick()
    if (revision !== genericLyricsTransitionRevision) return
    if (expanded) {
      await prepareForDisplay()
      if (revision !== genericLyricsTransitionRevision) return
    }
    panel.style.removeProperty('visibility')
    const duration = getLyricsSlideDuration(from, to)
    const slide = animateLyricsPanelSlide(panel, from, to, fromOpacity, rect.width, duration)
    let playerMovement: Animation | null = null
    const island = playerBar.getIsland()
    if (island && startingIslandRect) {
      const targetRect = island.getBoundingClientRect()
      playerMovement = animateLyricsPlayerTranslation(
        island,
        {
          x: startingIslandRect.left - targetRect.left,
          y: startingIslandRect.top - targetRect.top,
        },
        duration,
      )
    }
    stopLyricsAnimation = () => {
      slide.cancel()
      playerMovement?.cancel()
    }
    slide.movement.onfinish = () => {
      if (revision !== genericLyricsTransitionRevision) return
      stopLyricsAnimation?.()
      stopLyricsAnimation = null
      isGenericLyricsTransitioning = false
      resetLyricsPanelPosition(panel)
      setLyricsTargetState(expanded)
      // The layout already reached its destination before the compositor animation.
      isLyricsResizing.value = false
    }
  }

  async function expandWithAnimation(): Promise<void> {
    if (!isFloatingLyrics.value && !isReducedMotion() && usesAlbumLayoutTransition()) {
      await runAlbumLyricsTransition(true)
      return
    }
    if (isReducedMotion()) {
      applyImmediateState(true)
      return
    }

    await runGenericLyricsTransition(true)
  }

  function collapseWithAnimation(): void {
    if (!isFloatingLyrics.value && !isReducedMotion() && usesAlbumLayoutTransition()) {
      void runAlbumLyricsTransition(false)
      return
    }
    if (isReducedMotion()) {
      applyImmediateState(false)
      return
    }

    void runGenericLyricsTransition(false)
  }
  function dispose(): void {
    void settleAlbumLyricsTransition()
    cancelLyricsAnimation()
    clearPlayerBarTransition()
    removeTransitionPointerListener()
  }
  return {
    get isGenericTransitioning() {
      return isGenericLyricsTransitioning
    },
    get hasAlbumTransition() {
      return activeAlbumTransition !== null
    },
    usesAlbumLayoutTransition,
    runAlbumLyricsTransition,
    settleAlbumLyricsTransition,
    applyImmediateState,
    expandWithAnimation,
    collapseWithAnimation,
    dispose,
  }
}
