/**
 * standingsLive — remet d'accord les compteurs V/N/D avec les points, quand un
 * match de l'équipe est en cours.
 *
 * CONSTAT (04/09, utilisateur) : "j'ai remarqué les points changer, mais par
 * exemple même si l'équipe gagne ça comptait comme un nul dans le compteur de
 * matchs nuls, alors que les points sont comptabilisés quand l'équipe est en
 * train de gagner. Et si jamais il y a match nul, ça met -1 au compteur de
 * matchs gagnés et +1 au compteur de nuls."
 *
 * Ce que fait football-data.org : pendant un match en direct, il l'intègre
 * DÉJÀ au classement — matchs joués, points, et victoire/nul/défaite selon le
 * score du moment. Vérifié en direct pendant PSG-Monaco (PSG menait 1-0) :
 * V1 N2 D0 5pts, ce qui est parfaitement cohérent (3x1 + 2 = 5).
 *
 * Mais ces valeurs ne sont pas toutes rafraîchies au même instant chez eux :
 * il existe des fenêtres où les points ont déjà bougé et pas encore les
 * compteurs, ce qui donne exactement la ligne décrite — des points de victoire
 * avec un nul de plus au compteur. Je n'ai pas pu reproduire cet état à la
 * demande (leurs données étaient cohérentes au moment du diagnostic), mais il
 * est parfaitement identifiable : dans un championnat à 3 points la victoire,
 * une ligne saine vérifie TOUJOURS `points === 3 × victoires + nuls`.
 *
 * D'où cette correction, volontairement minimale :
 *   • elle ne se déclenche QUE si cette égalité est rompue ET que l'équipe a un
 *     match en cours — donc jamais sur une ligne saine, jamais hors match ;
 *   • elle fait confiance aux POINTS (l'utilisateur les a vus justes) et
 *     réaligne les compteurs ;
 *   • l'écart de points suffit à savoir dans quelle case le match en cours a
 *     été rangé à tort, sans rien avoir à deviner :
 *       comptabilisé comme nul alors que l'équipe mène    → écart +2
 *       comptabilisé comme défaite alors que l'équipe mène → écart +3
 *       comptabilisé comme défaite alors que c'est nul     → écart +1
 *       comptabilisé comme victoire alors que c'est nul    → écart -2
 *       comptabilisé comme victoire alors que l'équipe perd → écart -3
 *       comptabilisé comme nul alors que l'équipe perd      → écart -1
 *     Tout autre écart n'est pas explicable par un seul match mal rangé : on
 *     ne touche à rien plutôt que d'inventer une correction.
 */

/** 'W' | 'D' | 'L' — issue actuelle du match en cours, du point de vue de l'équipe. */
export function liveOutcomeFor(match, teamId) {
  if (!match || teamId == null) return null
  const h = match.score?.fullTime?.home
  const a = match.score?.fullTime?.away
  if (h == null || a == null) return null
  const chezSoi = match.homeTeam?.id === teamId
  const dehors = match.awayTeam?.id === teamId
  if (!chezSoi && !dehors) return null
  const pour = chezSoi ? h : a
  const contre = chezSoi ? a : h
  if (pour > contre) return 'W'
  if (pour < contre) return 'L'
  return 'D'
}

/** Points rapportés par une issue, barème standard des 5 grands championnats. */
const POINTS = { W: 3, D: 1, L: 0 }

/**
 * @param {object} row      ligne de classement football-data.org
 * @param {'W'|'D'|'L'|null} outcome  issue du match en cours de cette équipe
 * @returns {object} la ligne, corrigée si nécessaire (même référence sinon)
 */
