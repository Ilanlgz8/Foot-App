import { describe, it, expect } from 'vitest'
import { applyPointCorrections } from './pointCorrections'

// Classement Ligue 1 du 27/12/2026 tel que publié par football-data.org / ESPN (OM à 27, sans le
// retrait de la DNCG du 17/12).
const row = (position, name, won, draw, lost, extra = {}) => ({
  position,
  team: { name, shortName: name },
  playedGames: won + draw + lost,
  won,
  draw,
  lost,
  points: 3 * won + draw,
  ...extra,
})
const table = () => [
  row(1, 'Paris Saint-Germain', 11, 2, 1),
  row(2, 'Olympique de Marseille', 9, 0, 5),
  row(3, 'Paris FC', 7, 3, 4),
  row(4, 'Olympique Lyonnais', 7, 2, 5),
]
const DEC_27 = Date.parse('2026-12-27T12:00:00Z')

describe('applyPointCorrections', () => {
  it("retire le point de l'OM en Ligue 1 (football-data.org et slug ESPN)", () => {
    for (const comp of ['FL1', 'fra.1']) {
      const out = applyPointCorrections(comp, { table: table(), groups: [] }, DEC_27)
      const om = out.table.find(r => r.team.name.includes('Marseille'))
      expect(om.points).toBe(26)
      expect(om.position).toBe(2)
      expect(out.table.map(r => r.points)).toEqual([35, 26, 24, 23])
    }
  })

  it('ne retire rien une 2e fois si la source a déjà appliqué la sanction', () => {
    const t = table()
    t[1].points = 26
    const out = applyPointCorrections('FL1', { table: t, groups: [] }, DEC_27)
    expect(out.table[1].points).toBe(26)
  })

  it('ne touche à rien si le total de la source est inattendu', () => {
    const t = table()
    t[1].points = 25
    expect(applyPointCorrections('FL1', { table: t, groups: [] }, DEC_27).table[1].points).toBe(25)
  })

  it('reclasse si le retrait fait passer derrière une équipe (égalité : différence de buts)', () => {
    const t = [
      row(1, 'Marseille', 8, 0, 6, { goalDifference: 2 }),
      row(2, 'Nice', 7, 3, 4, { goalDifference: 5 }),
      row(3, 'Lens', 7, 2, 5, { goalDifference: 6 }),
    ]
    // OM 24, Nice 24, Lens 23 → OM 23 : Nice (24), puis Lens devant l'OM à 23 (diff. +6 contre +2)
    const out = applyPointCorrections('FL1', { table: t, groups: [] }, DEC_27)
    expect(out.table.map(r => [r.team.name, r.points, r.position])).toEqual([
      ['Nice', 24, 1],
      ['Lens', 23, 2],
      ['Marseille', 23, 3],
    ])
  })

  it('sans effet avant la décision, après la saison ou dans une autre compétition', () => {
    expect(applyPointCorrections('FL1', { table: table() }, Date.parse('2026-12-10')).table[1].points).toBe(27)
    expect(applyPointCorrections('FL1', { table: table() }, Date.parse('2027-08-01')).table[1].points).toBe(27)
    expect(applyPointCorrections('CL', { table: table() }, DEC_27).table[1].points).toBe(27)
  })
})
