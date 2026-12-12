// Lecture du classement partagé (même cache que la page Classement) pour la version ordinateur.
import { useStandings } from '../hooks/useStandings'
import { NO_STANDINGS_COMPS } from '../data/competitions'
import { translateTeam } from '../data/teamNames'

const norm = s =>
  translateTeam(s ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()

// Ligne d'une équipe dans un classement : même id, sinon même nom (le classement peut venir
// d'ESPN, aux ids différents de football-data.org).
export function findRow(rows, team) {
  if (!team || !rows?.length) return null
  const byId = rows.find(r => r.team?.id != null && String(r.team.id) === String(team.id))
  if (byId && norm(byId.team?.name) === norm(team.name)) return byId
  const n = [norm(team.shortName), norm(team.name)].filter(Boolean)
  return rows.find(r => n.includes(norm(r.team?.shortName)) || n.includes(norm(r.team?.name))) ?? null
}

// Classement de la compétition d'un match (ou rien pour une coupe / une compétition sans classement).
export function useMatchStandings(match) {
  const code = match?.competition?.code ?? null
  const ok = !!code && !match?.isCup && !NO_STANDINGS_COMPS.has(code)
  const { standings } = useStandings(ok ? code : null)
  return ok ? standings : []
}
