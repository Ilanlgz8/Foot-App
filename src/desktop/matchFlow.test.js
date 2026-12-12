import { describe, it, expect } from 'vitest'
import { buildMatchFlow } from './matchFlow'

const scorers = [
  { name: 'Welbeck', minute: "18'", team: 'home' },
  { name: 'Jiménez', minute: "45'+2'", team: 'away' },
  { name: 'Iwobi', minute: "58'", team: 'away' },
]
const cards = [{ name: 'Bassey', minute: "66'", team: 'away', red: true }]
const subs = [{ side: 'home', minute: "60'", in: { shortName: 'Mitoma' }, out: { shortName: 'Adingra' } }]

describe('buildMatchFlow', () => {
  it('ordre chronologique inversé, mi-temps et coup d’envoi, score après chaque but', () => {
    const f = buildMatchFlow({ scorers, cards, subs, hs: 1, as_: 2, minute: "70'" })
    expect(f.map(x => x.minute)).toEqual(["66'", "60'", "58'", 'MT', "45'+2'", "18'", "0'"])
    expect(f.find(x => x.title === 'Iwobi').score).toBe('1-2')
    expect(f.find(x => x.title === 'Jiménez').score).toBe('1-1')
    expect(f.find(x => x.key === 'ht').score).toBe('1-1')
  })
  it('pas de score si la liste des buteurs ne couvre pas le score', () => {
    const f = buildMatchFlow({ scorers, hs: 2, as_: 2, minute: "70'" })
    expect(f.some(x => x.score)).toBe(false)
  })
  it('pas de ligne mi-temps en 1re période (temps additionnel compris)', () => {
    const f = buildMatchFlow({ scorers: [], hs: 0, as_: 0, minute: "45'+2'" })
    expect(f.some(x => x.key === 'ht')).toBe(false)
  })
  it('mi-temps affichée pendant la pause', () => {
    const f = buildMatchFlow({ scorers: [], hs: 0, as_: 0, minute: 'MT', isHalftime: true })
    expect(f.some(x => x.key === 'ht')).toBe(true)
  })
  it('mi-temps gardée en prolongation / après la fin (libellé sans chiffre)', () => {
    const f = buildMatchFlow({ scorers: [], hs: 0, as_: 0, minute: 'Prolongation', pastHalf: true })
    expect(f.some(x => x.key === 'ht')).toBe(true)
  })
})
