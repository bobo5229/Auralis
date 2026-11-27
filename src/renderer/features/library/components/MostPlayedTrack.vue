<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import type { TrackListItem } from '@shared/types/libraryScan'
import { useChineseTextDisplay } from '@renderer/shared/preferences/useChineseTextDisplay'
import { useCoverArtworkCorners } from '@renderer/features/appearance/composables/useCoverArtworkCorners'
import { getArtworkUrl } from '@renderer/shared/media/getArtworkUrl'
import { formatMetadataDisplay } from '../utils/formatMetadataDisplay'

const props = defineProps<{
  track: TrackListItem
  rank: number
  nowPlaying: boolean
  isPlaying: boolean
  selected: boolean
  contextSelected: boolean
  focused: boolean
}>()
const emit = defineEmits<{
  select: [trackId: number]
  play: [trackId: number]
  focus: [trackId: number]
  openContextMenu: [trackId: number, event: MouseEvent, openReason: 'pointer' | 'keyboard']
}>()
const { t, locale } = useI18n()
const trackElement = ref<HTMLElement | null>(null)
const { songText, songValues } = useChineseTextDisplay()
const { coverArtworkRounded, coverArtworkRadius } = useCoverArtworkCorners()
const artwork = computed(() => getArtworkUrl(props.track.artworkCacheKey))
const imgError = ref(false)
watch(artwork, () => (imgError.value = false))
const title = computed(
  () => formatMetadataDisplay(songText(props.track.title), t('library.missing.title')).text,
)
const artist = computed(
  () => formatMetadataDisplay(songValues(props.track.artist), t('library.missing.artist')).text,
)
const count = computed(() =>
  t(
    'library.playCount',
    { count: props.track.playCount.toLocaleString(locale.value) },
    { plural: props.track.playCount },
  ),
)

function playFromButton(): void {
  trackElement.value?.focus({ preventScroll: true })
  emit('play', props.track.id)
}

function onKeyDown(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    if (event.key === 'Enter') emit('play', props.track.id)
    else emit('select', props.track.id)
  } else if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
    event.preventDefault()
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
    emit(
      'openContextMenu',
      props.track.id,
      new MouseEvent('contextmenu', {
        clientX: rect.left + rect.width / 2,
        clientY: rect.top + rect.height / 2,
      }),
      'keyboard',
    )
  }
}
</script>

<template>
  <div
    ref="trackElement"
    class="most-played-track"
    :class="{
      'most-played-track--lead': rank === 1,
      'most-played-track--selected': selected,
      'most-played-track--playing': nowPlaying,
      'most-played-track--context': contextSelected,
    }"
    :data-track-id="track.id"
    role="button"
    :tabindex="focused ? 0 : -1"
    :aria-pressed="selected"
    :aria-current="nowPlaying ? 'true' : undefined"
    :aria-label="`${t('library.a11y.songRow', { index: rank, title, artist })}，${count}`"
    @click="emit('select', track.id)"
    @dblclick="emit('play', track.id)"
    @focus="emit('focus', track.id)"
    @keydown="onKeyDown"
    @contextmenu.prevent="emit('openContextMenu', track.id, $event, 'pointer')"
  >
    <span class="auralis-track-focus-marker" aria-hidden="true"></span>
    <div
      class="most-played-artwork"
      :style="{ borderRadius: `${coverArtworkRounded ? coverArtworkRadius : 0}px` }"
    >
      <img
        v-if="artwork && !imgError"
        :src="artwork"
        alt=""
        draggable="false"
        decoding="async"
        @error="imgError = true"
      />
      <span v-else class="i-lucide-music most-played-fallback" aria-hidden="true"></span>
      <button
        class="most-played-play"
        type="button"
        tabindex="-1"
        :aria-label="t('player.play')"
        @click.stop="playFromButton"
        @dblclick.stop
        @keydown.stop
      >
        <span class="i-lucide-play" aria-hidden="true"></span>
      </button>
    </div>
    <div class="most-played-copy">
      <div class="most-played-rank auralis-type-caption">
        <span>{{ String(rank).padStart(2, '0') }}</span>
        <span
          v-if="nowPlaying"
          :class="isPlaying ? 'i-lucide-volume-2' : 'i-lucide-pause'"
          aria-hidden="true"
        ></span>
      </div>
      <div v-tooltip.overflow="title" class="most-played-title">{{ title }}</div>
      <div v-tooltip.overflow="artist" class="most-played-artist auralis-type-body">
        {{ artist }}
      </div>
      <div class="most-played-count auralis-type-section">{{ count }}</div>
    </div>
  </div>
