import { describe, it, expect, vi } from 'vitest'
import { overRateLimit } from './_rateLimit.js'

describe('overRateLimit (en mémoire)', () => {
  it('laisse passer jusqu’à la limite puis refuse, et repart à zéro après la fenêtre', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-21T10:00:00Z'))
    const key = 'test:ip-1'
    for (let i = 0; i < 3; i++) expect(overRateLimit(key, 3, 60)).toBe(false)
    expect(overRateLimit(key, 3, 60)).toBe(true)
    vi.setSystemTime(new Date('2026-12-21T10:01:01Z'))
    expect(overRateLimit(key, 3, 60)).toBe(false)
    vi.useRealTimers()
  })
  it('compte chaque IP séparément', () => {
    expect(overRateLimit('test:a', 1, 60)).toBe(false)
    expect(overRateLimit('test:b', 1, 60)).toBe(false)
    expect(overRateLimit('test:a', 1, 60)).toBe(true)
  })
})
