// Matchs donnés TERMINÉS par la liste du jour (13/12, constat utilisateur sur Lazio–Roma) :
// « Résultats récents » affichait déjà « Terminé » (liste du jour : football-data.org / flux du
// serveur) pendant que le panneau « En direct » montrait encore 90+13' — le suivi en direct attend
// sa propre confirmation de fin, qui peut arriver quelques minutes plus tard. On retient ici les
// matchs que la liste du jour donne FINISHED pour que les listes du direct (shouldShowLiveWidget)
// les retirent aussitôt.
//
// Garde-fous (relecture 13/12) — un faux « terminé » d'ESPN ne doit jamais sortir un match en cours :
//  - jamais avant 105 min après le coup d'envoi (90 min + la mi-temps) ;
//  - score à égalité (une coupe peut partir en prolongation / tirs au but) : seulement après 2 listes
//    de suite qui le donnent terminé ;
//  - une entrée provisoire (vue une seule fois) s'efface si une liste suivante redonne le match en
//    cours ; une entrée confirmée reste (une liste un peu en retard ne la fait pas clignoter).
// Le registre n'est jamais vidé en bloc : une liste incomplète (une compétition en échec) ne doit
// pas faire réapparaître un match déjà fini. Il vit le temps de l'onglet.

const MIN_AFTER_KICKOFF_MS = 105 * 60_000
const finished = new Map() // id → { t, comp, home, away, confirmed, seen }

const name = t => t?.name ?? t?.shortName ?? ''
// Noms comparés sans les sigles courts (SS, AS, FC…) : « SS Lazio » = « Lazio », mais
// « Manchester City » ≠ « Manchester United » (égalité ou préfixe du nom ENTIER, comme clubNameMatch).
const core = n =>
  n
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter(w => w.length > 3 || /^\d+$/.test(w))
    .join(' ')
const sameClub = (ca, cb) => !!ca && !!cb && (ca === cb || ca.startsWith(cb) || cb.startsWith(ca))

export function noteDayList(matches, now = Date.now()) {
  for (const m of matches ?? []) {
    if (!m?.id) continue
    const prev = finished.get(m.id)
    if (m.status !== 'FINISHED') {
      if (prev && !prev.confirmed) finished.delete(m.id)
      continue
    }
    const t = m.utcDate ? new Date(m.utcDate).getTime() : NaN
    if (!Number.isFinite(t) || now - t < MIN_AFTER_KICKOFF_MS) continue
    const h = m.score?.fullTime?.home
    const a = m.score?.fullTime?.away
    const tied = h == null || a == null || h === a
    const seen = (prev?.seen ?? 0) + 1
    finished.set(m.id, {
      t,
      comp: m.competition?.code ?? null,
      home: core(name(m.homeTeam)),
      away: core(name(m.awayTeam)),
      seen,
      confirmed: !tied || seen >= 2,
    })
  }
}

// Même match : même id, ou (ids ESPN / football-data.org différents) même compétition, coup d'envoi
// à ± 6 h et les DEUX équipes reconnues. Seules les entrées confirmées comptent.
export function isOfficiallyFinished(match) {
  if (!match?.id || finished.size === 0) return false
  const byId = finished.get(match.id)
  if (byId) return byId.confirmed
  const t = match.utcDate ? new Date(match.utcDate).getTime() : NaN
  if (!Number.isFinite(t)) return false
  const comp = match.competition?.code ?? null
  const home = core(name(match.homeTeam))
  const away = core(name(match.awayTeam))
  for (const f of finished.values()) {
    if (!f.confirmed || Math.abs(f.t - t) > 6 * 3600_000) continue
    if (comp && f.comp && comp !== f.comp) continue
    if (sameClub(home, f.home) && sameClub(away, f.away)) return true
  }
  return false
}

export function _resetOfficialFinished() {
  finished.clear()
}
