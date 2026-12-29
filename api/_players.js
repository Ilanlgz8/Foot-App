// Fiches joueurs (29/12, demande utilisateur : « une belle page pour les joueurs », stats en nombre ET
// en pourcentage). Source : API ESPN publique sans clé (la même que le reste de l'app), vérifiée le
// 29/12 sur L1, PL, Liga, Serie A, Bundesliga, LDC et Ligue 2.
//   • overview  site.web.api.espn.com/…/soccer/all/athletes/{id}/overview
//       → compétitions de la saison + stats de base (titularisations, buts, passes D., tirs, cartons…)
//   • core      sports.core.api.espn.com/v2/…/leagues/{slug}/seasons/{an}/types/1/athletes/{id}/statistics
//       → stats détaillées (minutes, passes, duels, tacles, arrêts…) — championnats et coupes
//         d'Europe seulement (les coupes nationales répondent 404 : stats de base seulement)
//   • rosters   site.api.espn.com/…/soccer/{slug}/teams/{teamId}/roster → index des joueurs
// Aucun Redis : tout passe par le cache CDN de Vercel (index 1 jour, fiche 6 h).
// Fichier préfixé « _ » : Vercel n'en fait pas une fonction (12/12 déjà utilisées).
import { espnGetJson } from './_espnHttp.js'

const CORE = 'https://sports.core.api.espn.com/v2/sports/soccer/leagues'
const SITE = 'https://site.api.espn.com/apis/site/v2/sports/soccer'

/** Championnats dont on indexe les effectifs (recherche de joueurs, onglet Effectif). */
export const PLAYER_INDEX_SLUGS = ['fra.1', 'eng.1', 'esp.1', 'ger.1', 'ita.1', 'fra.2']

/** Compétitions affichées sur une fiche joueur (nom français). */
const COMP_NAMES = {
  'fra.1': 'Ligue 1',
  'fra.2': 'Ligue 2',
  'eng.1': 'Premier League',
  'esp.1': 'LaLiga',
  'ger.1': 'Bundesliga',
  'ita.1': 'Serie A',
  'uefa.champions': 'Ligue des champions',
  'uefa.europa': 'Ligue Europa',
  'uefa.europa.conf': 'Ligue Conférence',
  'fra.coupe_de_france': 'Coupe de France',
  'esp.copa_del_rey': 'Coupe du Roi',
  'eng.fa': 'FA Cup',
  'eng.league_cup': 'Coupe de la Ligue anglaise',
  'ger.dfb_pokal': 'Coupe d’Allemagne',
  'ita.coppa_italia': 'Coupe d’Italie',
  'uefa.nations': 'Ligue des nations',
  'uefa.euro': 'Euro',
  'fifa.world': 'Coupe du monde',
  'caf.nations': 'CAN',
}

const NATIONAL = new Set(['uefa.nations', 'uefa.euro', 'fifa.world', 'caf.nations'])

/** Saison ESPN en cours : 2026 = 2026-27 (bascule en juillet). */
export function currentSeasonYear(now = new Date()) {
  return now.getUTCMonth() >= 6 ? now.getUTCFullYear() : now.getUTCFullYear() - 1
}

const POS = { Goalkeeper: 'G', Defender: 'D', Midfielder: 'M', Forward: 'F' }
function posLetter(p) {
  if (!p) return null
  if (POS[p.name]) return POS[p.name]
  if (POS[p.displayName]) return POS[p.displayName]
  const a = String(p.abbreviation || '').toUpperCase()
  if (a === 'G' || a === 'GK') return 'G'
  if (['D', 'CB', 'LB', 'RB', 'CD-L', 'CD-R', 'LWB', 'RWB'].includes(a)) return 'D'
  if (a.startsWith('M') || a.includes('M')) return 'M'
  if (a.startsWith('F') || a === 'ST' || a.includes('W') || a.includes('F')) return 'F'
  return null
}

