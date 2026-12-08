// ── Adaptateur ESPN → format "FD.org-like" ────────────────────────────────
//
// Ligue des Nations (NL), CAN (CAN) et Copa America (COPA) ne sont PAS
// couvertes par football-data.org en free tier (vérifié sur
// https://www.football-data.org/coverage — seules 12 compétitions y sont
// incluses, dont le Mondial et l'Euro mais pas ces 3-là). ESPN les couvre
// toutes via son API non-officielle (déjà utilisée ailleurs dans l'app pour
// le live — voir api/espn.js, useLiveMinute.js, useEspnMatchDetail.js).
//
// Plutôt que d'apprendre à chaque composant à lire DEUX formats de match
// différents, ce fichier convertit UNE FOIS un event ESPN vers exactement la
// même forme d'objet que celle renvoyée par football-data.org
// ({id, utcDate, status, matchday, stage, group, competition, homeTeam,
// awayTeam, score}) — tout le reste de l'app (Match.jsx, Resultat.jsx,
// MatchModal.jsx, calcProno, etc.) fonctionne alors sans aucune modification.
//
// Portée volontairement réduite pour cette 1ère version (à faire évoluer si
// besoin) :
//   - Pas de matchday/group : ESPN n'expose pas proprement la structure de
//     groupe dans son scoreboard pour ces compétitions → pas d'onglet
//     "Poules" pour NL/CAN/COPA pour l'instant (Programme + Résultats
//     seulement). `stage` EST par contre détecté (voir mapEspnStage) via
//     event.season.slug — ça permet le tableau à élimination directe pour
//     les coupes nationales (voir fetchEspnCupMatches + useCupKnockout) et,
//     accessoirement, un regroupement "Demi-finales"/"Finale" plus propre
//     que le fallback par jour pour NL/CAN/COPA si leurs phases finales
//     utilisent la même convention de nommage (pas vérifié, sans impact si
//     faux : retombe simplement sur le regroupement par jour existant).
//   - (Obsolète depuis le 09/11 : score.penalties est rempli depuis shootoutScore, voir normalizeEvent.) Pas de score.penalties : ESPN ne distingue pas clairement le score
//     120min du score final en cas de tirs au but sur ces flux (contrairement
//     à FD.org, voir finalScore() dans matchUtils.js) — un match de coupe
//     décidé aux tab peut donc afficher un score à égalité dans le tableau
//     (le gagnant reste correct via winner/advance ESPN, mais pas exposé ici
//     pour l'instant).
import { readCacheStale, writeCache } from '../hooks/localCache'
import { COMPETITIONS, DOMESTIC_CUPS } from '../data/competitions'
import { countryFlagUrl } from '../data/countryFlags'
import { isUnfollowedCupMatch } from './matchUtils'

// Compétitions sélections nationales sourcées ESPN — voir countryFlags.js :
// on remplace le blason ESPN (marge interne variable selon le pays, ne peut
// pas être compensée par un simple zoom CSS uniforme) par un drapeau
// flagcdn.com bord-à-bord quand on a le code du pays. Les coupes nationales
// (FL1/PD/PL) sont des clubs, jamais concernées.
const NATIONAL_TEAM_ESPN_COMPS = new Set(['NL', 'CAN', 'CANQ', 'ECQ', 'COPA'])

// Id numérique synthétique par compétition ESPN — négatif pour ne jamais
// entrer en collision avec un vrai id football-data.org (tous positifs, ex:
// WC=2000, EC=2018). Nécessaire car groupByComp() (ResultPanel.jsx) et
// d'autres endroits de l'app regroupent/comparent les matchs par
// match.competition.id : un id null pour TOUTES ces compétitions les aurait
// fait fusionner ensemble dans un seul groupe "Autre".
const SYNTHETIC_COMP_ID = {
  NL: -1,
  CAN: -2,
  COPA: -3,
  UEL: -4,
  UECL: -5,
  USC: -6,
  TDC: -7,
  CS: -8,
  FL2: -9, // Ligue 2 (12/11)
  CANQ: -10, // Qualifications CAN (14/11)
  ECQ: -14,
  BARL1: -15,
  BARBL: -16,
  SCE: -17,
  SCI: -18,
  DSC: -19, // compléments de saison (14/11)
  CLQ: -11,
  UELQ: -12,
  UECLQ: -13, // Qualifications coupes d'Europe (14/11)
  FL1_CUP: -101,
  PD_CUP: -102,
  PL_CUP: -103,
  // ⚠️ AJOUT (28/10, Coppa Italia/DFB-Pokal — voir DOMESTIC_CUPS dans
  // competitions.js) : mêmes raisons que FL1_CUP/PD_CUP/PL_CUP ci-dessus,
  // id négatif unique pour éviter la fusion dans groupByComp (voir
  // commentaire plus haut).
  SA_CUP: -104,
  BL1_CUP: -105,
}

