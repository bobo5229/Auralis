import { describe, expect, it, onTestFinished, vi } from 'vitest'

vi.mock('vue-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('vue-router')>()
  return { ...actual, createWebHashHistory: actual.createMemoryHistory }
})

vi.mock('@renderer/features/library/pages/LibraryPage.vue', () => ({
  default: { name: 'LibraryPage', render: () => null },
}))

vi.mock('@renderer/features/archive/pages/ArchivePage.vue', () => ({
  default: { name: 'ArchivePage', render: () => null },
}))

import { router } from './index'
import { routeLoaders } from './routeComponentLoaders'

describe('default route', () => {
  it.each([
    ['2025', '/archive?year=2025'],
    ['1899', '/archive'],
  ])('redirects the retired annual summary for %s without a router warning', async (year, path) => {
    const warn = vi.spyOn(console, 'warn')
    onTestFinished(() => {
      warn.mockRestore()
    })

    await router.push(`/archive/summary/${year}`)

    expect(router.currentRoute.value.name).toBe('archive')
    expect(router.currentRoute.value.fullPath).toBe(path)
    expect(warn).not.toHaveBeenCalled()
  })

  it('registers recently added as a fixed route using its standalone page loader', () => {
    const recentAdded = router.resolve('/recent-added')
    expect(recentAdded.name).toBe('recent-added')
    expect(recentAdded.matched[0]?.components?.default).toBe(routeLoaders.recentAdded)
  })

  it('redirects the root path to the songs page', async () => {
    await router.push('/')
    expect(router.currentRoute.value.name).toBe('library')
    expect(router.currentRoute.value.fullPath).toBe('/songs')
  })

  it('redirects the retired settings page to the songs page', async () => {
    await router.push('/settings')
    expect(router.currentRoute.value.name).toBe('library')
    expect(router.currentRoute.value.fullPath).toBe('/songs')
  })

  it('keeps the archive route and redirects the legacy Mac entry to it', async () => {
    await router.push('/archive')
    expect(router.currentRoute.value.name).toBe('archive')
    expect(router.currentRoute.value.fullPath).toBe('/archive')

    await router.push('/archive/mac')
    expect(router.currentRoute.value.name).toBe('archive')
    expect(router.currentRoute.value.fullPath).toBe('/archive')
  })
})
