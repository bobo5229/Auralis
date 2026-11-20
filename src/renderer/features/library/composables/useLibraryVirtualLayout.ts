import { computed, nextTick, ref, shallowRef, watch, type Ref } from 'vue'
import { useVirtualizer } from '@tanstack/vue-virtual'
import { useElementSize } from '@vueuse/core'
import type { TrackListItem } from '@shared/types/libraryScan'
import type { LibraryAlbumGroup } from '../types/libraryAlbumGroup'
import {
  getAlbumGroupEstimatedHeight,
  LIBRARY_LAYOUT_METRICS,
  DEFAULT_COVER_METADATA_LAYOUT,
  type CoverMetadataLayout,
} from '../constants/libraryLayoutMetrics'
import { getLibraryCatalogViewIndex } from '../utils/libraryCatalogViewIndex'
import { getAlbumCoverDiscHeadingCount } from '../utils/albumCoverDiscHeadings'
import { resolveMostPlayedLayout } from '../utils/mostPlayedLayout'
import { useLibraryFlatColumnLayout } from './useLibraryFlatColumnLayout'
import type { useLibraryViewport } from './useLibraryViewport'

interface LibraryVirtualLayoutOptions {
  tracks: Ref<TrackListItem[]>
  scrollRef: Ref<HTMLElement | null>
  isCoverView: Readonly<Ref<boolean>>
  showPlayCount: Ref<boolean>
  metadataLayout: Readonly<Ref<CoverMetadataLayout>>
  splitIndexArtists: Readonly<Ref<boolean>>
  isLoading: Readonly<Ref<boolean>>
  isInactive: () => boolean
  isPositioningForegroundViewport: () => boolean
  viewport: Pick<
    ReturnType<typeof useLibraryViewport>,
    | 'captureScrollGeneration'
    | 'isScrollInputCancelled'
    | 'scheduleFirstVisibleTrackIndexUpdate'
    | 'preserveFlatScrollAnchor'
  >
}

