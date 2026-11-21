import { readonly, ref } from 'vue'

// The library and playlist routes share their selection across page remounts.
const selectedTrackId = ref<number | null>(null)

export function useLibraryTrackSelection() {
  return {
    selectedTrackId: readonly(selectedTrackId),
    selectTrack(trackId: number | null): void {
      selectedTrackId.value = trackId
    },
  }
}
