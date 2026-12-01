<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import type { TrackListItem } from '@shared/types/libraryScan'
import PlayingIndicator from '@renderer/features/appearance/components/PlayingIndicator.vue'
import TrackRowPlayButton from './TrackRowPlayButton.vue'
import { formatDuration } from '@renderer/shared/media/formatDuration'
import { formatBitrate } from '../utils/formatBitrate'
import { isMultiValueArtist } from '@renderer/shared/media/formatArtist'
import { formatMetadataDisplay } from '../utils/formatMetadataDisplay'
import { useChineseTextDisplay } from '@renderer/shared/preferences/useChineseTextDisplay'

const props = withDefaults(
  defineProps<{
    track: TrackListItem
    nowPlaying: boolean
    isPlaying?: boolean
    selected?: boolean
    contextSelected?: boolean
    focused?: boolean
    index?: number
    discEnd?: boolean
  }>(),
  { isPlaying: false, selected: false, contextSelected: false, focused: false, index: 0 },
)

const emit = defineEmits<{
  select: [trackId: number]
  play: [trackId: number]
  focus: [trackId: number]
  openContextMenu: [trackId: number, event: MouseEvent, openReason?: 'pointer' | 'keyboard']
}>()
const { t } = useI18n()
const rowElement = ref<HTMLElement | null>(null)
const { songText, songValues } = useChineseTextDisplay()
const titleDisplay = computed(() =>
  formatMetadataDisplay(songText(props.track.title), t('library.missing.title')),
)
function onKeyDown(event: KeyboardEvent): void {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return
  if (event.key === ' ') {
    event.preventDefault()
    emit('select', props.track.id)
  } else if (event.key === 'Enter') {
    event.preventDefault()
    emit('play', props.track.id)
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
    class="cover-track-entry auralis-track-row-divider"
    :class="{
      'cover-track-entry--highlighted': selected || contextSelected,
      'cover-track-entry--disc-end': discEnd,
    }"
  >
    <div
      ref="rowElement"
      class="cover-track-row"
      :class="{
        'library-track-context-selected': contextSelected,
        'cover-track-row--single-line': !isMultiValueArtist(track.artist),
      }"
      :data-track-id="track.id"
      role="button"
      :tabindex="focused ? 0 : -1"
      :aria-pressed="selected"
      :aria-current="nowPlaying ? 'true' : undefined"
      :aria-label="
        t('library.a11y.songRow', {
          index: index + 1,
          title: titleDisplay.text,
          artist: songValues(track.artist),
        })
      "
      @click="emit('select', track.id)"
      @dblclick="emit('play', track.id)"
      @contextmenu.prevent="emit('openContextMenu', track.id, $event, 'pointer')"
      @keydown="onKeyDown"
      @focus="emit('focus', track.id)"
    >
      <span class="cover-track-index block w-full">
        <span
          class="cover-track-number block w-full text-center text-xs text-[var(--auralis-text-muted)] tabular-nums select-none"
          :class="{ 'cover-track-index__number--hidden': nowPlaying }"
        >
          {{
            track.trackNo == null
              ? nowPlaying
                ? '00'
                : ''
              : String(track.trackNo).padStart(2, '0')
          }}
        </span>
        <PlayingIndicator v-if="nowPlaying" class="cover-track-bars" :playing="isPlaying" />
      </span>
      <div class="cover-track-info min-w-0 flex flex-col overflow-hidden max-h-full">
        <span
          v-tooltip.overflow="titleDisplay.text"
          class="cover-track-title truncate text-sm leading-5 text-[var(--auralis-text)]"
          >{{ titleDisplay.text }}</span
        >
        <span
          v-if="isMultiValueArtist(track.artist)"
          v-tooltip.overflow="songValues(track.artist)"
          class="cover-track-artist-line truncate text-xs leading-[18px] text-[var(--auralis-text-faint)]"
          >{{ songValues(track.artist) }}</span
        >
      </div>
      <span
        v-tooltip.overflow="songValues(track.genre)"
        class="cover-track-genre truncate text-left text-xs text-[var(--auralis-text-muted)] min-w-0"
        >{{ songValues(track.genre) }}</span
      >
      <div class="cover-track-technical min-w-0 flex flex-col text-right tabular-nums">
        <span
          v-tooltip.overflow="formatDuration(track.durationSeconds)"
          class="cover-track-duration min-w-0 truncate text-xs text-[var(--auralis-text-muted)]"
          >{{ formatDuration(track.durationSeconds) }}</span
        >
        <span
          v-tooltip.overflow="formatBitrate(track.bitrateBps)"
          class="cover-track-bitrate auralis-type-caption min-w-0 truncate text-[var(--auralis-text-faint)]"
          >{{ formatBitrate(track.bitrateBps) }}</span
        >
      </div>
    </div>
    <TrackRowPlayButton
      class="cover-track-play"
      :focused="focused"
      :row-element="rowElement"
      :label="
        t('player.playTrack', { title: titleDisplay.text + ' — ' + songValues(track.artist) })
      "
      @play="emit('play', track.id)"
      @contextmenu.prevent="emit('openContextMenu', track.id, $event, 'pointer')"
    />
  </div>
