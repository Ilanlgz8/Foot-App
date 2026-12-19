import { describe, it, expect, beforeEach, vi } from 'vitest'

// Doublons ESPN / football-data.org dans le suivi du direct (19/12).
const espn = (over = {}) => ({
  id: 'espn-PL-740001',
  utcDate: '2026-12-19T15:00:00Z',
  homeTeam: { name: 'Bournemouth' },
  awayTeam: { name: 'Coventry' },
  competition: { code: 'PL' },
  score: { fullTime: { home: 1, away: 1 } },
  ...over,
})
const fd = (over = {}) => ({
  id: 551234,
  utcDate: '2026-12-19T15:00:00Z',
  homeTeam: { name: 'AFC Bournemouth' },
  awayTeam: { name: 'Coventry City FC' },
  competition: { code: 'PL' },
  score: { fullTime: { home: 1, away: 0 } },
  ...over,
})

async function freshTracker(saved) {
  vi.resetModules()
  localStorage.clear()
  if (saved) localStorage.setItem('foot_live_v2', JSON.stringify(saved))
  return import('./liveTracker.js')
}

describe('liveTracker — un seul exemplaire par match réel', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-19T16:50:00Z'))
  })

  it("la copie FD.org d'un match déjà suivi via ESPN est ignorée", async () => {
    const t = await freshTracker()
    t.markLive(espn())
    t.markLive(fd())
    const live = t.getLiveMatches()
    expect(live).toHaveLength(1)
    expect(live[0].id).toBe('espn-PL-740001')
  })

  it("l'entrée ESPN remplace une copie FD.org déjà enregistrée", async () => {
    const t = await freshTracker()
    t.markLive(fd())
    t.markLive(espn())
    expect(t.getLiveMatches().map(m => m.id)).toEqual(['espn-PL-740001'])
  })

  it('pas de « Débute » en double pour un match déjà suivi', async () => {
    const t = await freshTracker()
    t.markLive(espn())
    t.markPendingKickoff(fd())
    expect(t.getLiveMatches()).toHaveLength(1)
  })

  it('nettoie les doublons déjà enregistrés sur le téléphone au chargement', async () => {
    const ts = Date.now() - 60_000
    const t = await freshTracker({
      551234: { match: { ...fd(), status: 'IN_PLAY' }, ts },
      'espn-PL-740001': { match: { ...espn(), status: 'IN_PLAY' }, ts: ts - 1000 },
    })
    expect(t.getLiveMatches().map(m => m.id)).toEqual(['espn-PL-740001'])
  })

  it('deux matchs différents restent tous les deux', async () => {
    const t = await freshTracker()
    t.markLive(espn())
    t.markLive(espn({ id: 'espn-PL-740002', homeTeam: { name: 'Leeds' }, awayTeam: { name: 'Fulham' } }))
    expect(t.getLiveMatches()).toHaveLength(2)
  })

  it('deux matchs différents à la même heure ne sont jamais fusionnés (noms proches)', async () => {
    const t = await freshTracker()
    t.markLive(
      espn({
        id: 'espn-BL1-1',
        competition: { code: 'BL1' },
        homeTeam: { name: 'Borussia Dortmund' },
        awayTeam: { name: 'Bayer Leverkusen' },
      }),
    )
    t.markLive(
      fd({
        id: 9001,
        competition: { code: 'BL1' },
        homeTeam: { name: 'Borussia Mönchengladbach' },
        awayTeam: { name: 'FC Bayern München' },
      }),
    )
    expect(t.getLiveMatches()).toHaveLength(2)
  })

  it('une copie FD.org ne revient pas « en direct » après la fin du match ESPN', async () => {
    const t = await freshTracker()
    t.markLive(espn())
    t.markEnded('espn-PL-740001')
    t.markLive(fd())
    expect(t.getLiveMatches()).toHaveLength(0)
  })
})

describe('sameClub', () => {
  it('reconnaît les variantes ESPN / football-data.org', async () => {
    const { sameClub } = await freshTracker()
    expect(sameClub('Bournemouth', 'AFC Bournemouth')).toBe(true)
    expect(sameClub('Hull', 'Hull City AFC')).toBe(true)
    expect(sameClub('Man. City', 'Manchester City FC')).toBe(true)
    expect(sameClub('Espanyol', 'RCD Espanyol de Barcelona')).toBe(true)
    expect(sameClub('Valencia', 'Valencia CF')).toBe(true)
  })
  it('ne confond pas deux clubs qui partagent un mot', async () => {
    const { sameClub } = await freshTracker()
    expect(sameClub('Real Madrid', 'Real Betis')).toBe(false)
    expect(sameClub('Manchester City', 'Manchester United FC')).toBe(false)
    expect(sameClub('Borussia Dortmund', 'Borussia Mönchengladbach')).toBe(false)
    expect(sameClub('Stade Rennais', 'Stade Brestois 29')).toBe(false)
    expect(sameClub('Inter Milan', 'Inter Miami')).toBe(false)
  })
})
