import { expect, it } from 'vitest'
import { createPlaybackDataOwner } from './playbackDataOwner'

function track(id: number) {
  return {
    id,
    title: 'Song',
    artist: 'Artist',
    album: 'Album',
    albumArtist: 'Artist',
    durationSeconds: 180,
    artworkCacheKey: null,
  }
}

it('reuses a fully frozen catalog without visiting its tracks again', () => {
  let visits = 0
  const catalog = new Proxy(
    Object.freeze(Array.from({ length: 10000 }, (_, i) => Object.freeze(track(i)))),
    {
      get(target, key, receiver) {
        if (typeof key === 'string' && /^\d+$/.test(key)) visits++
        return Reflect.get(target, key, receiver)
      },
    },
  )
  const owner = createPlaybackDataOwner()
  const first = owner.queue(catalog)
  expect(visits).toBeGreaterThanOrEqual(catalog.length)
  visits = 0
  expect(owner.queue(catalog)).toBe(first)
  expect(visits).toBe(0)
})

it('detects mutable track changes inside a shallow-frozen queue', () => {
  const mutable = track(2)
  const catalog = Object.freeze([Object.freeze(track(1)), mutable])
  const owner = createPlaybackDataOwner()
  const before = owner.queue(catalog)
  mutable.title = 'Updated'
  const after = owner.queue(catalog)
  expect(after[0]).toBe(before[0])
  expect(before[1].title).toBe('Song')
  expect(after[1].title).toBe('Updated')
})

it('detects reordering a mutable array containing frozen tracks', () => {
  const catalog = [Object.freeze(track(1)), Object.freeze(track(2))]
  const owner = createPlaybackDataOwner()
  const before = owner.queue(catalog)
  catalog.reverse()
  const after = owner.queue(catalog)
  expect(after[0]).toBe(before[1])
  expect(after[1]).toBe(before[0])
})
