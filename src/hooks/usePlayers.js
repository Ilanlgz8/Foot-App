// Fiches joueurs (29/12) : index des effectifs par championnat et fiche d'un joueur, servis par
// api/espn.js (modes `players` / `player`, voir api/_players.js). Cache CDN côté serveur
// (1 jour / 6 h) ; ici React Query garde le résultat pour la session.
import { useQueries, useQuery } from '@tanstack/react-query'
import { translateTeam } from '../data/teamNames'
import { normalizeTeamQuery } from '../utils/teamSearch'

export const PLAYER_INDEX_SLUGS = ['fra.1', 'eng.1', 'esp.1', 'ger.1', 'ita.1', 'fra.2']

async function getJson(url) {
  const r = await fetch(url)
  if (!r.ok) throw new Error(`HTTP ${r.status}`)
  return r.json()
}

const indexQuery = slug => ({
  queryKey: ['playerIndex', slug],
  queryFn: () => getJson(`/api/espn?players=1&slug=${encodeURIComponent(slug)}`),
  staleTime: 12 * 3600 * 1000,
  gcTime: 24 * 3600 * 1000,
  retry: 1,
})

/** Joueurs à plat : { id, name, pos, jersey, age, nat, team:{id,name,logo}, slug } */
function flatten(slug, idx) {
  if (!idx?.players) return []
  return idx.players.map(([id, name, ti, pos, jersey, age, nat]) => {
    const t = idx.teams?.[ti] ?? {}
    return {
      id,
      name,
      nn: normalizeTeamQuery(name), // nom normalisé une fois (recherche à chaque frappe)
      pos,
      jersey,
      age,
      nat,
      slug,
      team: { id: t.id, name: translateTeam(t.name) || t.name, rawName: t.name, logo: t.logo },
    }
  })
}

/** Index de plusieurs championnats (`enabled` : charger seulement quand l'onglet est ouvert). */
export function usePlayerIndexes(slugs = PLAYER_INDEX_SLUGS, enabled = true) {
  // `combine` : résultat mémorisé par React Query (même objet tant que les données ne changent pas),
  // donc la liste aplatie n'est pas recalculée à chaque rendu.
  return useQueries({
    queries: slugs.map(s => ({ ...indexQuery(s), enabled })),
    combine: results => ({
      players: results.flatMap((r, i) => flatten(slugs[i], r.data)),
      isLoading: enabled && results.some(r => r.isLoading),
      isError: results.length > 0 && results.every(r => r.isError),
      isPartial: results.some(r => r.isError) && results.some(r => r.data),
    }),
  })
}

export function usePlayer(id) {
  return useQuery({
    queryKey: ['player', id],
    queryFn: () => getJson(`/api/espn?player=1&id=${encodeURIComponent(id)}`),
    enabled: !!id,
    staleTime: 3 * 3600 * 1000,
    retry: 1,
  })
}