export function reconcileRow(row, outcome) {
  if (row == null || !outcome) return row
  const { won, draw, lost, points } = row
  if ([won, draw, lost, points].some(v => typeof v !== 'number')) return row

  const ecart = points - (3 * won + draw)
  if (ecart === 0) return row // ligne saine : on n'y touche pas

  // Dans quelle case le match en cours a-t-il été rangé, d'après l'écart ?
  const rangeDans = Object.keys(POINTS).find(issue => POINTS[outcome] - POINTS[issue] === ecart)
  // Écart inexplicable par un seul match mal rangé (pénalité de points,
  // barème différent, données franchement cassées) : on ne corrige rien.
  if (!rangeDans || rangeDans === outcome) return row

  const compteur = { W: won, D: draw, L: lost }
  // La case erronée doit bien contenir au moins ce match, sinon la déduction
  // est fausse et on s'abstient.
  if (compteur[rangeDans] < 1) return row

  compteur[rangeDans] -= 1
  compteur[outcome] += 1
  return { ...row, won: compteur.W, draw: compteur.D, lost: compteur.L, _liveReconciled: true }
}

/**
 * Applique la correction à tout un tableau.
 * @param {Array}  rows          lignes de classement
 * @param {Array}  liveMatches   matchs en cours (référentiel d'ID football-data)
 */
export function reconcileStandings(rows, liveMatches) {
  if (!rows?.length || !liveMatches?.length) return rows
  return rows.map(row => {
    const id = row?.team?.id
    if (id == null) return row
    const match = liveMatches.find(m => m?.homeTeam?.id === id || m?.awayTeam?.id === id)
    return match ? reconcileRow(row, liveOutcomeFor(match, id)) : row
  })
}

/**
 * catchUpStandings — rattrape un classement football-data.org EN RETARD sur les résultats.
 *
 * CONSTAT (09/11, utilisateur) : « une équipe a une victoire dans la forme récente mais zéro
 * victoire dans la colonne ». Vérifié sur les données de l'app : Málaga 12 matchs / 0 V au
 * classement alors que les matchs football-data.org en comptent 13 dont 1 victoire ;
 * M'gladbach 9 matchs / 1 V au classement contre 10 / 2 V dans les matchs. Le classement
 * football-data.org est mis à jour avec du retard (plusieurs heures) après la fin d'une
 * journée, alors que la liste des matchs, d'où vient la forme, est déjà à jour.
 *
 * Correction : pour chaque équipe dont le nombre de matchs de championnat TERMINÉS (saison
 * en cours) dépasse `playedGames`, les derniers matchs manquants sont ajoutés à sa ligne
 * (V/N/D, buts, points, différence). Limité à 3 matchs manquants : au-delà, les deux sources
 * ne parlent pas de la même chose et on ne touche à rien. Puis reclassement par points ;
 * à égalité, l'ordre d'origine (règles de départage du championnat) est conservé entre deux
 * lignes non modifiées, sinon différence de buts puis buts marqués.
 * Les équipes en plein match ne sont pas concernées : football-data.org compte déjà le match
 * en cours au classement, il y a alors autant (ou plus) de matchs joués que de matchs terminés.
 *
 * @param {object[]} rows         lignes de classement ({ position, team, playedGames, won, draw, lost, points, goalsFor, goalsAgainst, goalDifference })
 * @param {object[]} compMatches  matchs football-data.org du championnat (useTeamForm)
 * @param {(team, matches) => any} resolveId  id football-data.org d'une ligne (ou null)
 */
