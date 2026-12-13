// Matchs donnés TERMINÉS par la liste du jour (13/12, constat utilisateur sur Lazio–Roma) :
// « Résultats récents » affichait déjà « Terminé » (liste du jour : football-data.org / flux du
// serveur) pendant que le panneau « En direct » montrait encore 90+13' — le suivi en direct attend
// sa propre confirmation de fin, qui peut arriver quelques minutes plus tard. On retient ici les
// matchs que la liste du jour donne FINISHED pour que les listes du direct les retirent aussitôt.
// Remplacé à chaque nouvelle liste : un match qui n'y est plus FINISHED (faux « final » corrigé)
// redevient affichable.

const finished = new Map() // id → { id, utcDate, competition, homeTeam, awayTeam }

export function noteDayList(matches) {
  for (const m of matches ?? []) {
    if (!m?.id) continue
    if (m.status === 'FINISHED')
      finished.set(m.id, {
        id: m.id,
        utcDate: m.utcDate,
        competition: m.competition,
        homeTeam: m.homeTeam,
        awayTeam: m.awayTeam,
      })
    else finished.delete(m.id)
  }
}

// Même match : même id, ou (ids ESPN / football-data.org différents) même compétition, coup d'envoi
// à ± 6 h et les DEUX équipes reconnues. Noms comparés sans les sigles courts (SS, AS, FC…) :
// « SS Lazio » = « Lazio », mais « Manchester City » ≠ « Manchester United » (égalité ou préfixe
// du nom ENTIER, comme clubNameMatch).
const name = t => t?.name ?? t?.shortName ?? ''
const core = n =>
  n
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter(w => w.length > 3 || /^\d+$/.test(w))
    .join(' ')
function sameClub(a, b) {
  const ca = core(a),
    cb = core(b)
  if (!ca || !cb) return false
  return ca === cb || ca.startsWith(cb) || cb.startsWith(ca)
}
function sameMatch(a, b) {
  if (a.id === b.id) return true
  const ta = a.utcDate ? new Date(a.utcDate).getTime() : NaN
  const tb = b.utcDate ? new Date(b.utcDate).getTime() : NaN
  if (!Number.isFinite(ta) || !Number.isFinite(tb) || Math.abs(ta - tb) > 6 * 3600_000) return false
  if (a.competition?.code && b.competition?.code && a.competition.code !== b.competition.code) return false
  return sameClub(name(a.homeTeam), name(b.homeTeam)) && sameClub(name(a.awayTeam), name(b.awayTeam))
}

export function isOfficiallyFinished(match) {
  if (!match?.id || finished.size === 0) return false
  for (const f of finished.values()) if (sameMatch(match, f)) return true
  return false
}

export function _resetOfficialFinished() {
  finished.clear()
}
