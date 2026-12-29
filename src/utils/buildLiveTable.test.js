import { describe, it, expect } from 'vitest'
import { buildLiveTable } from './standingsLive'

const season = { startDate: '2026-08-01' }
const T = id => ({ id, name: `T${id}` })
let n = 0
const m = (h, a, sh, sa, status = 'FINISHED') => ({
  id: ++n,
  status,
  season,
  homeTeam: T(h),
  awayTeam: T(a),
  score: { fullTime: { home: sh, away: sa } },
})
const row = (id, played, won, draw, lost, gf, ga) => ({
  team: T(id),
  playedGames: played,
  won,
  draw,
  lost,
  points: 3 * won + draw,
  goalsFor: gf,
  goalsAgainst: ga,
  goalDifference: gf - ga,
})
const resolve = t => t.id

// Journée 1 terminée : 1 bat 2 (1-0), 3 bat 4 (2-0)
const finished = [m(1, 2, 1, 0), m(3, 4, 2, 0)]
const official = [
  row(3, 1, 1, 0, 0, 2, 0),
  row(1, 1, 1, 0, 0, 1, 0),
  row(2, 1, 0, 0, 1, 0, 1),
  row(4, 1, 0, 0, 1, 0, 2),
]

describe('buildLiveTable', () => {
  it('recalcule avec le score en cours et donne les places depuis le coup d’envoi', () => {
    // Journée 2 en cours : 2 mène 3-0 contre 3 ; 4 mène 1-0 contre 1
    const live = [m(2, 3, 3, 0, 'IN_PLAY'), m(4, 1, 1, 0, 'PAUSED')]
    const res = buildLiveTable(official, live, [...finished, ...live], resolve)
    // Tous à 3 pts : départage à la différence de buts puis aux buts marqués
    expect(res.rows.map(r => r.team.id)).toEqual([2, 1, 3, 4])
    expect(res.rows[0]).toMatchObject({ position: 1, playedGames: 2, won: 1, lost: 1, points: 3, goalDifference: 2 })
    expect(res.movement.get(2)).toBe(2)
    expect(res.movement.get(1)).toBe(0)
    expect(res.movement.get(3)).toBe(-2)
    expect(res.movement.get(4)).toBe(0)
    expect([...res.liveIds].sort()).toEqual([1, 2, 3, 4])
  })

  it('accepte un classement officiel qui compte déjà le match en cours', () => {
    const live = [m(2, 3, 1, 1, 'IN_PLAY')]
    const off = official.map(r =>
      r.team.id === 2 ? row(2, 2, 0, 1, 1, 1, 2) : r.team.id === 3 ? row(3, 2, 1, 1, 0, 3, 1) : r,
    )
    const res = buildLiveTable(off, live, [...finished, ...live], resolve)
    expect(res).not.toBeNull()
    expect(res.rows.find(r => r.team.id === 3).points).toBe(4)
    expect(res.movement.get(1)).toBe(0)
    expect([...res.liveIds].sort()).toEqual([2, 3])
  })

  it('garde la sanction de points', () => {
    const live = [m(2, 4, 0, 0, 'IN_PLAY')]
    const off = official.map(r => (r.team.id === 1 ? { ...r, points: 2 } : r))
    const res = buildLiveTable(off, live, [...finished, ...live], resolve, r => (r.team.id === 1 ? 1 : 0))
    expect(res.rows.find(r => r.team.id === 1).points).toBe(2)
  })

  it("renonce si les matchs ne collent pas au classement d'une équipe qui ne joue pas", () => {
    const live = [m(2, 4, 0, 0, 'IN_PLAY')]
    expect(buildLiveTable(official, live, [m(3, 4, 2, 0), ...live], resolve)).toBeNull()
  })

  it('renonce si une équipe est introuvable', () => {
    const live = [m(2, 4, 0, 0, 'IN_PLAY')]
    expect(buildLiveTable(official, live, [...finished, ...live], t => (t.id === 3 ? null : t.id))).toBeNull()
  })

  it('rien en direct → null', () => {
    expect(buildLiveTable(official, [], finished, resolve)).toBeNull()
  })
})

describe('buildLiveTable — cas limites', () => {
  it('match déjà terminé côté serveur (autre id) : compté une seule fois', () => {
    const live = [m(2, 4, 1, 0, 'IN_PLAY')]
    const done = { ...live[0], id: 'srv-1', status: 'FINISHED', utcDate: '2026-12-20T20:00:00Z' }
    live[0].utcDate = '2026-12-20T20:00:00Z'
    const off = official.map(r =>
      r.team.id === 2 ? row(2, 2, 1, 0, 1, 1, 1) : r.team.id === 4 ? row(4, 2, 0, 0, 2, 0, 3) : r,
    )
    expect(buildLiveTable(off, live, [...finished, done, ...live], resolve)).toBeNull()
  })

  it('égalité entre deux équipes qui ne jouent pas : ordre officiel conservé', () => {
    // 1 et 3 à 3 pts ; officiel : 1 devant 3 (confrontation directe) malgré une moins bonne diff.
    const off = [row(1, 1, 1, 0, 0, 1, 0), row(3, 1, 1, 0, 0, 2, 0), row(2, 1, 0, 0, 1, 0, 1), row(4, 1, 0, 0, 1, 0, 2)]
    const live = [m(2, 4, 0, 0, 'IN_PLAY')]
    const res = buildLiveTable(off, live, [...finished, ...live], resolve)
    expect(res.rows.slice(0, 2).map(r => r.team.id)).toEqual([1, 3])
    expect(res.liveCount).toBe(1)
  })
})