// Statut ESPN → statut FD.org-like utilisé partout ailleurs dans l'app.
const ESPN_STATUS_MAP = {
  STATUS_SCHEDULED: 'TIMED',
  STATUS_IN_PROGRESS: 'IN_PLAY',
  STATUS_HALFTIME: 'PAUSED',
  STATUS_END_PERIOD: 'IN_PLAY',
  STATUS_EXTRA_TIME: 'IN_PLAY',
  STATUS_OVERTIME: 'IN_PLAY',
  STATUS_SHOOTOUT: 'IN_PLAY',
  STATUS_FINAL: 'FINISHED',
  STATUS_FULL_TIME: 'FINISHED',
  STATUS_FINAL_AET: 'FINISHED',
  STATUS_FINAL_PEN: 'FINISHED',
  STATUS_POSTPONED: 'POSTPONED',
  STATUS_CANCELED: 'CANCELLED',
  // Match interrompu (15/11, Rayo–Athletic : arrêté puis reprogrammé au 9/12). ESPN le marque
  // « post » : sans cette ligne il passait pour TERMINÉ 0-0, et restait en tête des « Terminés 24 h »
  // des Pronos jusqu'à sa nouvelle date.
  STATUS_SUSPENDED: 'SUSPENDED',
  STATUS_ABANDONED: 'SUSPENDED',
}

// ⚠️ BUG CORRIGÉ (15/08, confirmé en DIRECT sur Séville-Rayo, LaLiga : fetch
// réel du scoreboard ESPN pendant la 2e MT a renvoyé type.name =
// "STATUS_SECOND_HALF" — PAS le générique "STATUS_IN_PROGRESS" que
// ESPN_STATUS_MAP ci-dessus attend. Cette variante avait déjà été repérée et
// corrigée UNE FOIS ce soir, mais uniquement côté api/fifa-live.js
// (normalizeEspnStatus, suite à un cas identique sur France-Maroc pendant le
// Mondial) — jamais reportée ici, dans espnAdapter.js, qui alimente
// match.status pour TOUTES les cards Accueil/Programme/Résultats des 6
// grands championnats (voir useTodayMatches.js/fetchEspnCompMatches). Sans
// ce fix, mapStatus('STATUS_SECOND_HALF') ne matchait rien dans la table →
// retombait sur le défaut 'SCHEDULED' → la card affichait le match comme pas
// encore commencé, alors qu'il tournait déjà depuis plusieurs dizaines de
// minutes (signalé par l'utilisateur : match à la 57e minute affiché comme
// à venir, persistant même après un rechargement complet — donc pas un
// problème de cache, un vrai statut faux à la source).
//
// Corrigé plus largement qu'un simple ajout de "STATUS_SECOND_HALF" à la
// table : même filet de sécurité générique que normalizeEspnStatus
// (api/fifa-live.js) via `type.state` ('pre'/'in'/'post', champ fiable côté
// ESPN quel que soit le libellé exact du statut) — pour ne pas avoir à
// rejouer cette même chasse si ESPN introduit encore une autre variante
// (`STATUS_FIRST_HALF` déjà couverte par le même mécanisme, jamais
// rencontrée en direct mais symétrique et donc probable un jour).
function normalizeEspnStatus(type) {
  const name = type?.name
  if (name && ESPN_STATUS_MAP[name] !== undefined) return name
  if (name === 'STATUS_FIRST_HALF' || name === 'STATUS_SECOND_HALF') return 'STATUS_IN_PROGRESS'
  if (type?.completed === true) return 'STATUS_FINAL'
  if (type?.state === 'in') return 'STATUS_IN_PROGRESS'
  if (type?.state === 'post') return 'STATUS_FINAL'
  return name
}

function mapStatus(type) {
  return ESPN_STATUS_MAP[normalizeEspnStatus(type)] ?? 'SCHEDULED'
}

