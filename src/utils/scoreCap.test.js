import { describe, expect, it } from 'vitest'
import { mergeLive, nextScoreCap } from './matchUtils'

const T = 1_000_000

describe('but annulé (VAR) : nextScoreCap + mergeLive', () => {
  it('ESPN retire le but : son score fait foi malgré football-data.org en retard', () => {
    const cap = nextScoreCap(null, 2, 1, T)
    expect(cap).toEqual({ value: 1, at: T })
    expect(mergeLive({ away: 1, awayCap: cap }, 'away', 2, T + 30_000)).toBe(1)
  })
  it('sans annulation : le plus grand des deux, comme avant (ESPN en retard)', () => {
    expect(mergeLive({ home: 1, homeCap: null }, 'home', 2, T)).toBe(2)
    expect(mergeLive({ home: 3 }, 'home', 2, T)).toBe(3)
    expect(mergeLive(null, 'home', 2, T)).toBe(2)
    expect(mergeLive({ home: 1 }, 'home', null, T)).toBe(1)
  })
  it('nouveau but après l annulation : le plafond saute', () => {
    const cap = nextScoreCap(null, 2, 1, T)
    expect(nextScoreCap(cap, 1, 2, T + 60_000)).toBeNull()
  })
  it('le plafond tient tant que le score ne bouge pas, puis expire après 10 min', () => {
    const cap = nextScoreCap(null, 2, 1, T)
    expect(nextScoreCap(cap, 1, 1, T + 60_000)).toBe(cap)
    expect(nextScoreCap(cap, 1, 1, T + 11 * 60_000)).toBeNull()
    expect(mergeLive({ away: 1, awayCap: cap }, 'away', 2, T + 11 * 60_000)).toBe(2)
  })
})
