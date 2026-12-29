import { describe, it, expect } from 'vitest'
import { buildPlayerStats } from './playerStats'
import { playerSlug, idFromPlayerSlug } from './teamSlug'

// Chiffres réels ESPN (29/12/2026) : Esteban Lepaul, Ligue 1
const lepaul = {
  appearances: 11,
  starts: 9,
  minutes: 830,
  totalGoals: 12,
  goalAssists: 2,
  totalShots: 45,
  shotsOnTarget: 23,
  penaltyKickGoals: 5,
  penaltyKickShots: 5,
  totalPasses: 177,
  accuratePasses: 136,
  totalLongBalls: 11,
  accurateLongBalls: 6,
  totalCrosses: 4,
  accurateCrosses: 1,
  shotAssists: 12,
  bigChanceCreated: 4,
  duels: 62,
  duelsWon: 25,
  totalTackles: 4,
  effectiveTackles: 2,
  interceptions: 2,
  recoveries: 13,
  foulsCommitted: 5,
  foulsSuffered: 6,
  yellowCards: 2,
}
const find = (s, title, label) => s.sections.find(x => x.title === title).items.find(i => i.label === label)

describe('buildPlayerStats', () => {
  it('attaquant : pourcentages recalculés à partir des nombres', () => {
    const s = buildPlayerStats({ detail: lepaul }, 'F')
    expect(s.key.map(k => k.v)).toEqual([11, 12, 2, 830])
    expect(find(s, 'Attaque', 'Tirs cadrés')).toMatchObject({ a: 23, b: 45, pct: 51 })
    expect(find(s, 'Attaque', 'Tirs transformés en but').pct).toBe(27)
    expect(s.sections[0].aside).toBe('1,30 buts / 90 min')
    expect(find(s, 'Passes', 'Passes réussies').pct).toBe(77)
    expect(find(s, 'Duels & défense', 'Duels gagnés').pct).toBe(40)
  })

  it('gardien : arrêts / (arrêts + buts encaissés), pas le savePct d’ESPN', () => {
    const s = buildPlayerStats(
      {
        detail: {
          appearances: 9,
          starts: 9,
          minutes: 810,
          saves: 29,
          goalsConceded: 15,
          cleanSheet: 2,
          totalPasses: 284,
          accuratePasses: 240,
        },
      },
      'G',
    )
    expect(find(s, 'Gardien', 'Tirs arrêtés')).toMatchObject({ a: 29, b: 44, pct: 66 })
    expect(s.sections.some(x => x.title === 'Duels & défense')).toBe(false)
  })

  it('pas de barre quand il n’y a rien à diviser', () => {
    const s = buildPlayerStats({ detail: { appearances: 1, minutes: 10 } }, 'D')
    expect(s.sections.flatMap(x => x.items).filter(i => i.type === 'bar')).toEqual([])
  })

  it('coupe nationale : stats de base seulement', () => {
    const s = buildPlayerStats(
      { basic: { starts: 2, totalGoals: 1, totalShots: 4, shotsOnTarget: 3 }, detail: null },
      'F',
    )
    expect(s.detailed).toBe(false)
    expect(find(s, 'Attaque', 'Tirs cadrés').pct).toBe(75)
  })

  it('adresse joueur', () => {
    expect(playerSlug('Esteban Lepaul', '323850')).toBe('esteban-lepaul-323850')
    expect(idFromPlayerSlug('esteban-lepaul-323850')).toBe('323850')
    expect(idFromPlayerSlug('nimporte')).toBeNull()
  })
})

describe('sumComps (« Toutes »)', () => {
  it('additionne les stats de base de toutes les compétitions et donne buts + passes D.', async () => {
    const { sumComps, buildPlayerStats } = await import('./playerStats')
    const all = sumComps([
      { slug: 'fra.1', basic: { totalGoals: 12, goalAssists: 2, starts: 9, totalShots: 45, shotsOnTarget: 23 } },
      {
        slug: 'fra.coupe_de_france',
        basic: { totalGoals: 3, goalAssists: 0, starts: 1, totalShots: 6, shotsOnTarget: 5 },
      },
      { slug: 'uefa.europa', basic: { totalGoals: 1, goalAssists: 1, starts: 4, totalShots: 8 } },
    ])
    expect(all.basic).toMatchObject({ totalGoals: 16, goalAssists: 3, starts: 14, totalShots: 59 })
    expect(all.basic.shotsOnTarget).toBeUndefined() // absent d'une compétition : pas de total faux
    const s = buildPlayerStats(all, 'F')
    expect(s.key.find(k => k.l === 'Buts + passes D.').v).toBe(19)
  })
})