// event.season.slug → stage FD.org-like (même enum que useWcKnockout.js :
// LAST_32/LAST_16/QUARTER_FINALS/SEMI_FINALS/THIRD_PLACE/FINAL), pour pouvoir
// réutiliser TEL QUEL le moteur de tableau à élimination directe existant
// (voir useCupKnockout dans useWcKnockout.js). Valeurs vérifiées en direct
// sur de vrais matchs ESPN : "third-round" (FA Cup), "semifinals" (Coupe de
// France, Copa del Rey), "final" (Copa del Rey), "round-of-32" (Copa del
// Rey). Les tours antérieurs (round-1, round-2... qualifs amateurs) ne
// matchent volontairement rien ici → stage reste null → pas dans le tableau
// à élimination directe, mais toujours visibles dans Programme/Résultats
// (regroupés par jour, voir groupRounds() dans useMatchs.js). C'est ce qui
// fait naturellement démarrer le tableau au moment où les clubs pros entrent
// en lice, sans logique de coupure spécifique à coder par compétition.
const CUP_STAGE_MAP = {
  roundof32: 'LAST_32',
  roundof16: 'LAST_16',
  quarterfinal: 'QUARTER_FINALS',
  quarterfinals: 'QUARTER_FINALS',
  semifinal: 'SEMI_FINALS',
  semifinals: 'SEMI_FINALS',
  final: 'FINAL',
  thirdplace: 'THIRD_PLACE',
  thirdplacematch: 'THIRD_PLACE',
}
function mapEspnStage(seasonSlug) {
  if (!seasonSlug) return null
  const norm = seasonSlug.toLowerCase().replace(/[-\s]/g, '')
  return CUP_STAGE_MAP[norm] ?? null
}

function pad2(n) {
  return String(n).padStart(2, '0')
}
function fmtDate(d) {
  return `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}`
}

// Fenêtre glissante large plutôt que des dates de tournoi exactes (non
// vérifiables/invariables pour NL/CAN/COPA, contrairement au Mondial dont on
// connaît l'édition 2026 à l'avance) — filtrage par statut fait côté client
// après coup.
// ⚠️ RÉDUIT 60/150 → 30/45 (16/09, même incident que le découpage par date
// simple dans api/espn.js — voir son commentaire détaillé) : ESPN rejette
// maintenant TOUTE plage avec un tiret, donc ce proxy découpe cette fenêtre
// en autant de dates individuelles qu'il y a de jours dedans (voir
// splitScoreboardRange). Avec l'ancienne fenêtre (210j), ça fait jusqu'à 210
// vrais appels ESPN par compétition sur un cache Redis froid — bien trop
// lent pour tenir sous le temps d'exécution Vercel (voir maxDuration,
// vercel.json) au 1er chargement après une purge de cache. Réduit à 75j au
// total : reste largement au-dessus des 2 vrais besoins connus de l'app
// (RESULTS_DAYS_BACK=7 pour les résultats de la semaine, fenêtre 30j pour
// "prochain jour avec un match" dans Accueil.jsx) — marge de x4-5 gardée sur
// chacun plutôt que de coller au plus juste. Compromis assumé : moins de
// profondeur pour la forme récente d'une équipe qui joue très rarement
// (trêve internationale longue) et moins de portée pour trouver le prochain
// match d'un tournoi très sporadique (NL/CAN/COPA) — accepté pour restaurer
// une app qui fonctionne maintenant plutôt qu'une couverture plus large mais
// cassée.
const DAYS_BACK = 30
const DAYS_FORWARD = 45