export function catchUpStandings(rows, compMatches, resolveId) {
  if (!rows?.length || !compMatches?.length) return rows
  const latest = compMatches.reduce(
    (acc, m) => (m.season?.startDate && m.season.startDate > acc ? m.season.startDate : acc),
    '',
  )
  const league = compMatches.filter(
    m =>
      m.status === 'FINISHED' &&
      !m.isCup &&
      (!latest || m.season?.startDate === latest) &&
      Number.isInteger(m.score?.fullTime?.home) &&
      Number.isInteger(m.score?.fullTime?.away),
  )
  if (!league.length) return rows
  const byTeam = new Map()
  for (const m of [...league].sort((a, b) => Date.parse(a.utcDate) - Date.parse(b.utcDate))) {
    for (const id of [m.homeTeam?.id, m.awayTeam?.id]) {
      if (id == null) continue
      if (!byTeam.has(id)) byTeam.set(id, [])
      byTeam.get(id).push(m)
    }
  }
  let changed = false
  const updated = rows.map((row, idx) => {
    const base = { ...row, _idx: idx }
    if ([row.playedGames, row.won, row.draw, row.lost, row.points].some(v => typeof v !== 'number')) return base
    const fdId = resolveId(row.team, league)
    if (fdId == null) return base
    const played = byTeam.get(fdId) ?? []
    const missing = played.length - row.playedGames
    if (missing <= 0 || missing > 3) return base
    let { won, draw, lost, points, playedGames } = row
    let gf = row.goalsFor ?? 0
    let ga = row.goalsAgainst ?? 0
    for (const m of played.slice(-missing)) {
      const home = m.homeTeam.id === fdId
      const f = home ? m.score.fullTime.home : m.score.fullTime.away
      const a = home ? m.score.fullTime.away : m.score.fullTime.home
      gf += f
      ga += a
      playedGames += 1
      if (f > a) {
        won += 1
        points += 3
      } else if (f === a) {
        draw += 1
        points += 1
      } else {
        lost += 1
      }
    }
    changed = true
    return {
      ...base,
      playedGames,
      won,
      draw,
      lost,
      points,
      goalsFor: gf,
      goalsAgainst: ga,
      goalDifference: gf - ga,
      _caughtUp: true,
    }
  })
  if (!changed) return rows
  updated.sort(
    (a, b) =>
      b.points - a.points ||
      (a._caughtUp || b._caughtUp
        ? (b.goalDifference ?? 0) - (a.goalDifference ?? 0) || (b.goalsFor ?? 0) - (a.goalsFor ?? 0) || a._idx - b._idx
        : a._idx - b._idx),
  )
  return updated.map((r, i) => {
    const { _idx, ...rest } = r
    void _idx
    return { ...rest, position: i + 1 }
  })
}

/**
 * withServerResults — ajoute aux matchs football-data.org d'un championnat les résultats TERMINÉS que
 * le serveur connaît déjà (flux du Worker, matchs du jour : ESPN) mais que football-data.org n'a pas
 * encore notés terminés.
 *
 * CONSTAT (06/12, utilisateur) : « le classement se met à jour, mais la forme récente un peu plus
 * tard ». La forme (et le rattrapage catchUpStandings) ne lisaient que les matchs football-data.org,
 * mis à jour avec retard. Avec cette fusion, forme et classement bougent dès la fin de match confirmée.
 * Équipes ramenées aux ids football-data.org par le NOM (resolveFdTeamId strict : les ids ESPN et
 * football-data.org peuvent coïncider) ; un match déjà présent (même paire d'équipes à moins de 6 h)
 * n'est jamais ajouté deux fois. Rien d'inventé : seulement des matchs terminés avec un score.
 */
export function withServerResults(compMatches, serverMatches, compCode, resolveId) {
  if (!compMatches?.length || !serverMatches?.length || !compCode) return compMatches
  const latest = compMatches.reduce(
    (acc, m) => (m.season?.startDate && m.season.startDate > acc ? m.season.startDate : acc),
    '',
  )
  const latestSeason = compMatches.find(m => m.season?.startDate === latest)?.season ?? null
  const extra = []
  for (const s of serverMatches) {
    if (s?.status !== 'FINISHED' || s.isCup || s.competition?.code !== compCode) continue
    const hs = s.score?.fullTime?.home,
      as = s.score?.fullTime?.away
    if (!Number.isInteger(hs) || !Number.isInteger(as)) continue
    const st = Date.parse(s.utcDate)
    if (!Number.isFinite(st)) continue
    const h = resolveId(s.homeTeam, compMatches)
    const a = resolveId(s.awayTeam, compMatches)
    if (h == null || a == null || h === a) continue
    const known = compMatches.find(
      m => m.homeTeam?.id === h && m.awayTeam?.id === a && Math.abs(Date.parse(m.utcDate) - st) <= 6 * 3600_000,
    )
    if (known?.status === 'FINISHED') continue
    extra.push({
      known,
      add: {
        ...(known ?? {}),
        id: known?.id ?? `srv-${s.id}`,
        utcDate: known?.utcDate ?? s.utcDate,
        status: 'FINISHED',
        isCup: false,
        season: known?.season ?? latestSeason,
        homeTeam: known?.homeTeam ?? { ...s.homeTeam, id: h },
        awayTeam: known?.awayTeam ?? { ...s.awayTeam, id: a },
        score: { ...(known?.score ?? {}), fullTime: { home: hs, away: as } },
        _fromServer: true,
      },
    })
  }
  if (!extra.length) return compMatches
  const replaced = new Set(extra.map(e => e.known).filter(Boolean))
  return [...compMatches.filter(m => !replaced.has(m)), ...extra.map(e => e.add)]
}

