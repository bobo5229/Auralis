<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { startFloatingPosition } from '@renderer/shared/floating/floatingPosition'
import { useI18n } from 'vue-i18n'
import { usePlaybackQueue } from '@renderer/features/playback/composables/usePlaybackQueue'
import { getArtworkUrl } from '@renderer/shared/media/getArtworkUrl'
import { useChineseTextDisplay } from '@renderer/shared/preferences/useChineseTextDisplay'
import { useOverlayFocusTrap } from '@renderer/shared/focus/useOverlayFocusTrap'
import { resolveRestorablePlayerTrigger } from '@renderer/app/utils/playerOverlayFocus'
import type { PlaybackTrack } from '@renderer/features/playback/types'
import PlayingIndicator from '@renderer/features/appearance/components/PlayingIndicator.vue'
import FrostedSurface from '@renderer/shared/components/FrostedSurface.vue'

const props = defineProps<{
  anchor?: HTMLElement | null
  verticalAnchor?: HTMLElement | null
}>()
const emit = defineEmits<{ close: [] }>()
const element = ref<HTMLElement | null>(null)
const isPositioned = ref(!props.anchor)

const { t } = useI18n()
const { songText, songValues } = useChineseTextDisplay()

defineExpose({ element })

let floatingPosition: ReturnType<typeof startFloatingPosition> | undefined
onMounted(() => {
  if (!props.anchor || !element.value) return
  const anchor = props.anchor
  floatingPosition = startFloatingPosition({
    reference: {
      contextElement: anchor,
      getBoundingClientRect: () => {
        const rect = anchor.getBoundingClientRect()
        const vertical = props.verticalAnchor?.getBoundingClientRect() ?? rect
        return new DOMRect(rect.x, vertical.top, rect.width, vertical.height)
      },
    },
    floating: element.value,
    profile: 'popover',
    placement: 'top-end',
    fallbackPlacements: ['top-start', 'bottom-end'],
    gap: 32,
    onPosition: (_result, first) => {
      if (first) isPositioned.value = true
    },
    onError: () => emit('close'),
  })
})
onBeforeUnmount(() => floatingPosition?.dispose())

const {
  currentTrack,
  currentIndex,
  upcomingTracks,
  isQueueEmpty,
  isPlaying,
  isPlaybackPending,
  playTrack,
  isActive,
} = usePlaybackQueue()

const scrollRef = ref<HTMLElement | null>(null)
const artworkErrorIds = ref<Set<number>>(new Set())

function onArtworkError(trackId: number): void {
  const next = new Set(artworkErrorIds.value)
  next.add(trackId)
  artworkErrorIds.value = next
}

function formatSubtitle(track: PlaybackTrack): string {
  const artist = track.artist ? songValues(track.artist) : null
  const parts = [artist, songText(track.album)].filter(Boolean)
  return parts.length > 0 ? parts.join(' - ') : t('player.unknownArtist')
}

watch(currentIndex, () => {
  nextTick(() => {
    scrollRef.value?.scrollTo({ top: 0 })
  })
})

let restoreOnClose = false
useOverlayFocusTrap({
  isOpen: isPositioned,
  container: element,
  initialFocus: () =>
    element.value?.querySelector<HTMLElement>('.queue-item-active button') ?? undefined,
  onEscape: () => {
    restoreOnClose = true
    emit('close')
  },
  restoreFocus: (captured) => {
    if (restoreOnClose) resolveRestorablePlayerTrigger(captured)?.focus()
  },
})
</script>