// ⚠️ AJOUT (29/09, constat utilisateur : "j'ai pas les stats saison des
// matchs d'aujourd'hui ni la forme recente" — jour de la 2e journée du tout
// nouveau cycle 2026-27 de Ligue des Nations, matchday 2, 27-29/09) : la
// fenêtre 30j/45j ci-dessus (réduite le 16/09 pour un tout autre incident,
// voir son commentaire) est bien trop courte pour les tournois de sélections
// nationales — vérifié via le vrai calendrier UEFA (Wikipédia) : l'édition
// précédente de la Ligue des Nations s'est terminée en juin 2025 (Finals),
// la nouvelle ne reprend que le 24/09/2026 — un écart de ~15 MOIS entre 2
// matchs de CETTE même compétition pour une équipe éliminée tôt du groupe
// précédent, largement au-delà de n'importe quelle fenêtre raisonnable côté
// serveur (voir le compromis perf ci-dessus). Fenêtre élargie à 400j
// UNIQUEMENT pour les slugs dédiés à ces compétitions sporadiques (jamais
// partagés avec les 5 grands championnats club ni la C1 — voir
// COMPETITION_ESPN_SLUG, competitions.js — donc AUCUN risque de réintroduire
// le problème de timeout Vercel du 16/09, qui concernait le découpage de
// plage pour des slugs à fort trafic ; ici le 1er chargement à froid peut
// être plus lent, mais dégrade proprement sur la copie cache existante
// (readCacheStale, voir fetchEspnCompMatches) plutôt que de planter, et les
// tranches passées sont mises en cache très longtemps une fois obtenues —
// coût payé une seule fois). Honnêteté : 400j ne couvre PAS tous les cas —
// une équipe reléguée en Ligue D ou éliminée très tôt peut avoir un écart de
// PLUS de 400j entre 2 matchs de CETTE compétition précise ; la vraie limite
// structurelle est ailleurs (voir fetchTeamForm, useTeamForm.js) : pour ces
// compétitions ESPN-only, "forme récente" ne compte QUE les matchs de la
// MÊME compétition (contrairement aux clubs, où Coupe de France compte déjà
// dans la forme Ligue 1 depuis le 27/07) — jamais les amicaux/qualifs d'une
// autre compétition de la même équipe nationale, qui seraient les vrais
// "5 derniers matchs" dans la réalité. Élargir la fenêtre aide les cas où le
// dernier match DE CETTE COMPÉTITION est encore dans les 400j (ex. dès la
// 2e journée d'un nouveau cycle, comme aujourd'hui — chaque équipe a alors
// déjà 1 résultat, la vraie journée 1, 3-5j plus tôt, largement dans la
// fenêtre), mais ne peut pas faire apparaître un vrai historique "5 sur 5"
// pour une compétition qui vient tout juste de commencer — pas un bug
// restant, juste ce qu'il y a réellement à afficher.
const SPARSE_INTL_SLUGS = new Set([
  'uefa.nations',
  'caf.nations',
  'caf.nations_qual',
  'conmebol.america',
  'uefa.europa',
  'uefa.europa.conf',
  'uefa.champions_qual',
  'uefa.europa_qual',
  'uefa.europa.conf_qual',
  'uefa.euroq',
  'fra.1.promotion.relegation',
  'ger.playoff.relegation',
  'esp.super_cup',
  'ita.super_cup',
  'ger.super_cup',
  'uefa.super_cup',
  'fra.super_cup',
  'eng.charity',
])
// 90 → REVERTÉ À 400 le même jour (02/11), après clarification de l'utilisateur :
// le "90 jours max" du message précédent visait la recherche du PROCHAIN match
// (forward, déjà 60j, jamais la source du coût) — pas la profondeur de "forme
// récente"/"stats saison" (backward), qui doit "rester" complète puisque les
// données passées sont immuables ("elles bougent pas"). Clarifié avec lui que le
// vrai coût n'était PAS du stockage (negligible : quelques Ko/jour/compétition,
// une fraction infime du quota gratuit Turso de 5 Go — une fois une journée
// fetchée elle est déjà conservée très longtemps, SCOREBOARD_OLD_PAST_CHUNK_TTL
// = 365j dans api/espn.js) mais le nombre de LECTURES : readCachedChunks/mget
// relit une clé par jour de toute la fenêtre à CHAQUE requête, que ce jour soit
// déjà en cache ou non — plus la fenêtre est large, plus ce mget est gros,
// indépendamment du stockage. Remis à 400j pour ne pas sacrifier "forme
// récente" (le cas documenté le 29/09 : équipe éliminée tôt d'un cycle de Ligue
// des Nations, CAN/Copa América entre 2 éditions) : le volume de lectures que ça
// implique reste largement dans le quota gratuit Turso (500M lectures/mois,
// projection ~134M/mois au pire soit ~27% — sans rapport avec la crise
// d'ÉCRITURES déjà réglée le même jour, un quota séparé et 50x plus généreux).
const DAYS_BACK_SPARSE = 400
const DAYS_FORWARD_SPARSE = 60

function windowRange(slug) {
  const sparse = slug && SPARSE_INTL_SLUGS.has(slug)
  const back = sparse ? DAYS_BACK_SPARSE : DAYS_BACK
  const fwd = sparse ? DAYS_FORWARD_SPARSE : DAYS_FORWARD
  const now = new Date()
  const start = new Date(now)
  start.setDate(start.getDate() - back)
  const end = new Date(now)
  end.setDate(end.getDate() + fwd)
  return `${fmtDate(start)}-${fmtDate(end)}`
}

