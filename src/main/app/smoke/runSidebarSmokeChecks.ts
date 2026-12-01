import type { BrowserWindow } from 'electron'

/** Exercises the real sidebar only in the disposable smoke profile. */
export async function runSidebarSmokeChecks(window: BrowserWindow): Promise<void> {
  if (process.env.AURALIS_SMOKE_TEST !== '1' || !process.env.AURALIS_SMOKE_USER_DATA) {
    throw new Error('Sidebar smoke requires the isolated smoke environment')
  }
  await window.webContents.executeJavaScript(
    `(async () => {
      const until = async (description, predicate) => {
        const deadline = Date.now() + 5000
        while (Date.now() < deadline) {
          if (predicate()) return
          await new Promise((resolve) => setTimeout(resolve, 20))
        }
        throw new Error('Sidebar smoke timed out: ' + description +
          '; route=' + window.location.hash + '; focus=' + document.activeElement?.outerHTML.slice(0,240))
      }
      const visible = (element) => Boolean(element && element.getClientRects().length &&
        getComputedStyle(element).visibility !== 'hidden')
      const press = (key) => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {
        key, bubbles: true, cancelable: true,
      }))
      const createButton = document.querySelector('.app-sidebar .smart-playlist-add-button')
      if (!createButton) throw new Error('Sidebar create trigger is missing')
      createButton.focus()
      createButton.click()
      await until('create menu focus', () => document.querySelector('#sidebar-create-menu')?.contains(document.activeElement))
      const smartTrigger = document.querySelector('#sidebar-create-menu [aria-controls="sidebar-smart-create-submenu"]')
      smartTrigger.focus()
      press('ArrowRight')
      await until('smart submenu focus', () => document.querySelector('#sidebar-smart-create-submenu')?.contains(document.activeElement))
      press('Escape')
      await until('submenu closes before parent', () => !document.querySelector('#sidebar-smart-create-submenu') &&
        document.querySelector('#sidebar-create-menu') && document.activeElement === smartTrigger)
      press('Escape')
      await until('create trigger focus returns', () => !document.querySelector('#sidebar-create-menu') && document.activeElement === createButton)

      const previousHash = window.location.hash
      const recent = document.querySelector('.app-sidebar a[href^="#/recent-added"]')
      if (!recent) throw new Error('Recent additions navigation is missing')
      recent.click()
      await until('recent range control', () => {
        const control = document.getElementById('journal-range')
        return visible(control) && !control.disabled
      })
      const range = document.getElementById('journal-range')
      range.focus()
      press('ArrowDown')
      await until('recent range menu opens', () => visible(document.getElementById('journal-range-menu')))
      press('Home')
      press('ArrowDown')
      press('Enter')
      await until('recent range selection updates the route', () =>
        new URLSearchParams(window.location.hash.split('?')[1]).get('range') === '30' &&
        document.activeElement === range && !document.getElementById('journal-range-menu'))
      await until('recent range navigation target updates', () => recent.getAttribute('href').includes('range=30'))
      press('ArrowDown')
      await until('recent range menu reopens', () => visible(document.getElementById('journal-range-menu')))
      press('Escape')
      await until('recent range Escape preserves focus', () =>
        !document.getElementById('journal-range-menu') && document.activeElement === range)
      window.location.hash = previousHash
      await until('previous page returns', () => window.location.hash === previousHash &&
        !document.getElementById('journal-range'))

      const playlist = await window.auralis.playlists.create()
      const rowSelector = '[data-sidebar-playlist-key="playlist:' + playlist.id + '"]'
      const row = () => document.querySelector(rowSelector)
      const contextMenu = () => document.querySelector('.sidebar-overlay .collection-context-menu')
      await until('new playlist row loads', () => row())
      row().focus()
      press('ContextMenu')
      await until('playlist menu focus and position', () => visible(contextMenu()) && contextMenu().contains(document.activeElement))
      contextMenu().querySelector('.i-ph-pencil-simple').closest('button').click()
      await until('rename dialog focus', () => document.querySelector('.smart-playlist-dialog input') === document.activeElement &&
        document.querySelector('[data-app-shell-root]').inert)
      const input = document.activeElement
      const playlistName = 'Sidebar smoke playlist'
      input.value = playlistName
      input.dispatchEvent(new Event('input', { bubbles: true }))
      input.closest('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      await until('rename updates the row and returns focus', () => !document.querySelector('.smart-playlist-dialog') &&
        row()?.textContent.includes(playlistName) && document.activeElement === row() &&
        !document.querySelector('[data-app-shell-root]').inert)
      press('ContextMenu')
      await until('playlist delete menu focus', () => visible(contextMenu()) && contextMenu().contains(document.activeElement))
      contextMenu().querySelector('[data-delete-playlist]').click()
      await until('delete confirmation names the playlist', () =>
        contextMenu()?.querySelector('[data-delete-playlist]')?.textContent.includes(playlistName))
      if (!row()) throw new Error('First delete press removed the playlist without confirmation')
      contextMenu().querySelector('[data-delete-playlist]').click()
      await until('delete removes row and restores fallback focus', () => !row() && !contextMenu() && document.activeElement === createButton)
    })()`,
    true,
  )
}
