import { describe, it, expect } from 'vitest'
import { matchSeo } from './routeMeta'

const base = {
  id: 'espn-FL1-401876500',
  utcDate: '2027-01-03T19:45:00Z',
  competition: { code: 'FL1', name: 'Ligue 1' },
  homeTeam: { name: 'Lens', shortName: 'Lens' },
  awayTeam: { name: 'Paris Saint-Germain', shortName: 'PSG' },
}

describe('matchSeo', () => {
  it('avant-match : équipes, compétition, jour et heure de Paris', () => {
    const s = matchSeo({ ...base, status: 'TIMED' })
    expect(s.title).toMatch(/^Lens – .+ : compos, cotes et score en direct \| StatFootix$/)
    expect(s.description).toContain('dimanche 3 janvier à 20:45')
  })
  it('match terminé : score dans le titre', () => {
    const s = matchSeo({ ...base, status: 'FINISHED', score: { fullTime: { home: 1, away: 2 } } })
    expect(s.title).toMatch(/^Lens 1-2 .+ : résumé, buteurs et stats/)
  })
  it('page de direct', () => {
    expect(matchSeo({ ...base, status: 'IN_PLAY' }, { live: true }).title).toContain('en direct : score live')
  })
  it('rien sans les deux équipes', () => {
    expect(matchSeo({ ...base, awayTeam: null })).toBeNull()
  })
})

describe('teamSeo', () => {
  it('titre et description de la fiche équipe', async () => {
    const { teamSeo } = await import('./routeMeta')
    const s = teamSeo({ displayName: 'Paris SG' })
    expect(s.title).toBe('Paris SG : calendrier, résultats et classement | StatFootix')
    expect(s.description).toMatch(/^Paris SG : prochains matchs/)
    expect(teamSeo({})).toBeNull()
  })
})
