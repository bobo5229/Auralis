<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { usePageParameters } from '@renderer/features/appearance/composables/usePageParameters'
import SidebarIcon from '@renderer/shared/components/SidebarIcon.vue'

const controller = usePageParameters()
const { t } = useI18n()
const available = computed(() => Boolean(controller?.supported.value && controller.context.value))
</script>

<template>
  <button
    v-tooltip.fast="t('pageParameters.open')"
    type="button"
    class="page-parameter-trigger"
    :class="{ 'page-parameter-trigger--active': controller?.open.value }"
    :disabled="!available"
    :aria-label="t('pageParameters.open')"
    aria-haspopup="dialog"
    :aria-expanded="controller?.open.value ?? false"
    aria-controls="page-parameter-panel"
    data-page-parameters-trigger
    @click="controller?.toggle($event.currentTarget as HTMLElement)"
  >
    <SidebarIcon kind="parameters" />
  </button>
</template>

<style scoped>
.page-parameter-trigger {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 18px;
  margin-top: 6px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--auralis-text-muted);
  font-size: 11px;
  line-height: 1;
  cursor: pointer;
}

.page-parameter-trigger:hover:not(:disabled),
.page-parameter-trigger--active {
  background: var(--auralis-control-hover-bg);
  color: var(--auralis-theme-accent);
}

.page-parameter-trigger:focus-visible {
  outline: 2px solid var(--auralis-theme-accent);
  outline-offset: -2px;
}

.page-parameter-trigger:disabled {
  opacity: 0.35;
  cursor: default;
}
</style>
