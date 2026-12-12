import { describe, it, expect } from 'vitest'
import { minuteNumber, buildLiveFeed } from './liveFeed'

describe('minuteNumber', () => {
  it('lit les minutes simples et le temps additionnel', () => {
    expect(minuteNumber("71'")).toBe(71)
    expect(minuteNumber("45'+2'")).toBe(47)
    expect(minuteNumber("90+4'")).toBe(94)
    expect(minuteNumber('MT')).toBe(null)
    expect(minuteNumber(null)).toBe(null)
  })
})

describe('buildLiveFeed', () => {
  const m1 = { id: 1, utcDate: '2026-12-12T14:30:00Z', homeTeam: {}, awayTeam: {} }
  const m2 = { id: 2, utcDate: '2026-12-12T15:00:00Z', homeTeam: {}, awayTeam: {} }
  const espn = {
    1: {
      scorers: [{ name: 'A', minute: "80'", team: 'home' }],
      cards: [
        { name: 'R', minute: "10'", team: 'away', red: true },
        { name: 'Y', minute: "12'", team: 'home', red: false },
      ],
    },
    2: {
      scorers: [
        { name: 'B', minute: "20'", team: 'away' },
        { name: 'T', minute: "120'", team: 'home', shootout: true },
      ],
    },
  }
  it('garde buts et rouges, ignore jaunes et tirs au but, le plus récent en haut', () => {
    const f = buildLiveFeed([m1, m2], espn)
    expect(f.map(x => x.name)).toEqual(['A', 'B', 'R'])
    expect(f[0].kind).toBe('goal')
    expect(f[2].kind).toBe('red')
  })
  it("tient compte de l'heure du coup d'envoi de chaque match", () => {
    // A (14:30 + 80 + 15 pause = 16:05) passe avant B (15:00 + 20 = 15:20)
    const f = buildLiveFeed([m2, m1], espn)
    expect(f[0].name).toBe('A')
  })
  it('sans données ESPN : fil vide', () => {
    expect(buildLiveFeed([m1], {})).toEqual([])
  })
  it("45+2' reste avant la pause", () => {
    const a = { id: 3, utcDate: '2026-12-12T15:00:00Z', homeTeam: {}, awayTeam: {} }
    const b = { id: 4, utcDate: '2026-12-12T15:00:00Z', homeTeam: {}, awayTeam: {} }
    const e = {
      3: { scorers: [{ name: 'X', minute: "45'+2'", team: 'home' }] },
      4: { scorers: [{ name: 'Y', minute: "50'", team: 'home' }] },
    }
    // X à 15:47, Y à 15:00 + 50 + 15 = 16:05 → Y en haut
    expect(buildLiveFeed([a, b], e).map(x => x.name)).toEqual(['Y', 'X'])
  })
  it('clés uniques même pour deux buts identiques', () => {
    const e = {
      1: {
        scorers: [
          { name: 'A', minute: "10'", team: 'home' },
          { name: 'A', minute: "10'", team: 'home' },
        ],
      },
    }
    const keys = buildLiveFeed([{ id: 1, utcDate: '2026-12-12T15:00:00Z' }], e).map(x => x.key)
    expect(new Set(keys).size).toBe(2)
  })
})
