// Ordre d'un bloc de championnat replié (17/12, demande utilisateur) : l'affiche en premier, c'est-à-dire
// le match des plus grosses équipes (bigTeamScore, même barème que le match du jour) ; à égalité, un
// match en direct, puis le plus tôt. Les autres gardent leur ordre d'origine.
import { bigTeamScore } from './matchDuJour'

const LIVE = new Set(['IN_PLAY', 'PAUSED', 'LIVE'])

export function featuredFirst(matches) {
  const list = matches ?? []
  if (list.length < 2) return list
  let best = 0
  list.forEach((m, i) => {
    const b = list[best]
    const d = bigTeamScore(m) - bigTeamScore(b)
    if (d > 0) best = i
    else if (d === 0 && LIVE.has(m.status) && !LIVE.has(b.status)) best = i
  })
  return [list[best], ...list.filter((_, i) => i !== best)]
}
