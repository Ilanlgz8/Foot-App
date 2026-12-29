// Recherche de joueurs (29/12, page Fiches > Joueurs).
import { normalizeTeamQuery } from './teamSearch'

/** Joueurs dont le nom correspond à la recherche (début d'un mot du nom), les plus proches d'abord. */
export function searchPlayers(players, q, max = 25) {
  const nq = normalizeTeamQuery(q)
  if (nq.length < 2) return []
  const out = []
  for (const p of players) {
    const nn = normalizeTeamQuery(p.name)
    const at = ` ${nn}`.indexOf(` ${nq}`)
    if (at < 0) continue
    out.push({ p, score: (nn === nq ? 0 : 1) + (at === 0 ? 0 : 1) })
  }
  return out
    .sort((a, b) => a.score - b.score || a.p.name.localeCompare(b.p.name))
    .slice(0, max)
    .map(x => x.p)
}
