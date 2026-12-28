import { describe, it, expect } from 'vitest'
import { slugifyTeamName, slugFromKey, keyFromSlug, espnTeamSlug } from './teamSlug'
import { teamIdentityKey } from './teamSearch'

describe('teamSlug', () => {
  it('nettoie accents et ponctuation', () => {
    expect(slugifyTeamName('Atlético Madrid')).toBe('atletico-madrid')
    expect(slugifyTeamName('  St. Pauli ')).toBe('st-pauli')
    expect(slugifyTeamName('Bodø/Glimt')).toBe('bodo-glimt')
  })
  it('aller-retour clé ↔ slug', () => {
    expect(slugFromKey('real madrid')).toBe('real-madrid')
    expect(keyFromSlug('real-madrid')).toBe('real madrid')
    expect(keyFromSlug('Real-Madrid')).toBe('real madrid')
  })
  it('slug ESPN = slug de la clé de recherche pour la même équipe ESPN', () => {
    for (const t of [
      { shortDisplayName: 'PSG', name: 'Paris Saint-Germain' },
      { shortDisplayName: 'Marseille', name: 'Marseille' },
      { shortDisplayName: 'Man City', name: 'Manchester City' },
      { shortDisplayName: 'Atlético', name: 'Atlético Madrid' },
      { shortDisplayName: 'Bodø/Glimt', name: 'FK Bodø/Glimt' },
    ]) {
      const key = teamIdentityKey({ shortName: t.shortDisplayName, name: t.name })
      expect(espnTeamSlug(t)).toBe(slugFromKey(key))
    }
  })
})
