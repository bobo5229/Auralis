<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute } from 'vue-router'
import { auralis } from '@renderer/shared/ipc/client'
import AnnualHeatmap from '../components/AnnualHeatmap.vue'
import { useAnnualPlayCounts } from '../composables/useAnnualPlayCounts'
import { resolveArchiveYear } from '../utils/archiveYear'

const { t } = useI18n()
const route = useRoute()
const year = ref(resolveArchiveYear(route.query.year))
watch(
  () => route.query.year,
  (value) => {
    year.value = resolveArchiveYear(value)
  },
)
const { days, isLoading, hasError } = useAnnualPlayCounts(year, auralis.archive, auralis.library)

function changeYear(step: number) {
  // Keep navigation within the existing archive query's supported calendar range.
  year.value = Math.min(9999, Math.max(1900, year.value + step))
}
const statusMessage = computed(() => {
  if (hasError.value) return t('archive.loadError')
  if (isLoading.value) return t('archive.loading')
  if (!days.value.some((day) => day.playCount > 0)) return t('archive.empty')
  return ''
})
</script>

<template>
  <section class="archive-page" :aria-label="t('archive.title')">
    <div class="archive-calendar-section">
      <AnnualHeatmap
        :year="year"
        :days="days"
        :aria-busy="isLoading"
        @previous-year="changeYear(-1)"
        @next-year="changeYear(1)"
      />
      <p v-if="statusMessage" class="archive-status auralis-type-caption" role="status">
        {{ statusMessage }}
      </p>
    </div>
  </section>
</template>

<style scoped>
.archive-page {
  height: 100%;
  min-height: 0;
  min-width: 0;
  overflow-y: auto;
  padding: 24px 32px;
  padding-bottom: calc(var(--auralis-playbar-safe-area) + 24px);
  color: var(--auralis-text);
}

.archive-calendar-section {
  container-type: inline-size;
  width: 100%;
  max-width: 1440px;
  min-width: 0;
  margin: 0 auto;
}

.archive-status {
  margin: 16px 0 0;
  color: var(--auralis-text-muted);
  text-align: center;
}
@media (max-width: 900px) {
  .archive-page {
    padding-inline: 20px;
  }
}
</style>