// Stats détaillées gardées (le reste est soit inutile, soit faux pour un joueur : ESPN met dans
// la fiche d'un joueur des chiffres de l'ÉQUIPE quand il est sur le terrain — goalDifference,
// cleanSheet d'un joueur de champ, attemptsInBox/OutBox qui dépassent ses propres tirs —, vérifié
// le 29/12 sur Lepaul : 45 tirs mais 74 « attemptsInBox »).
const DETAIL_KEYS = [
  'appearances',
  'starts',
  'subIns',
  'minutes',
  'totalGoals',
  'goalAssists',
  'totalShots',
  'shotsOnTarget',
  'penaltyKickGoals',
  'penaltyKickShots',
  'touchesInOppBox',
  'totalPasses',
  'accuratePasses',
  'totalLongBalls',
  'accurateLongBalls',
  'totalCrosses',
  'accurateCrosses',
  'shotAssists',
  'bigChanceCreated',
  'duels',
  'duelsWon',
  'totalTackles',
  'effectiveTackles',
  'interceptions',
  'recoveries',
  'foulsCommitted',
  'foulsSuffered',
  'yellowCards',
  'redCards',
  'offsides',
  // gardiens
  'saves',
  'goalsConceded',
  'cleanSheet',
  'punches',
  'crossesCaught',
]

function pickDetail(json) {
  const out = {}
  for (const c of json?.splits?.categories ?? []) {
    for (const s of c.stats ?? []) {
      if (!DETAIL_KEYS.includes(s.name) || typeof s.value !== 'number' || !Number.isFinite(s.value)) continue
      // Même nom dans deux catégories (rare) : on garde le premier.
      if (!(s.name in out)) out[s.name] = s.value
    }
  }
  return Object.keys(out).length ? out : null
}

const idFromRef = ref => String(ref || '').match(/\/(\d+)(?:\?|$)/)?.[1] ?? null

/** Index des joueurs d'un championnat : { teams:[{id,name,logo}], players:[[id,nom,iÉquipe,poste,numéro,âge,nationalité]] }. */
export async function buildPlayerIndex(slug) {
  const t = await espnGetJson(`${SITE}/${slug}/teams`)
  const teams = (t.json?.sports?.[0]?.leagues?.[0]?.teams ?? []).map(x => x.team).filter(x => x?.id)
  if (!teams.length) return null
  const rosters = await Promise.all(teams.map(tm => espnGetJson(`${SITE}/${slug}/teams/${tm.id}/roster`)))
  const players = []
  let failed = 0
  rosters.forEach((r, ti) => {
    if (!r.ok) failed++
    for (const a of r.json?.athletes ?? []) {
      // Jeunes du centre de formation listés par ESPN sans numéro ni âge : écartés.
      if (!a?.id || !a.displayName || !a.jersey || a.age == null) continue
      players.push([a.id, a.displayName, ti, posLetter(a.position), String(a.jersey), a.age, a.citizenship || ''])
    }
  })
  // Un effectif en échec : index incomplet, pas mis en cache longtemps (10 min).
  return {
    partial: failed > 0,
    teams: teams.map(tm => ({
      id: tm.id,
      name: tm.shortDisplayName || tm.displayName,
      logo: tm.logos?.[0]?.href || `https://a.espncdn.com/i/teamlogos/soccer/500/${tm.id}.png`,
    })),
    players,
  }
}