/**
 * buildLiveTable — classement EN DIRECT (28/12, demande utilisateur : « le classement en direct
 * pendant les matchs », version B choisie : lignes des équipes qui jouent teintées, flèches depuis
 * le coup d'envoi).
 *
 * Le classement football-data.org compte le match en cours, mais n'est rafraîchi que toutes les
 * 5 min et pas forcément avec le même score que la liste des matchs (2 min) : impossible de savoir
 * de façon sûre quel score il a pris en compte. Ici tout est donc RECOMPTÉ à partir des matchs :
 *   • classement « au coup d'envoi » = matchs de championnat terminés de la saison (+ sanctions
 *     connues, pointCorrections.js) ;
 *   • classement « en direct » = le même + le score actuel des matchs en cours.
 * Garde-fou : pour chaque équipe qui ne joue pas, le recomptage doit retomber exactement sur ses
 * matchs joués et ses points officiels ; pour une équipe qui joue, ses matchs joués officiels
 * doivent valoir les terminés ou les terminés + 1. Sinon (données en retard, ids non résolus) :
 * null → l'app garde le classement officiel, sans flèches de direct. Jamais de chiffres inventés.
 *
 * À égalité de points, de différence et de buts marqués : ordre officiel (critères propres au
 * championnat, ex. confrontations directes).
 *
 * @param {object[]} rows         classement officiel (après catchUpStandings, AVANT reconcileStandings)
 * @param {object[]} liveMatches  matchs en cours (IN_PLAY/PAUSED), mêmes ids que `matches`
 * @param {object[]} matches      matchs de la compétition (terminés au moins)
 * @param {(team) => any} resolveId  id d'une ligne dans `matches` (ou null)
 * @param {(row) => number} [deduction]  points retirés à une ligne (sanction), 0 par défaut
 * @returns {{ rows: object[], movement: Map, liveIds: Set, liveCount: number } | null}
 */
