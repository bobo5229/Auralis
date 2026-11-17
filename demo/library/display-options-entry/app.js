// 独立示例数据；不读取曲库，不写入播放器偏好。
const albums = [
  ['The White Album', 'The Beatles', '1968', '../../playback/palette-comparison/assets/white-album.jpg', 'Dear Prudence', '03:56'],
  ['Abbey Road', 'The Beatles', '1969', '../../playback/palette-comparison/assets/abbey-road.jpg', 'Come Together', '04:19'],
  ['1989', 'Taylor Swift', '2014', '../../playback/palette-comparison/assets/1989.jpg', 'Style', '03:51'],
  ['Melodrama', 'Lorde', '2017', '../../playback/palette-comparison/assets/melodrama.jpg', 'Green Light', '03:54'],
  ['Post', 'Björk', '1995', '../../playback/palette-comparison/assets/post.jpg', 'Army of Me', '03:54'],
  ['Kind of Blue', 'Miles Davis', '1959', '../../playback/palette-comparison/assets/kind-of-blue.jpg', 'So What', '09:22'],
]
const icon = (name) => `<svg aria-hidden="true"><use href="#${name}"></use></svg>`
let currentPage = 'albums'

function render() {
  document.querySelectorAll('.variant').forEach((variant) => {
    const id = variant.dataset.variant
    const preview = variant.querySelector('.app-preview')
    preview.innerHTML = `
      <aside class="sidebar" aria-label="示例侧栏">
        <div class="wordmark">AuralisMusic</div>
        <div class="sidebar-label">资料库</div>
        <div class="nav-item">${icon('search')}搜索</div>
        <div class="nav-item ${currentPage === 'songs' ? 'active' : ''}">${icon('song')}歌曲</div>
        <div class="nav-item ${currentPage === 'albums' ? 'active' : ''}">${icon('album')}专辑</div>
      </aside>
      <div class="page" data-page="${currentPage}">
        <button class="parameter-trigger" title="显示选项" aria-label="显示选项" aria-haspopup="dialog" aria-expanded="false" aria-controls="panel-${id}">${icon('parameters')}</button>
        <div class="page-content"></div>
        <section class="parameter-panel" id="panel-${id}" role="dialog" aria-modal="false" aria-labelledby="title-${id}" hidden>
          <div class="panel-heading"><h3 id="title-${id}">显示选项</h3><button class="panel-close" aria-label="关闭显示选项">${icon('close')}</button></div>
          <label>标题字号<input class="size-input" type="range" min="12" max="18" value="14" /></label>
          <label>标题字重<select class="weight-input"><option value="400">常规</option><option value="500" ${currentPage === 'songs' ? 'selected' : ''}>中等</option><option value="700" ${currentPage === 'albums' ? 'selected' : ''}>粗体</option></select></label>
          <p>仅预览当前一侧；关闭后可继续比较入口外观。</p>
        </section>
      </div>`
    const content = preview.querySelector('.page-content')
    if (currentPage === 'albums') {
      content.innerHTML = `<div class="album-grid">${albums.map(([title, artist, year, image]) => `
        <article class="album-card"><img class="cover" src="${image}" alt="${title} 封面" /><span class="album-title" title="${title}">${title}</span><span class="album-artist">${artist}</span><span class="album-year">${year} 年</span></article>`).join('')}</div>`
    } else {
      content.innerHTML = `<table class="songs-table"><thead><tr><th scope="col">歌曲</th><th scope="col">艺人</th><th scope="col">时长</th></tr></thead><tbody>${albums.map(([, artist, , image, song, time]) => `
        <tr><td><div class="song-cell"><img src="${image}" alt="" /><span title="${song}">${song}</span></div></td><td>${artist}</td><td>${time}</td></tr>`).join('')}</tbody></table>`
    }
    const trigger = preview.querySelector('.parameter-trigger')
    const panel = preview.querySelector('.parameter-panel')
    const closeButton = panel.querySelector('.panel-close')
    trigger.addEventListener('click', () => {
      const opening = panel.hidden
      closePanels(false)
      if (opening) {
        panel.hidden = false
        trigger.setAttribute('aria-expanded', 'true')
        closeButton.focus({ preventScroll: true })
      }
    })
    closeButton.addEventListener('click', () => closePanels(true))
    panel.querySelector('.size-input').addEventListener('input', (event) => {
      content.style.setProperty('--preview-size', `${event.target.value}px`)
    })
    panel.querySelector('.weight-input').addEventListener('change', (event) => {
      content.style.setProperty('--preview-weight', event.target.value)
    })
  })
}

function closePanels(restoreFocus) {
  document.querySelectorAll('.parameter-panel:not([hidden])').forEach((panel) => {
    panel.hidden = true
    const trigger = panel.parentElement.querySelector('.parameter-trigger')
    trigger.setAttribute('aria-expanded', 'false')
    if (restoreFocus) trigger.focus({ preventScroll: true })
  })
}

document.querySelectorAll('[data-page]').forEach((button) => {
  button.addEventListener('click', () => {
    currentPage = button.dataset.page
    document.querySelectorAll('.switch button').forEach((item) => {
      item.setAttribute('aria-pressed', String(item === button))
    })
    render()
  })
})
document.querySelector('#theme').addEventListener('click', (event) => {
  const light = document.documentElement.dataset.theme !== 'light'
  document.documentElement.dataset.theme = light ? 'light' : 'dark'
  event.currentTarget.textContent = light ? '深色预览' : '浅色预览'
  event.currentTarget.setAttribute('aria-pressed', String(light))
})
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && document.querySelector('.parameter-panel:not([hidden])')) {
    event.preventDefault()
    closePanels(true)
  }
})
document.addEventListener('pointerdown', (event) => {
  if (!event.target.closest('.parameter-panel, .parameter-trigger')) closePanels(false)
})
render()