</template>

<style scoped src="../../../shared/styles/trackRowDivider.css"></style>

<style scoped>
.cover-track-entry {
  position: relative;
  --cover-track-index-width: 40px;
  --cover-track-padding-inline: 12px;
}

.cover-track-row {
  grid-template-columns: var(--cover-track-index-width) minmax(0, 1.4fr) minmax(110px, 1fr) 80px;
  padding-inline: var(--cover-track-padding-inline);
}

@container (max-width: 400px) {
  .cover-track-entry {
    --cover-track-index-width: 32px;
    --cover-track-padding-inline: 8px;
  }

  .cover-track-row {
    grid-template-columns: var(--cover-track-index-width) minmax(0, 1fr) 64px;
    column-gap: 8px;
  }

  .cover-track-genre {
    display: none;
  }
}

.cover-track-number {
  font-weight: var(--auralis-song-cover-track-number-weight, 400);
  font-size: var(--auralis-song-cover-track-number-size, 12px);
  line-height: max(16px, 1.2em);
}

.cover-track-title {
  font-weight: var(--auralis-song-cover-title-weight, 500);
  font-size: var(--auralis-song-cover-title-size, 14px);
  line-height: max(20px, 1.2em);
}

.cover-track-artist-line {
  font-weight: var(--auralis-song-cover-artist-weight, 400);
  font-size: var(--auralis-song-cover-artist-size, 12px);
  line-height: max(18px, 1.2em);
}

.cover-track-genre {
  font-weight: var(--auralis-song-cover-genre-weight, 400);
  font-size: var(--auralis-song-cover-genre-size, 12px);
  line-height: max(16px, 1.2em);
}

.cover-track-duration {
  font-weight: var(--auralis-song-cover-duration-weight, 400);
  font-size: var(--auralis-song-cover-duration-size, 12px);
  line-height: max(16px, 1.2em);
}

.cover-track-bitrate {
  font-weight: var(--auralis-song-cover-bitrate-weight, 400);
  font-size: var(--auralis-song-cover-bitrate-size, 12px);
  line-height: max(var(--auralis-type-caption-line-height), 1.2em);
}

.cover-track-row {
  /* 技术信息固定两行，各列在 48px 行框中分别垂直居中。 */
  align-items: center;
}

/* 右侧面板收起时，多值艺术家与标题并排；各自省略，保持曲目行的固定高度。 */
.app-shell.is-lyrics-collapsed
  .cover-track-row:not(.cover-track-row--single-line)
  .cover-track-info {
  flex-direction: row;
  align-items: baseline;
  gap: 12px;
}

.app-shell.is-lyrics-collapsed
  .cover-track-row:not(.cover-track-row--single-line)
  :is(.cover-track-title, .cover-track-artist-line) {
  flex: 0 1 auto;
  min-width: 0;
}

.cover-track-index {
  position: relative;
  display: block;
  width: 100%;
}

.cover-track-index__number--hidden {
  /* 保留单元格行框与基线占位，隐藏数字不重复暴露给辅助技术。 */
  visibility: hidden;
}

/* 14×14 图标外框；绝对定位覆盖在原音轨号列内，不参与单行基线计算。 */
.cover-track-bars {
  position: absolute;
  top: 50%;
  left: 50%;
  width: 14px;
  height: 14px;
  color: var(--auralis-selection-indicator);
  pointer-events: none;
  user-select: none;
  transform: translate(-50%, -50%);
}

.cover-track-play {
  position: absolute;
  inset-inline-start: var(--cover-track-padding-inline);
  top: 50%;
  transform: translateY(-50%);
  display: grid;
  place-items: center;
  width: var(--cover-track-index-width);
  height: 32px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--auralis-text);
  font-size: 16px;
  cursor: pointer;
  opacity: 0;
}

.cover-track-row[aria-pressed='true']:not(.library-track-context-selected) + .cover-track-play {
  color: var(--library-selected-track-fg);
}

.cover-track-entry:hover > .cover-track-play,
.cover-track-play:focus-visible {
  opacity: 1;
}

.cover-track-play:focus-visible {
  outline: 2px solid currentColor;
  outline-offset: -2px;
}

.cover-track-entry:is(:hover, :has(> .cover-track-play:focus-visible)) .cover-track-index {
  visibility: hidden;
}

.cover-track-entry:hover
  > :where(.cover-track-row:not([aria-pressed='true'], .library-track-context-selected)) {
  background-color: var(--auralis-control-hover-bg);
}

.cover-track-entry::before,
.cover-track-entry--disc-end::after {
  content: '';
}

.cover-track-entry::before {
  top: 0;
}

.cover-track-entry--disc-end::after {
  bottom: 0;
}

/* 相邻分割线由下一行绘制；首尾边界也随悬停、选择或菜单目标状态隐藏。 */
.cover-track-entry:is(:hover, .cover-track-entry--highlighted)::before,
.cover-track-entry:is(:hover, .cover-track-entry--highlighted)::after,
.cover-track-entry:is(:hover, .cover-track-entry--highlighted) + .cover-track-entry::before {
  display: none;
}
</style>
