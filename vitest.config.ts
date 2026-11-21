import { fileURLToPath, URL } from 'node:url'
import { availableParallelism } from 'node:os'
import vue from '@vitejs/plugin-vue'
import { configDefaults, defineConfig } from 'vitest/config'

export default defineConfig({
  plugins: [vue()],
  resolve: {
    alias: {
      '@renderer': fileURLToPath(new URL('./src/renderer', import.meta.url)),
      '@shared': fileURLToPath(new URL('./src/shared', import.meta.url)),
      '@main': fileURLToPath(new URL('./src/main', import.meta.url)),
    },
  },
  test: {
    environment: 'node',
    // Decoder integration tests spawn real mpv/FFmpeg processes; leave headroom
    // instead of multiplying decoder threads by every logical CPU on a workstation.
    minWorkers: 1,
    maxWorkers: Math.min(4, availableParallelism()),
    // Component tests mount Vue with a custom renderer in the Node environment.
    testTransformMode: {
      web: [
        '**/App.shell.test.ts',
        '**/FluidArtworkBackground.test.ts',
        '**/AlbumDetailBackground.test.ts',
        '**/AppSidebar.test.ts',
        '**/PlayerBarProgress.test.ts',
        '**/usePlayback.test.ts',
        '**/FlatTrackColumnHeader.test.ts',
        '**/FacetsDialog.test.ts',
        '**/SongRow.test.ts',
        '**/VirtualAlbumTrackList.test.ts',
        '**/AlbumCard.test.ts',
        '**/CdAlbumIndexPage.test.ts',
        '**/CdViewSwitch.test.ts',
        '**/CdPlaybackInfo.test.ts',
        '**/CdAlbumsPage.test.ts',
        '**/CdTrackList.test.ts',
        '**/CdFocusLyrics.test.ts',
        '**/AlbumsPage.test.ts',
        '**/LibraryPage.test.ts',
        '**/SearchPage.test.ts',
        '**/ThemeAccentSettings.test.ts',
        '**/FullscreenBackgroundControls.test.ts',
        '**/FullscreenLyricsContextMenu.test.ts',
        '**/SyncedLyricsView.test.ts',
        '**/PlayingIndicator.test.ts',
        '**/WindowTrafficLights.test.ts',
        '**/AppearanceSettings.lyricsScroll.test.ts',
        '**/AppearanceSettings.controlStyle.test.ts',
        '**/AppearanceSettings.englishFont.test.ts',
        '**/AppearanceSettings.chineseFont.test.ts',
        '**/AlbumDetailPage.controlStyle.test.ts',
        '**/AlbumColorPreference.test.ts',
        '**/AlbumDetailTrackList.test.ts',
        '**/AlbumMoreGallery.test.ts',
        '**/SettingsDialog.test.ts',
        '**/PlaybackSettings.test.ts',
        '**/MusicLibrarySettings.test.ts',
        '**/SettingsActionFeedback.test.ts',
        '**/AppDialog.test.ts',
        '**/LyricsDuetLines.test.ts',
        '**/LibraryContextMenu.test.ts',
      ],
    },
    include: ['src/**/*.test.ts'],
    exclude: [...configDefaults.exclude, 'src/**/*.native.test.ts'],
  },
})
