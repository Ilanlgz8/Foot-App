import { describe, it, expect } from 'vitest'
import { teamHref } from './TeamLink'
import { TEAM_PAGE_COMPS, keyFromSlug } from '../utils/teamSlug'
import { teamIdentityKey } from '../utils/teamSearch'
import { CLUB_FD_COMPS, CLUB_ESPN_COMPS, NATIONAL_COMP_CODES } from '../hooks/useTeamSearch'

describe('liens vers les fiches équipe', () => {
  it('TEAM_PAGE_COMPS = compétitions chargées par la page Fiches', () => {
    expect([...TEAM_PAGE_COMPS].sort()).toEqual([...CLUB_FD_COMPS, ...CLUB_ESPN_COMPS, ...NATIONAL_COMP_CODES].sort())
  })
  it("l'adresse retombe sur la clé exacte de la page Fiches", () => {
    for (const t of [
      { shortName: 'PSG', name: 'Paris Saint-Germain FC' },
      { name: 'Olympique de Marseille' },
      { shortName: 'Atleti', name: 'Club Atlético de Madrid' },
      { name: 'Bodø/Glimt' },
      { shortName: 'Man United', name: 'Manchester United FC' },
    ]) {
      const href = teamHref(t)
      expect(href).toMatch(/^\/equipe\/[a-z0-9-]+$/)
      expect(keyFromSlug(href.slice('/equipe/'.length))).toBe(teamIdentityKey(t))
    }
  })
  it('pas de lien sans équipe', () => {
    expect(teamHref(null)).toBe(null)
  })
})
