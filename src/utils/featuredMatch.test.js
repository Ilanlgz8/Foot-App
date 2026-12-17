import { describe, it, expect } from 'vitest'
import { featuredFirst } from './featuredMatch'

const m = (id, home, away, status = 'TIMED') => ({ id, status, homeTeam: { name: home }, awayTeam: { name: away } })

describe('featuredFirst', () => {
  it("met l'affiche des plus grosses équipes en premier, le reste dans l'ordre", () => {
    const list = [m(1, 'Cádiz', 'Sporting Gijón'), m(2, 'FC Barcelona', 'Real Madrid'), m(3, 'FC Andorra', 'Tenerife')]
    expect(featuredFirst(list).map(x => x.id)).toEqual([2, 1, 3])
  })
  it('à égalité, garde le premier (le plus tôt)', () => {
    const list = [m(1, 'Cádiz', 'Sporting Gijón'), m(2, 'FC Andorra', 'Tenerife')]
    expect(featuredFirst(list).map(x => x.id)).toEqual([1, 2])
  })
  it('liste vide ou un seul match : inchangée', () => {
    expect(featuredFirst([])).toEqual([])
    expect(featuredFirst(undefined)).toEqual([])
  })
})
