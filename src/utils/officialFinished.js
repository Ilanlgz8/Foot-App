// Matchs donnés TERMINÉS par la liste du jour (13/12, constat utilisateur sur Lazio–Roma) :
// « Résultats récents » affichait déjà « Terminé » (liste du jour : football-data.org / flux du
// serveur) pendant que le panneau « En direct » montrait encore 90+13' — le suivi en direct attend
// sa propre confirmation de fin, qui peut arriver quelques minutes plus tard. On retient ici les
// matchs que la liste du jour donne FINISHED pour que les listes du direct les retirent aussitôt.
// Remplacé à chaque nouvelle liste : un match qui n'y est plus FINISHED (faux « final » corrigé)
// redevient affichable.
import { isDuplicateMatch } from './dayUtils'

const finished = new Map() // id → { id, utcDate, homeTeam, awayTeam }

export function noteDayList(matches) {
  for (const m of matches ?? []) {
    if (!m?.id) continue
    if (m.status === 'FINISHED')
      finished.set(m.id, { id: m.id, utcDate: m.utcDate, homeTeam: m.homeTeam, awayTeam: m.awayTeam })
    else finished.delete(m.id)
  }
}

// Même match (id, ou mêmes équipes à ±24 h : ids ESPN et football-data.org différents).
export function isOfficiallyFinished(match) {
  if (!match?.id || finished.size === 0) return false
  return isDuplicateMatch(match, [...finished.values()])
}

export function _resetOfficialFinished() {
  finished.clear()
}
