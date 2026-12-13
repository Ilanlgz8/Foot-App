// useLiveScoreView — score et minute d'UN match en direct, tels qu'affichés sur une carte.
//
// Extrait TEL QUEL de LiveCard (LiveCardWidget.jsx, 12/12) pour que les cartes de la version
// ordinateur (src/desktop/) affichent exactement la même minute et le même score que les cartes
// du mobile — une seule logique, jamais recopiée (même règle que useMatchOdds).
import { useEffect, useState } from 'react'
import { getMatchState } from '../utils/matchStateTracker'
import { calcMinute, mergeLive, finalScore } from '../utils/matchUtils'

export function useLiveScoreView(match, espn) {
  const matchSt = getMatchState(match.id)
  const isTermine = matchSt.ft === true

  // Ticker : force un re-render toutes les 5s pour que calcMinute() avance
  // en temps réel entre les polls ESPN (interpolation sans limite après background)
  const [, setTick] = useState(0)
  useEffect(() => {
    if (isTermine) return
    const id = setInterval(() => setTick(t => t + 1), 5_000)
    return () => clearInterval(id)
  }, [isTermine])

  const minute = isTermine ? null : calcMinute(match)
  // Reprise : match en pause selon FD.org OU ESPN → déclenche le compte à rebours
  const isHalftime = match.status === 'PAUSED' || matchSt.espnStatus === 'STATUS_HALFTIME'
  // Une seule valeur, utilisée de façon cohérente pour tout ce render — le
  // ticker 5s ci-dessus force le prochain recalcul, pas besoin de plus.
  const pauseElapsed =
    isHalftime && matchSt.pausedAt && !matchSt.half2Start
      ? // eslint-disable-next-line react-hooks/purity
        Date.now() - matchSt.pausedAt
      : null
  const repriseImminente = pauseElapsed != null && pauseElapsed >= 15 * 60_000
  const repriseDans =
    pauseElapsed != null && pauseElapsed < 15 * 60_000
      ? Math.max(1, Math.ceil((15 * 60_000 - pauseElapsed) / 60_000))
      : null
  const fs = finalScore(match.score)
  const hs = mergeLive(espn, 'home', fs.home ?? match.score?.halfTime?.home)
  const as_ = mergeLive(espn, 'away', fs.away ?? match.score?.halfTime?.away)
  const isLive = !isTermine && (match.status === 'IN_PLAY' || match.status === 'PAUSED' || minute !== null)

  return { isTermine, minute, isHalftime, repriseImminente, repriseDans, hs, as_, isLive }
}