// `overrides` permet aux coupes nationales (voir fetchEspnCupMatches
// ci-dessous) de garder le CODE du championnat parent (pour rester dans son
// onglet/filtre existant, ex: 'FL1') tout en affichant un NOM différent sur
// les cards ("Coupe de France" plutôt que "Ligue 1") — voir isCup, utilisé
// par MatchRow/ResultRow pour afficher un petit badge distinctif.
function normalizeEvent(event, compCode, overrides = {}) {
  const comp = event?.competitions?.[0]
  if (!comp) return null

  let status = mapStatus(comp.status?.type)
  // Interrompu mais déjà reprogrammé (date future) : à venir, pour apparaître dans Programme.
  if (status === 'SUSPENDED' && Date.parse(event?.date ?? comp.date) > Date.now()) status = 'TIMED'
  const home = comp.competitors?.find(c => c.homeAway === 'home')
  const away = comp.competitors?.find(c => c.homeAway === 'away')
  if (!home || !away) return null

  const played = status === 'IN_PLAY' || status === 'PAUSED' || status === 'FINISHED'
  const homeScore = played && home.score != null ? parseInt(home.score, 10) : null
  const awayScore = played && away.score != null ? parseInt(away.score, 10) : null

  // ⚠️ (09/11, constat utilisateur : match de FA Cup aux tirs au but affiché avec le score
  // 120 min + les tab cumulés dans Résultats). ESPN donne le score 120 min dans `score` et
  // les tirs au but à part dans `shootoutScore` (vérifié : Stafford Rangers–Grimsby, score
  // 3-3, shootoutScore 2-3, STATUS_FINAL_PEN). On les expose comme football-data.org :
  // `duration: 'PENALTY_SHOOTOUT'` + `penalties` → les cards affichent « 3 – 3 » et
  // « T.A.B (2-3) » en dessous, et le vainqueur est bien celui des tab.
  const statusName = comp.status?.type?.name ?? null
  const toInt = v => (v == null || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null)
  const homeShootout = toInt(home.shootoutScore)
  const awayShootout = toInt(away.shootoutScore)
  const wentToPens =
    status === 'FINISHED' &&
    homeShootout != null &&
    awayShootout != null &&
    (statusName === 'STATUS_FINAL_PEN' || homeShootout + awayShootout > 0)

  // ESPN indique directement qui a été éliminé/qualifié via winner/advance
  // (fiable même quand le score affiché est à égalité après tirs au but,
  // contrairement à une simple comparaison home>away — voir getWinnerTeamId
  // dans useWcKnockout.js, qui préfère ce champ dès qu'il est présent).
  let winnerTeamId = null
  if (home.winner === true) winnerTeamId = home.team?.id ?? null
  else if (away.winner === true) winnerTeamId = away.team?.id ?? null

  // Même info, mais dans la convention football-data.org (score.winner :
  // 'HOME_TEAM'/'AWAY_TEAM'/'DRAW') — voir outcomeForTeam() dans
  // matchUtils.js, qui s'en sert en priorité (plus fiable qu'une comparaison
  // de score numérique, notamment pour les tirs au but).
  let scoreWinner = null
  if (status === 'FINISHED') {
    scoreWinner = home.winner === true ? 'HOME_TEAM' : away.winner === true ? 'AWAY_TEAM' : 'DRAW'
  }

  const isNationalTeamEspnComp = NATIONAL_TEAM_ESPN_COMPS.has(compCode)
  const homeName = home.team?.displayName ?? home.team?.name ?? '?'
  const awayName = away.team?.displayName ?? away.team?.name ?? '?'
  const homeCrest = (isNationalTeamEspnComp && countryFlagUrl(homeName)) || home.team?.logo || null
  const awayCrest = (isNationalTeamEspnComp && countryFlagUrl(awayName)) || away.team?.logo || null

  return {
    id: `espn-${overrides.idPrefix ?? compCode}-${event.id}`,
    utcDate: event.date,
    status,
    matchday: null,
    // ⚠️ AJOUT (02/10, constat utilisateur : Lettonie montrait 4 matchs en
    // "forme récente" — 2 de mars (barrages de maintien/montée de l'ÉDITION
    // PRÉCÉDENTE, season.year 2024) + 2 de septembre (phase de ligue de
    // l'édition EN COURS, season.year 2026) — alors qu'elle n'a joué QUE 2
    // matchs dans l'édition actuelle. Même principe déjà appliqué aux
    // compétitions club (FD.org) : "forme récente" ne doit pas mélanger 2
    // saisons/éditions différentes (voir fetchTeamForm, useTeamForm.js,
    // 25/07). Exposé ici pour permettre ce filtrage côté fetchTeamForm —
    // ESPN fournit cette distinction nativement (season.year), contrairement
    // à season.slug (déjà capté via `stage`, mais qui décrit la PHASE, pas
    // l'ÉDITION).
    seasonYear: event.season?.year ?? null,
    stage: mapEspnStage(event.season?.slug),
    group: null,
    winnerTeamId,
    isCup: overrides.isCup ?? false,
    competition: {
      id: overrides.compId ?? SYNTHETIC_COMP_ID[compCode] ?? null,
      code: compCode,
      name: overrides.compName ?? COMPETITIONS.find(c => c.id === compCode)?.name ?? compCode,
    },
    homeTeam: {
      id: home.team?.id ?? null,
      name: homeName,
      shortName: home.team?.shortDisplayName ?? home.team?.name ?? '?',
      crest: homeCrest,
    },
    awayTeam: {
      id: away.team?.id ?? null,
      name: awayName,
      shortName: away.team?.shortDisplayName ?? away.team?.name ?? '?',
      crest: awayCrest,
    },
    score: {
      winner: scoreWinner,
      fullTime: { home: homeScore, away: awayScore },
      halfTime: { home: null, away: null },
      duration: wentToPens ? 'PENALTY_SHOOTOUT' : statusName === 'STATUS_FINAL_AET' ? 'EXTRA_TIME' : 'REGULAR',
      penalties: wentToPens ? { home: homeShootout, away: awayShootout } : { home: null, away: null },
    },
  }
}

