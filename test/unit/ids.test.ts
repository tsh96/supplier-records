import { afterEach, describe, expect, it, vi } from 'vitest'
import { newId } from '../../shared/ids.ts'

const UUID_V4 = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/

describe('newId', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('makes a UUID', () => {
    expect(newId()).toMatch(UUID_V4)
  })

  it('makes different UUIDs where the browser has no randomUUID, as over plain HTTP', () => {
    const { crypto } = globalThis
    vi.stubGlobal('crypto', {
      getRandomValues: (array: Uint8Array<ArrayBuffer>) => crypto.getRandomValues(array),
    })
    const ids = Array.from({ length: 200 }, newId)
    for (const id of ids)
      expect(id).toMatch(UUID_V4)
    expect(new Set(ids).size).toBe(ids.length)
  })
})