export function buildLiveTable(rows, liveMatches, matches, resolveId, deduction = () => 0) {
  if (!rows?.length || !liveMatches?.length || !matches?.length) return null
  const idOf = rows.map(r => resolveId(r.team))
  if (idOf.some(id => id == null)) return null
  const inTable = new Set(idOf)
  const latest = matches.reduce(
    (acc, m) => (m.season?.startDate && m.season.startDate > acc ? m.season.startDate : acc),
    '',
  )
  const scoreOf = m => {
    const h = m?.score?.fullTime?.home
    const a = m?.score?.fullTime?.away
    return Number.isInteger(h) && Number.isInteger(a) ? { h, a } : null
  }
  const league = m =>
    !m.isCup &&
    (!latest || !m.season?.startDate || m.season.startDate === latest) &&
    inTable.has(m.homeTeam?.id) &&
    inTable.has(m.awayTeam?.id) &&
    scoreOf(m)
  const finishedAll = matches.filter(m => m.status === 'FINISHED' && league(m))
  // Match déjà donné terminé par une autre source (le serveur sait avant football-data.org, sous
  // un autre id) : c'est un match terminé, pas en cours — sinon il compterait deux fois.
  const sameGame = (a, b) =>
    a.homeTeam.id === b.homeTeam.id &&
    a.awayTeam.id === b.awayTeam.id &&
    Math.abs(Date.parse(a.utcDate) - Date.parse(b.utcDate)) <= 6 * 3600 * 1000
  const live = liveMatches.filter(
    m => (m.status === 'IN_PLAY' || m.status === 'PAUSED') && league(m) && !finishedAll.some(f => sameGame(f, m)),
  )
  if (!live.length) return null
  const liveSet = new Set(live.map(m => m.id))
  const finished = finishedAll.filter(m => !liveSet.has(m.id))

  const blank = () => ({ played: 0, won: 0, draw: 0, lost: 0, gf: 0, ga: 0 })
  const add = (s, f, a) => {
    s.played++
    s.gf += f
    s.ga += a
    if (f > a) s.won++
    else if (f === a) s.draw++
    else s.lost++
  }
  const base = new Map()
  const get = (map, id) => {
    if (!map.has(id)) map.set(id, blank())
    return map.get(id)
  }
  const seen = new Set()
  for (const m of finished) {
    if (seen.has(m.id)) continue
    seen.add(m.id)
    const { h, a } = scoreOf(m)
    add(get(base, m.homeTeam.id), h, a)
    add(get(base, m.awayTeam.id), a, h)
  }
  const liveStats = new Map()
  for (const m of live) {
    const { h, a } = scoreOf(m)
    for (const [id, f, ag] of [
      [m.homeTeam.id, h, a],
      [m.awayTeam.id, a, h],
    ]) {
      if (liveStats.has(id)) return null // une équipe dans deux matchs en cours : données incohérentes
      const s = blank()
      add(s, f, ag)
      liveStats.set(id, s)
    }
  }

  const pts = s => 3 * s.won + s.draw
  const table = rows.map((row, idx) => {
    const id = idOf[idx]
    const b = base.get(id) ?? blank()
    const l = liveStats.get(id)
    const ded = deduction(row) || 0
    return { row, idx, id, b, l, ded }
  })
  // Garde-fou : le recomptage doit coller au classement officiel.
  for (const t of table) {
    const { row, b, l, ded } = t
    if (typeof row.playedGames !== 'number') return null
    if (l) {
      if (row.playedGames !== b.played && row.playedGames !== b.played + 1) return null
    } else if (row.playedGames !== b.played || (typeof row.points === 'number' && row.points !== pts(b) - ded)) {
      return null
    }
  }

  const rankBy = key => {
    const order = [...table].sort((x, y) => {
      const sx = key(x),
        sy = key(y)
      if (sy.points !== sx.points) return sy.points - sx.points
      // Égalité entre deux équipes qui ne jouent pas : ordre officiel (confrontations directes en
      // Liga/Serie A…). Si l'une joue : différence de buts puis buts marqués.
      if (x.l || y.l) {
        const byGd = sy.gf - sy.ga - (sx.gf - sx.ga)
        if (byGd) return byGd
        if (sy.gf !== sx.gf) return sy.gf - sx.gf
      }
      return x.idx - y.idx
    })
    return order
  }
  const statsNow = t => {
    const s = t.l
      ? {
          played: t.b.played + 1,
          won: t.b.won + t.l.won,
          draw: t.b.draw + t.l.draw,
          lost: t.b.lost + t.l.lost,
          gf: t.b.gf + t.l.gf,
          ga: t.b.ga + t.l.ga,
        }
      : t.b
    return { ...s, points: pts(s) - t.ded }
  }
  const statsPre = t => ({ ...t.b, points: pts(t.b) - t.ded })

  const nowOrder = rankBy(statsNow)
  const preOrder = rankBy(statsPre)
  const preRank = new Map(preOrder.map((t, i) => [t.idx, i + 1]))
  const movement = new Map()
  const liveIds = new Set()
  const outRows = nowOrder.map((t, i) => {
    const s = statsNow(t)
    movement.set(t.row.team.id, preRank.get(t.idx) - (i + 1))
    if (t.l) liveIds.add(t.row.team.id)
    return {
      ...t.row,
      position: i + 1,
      playedGames: s.played,
      won: s.won,
      draw: s.draw,
      lost: s.lost,
      points: s.points,
      goalsFor: s.gf,
      goalsAgainst: s.ga,
      goalDifference: s.gf - s.ga,
    }
  })
  return { rows: outRows, movement, liveIds, liveCount: live.length }
}
