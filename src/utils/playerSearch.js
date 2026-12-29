// Recherche de joueurs (29/12, page Fiches > Joueurs).
import { normalizeTeamQuery } from './teamSearch'

/** Joueurs dont le nom correspond à la recherche (début d'un mot du nom), les plus proches d'abord. */
export function searchPlayers(players, q, max = 25) {
  const nq = normalizeTeamQuery(q)
  if (nq.length < 2) return []
  const out = []
  const seen = new Set()
  for (const p of players) {
    if (seen.has(p.id)) continue // même joueur listé deux fois par ESPN
    const nn = p.nn ?? normalizeTeamQuery(p.name)
    const at = ` ${nn}`.indexOf(` ${nq}`)
    if (at < 0) continue
    seen.add(p.id)
    // On cherche d'habitude un joueur par son nom de famille : correspondance sur le nom
    // (après le prénom) avant celle sur le prénom.
    const words = nn.split(' ')
    const onSurname = words.length > 1 && at > 0
    out.push({ p, score: nn === nq ? 0 : onSurname || words.length === 1 ? 1 : 2 })
  }
  return out
    .sort((a, b) => a.score - b.score || a.p.name.localeCompare(b.p.name))
    .slice(0, max)
    .map(x => x.p)
}