/** Fiche d'un joueur, ou null s'il est introuvable. */
export async function buildPlayer(id, now = new Date()) {
  const season = currentSeasonYear(now)
  const label = `${season}-${String((season + 1) % 100).padStart(2, '0')}`
  const ov = await espnGetJson(`https://site.web.api.espn.com/apis/common/v3/sports/soccer/all/athletes/${id}/overview`)
  if (!ov.ok) return ov.status === 404 ? null : { error: true }
  const st = ov.json?.statistics
  const names = st?.names ?? []
  // Ordre des pastilles : championnat, coupes d'Europe, coupes nationales, sélection.
  const rank = sl =>
    PLAYER_INDEX_SLUGS.includes(sl) ? 0 : sl.startsWith('uefa.') && !NATIONAL.has(sl) ? 1 : NATIONAL.has(sl) ? 3 : 2
  const splits = (st?.splits ?? [])
    .filter(s => COMP_NAMES[s.leagueSlug] && String(s.displayName || '').startsWith(label))
    .sort((x, y) => rank(x.leagueSlug) - rank(y.leagueSlug))
  // Championnat de référence (infos du joueur, club, classement des buteurs).
  let league = splits.find(s => PLAYER_INDEX_SLUGS.includes(s.leagueSlug))?.leagueSlug ?? splits[0]?.leagueSlug ?? null
  let ath
  if (!league) {
    // Aucun match cette saison (remplaçant, blessé, mois de juillet…) : on cherche le joueur dans
    // les championnats suivis pour afficher au moins sa fiche, sans stats.
    const tries = await Promise.all(
      PLAYER_INDEX_SLUGS.map(sl => espnGetJson(`${CORE}/${sl}/seasons/${season}/athletes/${id}`)),
    )
    const k = tries.findIndex(t => t.ok && t.json?.displayName)
    if (k < 0) return tries.some(t => !t.ok && t.status !== 404) ? { error: true } : null
    league = PLAYER_INDEX_SLUGS[k]
    ath = tries[k]
  }

  const [athRes, leaders, ...details] = await Promise.all([
    ath ?? espnGetJson(`${CORE}/${league}/seasons/${season}/athletes/${id}`),
    espnGetJson(`${CORE}/${league}/seasons/${season}/types/1/leaders`),
    ...splits.map(s => espnGetJson(`${CORE}/${s.leagueSlug}/seasons/${season}/types/1/athletes/${id}/statistics`)),
  ])
  const a = athRes.json
  // Panne passagère ≠ joueur introuvable (sinon « introuvable » resterait 1 h en cache).
  if (!athRes.ok) return athRes.status === 404 ? null : { error: true }
  if (!a?.displayName) return null
  const teamId = idFromRef(a.team?.$ref) ?? splits.find(s => s.leagueSlug === league)?.teamId ?? null
  const team = teamId ? await espnGetJson(`${CORE}/${league}/seasons/${season}/teams/${teamId}`) : null
  // Réponse incomplète (un appel en échec autre qu'un 404 = « pas de stats détaillées ») :
  // servie quand même, mais pas gardée en cache plus d'une minute.
  const failed = r => r && !r.ok && r.status !== 404
  const partial = failed(leaders) || failed(team) || details.some(failed)

  const isTop = cat => {
    const list = leaders.json?.categories?.find(c => c.name === cat)?.leaders ?? []
    const top = list[0]?.value
    if (!(top > 0)) return false
    return list.some(l => l.value === top && idFromRef(l.athlete?.$ref) === String(id))
  }

  return {
    partial,
    id: String(id),
    name: a.displayName,
    age: a.age ?? null,
    pos: posLetter(a.position),
    jersey: a.jersey ? String(a.jersey) : null,
    nat: a.citizenship || null,
    heightCm: typeof a.height === 'number' && a.height > 50 ? Math.round(a.height * 2.54) : null,
    team: teamId
      ? {
          id: teamId,
          name: team?.json?.shortDisplayName || team?.json?.displayName || null,
          logo: `https://a.espncdn.com/i/teamlogos/soccer/500/${teamId}.png`,
        }
      : null,
    league,
    season: label,
    leader: { goals: isTop('goals'), assists: isTop('assists') },
    comps: splits.map((s, i) => {
      const basic = {}
      names.forEach((n, k) => {
        const v = Number(s.stats?.[k])
        if (Number.isFinite(v)) basic[n] = v
      })
      return { slug: s.leagueSlug, name: COMP_NAMES[s.leagueSlug], basic, detail: pickDetail(details[i]?.json) }
    }),
  }
}