const ESPN_MATCHES_TTL = 2 * 60 * 1000 // 2min — aligné sur le TTL FINISHED existant (matches change vite en live)

// Récupère TOUS les matchs (peu importe le statut) d'une compétition ESPN sur
// la fenêtre glissante — un seul fetch réseau, filtré ensuite par statut côté
// appelant (useMatchs.js). Cache local partagé entre l'onglet Programme et
// l'onglet Résultats pour éviter un double appel réseau simultané.
// `overrides` (optionnel, {} par défaut — compatible avec tous les appels
// existants) : ajouté pour permettre à FL1/PL/PD/BL1/SA/CL (voir
// useTodayMatches.js) de forcer leur VRAI id numérique football-data.org via
// overrides.compId, plutôt que de tomber sur SYNTHETIC_COMP_ID/null (pensé à
// l'origine pour NL/CAN/COPA/UEL/UECL, qui n'ont eux JAMAIS d'id FD.org). Ces
// 6 comps EN ONT un, utilisé ailleurs (api/fifa-live.js, ResultPanel.jsx) —
// le garder cohérent évite un id null qui casserait le regroupement par
// compétition et le matching live pour ces matchs précis.
// ⚠️ AJOUT (05/09, constat utilisateur : "message d'erreur, réessayer ça fait
// rien" — 429 en rafale sur /espn confirmés en réel, capture réseau à
// l'appui) : `dates=${windowRange()}` est TOUJOURS la même fenêtre glissante
// pour un `slug` donné (indépendante du compCode/overrides/caller) — mais
// AUCUN partage n'existait entre les nombreux appelants de ce fichier
// (useTodayMatches.js, useTeamForm.js, useWcKnockout.js, useMatchs.js…), qui
// peuvent tous être montés EN MÊME TEMPS sur une même page. Résultat mesuré :
// le même `slug=ger.1&dates=...` redemandé jusqu'à 5-7 fois en une seule
// salve réseau, rien que pour des données strictement identiques. Verrou
// "in-flight" (même idiome que fetchClubMatchesRaw, useMatchs.js) keyé sur le
// SLUG SEUL (la partie réellement partagée) : chaque appelant garde sa propre
// logique de cache/normalisation/overrides, seul le fetch réseau brut est
// désormais mutualisé entre tous les appels concurrents pour le même slug.
const inFlightEspnWindowFetch = new Map()

// ⚠️ AJOUT (05/09, même jour) : le verrou in-flight seul ne suffisait pas —
// vérifié en réel après déploiement, les doublons persistaient. Cause : les
// ~13 requêtes de useRecentDaysMatches (7 jours × jusqu'à 2 requêtes) ne
// démarrent pas toutes dans le MÊME tick — React Query les monte étalées sur
// plusieurs rendus, et une salve interne (17 slugs espacés de
// ESPN_CALL_STAGGER_MS=150ms, ~2,5s au total) peut donc avoir déjà fini pour
// un slug donné avant qu'une salve "voisine" (quelques centaines de ms plus
// tard) ne le redemande — hors fenêtre du verrou in-flight, qui ne protège
// que les appels VRAIMENT simultanés. Court cache mémoire (8s) en plus du
// verrou : couvre l'étalement réel observé sans rien changer à la fraîcheur
// perçue (le direct passe par un mécanisme dédié, LiveProvider/
// useLiveMinute, jamais par cette liste "matchs du jour").
const ESPN_WINDOW_CACHE_MS = 8_000
const espnWindowCache = new Map() // slug → { json, ts }

