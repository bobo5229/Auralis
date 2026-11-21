<script setup lang="ts">
import { computed, ref } from 'vue'
import FluidArtworkBackground from '@renderer/shared/artwork/background/FluidArtworkBackground.vue'
import { useArtworkBackground } from '@renderer/shared/artwork/background/useArtworkBackground'
import { usePlayerDisplayMode } from '@renderer/features/playback/composables/usePlayerDisplayMode'
import { getAlbumColorPreference, type AlbumColorAnchor } from '../albumColorPreferences'

const props = defineProps<{
  artworkUrl: string | null
  active: boolean
  anchors: AlbumColorAnchor[]
}>()
const surface = ref<HTMLElement | null>(null)
const { displayMode } = usePlayerDisplayMode()
const background = useArtworkBackground({
  get active() {
    return props.active && displayMode.value === 'normal'
  },
  get target() {
    return surface.value
  },
})
const enabled = computed(() => background.fluidEnabled.value && props.artworkUrl !== null)
const tone = computed(() => getAlbumColorPreference(props.anchors))
</script>

<template>
  <div ref="surface" class="album-detail-background" aria-hidden="true">
    <FluidArtworkBackground
      v-if="artworkUrl"
      :target="surface"
      :artwork-url="artworkUrl"
      :tone="tone"
      :enabled="enabled"
      :active="background.fluidActive.value"
      :playing="false"
      :visible="background.fluidVisible.value"
      :window-visible="background.windowVisible.value"
      :defer-initialization="!active || displayMode !== 'normal'"
      :vignette="false"
      :fps="30"
      :flow-speed="0.6"
      @unavailable="background.onFluidUnavailable"
    />
    <div class="album-detail-background-tone" />
  </div>
</template>

<style scoped>
.album-detail-background {
  --album-surface-color: var(--album-detail-main, var(--auralis-main-bg));
  --auralis-artwork-background-fallback: var(--album-surface-color);
  position: absolute;
  inset: 0;
  z-index: 0;
  overflow: hidden;
  pointer-events: none;
  isolation: isolate;
  background: var(--auralis-artwork-background-fallback);
  transition: --album-surface-color 650ms ease;
}

:is(.album-navigation-instant, .album-palette-instant, [data-reduced-motion='true'])
  .album-detail-background {
  --auralis-artwork-background-fallback: var(--album-detail-main, var(--auralis-main-bg));
}

.album-detail-background-tone {
  position: absolute;
  inset: 0;
  z-index: 1;
  background: color-mix(in srgb, var(--auralis-artwork-background-fallback) 68%, transparent);
}
</style>
