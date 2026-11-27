import { describe, expect, it } from 'vitest'
import { createSSRApp, h, type Component } from 'vue'
import { renderToString } from '@vue/server-renderer'
import { createI18n } from 'vue-i18n'
import en from '@renderer/locales/en.json'
import zh from '@renderer/locales/zh-Hans.json'
import PlaybackModeMenu from './layout/PlaybackModeMenu.vue'

async function render(component: Component, props: Record<string, unknown>, locale = 'en') {
  const app = createSSRApp({ render: () => h(component, props) })
  app.use(createI18n({ legacy: false, locale, messages: { en, 'zh-Hans': zh } }))
  app.directive('tooltip', { getSSRProps: () => ({}) })
  return renderToString(app)
}

describe('localized UI presentation', () => {
  it('shows the album shuffle explanation inside the English menu and keeps the current mode', async () => {
    const html = await render(PlaybackModeMenu, { currentMode: 'album-shuffle', playbar: true })
    expect(html).toContain('playback-mode-description')
    expect(html).toContain(en.player.albumShuffleDescription)
    expect(html).toContain('aria-checked="true"')
    expect(html.match(/role="menuitemradio"/g)).toHaveLength(5)
    const chinese = await render(PlaybackModeMenu, { currentMode: 'album-shuffle' }, 'zh-Hans')
    expect(chinese).not.toContain('class="playback-mode-description"')
    expect(chinese.match(/role="menuitemradio"/g)).toHaveLength(5)
  })
})