async function fetchEspnWindowJson(slug) {
  const cached = espnWindowCache.get(slug)
  if (cached && Date.now() - cached.ts < ESPN_WINDOW_CACHE_MS) return cached.json
  if (inFlightEspnWindowFetch.has(slug)) return inFlightEspnWindowFetch.get(slug)
  // Diagnostic (09/11, Ligue des Nations absente de « Tous les matchs » sur l'iPhone de
  // l'utilisateur, non reproduit ailleurs) : dernier résultat par slug, affiché par LiveDiag.
  const t0 = Date.now()
  const note = info => {
    try {
      ;(window.__sfEspnWin ??= {})[slug] = { at: t0, ms: Date.now() - t0, ...info }
    } catch {
      /* hors navigateur */
    }
  }
  // 12 s max (16/11) : un serveur bloqué ne doit plus faire attendre 30 s avant le repli sur le cache.
  const promise = fetch(`/espn?slug=${slug}&dates=${windowRange(slug)}`, { signal: AbortSignal.timeout?.(12_000) })
    .then(res => {
      if (!res.ok) note({ status: res.status })
      return res.ok ? res.json() : null
    })
    .catch(e => {
      note({ err: String(e?.message ?? e).slice(0, 60) })
      return null
    })
    .then(json => {
      if (json) {
        espnWindowCache.set(slug, { json, ts: Date.now() })
        note({ status: 200, n: (json.events ?? []).length })
      }
      return json
    })
    .finally(() => inFlightEspnWindowFetch.delete(slug))
  inFlightEspnWindowFetch.set(slug, promise)
  return promise
}

export async function fetchEspnCompMatches(compCode, slug, overrides = {}) {
  const cacheKey = `matches_espn_${compCode}`
  if (!slug) return []
  try {
    const json = await fetchEspnWindowJson(slug)
    if (!json) return readCacheStale(cacheKey) ?? []
    const matches = (json.events ?? []).map(e => normalizeEvent(e, compCode, overrides)).filter(Boolean)
    if (matches.length > 0) writeCache(cacheKey, matches, ESPN_MATCHES_TTL)
    return matches.length > 0 ? matches : (readCacheStale(cacheKey) ?? [])
  } catch {
    return readCacheStale(cacheKey) ?? []
  }
}

// ⚠️ AJOUT (26/09, constat utilisateur : un match Copa del Rey affiché à 18h
// dans Accueil toujours pas "en direct" à 20h15, ni terminé) — vérifié en
// DIRECT sur l'API ESPN (`/espn?slug=esp.copa_del_rey&dates=...`) au moment
// exact du signalement : les 5 matchs du jour, y compris un dont le coup
// d'envoi théorique (18:00Z) était déjà passé de 15+ minutes au moment du
// test, affichaient TOUS encore `STATUS_SCHEDULED` côté ESPN lui-même — pas
// un souci de cache ou de polling côté app (la fenêtre "aujourd'hui" n'est
// jamais mise en cache serveur, voir scoreboardChunkTtl dans api/espn.js,
// donc ce test a bien tapé ESPN en direct). Tous ces matchs partagent
// `event.season.slug === 'qualifying-round'` — le tour de qualification
// amateur/régional (clubs de divisions très inférieures, ex. "CD Tedeón",
// "Anaitasuna") qui précède l'entrée des clubs professionnels en Round 1
// (6 octobre pour cette édition). Conclusion : ESPN ne fournit tout
// simplement AUCUN suivi live/fin de match fiable pour ce tour précis (déjà
// pressenti dans le commentaire plus haut sur `mapEspnStage` — "tours
// antérieurs... qualifs amateurs" — mais jusqu'ici seulement pour le
// TABLEAU à élimination directe, pas pour le statut live lui-même). Un match
// qui reste bloqué indéfiniment sur "à venir" des heures après son coup
// d'envoi est pire que ne pas l'afficher du tout. Plutôt que de deviner un
// correctif de statut qui n'existe pas côté source (aucune alternative
// gratuite connue ne couvre mieux ces qualifs amateurs, même limite déjà
// documentée pour d'autres gaps ESPN dans ce fichier), ces matchs sont
// exclus à la source : ils réapparaîtront normalement dès l'entrée en lice
// des clubs pros (Round 1), où ESPN suit le direct sans problème comme pour
// n'importe quel autre match pro de ce fichier. Portée : les 3 coupes
// nationales (FL1/PD/PL) partagent probablement le même trou de couverture
// sur leurs propres tours de qualification amateurs — filtré ici pour les
// 3 à la fois plutôt que seulement Copa del Rey, par cohérence.
function isUntrackedCupQualifyingRound(event) {
  const slug = event?.season?.slug ?? ''
  return /qualif|preliminary/i.test(slug)
}