/** Owns virtual geometry, measurement caches and layout-driven scroll restoration. */
export function useLibraryVirtualLayout(options: LibraryVirtualLayoutOptions) {
  const {
    tracks,
    scrollRef,
    isCoverView,
    showPlayCount,
    metadataLayout,
    splitIndexArtists,
    isLoading,
    viewport,
  } = options
  const COVER_TOP_INSET = LIBRARY_LAYOUT_METRICS.coverContentTopInset
  let disposed = false
  // content-box 排除底部播放栏安全区；只在容器尺寸变化时更新。
  const { height: coverViewportHeight, width: measuredFlatContainerWidth } =
    useElementSize(scrollRef)
  const flatContainerWidth = ref(0)
  let flatContainerWidthFrame = 0
  const coverLayout = computed<CoverMetadataLayout>(() => ({
    ...metadataLayout.value,
    artworkSize:
      measuredFlatContainerWidth.value > 0 &&
      measuredFlatContainerWidth.value < LIBRARY_LAYOUT_METRICS.coverCompactWidth
        ? LIBRARY_LAYOUT_METRICS.coverCompactArtworkSize
        : LIBRARY_LAYOUT_METRICS.coverArtworkSize,
  }))
  type MeasuredCoverColumn = { layoutKey: string; height: number }
  const measuredCoverColumns = shallowRef(new Map<string, MeasuredCoverColumn>())
  // Groups belong to one immutable catalog snapshot; scrolling must not rescan their tracks.
  const coverDiscHeadingCounts = new WeakMap<LibraryAlbumGroup, number>()
  const coverLayoutKeys = new WeakMap<Readonly<CoverMetadataLayout>, string>()
  function coverLayoutKey(layout: Readonly<CoverMetadataLayout>): string {
    let key = coverLayoutKeys.get(layout)
    if (key === undefined) {
      key = JSON.stringify(layout)
      coverLayoutKeys.set(layout, key)
    }
    return key
  }
  function coverDiscHeadingCount(group: LibraryAlbumGroup): number {
    let count = coverDiscHeadingCounts.get(group)
    if (count === undefined) {
      count = getAlbumCoverDiscHeadingCount(group.tracks)
      coverDiscHeadingCounts.set(group, count)
    }
    return count
  }
  const coverGroupByKey = computed(
    () => new Map(albumGroups.value.map((group) => [group.key, group])),
  )

  function onCoverColumnMeasure(albumKey: string, height: number): void {
    const layoutKey = coverLayoutKey(coverLayout.value)
    const previous = measuredCoverColumns.value.get(albumKey)
    if (previous?.layoutKey === layoutKey && Math.abs(previous.height - height) < 0.1) return
    const group = coverGroupByKey.value.get(albumKey)
    if (!group) return
    const previousSize = getAlbumGroupSize(group)
    const nextSize = getAlbumGroupEstimatedHeight(
      group.tracks.length,
      Boolean(group.releaseDate),
      coverDiscHeadingCount(group),
      coverLayout.value,
      height,
    )
    if (Math.abs(previousSize - nextSize) < 0.1) {
      // Most albums are taller than their cover column. Keep the measurement for future
      // layout changes without invalidating every offset or resetting the virtualizer.
      measuredCoverColumns.value.set(albumKey, { layoutKey, height })
      return
    }
    const next = new Map(measuredCoverColumns.value)
    next.set(albumKey, { layoutKey, height })
    measuredCoverColumns.value = next
  }

  watch(tracks, () => {
    measuredCoverColumns.value = new Map()
  })

  const flatColumnLayoutState = useLibraryFlatColumnLayout({
    containerWidth: flatContainerWidth,
    showPlayCount,
  })
  const flatColumnLayout = flatColumnLayoutState.layout
  const featuredLayout = computed(() =>
    resolveMostPlayedLayout(
      flatContainerWidth.value,
      showPlayCount.value ? tracks.value.length : 0,
    ),
  )
  const featuredCount = computed(() => featuredLayout.value.items.length)
  const featuredTracks = computed(() => tracks.value.slice(0, featuredCount.value))
  const flatHeaderHeight = computed(() =>
    showPlayCount.value ? 0 : LIBRARY_LAYOUT_METRICS.flatHeaderHeight,
  )
  const flatLayoutCssVars = computed<Record<string, string>>(() => ({
    '--library-flat-row-height': `${flatColumnLayout.value.rowHeight}px`,
    '--library-flat-artwork-size': `${flatColumnLayout.value.widths.artwork}px`,
    '--library-flat-grid-template': flatColumnLayout.value.gridTemplateColumns,
    '--library-flat-grid-gap': `${flatColumnLayout.value.gap}px`,
    '--library-flat-grid-padding-inline': `${flatColumnLayout.value.paddingInline}px`,
  }))

  watch(measuredFlatContainerWidth, (width) => {
    if (flatContainerWidthFrame) window.cancelAnimationFrame(flatContainerWidthFrame)
    flatContainerWidthFrame = window.requestAnimationFrame(() => {
      flatContainerWidthFrame = 0
      if (disposed || !Number.isFinite(width)) return
      flatContainerWidth.value = Math.max(0, width)
    })
  })

  const rowVirtualizer = useVirtualizer(
    computed(() => ({
      count: tracks.value.length - featuredCount.value,
      enabled: !isCoverView.value,
      getScrollElement: () => scrollRef.value,
      estimateSize: () => flatColumnLayout.value.rowHeight,
      paddingStart:
        featuredLayout.value.height + flatHeaderHeight.value + LIBRARY_LAYOUT_METRICS.flatRowsInset,
      overscan: 12,
    })),
  )

  const virtualRows = computed(() =>
    rowVirtualizer.value
      .getVirtualItems()
      .map((row) => ({ ...row, index: row.index + featuredCount.value })),
  )
  const totalSize = computed(() => rowVirtualizer.value.getTotalSize())

  function getAlbumGroupSize(
    group: LibraryAlbumGroup,
    metadataLayout: Readonly<CoverMetadataLayout> = coverLayout.value,
    columns: ReadonlyMap<string, MeasuredCoverColumn> = measuredCoverColumns.value,
  ): number {
    const measured = columns.get(group.key)
    return getAlbumGroupEstimatedHeight(
      group.tracks.length,
      Boolean(group.releaseDate),
      coverDiscHeadingCount(group),
      metadataLayout,
      measured?.layoutKey === coverLayoutKey(metadataLayout) ? measured.height : undefined,
    )
  }

  const libraryCatalogViewIndex = computed(() =>
    getLibraryCatalogViewIndex(
      tracks.value,
      (group) =>
        getAlbumGroupEstimatedHeight(
          group.tracks.length,
          Boolean(group.releaseDate),
          coverDiscHeadingCount(group),
          DEFAULT_COVER_METADATA_LAYOUT,
        ),
      splitIndexArtists.value,
    ),
  )
  const albumGroups = computed(() => libraryCatalogViewIndex.value.albumGroups)
  const canonicalAlbumIndex = computed(() => getLibraryCatalogViewIndex(tracks.value, () => 0))
  // Layout changes only rebuild group offsets, rather than regrouping the entire track catalog.
  const libraryDerivedIndex = computed(() => {
    const index = libraryCatalogViewIndex.value
    let offset = 0
    const albumGroupStartOffsets = index.albumGroups.map((group) => {
      const start = offset
      offset += getAlbumGroupSize(group)
      return start
    })
    return { ...index, albumGroupStartOffsets }
  })

  function getAlbumGroupByTrackId(trackId: number): LibraryAlbumGroup | null {
    const groupIndex = libraryDerivedIndex.value.albumGroupIndexByTrackId.get(trackId)
    return groupIndex === undefined ? null : (albumGroups.value[groupIndex] ?? null)
  }

  const albumVirtualizer = useVirtualizer(
    computed(() => ({
      count: albumGroups.value.length,
      enabled: isCoverView.value,
      getScrollElement: () => scrollRef.value,
      estimateSize: (index) => getAlbumGroupSize(albumGroups.value[index]),
      overscan: 2,
    })),
  )

  const virtualAlbumGroups = computed(() => albumVirtualizer.value.getVirtualItems())
  const albumGroupsTotalSize = computed(() => albumVirtualizer.value.getTotalSize())
  const albumVirtualWindowStart = computed(() => virtualAlbumGroups.value[0]?.start ?? 0)

  async function prepareForegroundViewport(isRequestCurrent: () => boolean): Promise<void> {
    await nextTick()
    if (!isRequestCurrent()) return
    const container = scrollRef.value
    if (!container) return
    // Measure before restoring so responsive columns don't alter row height a
    // frame later and move the returned viewport after it becomes visible.
    if (flatContainerWidthFrame) window.cancelAnimationFrame(flatContainerWidthFrame)
    flatContainerWidthFrame = 0
    flatContainerWidth.value = container.clientWidth
    await nextTick()
    rowVirtualizer.value.measure()
    albumVirtualizer.value.measure()
    await nextTick()
  }

  watch(
    [() => flatColumnLayout.value.rowHeight, featuredLayout],
    ([nextHeight, prefix], [previousHeight, previousPrefix]) => {
      if (nextHeight === previousHeight && prefix.height === previousPrefix.height) return
      if (
        !options.isPositioningForegroundViewport() &&
        prefix.items.length === previousPrefix.items.length
      ) {
        void viewport.preserveFlatScrollAnchor(previousHeight, nextHeight, previousPrefix)
      }
      rowVirtualizer.value.measure()
    },
  )

  let coverLayoutRevision = 0
  watch(
    [coverLayout, measuredCoverColumns],
    async ([layout, columns], [previousLayout, previousColumns]) => {
      const revision = ++coverLayoutRevision
      const container = scrollRef.value
      const trackSnapshot = tracks.value
      const generation = viewport.captureScrollGeneration()
      let targetScrollTop = container?.scrollTop ?? 0
      // Keep the same album and offset visible when preceding cover columns change height.
      let previousOffset = COVER_TOP_INSET
      let nextOffset = COVER_TOP_INSET
      for (const group of albumGroups.value) {
        const previousHeight = getAlbumGroupSize(group, previousLayout, previousColumns)
        const nextHeight = getAlbumGroupSize(group, layout, columns)
        if (targetScrollTop < previousOffset + previousHeight) {
          targetScrollTop =
            nextOffset + Math.max(0, Math.min(targetScrollTop - previousOffset, nextHeight - 1))
          break
        }
        previousOffset += previousHeight
        nextOffset += nextHeight
      }
      if ((container?.scrollTop ?? 0) <= COVER_TOP_INSET)
        targetScrollTop = container?.scrollTop ?? 0
      albumVirtualizer.value.measure()
      await nextTick()
      if (
        !container ||
        !isCoverView.value ||
        disposed ||
        options.isInactive() ||
        isLoading.value ||
        options.isPositioningForegroundViewport() ||
        tracks.value !== trackSnapshot ||
        revision !== coverLayoutRevision ||
        viewport.isScrollInputCancelled(generation)
      )
        return
      container.scrollTop = Math.min(
        targetScrollTop,
        Math.max(0, container.scrollHeight - container.clientHeight),
      )
      viewport.scheduleFirstVisibleTrackIndexUpdate()
    },
  )

  function dispose(): void {
    disposed = true
    coverLayoutRevision++
    if (flatContainerWidthFrame) window.cancelAnimationFrame(flatContainerWidthFrame)
    flatContainerWidthFrame = 0
    flatColumnLayoutState.cancelPreview()
  }

  return {
    coverViewportHeight,
    coverLayout,
    onCoverColumnMeasure,
    flatColumnLayoutState,
    flatColumnLayout,
    flatLayoutCssVars,
    featuredLayout,
    featuredCount,
    featuredTracks,
    flatHeaderHeight,
    virtualRows,
    totalSize,
    albumGroups,
    canonicalAlbumIndex,
    libraryDerivedIndex,
    getAlbumGroupByTrackId,
    virtualAlbumGroups,
    albumGroupsTotalSize,
    albumVirtualWindowStart,
    prepareForegroundViewport,
    dispose,
  }
}
