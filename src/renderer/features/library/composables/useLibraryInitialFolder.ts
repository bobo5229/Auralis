import { computed, readonly, ref, watch, type Ref } from 'vue'
import type { AuralisApi } from '@shared/ipc/api'
import { rendererDiagnostics } from '@renderer/shared/diagnostics/rendererDiagnostics'

/** Owns initial-folder actions, retry state and stale root-read protection. */
export function useLibraryInitialFolder(options: {
  library: Pick<AuralisApi['library'], 'getRoots' | 'selectRoot' | 'startScan'>
  isLibrary: Readonly<Ref<boolean>>
  isSettingsOpen: Readonly<Ref<boolean>>
  isDisposed: () => boolean
  t: (key: string) => string
}) {
  const rootState = ref<'loading' | 'missing' | 'configured' | 'error'>('loading')
  const rootId = ref<number | null>(null)
  const folderActionPending = ref(false)
  const folderActionError = ref('')
  const scanRetryRootId = ref<number | null>(null)
  let rootReadRevision = 0
  const emptyLibraryAction = computed(() => {
    if (!options.isLibrary.value) return null
    if (rootState.value === 'missing') return 'select-folder'
    if (rootState.value === 'error') return 'retry-roots'
    if (scanRetryRootId.value !== null) return 'retry-scan'
    return null
  })

  async function refreshRootState(): Promise<void> {
    const revision = ++rootReadRevision
    try {
      const roots = await options.library.getRoots()
      if (options.isDisposed() || revision !== rootReadRevision) return
      const nextRootId = roots[0]?.id ?? null
      if (nextRootId !== rootId.value) scanRetryRootId.value = null
      folderActionError.value = ''
      rootId.value = nextRootId
      rootState.value = nextRootId === null ? 'missing' : 'configured'
    } catch (cause) {
      if (options.isDisposed() || revision !== rootReadRevision) return
      rootState.value = 'error'
      folderActionError.value = options.t('settings.library.errors.loadState')
      rendererDiagnostics.error({
        scope: 'library.initialFolder',
        message: 'Failed to read library roots',
        cause,
      })
    }
  }

  async function startInitialScan(selectedRootId: number): Promise<void> {
    folderActionPending.value = true
    folderActionError.value = ''
    try {
      await options.library.startScan(selectedRootId)
      if (options.isDisposed()) return
      scanRetryRootId.value = null
    } catch (cause) {
      if (options.isDisposed()) return
      scanRetryRootId.value = selectedRootId
      folderActionError.value = options.t('settings.library.errors.startScan')
      rendererDiagnostics.error({
        scope: 'library.initialFolder',
        message: 'Failed to start initial library scan',
        cause,
      })
    } finally {
      folderActionPending.value = false
    }
  }

  async function selectInitialFolder(): Promise<void> {
    if (folderActionPending.value || rootState.value !== 'missing') return
    folderActionPending.value = true
    folderActionError.value = ''
    try {
      const result = await options.library.selectRoot()
      if (options.isDisposed() || result.canceled || !result.root) return
      ++rootReadRevision
      rootId.value = result.root.id
      rootState.value = 'configured'
      await startInitialScan(result.root.id)
    } catch (cause) {
      if (options.isDisposed()) return
      folderActionError.value = options.t('settings.library.errors.selectFolder')
      rendererDiagnostics.error({
        scope: 'library.initialFolder',
        message: 'Failed to select initial library folder',
        cause,
      })
    } finally {
      folderActionPending.value = false
    }
  }

  function retryInitialScan(): void {
    if (folderActionPending.value || scanRetryRootId.value === null) return
    void startInitialScan(scanRetryRootId.value)
  }

  watch(options.isSettingsOpen, (isOpen, wasOpen) => {
    if (wasOpen && !isOpen && options.isLibrary.value && !options.isDisposed())
      void refreshRootState()
  })

  return {
    emptyLibraryAction,
    folderActionPending: readonly(folderActionPending),
    folderActionError: readonly(folderActionError),
    refreshRootState,
    selectInitialFolder,
    retryInitialScan,
  }
}
