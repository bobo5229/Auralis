const tracks = [
  { title: 'Green Light', artist: 'Lorde', artwork: 'melodrama' },
  { title: 'So What', artist: 'Miles Davis', artwork: 'kind-of-blue' },
  { title: 'Come Together', artist: 'The Beatles', artwork: 'abbey-road' },
  { title: 'Liability', artist: 'Lorde', artwork: 'melodrama' },
]
const navigation = [
  ['search', '搜索'],
  ['song', '歌曲'],
  ['albums', '专辑'],
  ['history', '最近入库'],
  ['archive', '聆听档案'],
]
const initial = () => ({
  selected: 1,
  current: 0,
  playing: true,
  nav: 'song',
  category: '全部',
  density: '标准',
})
let state = initial()
let menu = null
let menuTrigger = null
const svg = (id, cls = '') => `<svg class="${cls}" aria-hidden="true"><use href="#${id}"/></svg>`
const artwork = (track) => `../../playback/palette-comparison/assets/${track.artwork}.jpg`
const copy = (track) =>
  `<span class="song-copy"><span class="song-title">${track.title}</span><span class="song-artist">${track.artist}</span></span>`
const root = document.querySelector('#comparison')

root.innerHTML = ['current', 'proposed']
  .map(
    (variant) => `
  <section class="variant ${variant}" aria-labelledby="${variant}-title">
    <header class="variant-heading"><h2 id="${variant}-title">${variant === 'current' ? '当前规则' : '建议方案'}</h2><p>${variant === 'current' ? '实色 / 浅底 / 描边并存' : '同类选择一致，状态各司其职'}</p></header>
    <div class="window">
      <div class="window-bar"><i></i><i></i><i></i><span>Auralis</span></div>
      <div class="workspace">
        <nav class="sidebar" aria-label="${variant === 'current' ? '当前' : '建议'}侧栏演示"><div class="brand">Auralis</div>
          ${navigation.map(([id, label]) => `<button class="nav-item" data-nav="${id}">${svg(id)}<span>${label}</span></button>`).join('')}
          <p class="nav-label">我的歌单</p><button class="nav-item" data-nav="evening">晚间聆听</button><button class="nav-item" data-nav="favorites">常听的歌</button>
        </nav>
        <div class="content">
          <div class="section-label"><h3>歌曲</h3><span>播放第 1 首 · 选中第 2 首</span></div>
          <div class="track-list" role="listbox" aria-label="歌曲选择演示">
            ${tracks.map((track, index) => `<div class="row" role="option" data-track="${index}" tabindex="-1"><i class="selection-mark" aria-hidden="true"></i><span class="row-index"><span class="number">${String(index + 1).padStart(2, '0')}</span>${svg('bars')}</span><img src="${artwork(track)}" alt=""/>${copy(track)}<button class="more" tabindex="-1" aria-label="${track.title} 的菜单">${svg('more')}</button></div>`).join('')}
          </div>
          <section class="search-section" aria-label="搜索结果样式演示"><div class="section-label"><h3>搜索结果</h3><span>同一首歌 · 同一种选择</span></div>
            <div class="categories" role="group" aria-label="搜索分类">${['全部', '歌曲', '专辑'].map((label) => `<button class="category" data-category="${label}">${label}</button>`).join('')}</div>
            <div class="cards">${tracks
              .slice(0, 2)
              .map(
                (track, index) =>
                  `<button class="song-card" data-card="${index}" title="${track.title} — ${track.artist}"><img src="${artwork(track)}" alt=""/>${copy(track)}${svg('check', 'card-check')}</button>`,
              )
              .join('')}</div>
            <p class="category-empty" hidden>此处仅演示歌曲卡片，选择「歌曲」可继续对比。</p>
          </section>
          <div class="settings"><span class="settings-label">控件密度</span><div class="segmented" role="group" aria-label="分段选择样式演示">${['紧凑', '标准', '宽松'].map((label) => `<button data-density="${label}">${label}</button>`).join('')}</div></div>
        </div>
      </div>
      <div class="mini-player"><img alt=""/><span class="player-copy"></span><span class="player-note">模拟播放状态</span><button class="transport"></button></div>
    </div>
    <p class="variant-note">${variant === 'current' ? '歌曲选择较淡，搜索选择是外描边；分类悬停与选中相同。<br>按现有 CSS 规则复现，用于比较，不是应用截图。' : '<strong>柔和底色确认选择，小标记补充识别。</strong><br>焦点描边专用于键盘；分段控件保留凸起结构。'}</p>
  </section>`,
  )
  .join('')