<template>
  <div
    ref="element"
    class="player-overlay queue-popover"
    :style="anchor ? { position: 'fixed', bottom: 'auto', right: 'auto' } : undefined"
    role="dialog"
    tabindex="-1"
    :aria-label="t('player.queue')"
  >
    <FrostedSurface />
    <div class="queue-popover-header">
      <span class="queue-popover-title">{{ t('player.queue') }}</span>
    </div>

    <div v-if="isQueueEmpty" class="queue-empty">{{ t('player.queueEmpty') }}</div>

    <template v-else>
      <div class="queue-popover-section-label">{{ t('player.currentTrack') }}</div>
      <div
        v-if="currentTrack"
        class="queue-item queue-item-active"
        :class="{ 'queue-item-active': isActive(currentTrack.id) }"
      >
        <div class="queue-item-cover">
          <img
            v-if="
              getArtworkUrl(currentTrack.artworkCacheKey) && !artworkErrorIds.has(currentTrack.id)
            "
            :src="getArtworkUrl(currentTrack.artworkCacheKey)!"
            :alt="songText(currentTrack.title) || t('player.unknownTrack')"
            class="h-full w-full object-cover"
            loading="lazy"
            decoding="async"
            draggable="false"
            @error="onArtworkError(currentTrack.id)"
          />
          <div v-else class="flex h-full w-full items-center justify-center">
            <span class="h-5 w-5 i-ph-music-notes text-[var(--auralis-text-faint)]" />
          </div>
        </div>
        <div class="min-w-0 flex-1">
          <div
            v-tooltip.overflow="songText(currentTrack.title) || t('player.unknownTrack')"
            class="queue-item-title"
          >
            {{ songText(currentTrack.title) || t('player.unknownTrack') }}
          </div>
          <div v-tooltip.overflow="formatSubtitle(currentTrack)" class="queue-item-subtitle">
            {{ formatSubtitle(currentTrack) }}
          </div>
        </div>
        <span v-if="isPlaybackPending" class="sr-only">{{ t('player.playbackLoading') }}</span>
        <span
          v-else
          class="queue-current-state"
          role="img"
          :aria-label="t(isPlaying ? 'player.nowPlaying' : 'player.paused')"
        >
          <PlayingIndicator v-if="isPlaying" :playing="isPlaying" />
          <span v-else class="i-ph-pause-fill" aria-hidden="true"></span>
        </span>
      </div>

      <div v-if="upcomingTracks.length > 0" class="queue-popover-section-label">
        {{ t('player.upNext') }}
      </div>
      <div
        v-if="upcomingTracks.length > 0"
        ref="scrollRef"
        class="queue-popover-scroll scrollbar-none"
      >
        <button
          v-for="track in upcomingTracks"
          :key="track.id"
          class="queue-item"
          :class="{ 'queue-item-active': isActive(track.id) }"
          type="button"
          :aria-label="
            t('player.playTrack', { title: songText(track.title) || t('player.unknownTrack') })
          "
          @click="playTrack(track.id)"
        >
          <div class="queue-item-cover">
            <img
              v-if="getArtworkUrl(track.artworkCacheKey) && !artworkErrorIds.has(track.id)"
              :src="getArtworkUrl(track.artworkCacheKey)!"
              :alt="songText(track.title) || t('player.unknownTrack')"
              class="h-full w-full object-cover"
              loading="lazy"
              decoding="async"
              draggable="false"
              @error="onArtworkError(track.id)"
            />
            <div v-else class="flex h-full w-full items-center justify-center">
              <span class="h-5 w-5 i-ph-music-notes text-[var(--auralis-text-faint)]" />
            </div>
          </div>
          <div class="min-w-0 flex-1">
            <div
              v-tooltip.overflow="songText(track.title) || t('player.unknownTrack')"
              class="queue-item-title"
            >
              {{ songText(track.title) || t('player.unknownTrack') }}
            </div>
            <div v-tooltip.overflow="formatSubtitle(track)" class="queue-item-subtitle">
              {{ formatSubtitle(track) }}
            </div>
          </div>
        </button>
      </div>
    </template>
  </div>
</template>

<style scoped>
.queue-popover {
  isolation: isolate;
}
.queue-current-state {
  display: inline-flex;
  flex: none;
  margin-inline-start: auto;
  color: var(--auralis-playbar-control-selected-fg);
}
</style>