</template>

<style scoped>
.most-played-track {
  position: relative;
  display: flex;
  align-items: center;
  gap: 20px;
  min-width: 0;
  height: 100%;
  padding: 12px;
  box-sizing: border-box;
  color: var(--auralis-text);
  border-radius: 12px;
  cursor: pointer;
  user-select: none;
}
.most-played-track:hover {
  background: var(--auralis-control-hover-bg);
}
.most-played-track--selected,
.most-played-track--selected:hover {
  background: var(--auralis-theme-accent);
}
.most-played-track--playing :is(.most-played-title, .most-played-rank > span:last-child) {
  color: var(--auralis-selection-indicator);
}
.most-played-track--context,
.most-played-track--context:hover {
  background: var(--auralis-track-context-bg);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--auralis-text) 25%, transparent);
}
.most-played-artwork {
  position: relative;
  flex: none;
  width: var(--most-played-artwork, 112px);
  aspect-ratio: 1;
  overflow: hidden;
  display: grid;
  place-items: center;
  background: var(--auralis-control-hover-bg);
}
.most-played-artwork img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.most-played-fallback {
  font-size: 32px;
  color: var(--auralis-text-muted);
}
.most-played-copy {
  min-width: 0;
  flex: 1;
}
.most-played-rank {
  display: flex;
  align-items: center;
  gap: 10px;
  color: var(--auralis-text-muted);
  font-variant-numeric: tabular-nums;
  margin-bottom: 6px;
}
.most-played-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--auralis-type-section-size);
  line-height: var(--auralis-type-section-line-height);
  font-weight: var(--auralis-song-list-title-weight, 700);
}
.most-played-artist {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--auralis-text-muted);
  margin-top: 4px;
}
.most-played-count {
  margin-top: 12px;
  font-variant-numeric: tabular-nums;
}
.most-played-play {
  position: absolute;
  right: 8px;
  bottom: 8px;
  display: grid;
  place-items: center;
  width: 32px;
  height: 32px;
  border-radius: 50%;
  color: var(--auralis-text);
  background: var(--auralis-surface-floating);
  opacity: 0;
  cursor: pointer;
}
.most-played-track--selected:not(.most-played-track--context) .most-played-play {
  color: var(--auralis-theme-accent);
  background: var(--auralis-control-primary-text);
}
.most-played-track:hover .most-played-play,
.most-played-track:focus-within .most-played-play {
  opacity: 1;
}
.most-played-track--lead {
  flex-direction: column;
  align-items: flex-start;
  justify-content: center;
  gap: 16px;
}
.most-played-track--lead .most-played-artwork {
  width: var(--most-played-lead-artwork, 188px);
}
.most-played-track--lead .most-played-copy {
  width: 100%;
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  column-gap: 16px;
  flex: none;
}
.most-played-track--lead .most-played-rank {
  grid-column: 1 / -1;
}
.most-played-track--lead .most-played-title {
  font-size: var(--auralis-type-page-size);
  line-height: var(--auralis-type-page-line-height);
}
.most-played-track--lead .most-played-artist {
  grid-column: 1;
}
.most-played-track--lead .most-played-count {
  grid-column: 2;
  grid-row: 2 / 4;
  align-self: end;
  margin: 0;
}
</style>
