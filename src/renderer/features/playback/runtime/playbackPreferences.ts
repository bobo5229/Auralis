import { readonly, ref } from 'vue'
import {
  isSoftTransitionDuration,
  SOFT_TRANSITION_DEFAULT_SECONDS,
} from '@shared/audio/softTransitionSettings'
import {
  DEFAULT_EFFECTIVE_PLAY_THRESHOLD_PERCENT,
  isEffectivePlayThresholdPercent,
} from '../core/effectivePlayThreshold'
import type { PlaybackDiagnosticsLogger, PlaybackStorage } from './playbackDependencies'

const GAPLESS_PLAYBACK_KEY = 'auralis-gapless-playback-enabled'
const DIGITAL_SILENCE_KEY = 'auralis-skip-boundary-digital-silence'
const SOFT_TRANSITION_KEY = 'auralis-soft-transition-enabled'
const SOFT_TRANSITION_DURATION_KEY = 'auralis-soft-transition-duration-seconds'
const EFFECTIVE_PLAY_THRESHOLD_KEY = 'auralis-effective-play-threshold-percent'

/** Owns persisted preferences; the controller coordinates their effects on active audio. */
export function createPlaybackPreferences(
  storage: PlaybackStorage,
  diagnostics: PlaybackDiagnosticsLogger,
) {
  const gaplessPlaybackEnabled = ref(storage.getItem(GAPLESS_PLAYBACK_KEY) !== 'false')
  const skipDigitalSilenceEnabled = ref(storage.getItem(DIGITAL_SILENCE_KEY) === 'true')
  const softTransitionEnabled = ref(storage.getItem(SOFT_TRANSITION_KEY) === 'true')
  const persistedTransitionDuration = Number(storage.getItem(SOFT_TRANSITION_DURATION_KEY))
  const softTransitionDurationSeconds = ref(
    isSoftTransitionDuration(persistedTransitionDuration)
      ? persistedTransitionDuration
      : SOFT_TRANSITION_DEFAULT_SECONDS,
  )
  const persistedThreshold = Number(storage.getItem(EFFECTIVE_PLAY_THRESHOLD_KEY))
  const effectivePlayThresholdPercent = ref(
    isEffectivePlayThresholdPercent(persistedThreshold)
      ? persistedThreshold
      : DEFAULT_EFFECTIVE_PLAY_THRESHOLD_PERCENT,
  )

  // Return whether a guarded update occurred so audio side effects retain their
  // existing no-op rules and run only after persistence succeeds.
  function setGaplessPlaybackEnabled(enabled: boolean): boolean {
    if (gaplessPlaybackEnabled.value === enabled) return false
    gaplessPlaybackEnabled.value = enabled
    storage.setItem(GAPLESS_PLAYBACK_KEY, String(enabled))
    return true
  }

  function setSkipDigitalSilenceEnabled(enabled: boolean): void {
    // Reapplying this preference intentionally still persists and replans audio.
    skipDigitalSilenceEnabled.value = enabled
    storage.setItem(DIGITAL_SILENCE_KEY, String(enabled))
  }

  function setSoftTransitionEnabled(enabled: boolean): boolean {
    if (softTransitionEnabled.value === enabled) return false
    softTransitionEnabled.value = enabled
    storage.setItem(SOFT_TRANSITION_KEY, String(enabled))
    return true
  }

  function setSoftTransitionDurationSeconds(seconds: number): boolean {
    if (!isSoftTransitionDuration(seconds) || softTransitionDurationSeconds.value === seconds)
      return false
    softTransitionDurationSeconds.value = seconds
    storage.setItem(SOFT_TRANSITION_DURATION_KEY, String(seconds))
    return true
  }

  function setEffectivePlayThresholdPercent(percent: number): void {
    if (
      !isEffectivePlayThresholdPercent(percent) ||
      effectivePlayThresholdPercent.value === percent
    )
      return

    // Unlike transition preferences, a failed threshold save keeps its old value.
    try {
      storage.setItem(EFFECTIVE_PLAY_THRESHOLD_KEY, String(percent))
      effectivePlayThresholdPercent.value = percent
    } catch (cause) {
      diagnostics.warn({
        scope: 'playback.effective-play',
        message: 'Could not save effective play threshold',
        cause,
      })
    }
  }

  return {
    gaplessPlaybackEnabled: readonly(gaplessPlaybackEnabled),
    skipDigitalSilenceEnabled: readonly(skipDigitalSilenceEnabled),
    softTransitionEnabled: readonly(softTransitionEnabled),
    softTransitionDurationSeconds: readonly(softTransitionDurationSeconds),
    effectivePlayThresholdPercent: readonly(effectivePlayThresholdPercent),
    setGaplessPlaybackEnabled,
    setSkipDigitalSilenceEnabled,
    setSoftTransitionEnabled,
    setSoftTransitionDurationSeconds,
    setEffectivePlayThresholdPercent,
  }
}
