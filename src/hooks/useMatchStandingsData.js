// Classement d'une compétition tel qu'affiché dans l'onglet Classement d'un match : même
// donnée que la page Classement (useStandings), recalée sur les résultats serveur et les matchs
// en cours (catchUpStandings + reconcileStandings). Extrait TEL QUEL de ClassementTab
// (MatchModal.jsx) le 12/12 pour être partagé avec la version ordinateur.
import { useMemo } from 'react'
import { useStandings } from './useStandings'
import { useTeamForm } from './useTeamForm'
import { useMatches } from './useMatchs'
import { useTodayMatches } from './useTodayMatches'
import { reconcileStandings, catchUpStandings, withServerResults } from '../utils/standingsLive'
import { resolveFdTeamId } from '../utils/matchUtils'

const resolver = (team, ms) => resolveFdTeamId(team, ms, { loose: true, strict: true })

export function useMatchStandingsData(compId) {
  const { standings, groups, loading } = useStandings(compId)
  // delayMs 6_000 (26/07, audit « élimine tous les 429 ») : plafond passé à waitForFdSpacing()
  // (fdSpacingTracker.js) — attente adaptative, 0 ms si useStandings n'a rien tapé de réel.
  const { formMap, compMatches: fdCompMatches } = useTeamForm(compId, 6_000)
  // 06/12 : mêmes résultats serveur que la page Classement (withServerResults, standingsLive.js).
  const { matches: serverToday } = useTodayMatches()
  const formCompMatches = useMemo(
    () => withServerResults(fdCompMatches, serverToday, compId, resolver),
    [fdCompMatches, serverToday, compId],
  )
  // 04/09 : football-data.org intègre le match en cours au classement sans rafraîchir points et
  // V/N/D au même instant ; reconcileStandings remet les deux d'accord pour les équipes qui jouent.
  // Matchs en cours : useMatches(comp, 'SCHEDULED') (ids football-data.org, ceux du classement —
  // le `match` de la page peut venir d'ESPN, ses ids ne correspondraient pas).
  const { matches: compSched } = useMatches(compId, 'SCHEDULED')
  const liveNow = (compSched ?? []).filter(m => m?.status === 'IN_PLAY' || m?.status === 'PAUSED')
  const rows = standings.length
    ? reconcileStandings(catchUpStandings(standings, formCompMatches, resolver), liveNow)
    : []
  return { standings, rows, groups, loading, formMap, formCompMatches }
}
