// Filet de sécurité « mi-temps » de la page du match en direct : pose pausedAt (estimé sur
// l'horloge ESPN gelée au coup de sifflet) si aucun autre écran ne l'a fait. Extrait TEL QUEL de
// MatchHeader (LiveMatchPage.jsx) le 12/12 pour être partagé avec la version ordinateur — voir
// le commentaire détaillé (bug « reprise dans X min » / minute décalée en 2e MT) dans
// LiveMatchPage.jsx, à l'endroit où ce hook est appelé.
import { useEffect } from 'react'
import { getMatchState, trackMatchState } from '../utils/matchStateTracker'
import { parseEspnClock } from '../utils/matchUtils'

export function useHalftimeAnchor(match, isHalftime) {
  useEffect(() => {
    if (!isHalftime) return
    const state = getMatchState(match.id)
    if (state.pausedAt || state.half2Start) return
    const koReference = state.kickoffAt ?? new Date(match.utcDate).getTime()
    const realHalfMins = parseEspnClock(state.espnClock)?.base
    const halfMins = realHalfMins != null && realHalfMins > 0 ? realHalfMins : 47
    const estimatedPausedAt = Math.min(Date.now(), koReference + halfMins * 60_000)
    trackMatchState({ ...match, status: 'PAUSED' }, estimatedPausedAt)
    // match.id sert de proxy stable pour match.utcDate (fixe pour un match
    // donné) — même pattern que MatchCard.jsx/MatchPoster.jsx, voir leur
    // commentaire détaillé : dépendre de `match` en entier redéclencherait
    // cet effet à chaque poll live (nouvel objet à chaque update de score).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isHalftime, match.id])
}
