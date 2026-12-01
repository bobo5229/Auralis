<script setup lang="ts">
const props = defineProps<{
  rowElement: HTMLElement | null
  focused: boolean
  label: string
}>()
const emit = defineEmits<{ play: [] }>()

function play(event: MouseEvent): void {
  if (event.detail > 1) return
  props.rowElement?.focus({ preventScroll: true })
  emit('play')
}
</script>

<template>
  <button type="button" :tabindex="focused ? 0 : -1" :aria-label="label" @click="play">
    <span class="i-ph-play-fill" aria-hidden="true"></span>
  </button>
</template>