function sync() {
  document
    .querySelectorAll('[data-nav]')
    .forEach((el) =>
      el.setAttribute('aria-current', el.dataset.nav === state.nav ? 'page' : 'false'),
    )
  document.querySelectorAll('[data-track]').forEach((el) => {
    const id = Number(el.dataset.track)
    el.setAttribute('aria-selected', String(id === state.selected))
    el.setAttribute(
      'aria-label',
      `${tracks[id].title} — ${tracks[id].artist}${id === state.current ? '，当前播放曲目' : ''}`,
    )
    el.dataset.playing = String(id === state.current)
    el.querySelector('.row-index use').setAttribute('href', state.playing ? '#bars' : '#pause')
    el.tabIndex = id === state.selected ? 0 : -1
  })
  document
    .querySelectorAll('[data-card]')
    .forEach((el) =>
      el.setAttribute('aria-pressed', String(Number(el.dataset.card) === state.selected)),
    )
  document
    .querySelectorAll('[data-category]')
    .forEach((el) =>
      el.setAttribute('aria-pressed', String(el.dataset.category === state.category)),
    )
  document
    .querySelectorAll('[data-density]')
    .forEach((el) => el.setAttribute('aria-pressed', String(el.dataset.density === state.density)))
  document.querySelectorAll('.cards').forEach((el) => (el.hidden = state.category === '专辑'))
  document
    .querySelectorAll('.category-empty')
    .forEach((el) => (el.hidden = state.category !== '专辑'))
  document
    .querySelectorAll('.content > .section-label span')
    .forEach(
      (el) =>
        (el.textContent = `${state.playing ? '播放' : '暂停'}第 ${state.current + 1} 首 · 选中第 ${state.selected + 1} 首`),
    )
  document.querySelectorAll('.mini-player').forEach((el) => {
    el.querySelector('img').src = artwork(tracks[state.current])
    el.querySelector('.player-copy').innerHTML = copy(tracks[state.current])
    el.querySelector('.transport').innerHTML = svg(state.playing ? 'pause' : 'play')
    el.querySelector('.transport').setAttribute(
      'aria-label',
      state.playing ? '暂停模拟播放' : '继续模拟播放',
    )
  })
}
function play(id) {
  state.current = id
  state.playing = true
  sync()
}
function closeMenu(restore = false) {
  menu?.remove()
  menu = null
  document
    .querySelectorAll('.context-target')
    .forEach((el) => el.classList.remove('context-target'))
  if (restore) menuTrigger?.focus()
  menuTrigger = null
}
function openMenu(row, trigger, x, y) {
  closeMenu()
  menuTrigger = trigger
  const id = Number(row.dataset.track)
  document
    .querySelectorAll(`[data-track="${id}"]`)
    .forEach((el) => el.classList.add('context-target'))
  menu = document.createElement('div')
  menu.className = 'demo-menu'
  menu.setAttribute('role', 'menu')
  menu.setAttribute('aria-label', `${tracks[id].title} 的操作`)
  menu.innerHTML =
    '<button role="menuitem" data-command="play">播放这首歌</button><button role="menuitem" data-command="select">选中这首歌</button>'
  document.body.append(menu)
  menu.style.left = `${Math.max(8, Math.min(x, innerWidth - menu.offsetWidth - 8))}px`
  menu.style.top = `${Math.max(8, Math.min(y, innerHeight - menu.offsetHeight - 8))}px`
  menu.addEventListener('click', (event) => {
    const command = event.target.closest('[data-command]')?.dataset.command
    if (!command) return
    if (command === 'play') play(id)
    else {
      state.selected = id
      sync()
    }
    closeMenu(true)
  })
  menu.addEventListener('keydown', (event) => {
    const options = [...menu.querySelectorAll('button')]
    const current = options.indexOf(document.activeElement)
    if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      event.preventDefault()
      options[
        event.key === 'Home'
          ? 0
          : event.key === 'End'
            ? options.length - 1
            : (current + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length
      ].focus()
    }
    if (event.key === 'Tab') closeMenu(true)
  })
  menu.querySelector('button').focus()
}
root.addEventListener('click', (event) => {
  const target = event.target.closest('button,[data-track]')
  if (!target) return
  if (target.matches('.more')) {
    const rect = target.getBoundingClientRect()
    openMenu(target.closest('.row'), target, rect.right, rect.bottom)
    return
  }
  closeMenu()
  if (target.dataset.nav) {
    state.nav = target.dataset.nav
    document.querySelector('#announcement').textContent = '已更新侧栏选中样式；演示内容保持不变。'
  }
  if (target.dataset.track !== undefined) state.selected = Number(target.dataset.track)
  if (target.dataset.card !== undefined) state.selected = Number(target.dataset.card)
  if (target.dataset.category) state.category = target.dataset.category
  if (target.dataset.density) {
    state.density = target.dataset.density
    document.querySelector('#announcement').textContent = '已更新分段控件选中样式；这是样式演示。'
  }
  if (target.matches('.transport')) state.playing = !state.playing
  sync()
})
root.addEventListener('dblclick', (event) => {
  if (event.target.closest('.more')) return
  const target = event.target.closest('[data-track],[data-card]')
  if (target) play(Number(target.dataset.track ?? target.dataset.card))
})
root.addEventListener('contextmenu', (event) => {
  const row = event.target.closest('.row')
  if (row) {
    event.preventDefault()
    openMenu(row, row, event.clientX, event.clientY)
  }
})
root.addEventListener('keydown', (event) => {
  const row = event.target.closest('.row')
  if (!row || event.target.closest('.more')) return
  const id = Number(row.dataset.track)
  if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
    event.preventDefault()
    const r = row.getBoundingClientRect()
    openMenu(row, row, r.right - 180, r.bottom)
    return
  }
  if (['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) {
    event.preventDefault()
    state.selected =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? tracks.length - 1
          : Math.max(0, Math.min(tracks.length - 1, id + (event.key === 'ArrowDown' ? 1 : -1)))
    sync()
    row.parentElement.querySelector(`[data-track="${state.selected}"]`).focus()
  }
  if (event.key === 'Enter') {
    event.preventDefault()
    play(id)
  }
  if (event.key === ' ') {
    event.preventDefault()
    state.selected = id
    sync()
  }
})
document.addEventListener('pointerdown', (event) => {
  if (menu && !menu.contains(event.target)) closeMenu()
})
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && menu) {
    event.preventDefault()
    closeMenu(true)
  }
})
window.addEventListener('resize', () => closeMenu())
window.addEventListener('scroll', () => closeMenu(), true)
document.querySelector('#theme').addEventListener('click', (event) => {
  const light = document.documentElement.dataset.theme !== 'light'
  document.documentElement.dataset.theme = light ? 'light' : 'dark'
  event.currentTarget.textContent = light ? '深色预览' : '浅色预览'
  event.currentTarget.setAttribute('aria-pressed', String(light))
})
document.querySelector('#reset').addEventListener('click', () => {
  closeMenu()
  state = initial()
  sync()
})
sync()
