import {
  createPlaybackController,
  type PlaybackController,
  type PlaybackPublicApi,
  type ReplaceCurrentPlaybackQueueOptions,
} from '../runtime/playbackController'
import { createBrowserPlaybackDependencies } from '../runtime/playbackDependencies'

let globalController: PlaybackController | null = null

function getOrCreateController(): PlaybackController {
  if (!globalController) {
    globalController = createPlaybackController(createBrowserPlaybackDependencies())
    if (typeof window !== 'undefined') {
      window.addEventListener(
        // Navigation can be cancelled after beforeunload, while the player must stay usable.
        'pagehide',
        () => {
          globalController?.dispose()
        },
        { once: true },
      )
    }
  }
  return globalController
}

export type { PlaybackPublicApi, ReplaceCurrentPlaybackQueueOptions }

export function usePlayback(): PlaybackPublicApi {
  return getOrCreateController().api
}