// Coupe nationale d'un championnat parent (Coupe de France pour FL1, Copa del
// Rey pour PD, FA Cup pour PL — voir DOMESTIC_CUPS dans competitions.js).
// Les matchs renvoyés gardent competition.code = parentCode (pour rester
// filtrés dans l'onglet du championnat parent, voir useMatchs.js) mais
// competition.name = nom de la coupe + isCup:true, pour le relabeling sur les
// cards de match.
// 04/11 : Coupe de France, 7e tour (`seventh-round`) — ESPN liste le match mais ne le suit
// jamais (0 événement, STATUS_SCHEDULED figé des heures après le KO, résultat final inconnu).
// Même constat que les tours de qualification ci-dessus, mais le slug seul ne suffit pas à le
// détecter pour tous les tours : on retire donc toute coupe jamais confirmée après son KO
// (voir isUnfollowedCupMatch). Appliqué APRÈS le cache pour rester juste si ESPN se met à jour.
function dropUnfollowedCup(matches) {
  return matches.filter(m => !isUnfollowedCupMatch(m))
}

// 06/11 (feed serveur, voir useTodayMatches.js) : mêmes transformations que fetchEspnCompMatches /
// fetchEspnCupMatches, appliquées à des événements déjà reçus (sans requête).
export function normalizeEspnCompEvents(compCode, events, overrides = {}) {
  return (events ?? []).map(e => normalizeEvent(e, compCode, overrides)).filter(Boolean)
}
export function normalizeEspnCupEvents(parentCode, events) {
  const cup = DOMESTIC_CUPS[parentCode]
  if (!cup) return []
  return dropUnfollowedCup(
    (events ?? [])
      .filter(e => !isUntrackedCupQualifyingRound(e))
      .map(e =>
        normalizeEvent(e, parentCode, {
          idPrefix: `${parentCode}-cup`,
          isCup: true,
          compId: SYNTHETIC_COMP_ID[`${parentCode}_CUP`] ?? null,
          compName: cup.name,
        }),
      )
      .filter(Boolean),
  )
}

export async function fetchEspnCupMatches(parentCode) {
  const cup = DOMESTIC_CUPS[parentCode]
  if (!cup) return []
  const cacheKey = `matches_espn_cup_${parentCode}`
  try {
    const json = await fetchEspnWindowJson(cup.slug)
    if (!json) return dropUnfollowedCup(readCacheStale(cacheKey) ?? [])
    const matches = (json.events ?? [])
      .filter(e => !isUntrackedCupQualifyingRound(e))
      .map(e =>
        normalizeEvent(e, parentCode, {
          idPrefix: `${parentCode}-cup`,
          isCup: true,
          compId: SYNTHETIC_COMP_ID[`${parentCode}_CUP`] ?? null,
          compName: cup.name,
        }),
      )
      .filter(Boolean)
    // ⚠️ BUG CORRIGÉ (retour utilisateur : l'onglet "Phase finale" d'une coupe
    // nationale — ex. Coupe de France — restait actif/cliquable alors qu'aucun
    // match de la NOUVELLE saison n'était encore programmé). L'ancien code
    // retombait sur le cache périmé dès que `matches` était vide — y compris
    // quand ESPN répond correctement (200 OK) avec `events: []` parce que la
    // saison en cours vient de se terminer et que la suivante n'a pas encore
    // démarré. Ce cache périmé contenait alors les matchs de la saison
    // PRÉCÉDENTE (déjà terminée, tableau complet), ce qui faisait croire à
    // useCupKnockout() qu'un vrai tableau existait déjà pour la saison
    // actuelle — l'onglet ne se désactivait jamais. Le repli sur le cache
    // périmé ne doit servir qu'en cas d'ÉCHEC réel de la requête (catch /
    // !res.ok, voir plus haut/bas) — un fetch réussi qui renvoie 0 match est
    // une vraie information (rien de programmé pour l'instant), pas une
    // panne : on la fait remonter telle quelle.
    writeCache(cacheKey, matches, ESPN_MATCHES_TTL)
    return dropUnfollowedCup(matches)
  } catch {
    return dropUnfollowedCup(readCacheStale(cacheKey) ?? [])
  }
}
