// Suivi live en deux couches :
//
// ── PRIMAIRE : /api/fifa-live (Vercel function → ESPN + Redis cache) ──
//   • Fetch server-side : scoreboard ESPN mis en cache Redis 8s, FIFA live 6s
//     (voir api/fifa-live.js — ESPN_TTL/FIFA_TTL — cache PARTAGÉ entre tous
//     les utilisateurs, donc le coût upstream ne dépend pas du nombre de
//     clients qui pollent, seulement de ce TTL)
//   • eventId → fdMatchId stocké Redis 6h → survit aux rechargements iOS
//   • Scorer preservation + stats summary côté serveur (cache 30s, séparé —
//     voir SUMMARY_TTL dans api/fifa-live.js : les stats live comme la
//     possession sont donc un peu moins fraîches que le score lui-même)
//   • Poll toutes les 30s dès qu'un match approche ou est en cours (Web
//     Worker dédié, non throttlé même en arrière-plan — voir espnTimerWorker.js
//     et le hook plus bas ; ⚠️ commentaire corrigé — ce n'était déjà plus 15s,
//     puis re-corrigé : c'est bien 30s depuis le fix Fluid Active CPU, pas 5s
//     comme l'ancien commentaire le disait encore par erreur)
//
// ── FALLBACK : api-football.com (/apifootball?live=all) ──
//   • Poll toutes les 60s, UNIQUEMENT dans les 4 fenêtres critiques

import { useEffect, useRef } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import * as Ably from 'ably'
import EspnTimerWorker from '../workers/espnTimerWorker.js?worker'
import {
  getMatchState,
  trackMatchState,
  clearMatchState,
  clearFtFlags,
  setKickoffAt,
  setHalf2Start,
  clearAllMatchStates,
  setEspnData,
  setEspnWorking,
  recordEspnMiss,
  getLiveState,
  setLiveState,
  markRecentlyFinished,
  emitMatchStateChange,
} from '../utils/matchStateTracker'
import {
  markLive,
  markEnded,
  markPendingKickoff,
  isTrackedLive,
  getLiveMatches,
  purgeStaleTracker,
} from './liveTracker'
import { ESPN_SLUG_BY_COMP_ID, espnNativeSlug } from '../data/espnSlugs.js'
import {
  isNationalTeamComp,
  isRealFdMatchId,
  canAnchorHalf2,
  PENDING_KICKOFF_WINDOW_MS,
  nextScoreCap,
} from '../utils/matchUtils'
import { normalize, fuzzyTeam } from '../utils/espnSummaryParse'
import { readCacheStale, removeCache } from './localCache'
import { serverStateVerdict } from '../utils/serverLiveState'
import { rememberServerPregameOdds } from '../utils/pregameOdds'

// Notifications gérées exclusivement par le cron /api/cron-goals (VAPID web-push)
// → fonctionne même quand l'app est fermée, sans doublons.

// ─────────────────────────────────────────────
// Constantes
// ─────────────────────────────────────────────

let espnFailStreak = 0
// Retour utilisateur : "quand on capte mal la connexion pendant un match en
// cours, ça met du temps avant que ça se remette à jour correctement même
// si on recapte mieux après". Cause identifiée : la reprise automatique
// après coupure repose ailleurs (React Query, main.jsx) sur l'event
// navigateur 'online'/refetchOnReconnect — or 'online'/'offline' ne se
// déclenchent QUE pour une vraie coupure totale (avion, wifi coupé), PAS
// pour une mauvaise réception (le radio reste "connecté" mais les requêtes
// échouent/traînent) — le cas exact décrit ici. Sans event fiable, rien ne
// force un vrai résync une fois le réseau redevenu correct : il fallait
// attendre le prochain cycle normal de chaque donnée (jusqu'à plusieurs
// minutes pour standings/forme/buteurs). `espnFailStreak` (déjà utilisé
// pour basculer isEspnWorking) est un signal fiable et indépendant de ces
// events : c'est le résultat RÉEL d'un vrai aller-retour réseau. On l'utilise
// donc aussi pour détecter la transition "on galérait → ça remarche" et
// déclencher un résync large à ce moment précis, sans dépendre du navigateur.
let _wasEspnStruggling = false

// Stages FD.org à élimination directe (jamais de match nul possible) — même
// liste que KNOCKOUT_ORDER dans useWcKnockout.js, dupliquée ici pour éviter un
// import croisé entre hooks pour une simple liste de constantes.
const KNOCKOUT_STAGES = ['LAST_32', 'LAST_16', 'QUARTER_FINALS', 'SEMI_FINALS', 'THIRD_PLACE', 'FINAL']

// Fenêtre de grâce pour corriger un faux FT (voir isFalseEndedReversal plus
// bas) : le MÊME espnEventId qui redevient actif dans ce délai après la fin
// déclarée est traité comme la preuve d'un faux-positif, pas une résurrection
// illégitime. 20min = large marge (couvre même une app restée en arrière-plan
// juste après le faux FT, qui ne rattraperait la correction qu'à son retour),
// tout en restant bien en dessous des 3h d'auto-expiration de l'état 'ended'.
const REVERSAL_GRACE_MS = 20 * 60_000

// Statuts ESPN considérés "match en cours" — même liste que la condition
// CAS 1 plus bas, extraite ici pour être réutilisée par isFalseEndedReversal
// (voir le bug corrigé juste à côté : sans vérifier le statut réel, la
// fenêtre de grâce à elle seule "débloquait" n'importe quel match VRAIMENT
// terminé rouvert dans les 20min suivant sa fin, pas seulement un faux FT).
const LIVE_ISH_STATUSES = new Set([
  'STATUS_IN_PROGRESS',
  'STATUS_HALFTIME',
  'STATUS_END_PERIOD',
  'STATUS_EXTRA_TIME',
  'STATUS_OVERTIME',
  'STATUS_SHOOTOUT',
])

// Cache module-level des scores ESPN (scores + buteurs + stats).
const espnScoresCache = {}

// ── Poll lock ─────────────────────────────────────────────────────────────────
// Un seul pollESPN à la fois. Si un poll est en cours quand le visibilitychange
// ou le Worker déclenche un autre tick, on l'ignore plutôt que de créer une race
// condition (stale Redis cache vs fresh ESPN data → régression de score).
let _pollInProgress = false
let _pollQueued = false // au plus un poll en attente
// Horodatage du dernier verrou posé — sert à détecter un verrou "fantôme" :
// sur iOS, un fetch en cours au moment où l'app passe en arrière-plan peut
// rester gelé (réseau suspendu) tant que l'app n'est pas revenue au premier
// plan. Le retour au premier plan appelle pollESPN(forceFresh=true), qui se
// contentait alors de mettre ce poll en FILE D'ATTENTE derrière le fetch gelé
// — lequel ne se débloque et ne timeout (AbortSignal 10s) qu'une fois relancé
// par l'event loop, retardant d'autant le rafraîchissement "immédiat" censé
// suivre le retour sur l'app.
//
// ⚠️ CORRIGÉ (14/10, constat utilisateur : "des fois faut laisser plusieurs
// secondes pour que les minutes du match s'affichent et que ça enlève le
// statut des buts [...] pour que ça fasse vraiment application, que ça bug
// pas trop") — le 1er correctif (STALE_LOCK_MS=4000ms, voir historique CLAUDE.md)
// ne forçait le bypass QUE si le verrou avait plus de 4s — mais le fetch
// normal a son propre timeout à 10s (AbortSignal plus bas). Un retour
// d'arrière-plan qui tombe alors qu'un poll (gelé OU encore légitimement en
// cours) a démarré il y a MOINS de 4s retombait dans le else : mis en file,
// puis réveillé seulement une fois ce poll résolu/timeout — jusqu'à ~10s
// d'attente, pas les "quelques secondes" visés. Un forceFresh (retour au
// premier plan) ne doit JAMAIS attendre un poll déjà en cours, qu'il soit
// gelé ou simplement normal : les 2 écritures finales (espnScoresCache/
// queryClient/localStorage) convergent de toute façon vers le même état
// (ESPN interrogé à quelques secondes d'écart, "dernière écriture gagne"
// déjà le compromis accepté par ce mécanisme depuis l'origine) — voir
// pollESPN plus bas, le bypass est désormais inconditionnel sur forceFresh.
let _pollStartedAt = 0

// ── Ably (temps quasi réel, complément du poll — ne le remplace pas) ──────────
// Principe : le poll classique ci-dessus reste la SEULE source de données et
// de vérité (aucune duplication de la logique de traitement/regression guards
// ici). Ably sert uniquement de "signal de réveil" : quand le poll d'un AUTRE
// utilisateur détecte un vrai changement pour un match qu'on suit, le serveur
// (api/fifa-live.js) publie un événement minimal sur le canal `live-{id}` —
// on réagit en relançant simplement notre propre pollESPN(), qui retombera de
// toute façon sur un cache Redis tout juste rafraîchi (rapide, pas cher).
// Gain concret : on n'attend plus son propre prochain tick (jusqu'à ~10-20s)
// pour profiter d'un changement déjà détecté ailleurs.
// Un seul client Realtime partagé par onglet (pas un par appel du hook) : la
// connexion websocket Ably est coûteuse à ouvrir/fermer en boucle, et
// useLiveMinute peut être ré-invoqué à chaque changement de route.
let _ablyClient = null
let _ablyFailed = false // Ably non configuré/en erreur → abandon silencieux, aucun impact sur le poll normal
const _ablySubscribed = new Map() // matchId → channel
let _lastAblyWake = 0
const ABLY_WAKE_DEBOUNCE_MS = 2_000 // évite une rafale de re-polls si plusieurs canaux réagissent au même instant

function getAblyClient() {
  if (_ablyClient || _ablyFailed) return _ablyClient
  try {
    _ablyClient = new Ably.Realtime({
      // authCallback (pas authUrl) : permet de détecter proprement le 503
      // "Ably non configuré côté serveur" et d'abandonner silencieusement au
      // lieu de laisser le SDK Ably retenter en boucle indéfiniment — le poll
      // classique continue de fonctionner seul, exactement comme avant.
      authCallback: async (data, cb) => {
        try {
          const res = await fetch('/api/vapid-key?ably=1')
          if (!res.ok) {
            _ablyFailed = true
            cb('Ably non configuré', null)
            return
          }
          cb(null, await res.json())
        } catch (e) {
          _ablyFailed = true
          cb(e, null)
        }
      },
    })
  } catch {
    _ablyFailed = true
    return null
  }
  return _ablyClient
}

// "FT potentiel" — STATUS_FINAL vu une 1ère fois, en attente de confirmation
// { [matchId]: { since: number, score: string } }
const pendingFt = {}

// Dernière fois que chaque match a été vu dans un event ESPN (scoreboard ou STATUS_FINAL)
// { [matchId]: timestamp }
const lastSeenInEspn = {}

// Restauration partielle au chargement
// On garde le cache jusqu'à 30 min pour couvrir les reloads pendant un match
try {
  const lastPoll = parseInt(localStorage.getItem('foot_espn_last_poll') ?? '0', 10)
  if (Date.now() - lastPoll < 30 * 60_000) {
    const raw = localStorage.getItem('espn_scores_cache')
    if (raw) Object.assign(espnScoresCache, JSON.parse(raw))
  }
} catch {}

// football-data.org competition ID → slug ESPN — voir src/data/espnSlugs.js.
// ⚠️ INCOHÉRENCE CORRIGÉE : ce mapping existait en TRIPLE (ici, dans
// api/fifa-live.js, et sous forme de simple tableau dans api/cron-goals.js) —
// trois copies à tenir manuellement synchronisées. Importé ici depuis la
// source unique et ré-exporté pour ne rien casser côté appelants
// (useMatchDetail.js notamment, qui importe COMP_ESPN depuis ce fichier).
export const COMP_ESPN = ESPN_SLUG_BY_COMP_ID

// ─────────────────────────────────────────────
// Helpers communs (conservés pour api-football fallback)
// ─────────────────────────────────────────────

// ⚠️ AJOUT (audit période creuse : consolidation d'une logique dupliquée en
// 3 copies, dont une avait divergé — voir le commentaire détaillé dans
// espnSummaryParse.js) : normalize()/fuzzyTeam() importées depuis la source
// unique au lieu d'être redéfinies ici. Ré-exportées pour ne rien casser côté
// appelants existants (useMatchDetail.js notamment, qui fait
// `import { fuzzyTeam } from './useLiveMinute'`) — même principe déjà en
// place pour COMP_ESPN juste au-dessus.
export { normalize, fuzzyTeam }

// ── Score/buteurs : on fait confiance directement au serveur ────────────────
// ⚠️ BUG CORRIGÉ (constat utilisateur : un but à 1-0 s'est brièvement
// affiché 2-0) : ce fichier gardait sa PROPRE protection anti-régression
// (confirmedOrMax/confirmedListOrLonger, exigeant 2 polls consécutifs avant
// d'accepter une baisse) alors qu'api/fifa-live.js a été simplifié dans une
// session précédente pour faire exactement l'inverse — faire confiance
// directement à la valeur la plus fraîche, avec un compteur PERMANENT de
// buts annulés côté serveur pour gérer les vraies annulations VAR (voir
// homeCancelledGoals dans fifa-live.js). Le serveur est donc déjà la source
// fiable et déjà "protégée" à sa manière ; garder EN PLUS un filtre anti-
// régression ici, côté client, ne protégeait plus rien de réel — ça
// ajoutait juste un délai supplémentaire d'1 poll (~15-30s) avant qu'une
// correction déjà faite par le serveur (ex: glitch ESPN/FIFA isolé
// auto-corrigé au poll suivant) ne redescende à l'écran, ce qui EST le bug
// observé : le serveur avait déjà corrigé, mais ce garde-fou côté client la
// bloquait encore un cycle de plus. On applique donc directement les
// valeurs reçues du serveur (home/away/scorers/cards), sans double
// protection.

/**
 * Convertit un displayClock ESPN ("42:07", "45:00+2:13") en minutes, AVEC la
 * fraction de minute (précision seconde) — pas juste la minute entière.
 *
 * ⚠️ AJOUT (constat utilisateur : la minute affichée traîne un peu en retard
 * sur toute la durée du match). Avant, cette fonction tronquait les secondes
 * (parseInt sur la partie "minutes" seulement) : un coup d'envoi détecté à
 * espnClock="1:45" donnait mins=1, donc kickoffAt = now - 1min alors que
 * 1min45s s'étaient réellement écoulées — 45s de retard figés pour TOUTE la
 * durée du match (kickoffAt n'est calculé qu'une seule fois à la détection,
 * jamais recalculé ensuite, voir setKickoffAt/matchStateTracker.js). Le
 * recalibrage "une minute après" suggéré par l'utilisateur n'aurait rien
 * réglé : la troncature se reproduit identique à CHAQUE lecture (0 à 59s de
 * perte selon la seconde exacte), ce n'est pas un problème de timing du poll
 * — la vraie source était la perte des secondes elles-mêmes. Fix plus simple
 * et qui règle la cause : garder les secondes (fraction de minute). Tous les
 * appelants existants (kickoffAt, pausedAt mi-temps, half2Start, comparaisons
 * de plausibilité type `< 90`/`>= 85`) multiplient déjà ce retour par 60_000
 * ou le comparent à un seuil entier — un float (ex: 1.75 pour "1:45")
 * fonctionne identiquement, juste plus précis, sans toucher aux appelants.
 */
function parseClockMins(clock) {
  if (!clock) return null
  const parsePart = str => {
    const [m, s] = str.split(':')
    const mins = parseInt(m, 10)
    const secs = parseInt(s, 10)
    if (isNaN(mins)) return null
    return mins + (isNaN(secs) ? 0 : secs / 60)
  }
  const plusIdx = clock.indexOf('+')
  if (plusIdx === -1) return parsePart(clock)
  const base = parsePart(clock.slice(0, plusIdx))
  const extra = parsePart(clock.slice(plusIdx + 1))
  return base == null || extra == null ? null : base + extra
}

// ─────────────────────────────────────────────
// Helper : confirmer un FT et planifier l'éviction
// ─────────────────────────────────────────────

function confirmFt(match, now, queryClient, espnEventId) {
  const id = match.id
  setLiveState(id, 'ended', { endedAt: now, espnEventId })
  // Pont Résultats (voir matchStateTracker.js, markRecentlyFinished) — survit
  // à l'éviction du liveTracker 5min plus bas, pour le cas où FD.org met plus
  // longtemps que ça à confirmer FINISHED (bug signalé : match "terminé"
  // invisible en Résultats pendant plus d'1h).
  markRecentlyFinished(match)

  // Persister le score ESPN pour MatchModal post-match
  if (espnScoresCache[id]) {
    try {
      localStorage.setItem(`foot_espn_${id}`, JSON.stringify(espnScoresCache[id]))
    } catch {}
  }

  // ⚠️ AJOUT (18/08, demande utilisateur : "Historique" doit refléter la
  // rencontre qui vient de se terminer, comme les autres championnats déjà
  // couverts (La Liga...) — pas juste TDC/CS/USC, voir fix précédent).
  // `queryClient.invalidateQueries({queryKey:['h2h-fd']})` plus bas force
  // déjà un refetch IMMÉDIAT, mais UNIQUEMENT si l'onglet Historique de CE
  // match est activement monté à la seconde précise où le match se termine
  // — rare en pratique. Dans tous les autres cas (l'immense majorité),
  // l'invalidation marque juste la query "périmée" EN MÉMOIRE : ça suffit
  // tant que l'app reste ouverte en continu jusqu'à la prochaine visite de
  // cet onglet, mais c'est perdu au moindre rechargement complet entre-temps
  // (PWA mise en arrière-plan puis tuée par l'OS, fermeture manuelle...).
  // Le vrai filet qui décide alors si un refetch a lieu, c'est le cache
  // localStorage lu comme `initialData` par useH2H (useMatchDetail.js, clé
  // `h2h_${fdMatchId}`) : s'il contient une copie écrite AVANT la fin du
  // match (ex. Historique consulté en direct pendant le match), son
  // horodatage garde la query "fraîche" (staleTime 60min) même après un
  // rechargement complet — pas depuis la fin du match, depuis CETTE écriture
  // précise. On vide directement cette entrée ici : la prochaine consultation
  // de l'Historique de CE match, quel que soit l'état de session, repart
  // forcément d'un vrai fetch. `fdMatchIdMap_${id}` (matchUtils.js,
  // resolveFdMatchId) donne le vrai id FD.org même pour un match sourcé ESPN
  // (grands championnats dans Accueil) SI déjà résolu au moins une fois —
  // sinon rien à vider, la query n'a de toute façon jamais été mise en cache
  // sous ce nom.
  const fdMatchId = isRealFdMatchId(id) ? id : readCacheStale(`fdMatchIdMap_${id}`)
  if (fdMatchId) removeCache(`h2h_${fdMatchId}`)

  // ft: true → stoppe calcMinute, MatchCard passe en "Terminé"
  try {
    localStorage.setItem(
      `foot_ms_${id}`,
      JSON.stringify({
        ...getMatchState(id),
        ft: true,
        termineAt: now,
      }),
    )
  } catch {}
  emitMatchStateChange()

  queryClient.invalidateQueries({ queryKey: ['liveMatches'] })

  const code = match.competition?.code
  const isWC = isNationalTeamComp(match)

  // Tableau des phases finales (bracket WC/Euro) : football-data.org
  // n'assigne l'équipe qualifiée au tour suivant qu'une fois le match
  // officiellement clôturé côté FD.org — ce délai côté FD.org est hors de
  // notre contrôle. Mais AVANT ce fix, notre propre cache (useWcKnockout,
  // staleTime 10min) ajoutait un délai supplémentaire de NOTRE côté en plus
  // de celui de FD.org : le bracket ne se rafraîchissait jamais suite à une
  // fin de match, seulement au bout de 10min ou en rechargeant la page. Ici
  // on force un refetch dès qu'on sait qu'un match WC/Euro est terminé (2
  // essais, comme pour todayMatches/matches FINISHED ci-dessous, au cas où
  // FD.org lui-même n'aurait pas encore mis à jour au 1er essai). Sans
  // 2e argument, invalidateQueries matche par PRÉFIXE — ['wc-knockout']
  // invalide donc bien ['wc-knockout','WC'] ET ['wc-knockout','EC'] à la fois.
  if (isWC) queryClient.invalidateQueries({ queryKey: ['wc-knockout'] })

  // À 2s : mise à jour immédiate Accueil (recent results) + page Résultats
  setTimeout(() => {
    // Invalider React Query
    queryClient.invalidateQueries({ queryKey: ['todayMatches'] })
    // ⚠️ BUG CORRIGÉ (constat utilisateur : "les cards des matchs à venir dans
    // Accueil ne se mettent pas à jour vite" — vrai surtout en phase finale,
    // où la fin d'un quart de finale détermine l'adversaire réel de la demie
    // suivante) : useUpcomingMatchesAllComps (Accueil, matchs à venir toutes
    // compétitions confondues) utilise sa PROPRE clé de cache dédiée
    // ['matches','ALL_V2',...], jamais couverte par l'invalidation
    // ['matches', code, 'FINISHED'] juste en dessous (clés différentes,
    // aucun préfixe commun) — ce hook restait donc bloqué sur son staleTime
    // normal (jusqu'à 1h) même après ce bloc entier d'invalidations FT.
    // Préfixe ['matches','ALL_V2'] : matche toutes les fenêtres/windowDays en
    // une fois (pas besoin de connaître compIds/windowDays ici).
    queryClient.invalidateQueries({ queryKey: ['matches', 'ALL_V2'] })
    if (code) {
      queryClient.invalidateQueries({ queryKey: ['matches', code, 'FINISHED'] })
      // ⚠️ BUG CORRIGÉ : le classement (useStandings, queryKey ['standings', code])
      // n'était JAMAIS invalidé à la fin d'un match — seul hook de données
      // affectées par un FT à ne recevoir aucune invalidation proactive (audit :
      // aucune autre référence à 'standings' dans tout le code). Concrètement,
      // un utilisateur resté sur la page Classement pendant qu'un match de la
      // même compétition se termine ne voyait jamais le tableau bouger tant que
      // le staleTime (2min) + un déclencheur (refocus/remount) n'arrivaient pas.
      // Même schéma 2s + 5min que le bracket WC juste au-dessus : FD.org peut
      // mettre quelques secondes à recalculer le classement après le FT.
      queryClient.invalidateQueries({ queryKey: ['standings', code] })
      // Même audit, même constat : "Forme récente" (teamForm2) et le
      // classement buteurs/passeurs (scorers) n'étaient pas non plus
      // invalidés. Clé partielle ['teamForm2', code] : matche les deux
      // variantes de saison (2026 pour WC, 'cur' sinon) sans avoir à
      // dupliquer l'invalidation — comportement par défaut de React Query
      // (préfixe de clé, pas besoin de clé exacte).
      queryClient.invalidateQueries({ queryKey: ['teamForm2', code] })
      queryClient.invalidateQueries({ queryKey: ['scorers', code] })
    }
    if (isWC) queryClient.invalidateQueries({ queryKey: ['wc-knockout'] })
    // ⚠️ AJOUT (constat/question utilisateur : "l'historique des rencontres
    // ça bouge quasiment jamais, juste quand le match en question est fini")
    // : useH2H (queryKey ['h2h-fd', matchId], voir useMatchDetail.js) était
    // le seul des 4 (Résultats/ResultPanel/forme récente/H2H) jamais
    // invalidé ici. Clé par matchId (pas par équipe) : on ne peut pas cibler
    // uniquement les confrontations PSG-Rennes par exemple, donc invalidation
    // large par préfixe ['h2h-fd'] (matche tous les matchId) — sans coût réel,
    // React Query ne refetch que les requêtes H2H ACTIVES (une page match
    // ouverte en ce moment précis), jamais en arrière-plan pour rien.
    queryClient.invalidateQueries({ queryKey: ['h2h-fd'] })
    // ⚠️ SUPPRIMÉ (constat utilisateur : "tél en veille, je le rallume, je vais
    // sur Résultats d'un championnat, 'veuillez réessayer plus tard' — alors
    // que j'ai rien fait depuis plus d'une minute") : ce bloc vidait EN PLUS
    // (sans condition) le repli localStorage `foot_matches_${code}_FINISHED`
    // lu par useMatches en cas d'échec réseau (voir useMatchs.js, catch du
    // queryFn : `readCacheStale(key) ?? throw err`). `invalidateQueries`
    // juste au-dessus suffit déjà à déclencher un refetch propre — s'il
    // réussit, `writeCache` écrase de toute façon l'ancien contenu avec les
    // données fraîches. Le vidage manuel ici ne gagnait donc rien de plus,
    // mais ouvrait une vraie fenêtre à risque : si CE refetch précis échoue
    // (429/403 — plausible juste après une veille, où plusieurs hooks
    // deviennent stale en même temps et repartent tous ensemble au réveil,
    // voir main.jsx `refetchOnReconnect`), le filet de secours qu'on venait
    // de vider n'était plus là pour servir la dernière copie connue — d'où
    // l'erreur visible au lieu d'un simple repli silencieux sur l'ancien
    // score (qui se corrige de toute façon au refetch suivant).
  }, 2_000)

  // Éviction réelle après 5min (grace period : widget reste avec "Terminé")
  // Aussi un 2e essai pour le bracket, le classement, la forme et les
  // buteurs/passeurs : si FD.org n'avait pas encore mis à jour au 1er essai
  // (2s), il y a de bonnes chances que ce soit fait 5min plus tard.
  setTimeout(() => {
    markEnded(id)
    delete espnScoresCache[id]
    clearMatchState(id, { preserveEnded: true })
    queryClient.invalidateQueries({ queryKey: ['liveMatches'] })
    queryClient.invalidateQueries({ queryKey: ['todayMatches'] })
    queryClient.invalidateQueries({ queryKey: ['matches', 'ALL_V2'] })
    if (code) {
      queryClient.invalidateQueries({ queryKey: ['matches', code, 'FINISHED'] })
      queryClient.invalidateQueries({ queryKey: ['standings', code] })
      queryClient.invalidateQueries({ queryKey: ['teamForm2', code] })
      queryClient.invalidateQueries({ queryKey: ['scorers', code] })
    }
    if (isWC) queryClient.invalidateQueries({ queryKey: ['wc-knockout'] })
    queryClient.invalidateQueries({ queryKey: ['h2h-fd'] })
  }, 5 * 60_000)
}

// ─────────────────────────────────────────────
// Pending kickoff — affichage immédiat à l'heure prévue
// ─────────────────────────────────────────────

/**
 * Détecte les matchs SCHEDULED dont l'heure de KO est atteinte.
 * Appelle markPendingKickoff() → widget s'affiche avec "Débute".
 * Pré-seed espnScoresCache avec des 0 pour que les stats s'affichent dès le départ.
 * Dès qu'ESPN confirme STATUS_IN_PROGRESS, markLive() écrase l'entrée pending.
 */
function _checkPendingKickoffs(matches, queryClient) {
  const now = Date.now()
  let changed = false

  // Voir purgeStaleTracker (liveTracker.js) : purge aussi pendant une
  // utilisation continue de l'app, pas seulement au retour au premier plan
  // (visibilitychange) — ce cycle de poll tourne déjà toutes les 10-30s tant
  // que l'app est ouverte, endroit naturel pour ce nettoyage périodique.
  purgeStaleTracker()

  for (const match of matches) {
    // FD.org utilise 'TIMED' pour les matchs à venir (WC inclus), pas seulement 'SCHEDULED'
    if (match.status !== 'SCHEDULED' && match.status !== 'TIMED') continue
    if (isTrackedLive(match.id)) continue

    // espnNativeSlug : coupes nationales/NL/CAN/COPA (voir espnSlugs.js) — même
    // système rapide que les compétitions football-data.org désormais (demande
    // utilisateur), donc même besoin du placeholder "Débute" à l'heure prévue.
    const slug = COMP_ESPN[match.competition?.id] ?? espnNativeSlug(match)
    if (!slug) continue // compétition non suivie → skip

    const utcMs = new Date(match.utcDate).getTime()
    // Fenêtre : entre l'heure prévue et +10min (sécurité si ESPN tarde ou match annulé)
    if (now < utcMs || now - utcMs > PENDING_KICKOFF_WINDOW_MS) continue

    markPendingKickoff(match)

    // ⚠️ NE PAS seed kickoffAt ici sur l'heure prévue. Un essai précédent le
    // faisait pour démarrer le compteur de minutes sans attendre ESPN — mais
    // ça cassait justement le placeholder "Débute" (calcMinute exige
    // `!state.kickoffAt` pour l'afficher, voir matchUtils.js) : le match
    // affichait "1'" dès l'heure prévue même si le coup d'envoi réel avait du
    // retard (poteau, contrôle VAR, retard équipe...). Comportement voulu :
    // "Débute" tant qu'ESPN n'a pas confirmé, puis kickoffAt posé avec la
    // vraie minute ESPN (voir "KO détecté" plus bas dans _doPollESPN) →
    // transition directe vers la bonne minute, jamais "1'" avant le vrai KO.

    // Pré-seeder le cache à 0 si rien encore
    if (!espnScoresCache[match.id]) {
      espnScoresCache[match.id] = {
        home: 0,
        away: 0,
        scorers: [],
        stats: {
          home: { poss: 0, shots: 0, shotsOnTarget: 0, corners: 0 },
          away: { poss: 0, shots: 0, shotsOnTarget: 0, corners: 0 },
        },
      }
      changed = true
    }
  }

  if (changed) {
    queryClient.setQueryData(['espnScores'], { ...espnScoresCache })
    try {
      localStorage.setItem('espn_scores_cache', JSON.stringify(espnScoresCache))
    } catch {}
  }
}

// ─────────────────────────────────────────────
// Safeguards FT — appelés avant le early return, même sans slugs à poller
// ─────────────────────────────────────────────
// ── Étape 2 (06/11) : le serveur décide de la fin des matchs qu'il suit ─────────────────────────
// `serverManagedAt[mid]` = dernière fois qu'une réponse a apporté un état officiel RÉCENT pour ce match
// (voir serverStateVerdict). Tant que c'est le cas (≤ 10 min), les règles « terminé » du téléphone
// (garde-fous ci-dessous, double confirmation locale) ne s'appliquent PAS à ce match : seule la fin
// confirmée par le serveur le termine. Elles restent la règle pour les matchs que le Worker ne suit
// pas, et reprennent d'elles-mêmes si le serveur ne publie plus rien (panne).
// Filet de sécurité : si ESPN annonce la fin depuis SERVER_FT_FALLBACK_MS sans confirmation serveur,
// le téléphone termine le match lui-même (aucun match ne peut rester bloqué en direct à cause du serveur).
const SERVER_MANAGED_MS = 10 * 60_000
const SERVER_FT_FALLBACK_MS = 10 * 60_000
const serverManagedAt = {}
const espnFinalSince = {}
function isServerManaged(mid) {
  return Date.now() - (serverManagedAt[mid] ?? 0) < SERVER_MANAGED_MS
}

// ── Journal de l'ANCIENNE logique (10/11) ───────────────────────────────────────────────────
// Demande utilisateur : « supprimer l'ancienne logique du direct, mais garder le code ». Depuis
// l'étape 2 (06/11, validée le week-end des 7-8/11, ~60 matchs), elle ne tourne plus pour les
// matchs suivis par le serveur ; elle reste un SECOURS (match non suivi, serveur muet > 10 min).
// Avant de l'éteindre pour de bon, on note chaque fois qu'elle termine un match elle-même
// (`sf_legacy_ft`, 20 derniers, visible dans LiveDiag) : si ce journal reste vide, le code peut
// être désactivé sans risque.
function noteLegacyFt(kind, match) {
  try {
    const list = JSON.parse(localStorage.getItem('sf_legacy_ft') ?? '[]')
    list.push({
      at: Date.now(),
      kind,
      id: String(match?.id ?? ''),
      name: `${match?.homeTeam?.name ?? '?'} – ${match?.awayTeam?.name ?? '?'}`,
    })
    localStorage.setItem('sf_legacy_ft', JSON.stringify(list.slice(-20)))
  } catch {
    /* stockage indisponible */
  }
}

function _runFtSafeguards(matches, now, queryClient) {
  // Pool combiné : matches FD.org du jour + matchs stockés dans liveTracker
  const allLive = [...matches]
  for (const lm of getLiveMatches()) {
    if (!allLive.some(m => m.id === lm.id)) allLive.push(lm)
  }

  // Safeguard 1 : pendingFt timeout (45s)
  // ⚠️ BUG CORRIGÉ : `Number(midStr)` cassait tout match dont l'id n'est pas
  // purement numérique — cas des matchs de club sourcés via espnAdapter.js,
  // dont l'id a la forme `espn-PD-401882920` (string). Number("espn-PD-...")
  // = NaN, donc getLiveState/isTrackedLive/allLive.find() ne matchaient
  // JAMAIS pour ces matchs → safeguard totalement inopérant pour tous les
  // matchs de club (seule la Coupe du Monde, avec des ids FD.org numériques,
  // n'était pas touchée). Fix : on résout le match d'abord (comparaison
  // souple via String()), puis on récupère mid = match.id — donc un id
  // numérique reste un number, un id string reste un string, cohérent avec
  // le reste du code.
  for (const [midStr, pft] of Object.entries(pendingFt)) {
    if (now - pft.since < 45_000) continue
    delete pendingFt[midStr]
    const match = allLive.find(m => String(m.id) === midStr)
    if (!match) continue
    const mid = match.id
    if (getLiveState(mid).state === 'ended') continue
    if (isServerManaged(mid)) continue
    if (!isTrackedLive(mid)) continue
    console.log(`[useLiveMinute] pendingFt timeout → FT auto-confirmé match ${mid}`)
    noteLegacyFt('garde-fou 1 (confirmation locale)', match)
    confirmFt(match, now, queryClient)
  }

  // Safeguard 2 : durée max live — dernier filet de sécurité si ESPN ne confirme
  // jamais le FT. ⚠️ 150min était trop court pour un match à prolongations + tirs
  // au but (90min + arrêts + 15min pause + 30min ET + tab ≈ 160-180min) — pertinent
  // maintenant qu'on est en phase à élimination directe. Si ESPN indique encore
  // explicitement que le match est en cours (prolongations, tirs au but...), on ne
  // force pas le FT et on relève le plafond à 200min au lieu de 150.
  for (const lm of getLiveMatches()) {
    const mid = lm.id
    if (getLiveState(mid).state === 'ended') continue
    if (isServerManaged(mid)) continue
    if (pendingFt[mid]) continue
    const ageMin = (now - new Date(lm.utcDate)) / 60_000
    const espnStatus2 = getMatchState(mid).espnStatus
    const stillGoingPerEspn =
      espnStatus2 === 'STATUS_IN_PROGRESS' ||
      espnStatus2 === 'STATUS_HALFTIME' ||
      espnStatus2 === 'STATUS_END_PERIOD' ||
      espnStatus2 === 'STATUS_EXTRA_TIME' ||
      espnStatus2 === 'STATUS_OVERTIME' ||
      espnStatus2 === 'STATUS_SHOOTOUT'
    const limit = stillGoingPerEspn ? 200 : 150
    if (ageMin < limit) continue
    console.log(`[useLiveMinute] match ${mid} > ${limit}min → FT forcé`)
    noteLegacyFt('garde-fou 2', lm)
    confirmFt(lm, now, queryClient)
  }

  // Safeguard 3 : FD.org confirme FINISHED mais match encore dans liveTracker
  // ⚠️ FD.org réplique parfois les faux STATUS_FINAL de FIFA (ex: "FINISHED" à 72').
  //   Double garde : âge plausible (>= 85min) ET ESPN ne dit pas encore IN_PROGRESS.
  for (const lm of getLiveMatches()) {
    const mid = lm.id
    if (getLiveState(mid).state === 'ended') continue
    if (isServerManaged(mid)) continue
    if (pendingFt[mid]) continue
    const fdMatch = allLive.find(m => m.id === mid)
    if (!fdMatch || fdMatch.status !== 'FINISHED') continue
    // Garde âge : ignorer si le match a moins de 85min (faux FT de transition FIFA/FD.org)
    const ageMin3 = (now - new Date(lm.utcDate)) / 60_000
    if (ageMin3 < 85) {
      console.log(
        `[useLiveMinute] Safeguard 3 ignoré — FD.org FINISHED mais ${Math.round(ageMin3)}min < 85 (faux FT ?)`,
      )
      continue
    }
    // Garde ESPN : si ESPN confirme toujours que le match est en cours, on lui fait confiance.
    // ⚠️ Manquaient STATUS_EXTRA_TIME/OVERTIME/SHOOTOUT : un match en prolongations ou
    // tirs au but (phase à élimination directe) pouvait être marqué "Terminé" à tort si
    // FD.org renvoyait déjà FINISHED (souvent en avance/imprécis) pendant qu'ESPN
    // indiquait encore le match en cours.
    const ms3 = getMatchState(mid)
    if (
      ms3.espnStatus === 'STATUS_IN_PROGRESS' ||
      ms3.espnStatus === 'STATUS_HALFTIME' ||
      ms3.espnStatus === 'STATUS_END_PERIOD' ||
      ms3.espnStatus === 'STATUS_EXTRA_TIME' ||
      ms3.espnStatus === 'STATUS_OVERTIME' ||
      ms3.espnStatus === 'STATUS_SHOOTOUT'
    ) {
      console.log(`[useLiveMinute] Safeguard 3 ignoré — FD.org FINISHED mais ESPN=${ms3.espnStatus} (priorité ESPN)`)
      continue
    }
    console.log(`[useLiveMinute] match ${mid} FINISHED (FD.org, ${Math.round(ageMin3)}min) → FT`)
    noteLegacyFt('garde-fou 3', lm)
    confirmFt(lm, now, queryClient)
  }

  // Safeguard 4 : match disparu du scoreboard ESPN depuis > 5min après avoir été vu
  // ⚠️ BUG CORRIGÉ (constat utilisateur : une card reste bloquée à "90+1'"
  // pendant 30min+ alors que le match est réellement terminé depuis un
  // moment) : lastSeenInEspn est une Map EN MÉMOIRE (module-level, PAS
  // persistée localStorage, voir sa déclaration en tête de fichier) — si
  // l'app est rechargée/relancée APRÈS qu'un match soit passé en live, ce
  // match n'a JAMAIS été "vu" pendant CETTE session (lastSeen === undefined
  // dans cette nouvelle Map vide), donc `if (!lastSeen) continue` le
  // sautait indéfiniment, quel que soit le temps réel écoulé — ce garde-fou
  // ne pouvait ALORS JAMAIS se déclencher pour lui, peu importe combien de
  // temps passait. Cas concret qui a révélé le bug : une entrée liveTracker
  // "orpheline" (2 ids différents pour le même vrai match, voir le fix
  // isEspnWorking plus tôt cette session) qui perd systématiquement le
  // matching ESPN à chaque poll (l'autre id — le bon — gagne le verrou
  // usedEspnIds côté serveur, voir api/fifa-live.js) ne reçoit plus que du
  // fromCache=true (jamais lastSeenInEspn mis à jour, voir le `if
  // (!fromCache) lastSeenInEspn[mid] = now` plus haut dans ce fichier) — et
  // CAS 1 continue quand même d'appeler markLive() sur cette donnée périmée,
  // rafraîchissant sans fin son TTL liveTracker : ce match ne pouvait ni se
  // faire rattraper par ce garde-fou (jamais "vu" dans cette Map, donc
  // sauté), ni expirer naturellement (TTL sans cesse renouvelé) → bloqué
  // pour de bon, potentiellement indéfiniment.
  // Fix : à la 1ère rencontre d'un match jamais vu cette session, on
  // initialise lastSeenInEspn à maintenant plutôt que de sauter
  // indéfiniment — le compte à rebours de 5min démarre dès cet instant au
  // lieu de ne jamais démarrer. Sans risque pour un match VRAIMENT en cours
  // qui matche normalement : un poll frais (fromCache=false, quelques
  // secondes à quelques dizaines de secondes plus tard vu les TTL serveur)
  // remet lastSeenInEspn à jour bien avant les 5min, et ageMin >= 90 reste
  // exigé en plus — aucun risque de forcer un FT sur un match qui vient de
  // débuter.
  for (const lm of getLiveMatches()) {
    const mid = lm.id
    if (getLiveState(mid).state === 'ended') continue
    if (isServerManaged(mid)) continue
    if (pendingFt[mid]) continue
    if (!lastSeenInEspn[mid]) lastSeenInEspn[mid] = now
    const lastSeen = lastSeenInEspn[mid]
    if (now - lastSeen < 5 * 60_000) continue
    const ageMin = (now - new Date(lm.utcDate)) / 60_000
    if (ageMin < 90) continue
    console.log(`[useLiveMinute] match ${mid} disparu d'ESPN depuis ${Math.round((now - lastSeen) / 60_000)}min → FT`)
    noteLegacyFt('garde-fou 4', lm)
    confirmFt(lm, now, queryClient)
  }
}

// ─────────────────────────────────────────────
// ESPN — couche primaire (via /api/fifa-live)
// ─────────────────────────────────────────────

async function _doPollESPN(matches, queryClient, forceFresh = false) {
  const now = Date.now()

  // ── Pending kickoff : afficher le widget dès l'heure prévue ──
  _checkPendingKickoffs(matches, queryClient)

  // Étendre matches avec les matchs persistés dans liveTracker
  // → fix cold start PWA : matches[] vide pendant 1-2s au chargement
  const allMatches = [...matches]
  for (const lm of getLiveMatches()) {
    if (!allMatches.some(m => m.id === lm.id)) allMatches.push(lm)
  }

  // Filtrer les matchs dans la fenêtre de poll (0min → +150min).
  // Exception WC (FIFA, compId=2000) : on commence 60min avant le KO pour récupérer
  // les IDs FIFA (IdCompetition/Season/Stage) en cache Redis avant le coup d'envoi.
  // Cela permet d'afficher les compos dès que FIFA les publie (~1h avant).
  // ⚠️ Sûr : fifaToEspnStatus() retourne STATUS_SCHEDULED pour Period=0 → pas de faux KO.
  const toTrack = allMatches.filter(m => {
    const elapsed = (now - new Date(m.utcDate)) / 60_000
    const preBuffer = m.competition?.id === 2000 ? -60 : 0 // WC : poll 60min avant
    return (elapsed >= preBuffer && elapsed <= 150) || isTrackedLive(m.id)
  })

  if (toTrack.length === 0) {
    _runFtSafeguards(allMatches, now, queryClient)
    return
  }

  // ── Détection "coup d'envoi bloqué" → force un poll frais ──────────────────
  // ⚠️ AJOUT (question utilisateur : "si ESPN nous envoie l'info mais qu'on ne
  // la capte pas, comment on fait ?") : le cache serveur fast-path (fm:fresh,
  // TTL 12s, voir api/fifa-live.js) sert à ÉCONOMISER des appels ESPN quand
  // plusieurs utilisateurs regardent le même match en même temps — mais dans
  // le pire cas, il peut aussi renvoyer une réponse "toujours programmé"
  // légèrement périmée. Sans garde-fou, un match resterait bloqué sur
  // "Débute" jusqu'à ce qu'un poll (le nôtre ou celui d'un autre utilisateur)
  // tombe par hasard hors de cette fenêtre de 12s. Ici : si un match a
  // dépassé son heure de coup d'envoi de plus de STUCK_KICKOFF_MS SANS
  // qu'ESPN n'ait jamais été confirmé "en cours" pour LUI (state.espnStatus
  // toujours vide/SCHEDULED, pas de kickoffAt), on force CE poll précis à
  // contourner le cache serveur — garantit un vrai aller-retour ESPN frais
  // au lieu de compter sur un hasard favorable. Ne s'applique qu'à ce cas
  // précis (pas de faux-positif possible sur un match déjà confirmé live).
  const STUCK_KICKOFF_MS = 1 * 60_000
  const hasStuckKickoff = toTrack.some(m => {
    if (m.status !== 'SCHEDULED' && m.status !== 'TIMED') return false
    const utcMs = new Date(m.utcDate).getTime()
    if (now - utcMs < STUCK_KICKOFF_MS) return false
    const st = getMatchState(m.id)
    return (!st.espnStatus || st.espnStatus === 'STATUS_SCHEDULED') && !st.kickoffAt
  })
  const effectiveForceFresh = forceFresh || hasStuckKickoff

  try {
    // ── Appel au nouvel endpoint server-side ──
    // Fetch ESPN + Redis cache + matching + stats → retourne { [fdMatchId]: { ... } }
    // ⚠️ Timeout obligatoire : sans lui, une requête réseau qui traîne (connexion
    // mobile instable, cellulaire faible signal...) reste "pending" indéfiniment.
    // Or pollESPN() pose un verrou (_pollInProgress) tant que ce fetch n'est pas
    // résolu — TOUS les polls suivants (Worker toutes les ~15-20s, retour au
    // premier plan, etc.) sont alors simplement mis en file d'attente sans jamais
    // s'exécuter → le score en direct reste figé jusqu'à ce que CE fetch finisse
    // par aboutir (potentiellement plusieurs minutes sans limite côté navigateur).
    // Root cause identifiée d'un gel de score signalé (~10min, appli pourtant au
    // premier plan) : ce fetch n'avait aucune limite de temps. Avec le timeout,
    // il échoue proprement en 10s max → le catch ci-dessous relâche le verrou via
    // le finally de pollESPN(), et le tick suivant peut repartir sur un fetch frais.
    // forceFresh : utilisé au retour au premier plan (voir onVisible plus bas).
    // Le cache Redis serveur (6-8s) peut sinon renvoyer un score pré-but si un
    // but a été marqué juste avant/pendant que l'app était en arrière-plan et
    // qu'un autre appel (n'importe quel utilisateur) a rafraîchi ce cache
    // juste avant notre retour au premier plan — les 2 polls de rattrapage
    // (immédiat + à 3s) tombaient alors sur le MÊME cache encore valide,
    // laissant le score figé jusqu'au prochain cycle naturel du cache.
    // forceFresh demande au serveur de contourner ce cache pour CET appel
    // précis, sans changer le TTL normal utilisé par tous les autres polls.
    const res = await fetch('/api/fifa-live', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ matches: toTrack, forceFresh: effectiveForceFresh }),
      signal: AbortSignal.timeout(10_000),
    })

    if (!res.ok) {
      espnFailStreak++
      if (espnFailStreak >= 3) {
        setEspnWorking(false)
        _wasEspnStruggling = true
      }
      _runFtSafeguards(allMatches, now, queryClient)
      return
    }

    espnFailStreak = 0
    setEspnWorking(true)
    if (_wasEspnStruggling) {
      _wasEspnStruggling = false
      forceFullResync(queryClient)
    }
    try {
      localStorage.setItem('foot_espn_last_poll', String(Date.now()))
    } catch {}

    // liveData = { [fdMatchId]: { espnEventId, espnSlug, espnStatus, espnClock, espnPeriod, home, away, scorers, stats, fromCache? } }
    const liveData = await res.json()

    // ⚠️ BUG CORRIGÉ (root cause de "Débute" bloqué + buteurs/cartons/stats
    // absents sur LiveMatchPage pour TOUS les matchs de club) : `Number(midStr)`
    // convertissait l'id renvoyé par le serveur en NaN dès que ce n'était pas
    // un nombre pur. Or api/fifa-live.js renvoie `result[fdMatch.id] = {...}`
    // avec l'id TEL QUEL — et pour les matchs de club (sourcés via
    // espnAdapter.js, PAS FD.org), l'id a la forme string "espn-PD-401882920"
    // (voir normalizeEvent() dans espnAdapter.js). Number("espn-PD-...") = NaN,
    // donc `allMatches.find(m => m.id === mid)` ne matchait JAMAIS pour ces
    // matchs → toute la donnée live calculée côté serveur (score, minute,
    // buteurs, cartons, stats, statut ESPN) était silencieusement jetée à
    // chaque poll, pour chaque match de club, sans exception. Seule la Coupe
    // du Monde (ids FD.org numériques) n'était pas affectée — d'où l'écart
    // observé entre CDM (ça marchait) et championnats de club (ça ne marchait
    // jamais). Fix : on résout le match par comparaison souple (String()),
    // puis mid = match.id — un id numérique reste un number, un id string
    // reste un string, cohérent avec le reste du fichier (pendingFt,
    // getMatchState, espnScoresCache...).
    for (const [midStr, data] of Object.entries(liveData)) {
      const match = allMatches.find(m => String(m.id) === midStr)
      if (!match) continue
      const mid = match.id

      const {
        espnStatus,
        espnClock,
        espnPeriod,
        home,
        away,
        scorers,
        cards,
        stats,
        fromCache,
        homeShootout,
        awayShootout,
      } = data

      // Mémoriser que ce match est visible dans le scoreboard ESPN (sauf si fromCache)
      if (!fromCache) lastSeenInEspn[mid] = now

      const prevState = getMatchState(mid)
      const matchAge = (now - new Date(match.utcDate)) / 60_000

      // ── Verrou anti-résurrection post-FT ──────────────────────────────────────
      // BUG CORRIGÉ (constat utilisateur : le widget live disparaît correctement
      // à la fin du match, puis réapparaît "en cours" avec un score pas à jour au
      // relancement de l'app, avant de repartir pour de bon un peu plus tard).
      // Cause : confirmFt() n'est appelé qu'après des gardes stricts (horloge
      // ≥85min ET score stable entre 2 polls) — une fois le FT confirmé
      // (liveState='ended'), un poll ULTÉRIEUR qui reçoit par erreur un statut
      // "en cours" (mauvais matching FIFA/ESPN, cache Redis partagé pas encore
      // rafraîchi côté serveur, glitch de flux) n'était PAS bloqué : CAS 1 et le
      // fallback J-1 ci-dessous appelaient setLiveState('live')/markLive() sans
      // vérifier qu'on avait déjà un FT confirmé, effaçant le flag `ft` et
      // remettant le match dans liveTracker avec un score obsolète. Comme
      // liveTracker persiste en localStorage, ce faux retour "live" survivait
      // au rechargement de l'app tant qu'un poll suivant ne re-confirmait pas
      // le vrai FT. Un match réellement terminé ne redevient jamais légitimement
      // "en cours" dans la même journée → on verrouille : une fois 'ended', plus
      // aucun signal ultérieur ne peut faire marche arrière.
      //
      // ⚠️ NUANCE AJOUTÉE (constat utilisateur : "l'app dit que le match est
      // terminé alors qu'il ne l'est pas encore" — Séville-Rayo, toujours
      // STATUS_SECOND_HALF à 90'+8' côté ESPN au moment du signalement, juste
      // après un penalty à la 90'+7' et un carton rouge à la 88' : exactement
      // le genre de séquence chaotique en fin de temps additionnel où ESPN
      // peut renvoyer FINAL par erreur 2 polls d'affilée — la confirmation
      // pendingFt exige normalement 2 polls DIFFÉRENTS avec FINAL pour se
      // déclencher, donc un vrai faux-positif ici, pas juste un glitch d'un
      // seul poll déjà filtré par ce mécanisme). Le verrou ci-dessus était
      // absolu par construction : correct pour bloquer le bug qu'il corrige
      // (mauvais matching → données d'un event ESPN DIFFÉRENT), mais il
      // empêchait aussi de corriger un vrai faux FT sur CE MÊME match. On
      // distingue les deux cas via espnEventId (stocké par confirmFt) : si
      // c'est le MÊME event ESPN qui redevient actif (pas un match différent
      // mal matché) dans une fenêtre de grâce bornée après la fin déclarée,
      // c'est la preuve que c'était un faux FT — on débloque. Une résurrection
      // avec un espnEventId différent (le vrai bug d'origine) reste bloquée
      // comme avant.
      // ── Correction statuts FIFA implausibles ─────────────────────────────────
      // FIFA retourne parfois STATUS_EXTRA_TIME/OVERTIME lors de transitions normales
      // (halftime, début 2e MT) — même bug que le faux STATUS_FINAL à la 21e min.
      // Condition : clock < 90' ET matchAge < 90min → impossible d'être en prolongations.
      // ⚠️ DÉPLACÉ avant isFalseEndedReversal (voir juste en dessous) : ce
      // dernier a besoin de safeStatus pour vérifier que le match est VRAIMENT
      // encore en cours avant de lever le verrou anti-résurrection.
      let safeStatus = espnStatus
      let safePeriod = espnPeriod ?? null
      if (safeStatus === 'STATUS_EXTRA_TIME' || safeStatus === 'STATUS_OVERTIME') {
        const clockMins = parseClockMins(espnClock)
        const etImplausible = (clockMins === null || clockMins < 90) && matchAge < 90
        if (etImplausible) {
          safeStatus = 'STATUS_IN_PROGRESS'
          // Période estimée depuis matchAge (1re MT si < 50min depuis utcDate, 2e MT sinon)
          safePeriod = matchAge < 50 ? 1 : 2
        }
      }

      const liveStateInfo = getLiveState(mid)
      // ── État officiel du serveur (06/11, voir serverLiveState.js) ─────────────────
      // `final` : fin confirmée par le Worker → le match est terminé, aucune réponse (même « en cours »)
      // ne peut le remettre en direct. `live` : le Worker voit le match en cours (vu APRÈS la fin
      // enregistrée sur ce téléphone) → le verrou local « terminé » est levé. Sans donnée récente : rien
      // ne change, logique d'avant.
      const sv = serverStateVerdict(data.serverState)
      // Cote d'avant-match relevée par le Worker (19/11) : point de départ commun du direct pour toutes
      // les apps (utilisée seulement si ce téléphone n'a pas lui-même affiché la cote avant le match).
      if (data.serverState?.po) rememberServerPregameOdds(mid, data.serverState.po)
      if (sv.seenAt) serverManagedAt[mid] = Date.now()
      const serverLiftsLock = sv.live && liveStateInfo.state === 'ended' && sv.seenAt > (liveStateInfo.endedAt ?? 0)
      // ⚠️ BUG CORRIGÉ (constat utilisateur : un match VRAIMENT terminé
      // depuis longtemps réapparaît "en cours" quand on rouvre l'app
      // quelques minutes après, avant de redisparaître peu après) : cette
      // condition ne vérifiait QUE "même espnEventId + moins de 20min depuis
      // la fin déclarée" — sans jamais regarder le statut ESPN reçu à CE
      // poll précis. Résultat : rouvrir l'app sur N'IMPORTE QUEL match
      // correctement terminé, tant que c'était il y a moins de 20min,
      // débloquait TOUJOURS le verrou anti-résurrection (`clearFtFlags`),
      // même quand la donnée fraîche reçue disait encore FINAL — ce n'est
      // que le poll SUIVANT (2e confirmation FINAL nécessaire, voir
      // pendingFt) qui refermait le match, d'où le flash "réapparaît puis
      // redisparaît". Ajout de `LIVE_ISH_STATUSES.has(safeStatus)` : le
      // verrou n'est levé QUE si la donnée reçue à CET instant montre
      // réellement un match encore actif (le vrai cas "faux FT" que ce
      // mécanisme est censé corriger) — un FINAL fraîchement reconfirmé ne
      // lève plus jamais le verrou pour rien.
      const localFalseEndedReversal =
        liveStateInfo.state === 'ended' &&
        liveStateInfo.espnEventId != null &&
        data.espnEventId != null &&
        String(liveStateInfo.espnEventId) === String(data.espnEventId) &&
        now - (liveStateInfo.endedAt ?? 0) < REVERSAL_GRACE_MS &&
        // ⚠️ AJOUT (05/11, constat utilisateur : app en arrière-plan pendant les fins de match, au
        // retour « 97' » puis retour à « 84' » alors que les matchs étaient finis, restés dans
        // « En direct » jusqu'à fermer/rouvrir l'app). Cause : un poll parti AVANT la mise en veille
        // (match à la 84e) reste suspendu avec l'app, puis se termine APRÈS que le poll de reprise a
        // confirmé la fin — sa réponse périmée « en cours » levait ce verrou et remettait le match en
        // direct. `now` est l'heure de DÉPART de ce poll (voir _doPollESPN) : on n'accepte une
        // « résurrection » que d'une donnée demandée APRÈS la fin déclarée. Même principe que
        // isStaleFtReversal plus bas, qui ne protégeait que clearFtFlags, pas ce verrou.
        now > (liveStateInfo.endedAt ?? 0) &&
        LIVE_ISH_STATUSES.has(safeStatus)
      const isFalseEndedReversal = !sv.final && (serverLiftsLock || localFalseEndedReversal)
      if (isFalseEndedReversal) {
        console.log(
          `[useLiveMinute] ${serverLiftsLock ? 'Serveur : match en cours' : 'Faux FT corrigé (même espnEventId)'} — match ${mid} — déblocage du verrou anti-résurrection`,
        )
        setLiveState(mid, 'live')
        clearFtFlags(mid)
      }
      const alreadyEnded = liveStateInfo.state === 'ended' && !isFalseEndedReversal

      // ── Garde anti-régression "Terminé" ───────────────────────────────────────
      // BUG CORRIGÉ (constat utilisateur : "Terminé" déjà affiché correctement,
      // puis revient à "pas fini" quelques secondes après un retour d'arrière-plan
      // de 5min+, avant de re-confirmer "Terminé"). Cause : au retour au premier
      // plan, plusieurs polls partent en parallèle (immédiat + 3s + watchdog) —
      // un poll démarré AVANT la mise en veille peut être resté en vol pendant
      // toute la durée de la mise en veille (le réseau/JS est suspendu par l'OS,
      // pas juste ralenti) et résoudre APRÈS qu'un poll plus récent ait déjà
      // confirmé le FT. Sa réponse "en cours" est alors périmée (obsolète) et ne
      // doit pas effacer un "Terminé" déjà confirmé.
      // Fix : on compare l'heure de DÉMARRAGE de ce poll (`now`, capturé avant le
      // fetch en haut de _doPollESPN) à `termineAt` (heure de confirmation FT).
      // Si ce poll a démarré AVANT que le FT ait été confirmé → sa donnée est
      // trop vieille → on n'efface PAS le flag ft.
      // N'empêche PAS la correction d'un vrai faux FT (bug de la 21e minute
      // déjà corrigé) : dans ce cas le poll correcteur démarre APRÈS termineAt
      // (le faux FT étant déjà passé), donc ce garde le laisse passer normalement.
      const isStaleFtReversal = prevState.ft === true && prevState.termineAt != null && now < prevState.termineAt

      // Toujours écrire les données ESPN (pour calcMinute + interpolation)
      setEspnData(mid, { espnClock, espnStatus: safeStatus, espnPeriod: safePeriod })

      // Fin confirmée par le serveur (voir sv plus haut) : terminé tout de suite, sans attendre la
      // double confirmation locale (pendingFt). Score/buteurs de CE poll gardés pour l'instantané final.
      if (sv.final && !alreadyEnded) {
        console.log(`[useLiveMinute] Serveur : fin confirmée — match ${mid}`)
        delete pendingFt[mid]
        const prev = espnScoresCache[mid] ?? {}
        espnScoresCache[mid] = {
          ...prev,
          ...(home != null ? { home, homeCap: nextScoreCap(prev.homeCap, prev.home, home, now) } : {}),
          ...(away != null ? { away, awayCap: nextScoreCap(prev.awayCap, prev.away, away, now) } : {}),
          ...(scorers ? { scorers } : {}),
          ...(cards ? { cards } : {}),
          ...(stats ? { stats } : {}),
          espnEventId: data.espnEventId ?? prev.espnEventId,
          espnSlug: data.espnSlug ?? prev.espnSlug,
        }
        confirmFt(match, now, queryClient, data.espnEventId)
        continue
      }

      // ════════════════════════════════════════════════════════════════════
      // CAS 1 : Match EN COURS — utilise safeStatus (statuts corrigés inclus)
      // ════════════════════════════════════════════════════════════════════
      if (!alreadyEnded && LIVE_ISH_STATUSES.has(safeStatus)) {
        delete espnFinalSince[mid]
        if (getLiveState(mid).state !== 'live') setLiveState(mid, 'live')
        delete pendingFt[mid]
        if (!isStaleFtReversal) clearFtFlags(mid)
        markLive(match)

        const prevCache = espnScoresCache[mid]

        // Score/buteurs/cartons : valeurs serveur directement (voir
        // commentaire "Score/buteurs : on fait confiance directement au
        // serveur" en tête de fichier) — api/fifa-live.js gère déjà les
        // annulations VAR et la stabilité des listes de son côté.
        const safeHomeShootout =
          prevCache?.homeShootout != null && homeShootout != null
            ? Math.max(homeShootout, prevCache.homeShootout)
            : (homeShootout ?? prevCache?.homeShootout ?? null)
        const safeAwayShootout =
          prevCache?.awayShootout != null && awayShootout != null
            ? Math.max(awayShootout, prevCache.awayShootout)
            : (awayShootout ?? prevCache?.awayShootout ?? null)

        espnScoresCache[mid] = {
          home: home,
          away: away,
          // But annulé (VAR, 13/12) : voir nextScoreCap / mergeLive (matchUtils.js).
          homeCap: nextScoreCap(prevCache?.homeCap, prevCache?.home, home, now),
          awayCap: nextScoreCap(prevCache?.awayCap, prevCache?.away, away, now),
          scorers: scorers,
          cards: cards,
          stats: stats ?? prevCache?.stats ?? null,
          homeShootout: safeHomeShootout,
          awayShootout: safeAwayShootout,
          espnEventId: data.espnEventId,
          espnSlug: data.espnSlug,
        }

        // ⚠️ AJOUT (demande utilisateur : "faire un système quand y'a un but,
        // à chaque but mettre à jour le classement") : useStandings.js a son
        // propre staleTime (voir son fichier) qui ne se rafraîchit pas tout
        // seul juste parce qu'un but vient d'être marqué dans un match en
        // cours — un utilisateur resté sur l'onglet Classement pendant un
        // match ne voyait le tableau bouger qu'au prochain cycle normal du
        // hook, pas au moment du but. On invalide dès qu'un but (ou une
        // annulation VAR) est détecté ici — même mécanisme déjà en place
        // pour la fin de match (voir confirmFt plus haut dans ce fichier),
        // juste déclenché plus tôt, à chaque changement de score plutôt
        // qu'au FT uniquement. `prevCache` non-null exigé : sur le tout
        // 1er poll d'un match (pas de valeur précédente en mémoire), ce
        // n'est pas un but, juste l'arrivée du score initial — pas la peine
        // d'invalider pour ça. Sans coût réel si personne ne regarde
        // Classement à cet instant (React Query ne refetch que les requêtes
        // ACTIVES, voir le même raisonnement dans confirmFt).
        if (prevCache && (prevCache.home !== home || prevCache.away !== away)) {
          const code = match.competition?.code
          if (code) queryClient.invalidateQueries({ queryKey: ['standings', code] })
        }
      }

      // ── KO détecté (1ère MT, kickoffAt pas encore connu) ──
      if (safeStatus === 'STATUS_IN_PROGRESS' && (safePeriod ?? 1) === 1 && !prevState.kickoffAt) {
        const mins = parseClockMins(espnClock)
        if (mins != null && mins > 0) setKickoffAt(mid, now - mins * 60_000)
      }

      // ── HT détecté ──
      // Poser pausedAt=now serait faux si on détecte la mi-temps en retard
      // (app fermée/arrière-plan pendant le vrai coup de sifflet) : ça ferait
      // repartir "reprise dans 15min" de zéro alors que la pause est peut-être
      // déjà bien avancée (bug signalé). Correctif — PAS une moyenne devinée :
      // ESPN GÈLE son horloge (espnClock) sur la minute réelle atteinte au
      // coup de sifflet ("45:00", ou "45:00+3:00" s'il y a eu 3min d'arrêts de
      // jeu) et la maintient identique tant que dure la pause — qu'on
      // l'observe à l'instant précis ou 10min plus tard, la valeur lue est la
      // MÊME donnée réelle. On calcule donc pausedAt = kickoff + cette vraie
      // durée jouée, pas une estimation à peu près.
      // Seul residuel non garanti : le kickoff de référence lui-même.
      //   1. prevState.kickoffAt (confirmé par ESPN) si l'app a vu le coup
      //      d'envoi à un moment donné — fiable.
      //   2. match.utcDate (heure programmée FD.org) sinon, TOUJOURS
      //      disponible même si l'app n'a jamais tourné avant cet instant —
      //      peut différer de quelques minutes du coup d'envoi réel (retard
      //      terrain, cérémonie...), seule imprécision restante.
      // Si l'horloge ESPN est vide/inexploitable (rare), repli sur 47min
      // (durée moyenne 45min + arrêts de jeu) plutôt que de ne rien poser.
      if (espnStatus === 'STATUS_HALFTIME' && !prevState.pausedAt) {
        const koReference = prevState.kickoffAt ?? new Date(match.utcDate).getTime()
        const realHalfMins = parseClockMins(espnClock)
        const halfMins = realHalfMins != null && realHalfMins > 0 ? realHalfMins : 47
        const estimatedPausedAt = Math.min(now, koReference + halfMins * 60_000)
        trackMatchState({ ...match, status: 'PAUSED' }, estimatedPausedAt)
      }

      // ── 2H détecté ──
      if (
        safeStatus === 'STATUS_IN_PROGRESS' &&
        (safePeriod ?? 1) === 2 &&
        prevState.pausedAt &&
        !prevState.half2Start
      ) {
        const mins = parseClockMins(espnClock)
        // mins - 46 : la 2ème MT commence à 46', donc half2Start = now - (mins-46)min en arrière
        // (mins-45 donnait un décalage systématique de +1')
        if (mins != null) setHalf2Start(mid, now - Math.max(0, mins - 46) * 60_000)
      }

      // ── Repères recalés sur le chrono ESPN (06/12) ──
      // Match retardé (Man United – Coventry, 1 h 35 de retard) ou app ouverte en cours de match :
      // un repère posé à partir de l'heure PRÉVUE peut être faux de plusieurs dizaines de minutes
      // (« 90+67' » au lieu de 53'). Le chrono ESPN qu'on vient de recevoir fait foi : écart > 3 min
      // → on recale le repère dessus.
      if (safeStatus === 'STATUS_IN_PROGRESS') {
        const mins = parseClockMins(espnClock)
        const DRIFT_MS = 3 * 60_000
        if (mins != null && mins > 0) {
          if ((safePeriod ?? 1) === 1 && prevState.kickoffAt) {
            const expected = now - mins * 60_000
            if (Math.abs(prevState.kickoffAt - expected) > DRIFT_MS) setKickoffAt(mid, expected, { force: true })
          } else if (safePeriod === 2 && prevState.half2Start && mins >= 46) {
            const expected = now - (mins - 46) * 60_000
            if (Math.abs(prevState.half2Start - expected) > DRIFT_MS) setHalf2Start(mid, expected)
          }
        }
      }

      // ── Garde : STATUS_FINAL_AET/PEN sans avoir jamais vu la prolongation ──
      // Retour utilisateur : pendant la pause juste avant le début de la
      // prolongation (90min+arrêts), le match a été affiché "Terminé" pendant
      // ~2min (disparu d'Accueil, montré fini dans Résultats, mais toujours
      // en cours sur LiveMatchPage) avant de se corriger tout seul. Root
      // cause probable : ESPN renvoie normalement STATUS_FINAL_AET/PEN
      // uniquement pour une VRAIE fin après prolongations/tab — mais peut, à
      // cette transition précise, l'envoyer par erreur avant même que period
      // ne passe à 3 (même famille de glitch que isFifaSource/etImplausible
      // ci-dessus, sur les statuts finaux plutôt qu'en cours). Une vraie fin
      // après prolongations ne peut logiquement survenir qu'après avoir déjà
      // observé period=3 ou 4 sur un poll PRÉCÉDENT (`prevState.espnPeriod`,
      // pas ce poll-ci qui peut lui-même être le glitch) — sinon ce n'est pas
      // plausible, on garde le match en vie plutôt que de confirmer un FT.
      //
      // ⚠️ BUG CORRIGÉ (retour utilisateur : "stats/compos disparues sur des
      // matchs terminés depuis plusieurs jours, ou fini y'a 1h" — régression
      // introduite par ce garde-fou lui-même) : `prevState.espnPeriod` reflète
      // l'historique LOCAL de CET appareil (localStorage), pas la réalité du
      // match. Pour un appareil qui ouvre l'app pour la 1ère fois APRÈS la fin
      // du match (nouvelle session, nouvel appareil, ou simplement le 1er
      // poll de ce match ici) — cas très fréquent pour un match consulté après
      // coup — `prevState` est vide, `espnPeriod` vaut `undefined`, JAMAIS 3
      // ni 4 : le garde-fou traitait alors à tort une VRAIE fin de match
      // (potentiellement vieille de plusieurs jours) comme un glitch,
      // repassait le match en "toujours en cours" (markLive + clearFtFlags) —
      // le empêchant indéfiniment d'atteindre l'état "Terminé" localement, ce
      // qui bloquait les chemins de cache long-terme (finished=1) au profit
      // des chemins courte durée "en direct", d'où les stats manquantes/
      // incomplètes. `isTrackedLive(mid)` (déjà utilisé plus bas) distingue
      // les 2 cas : true seulement si CET appareil suit CE match en direct de
      // façon continue depuis un poll précédent — c'est UNIQUEMENT dans ce cas
      // qu'un STATUS_FINAL_AET/PEN sans period 3/4 déjà vu est vraiment
      // suspect (glitch en cours de route). Un match jamais suivi avant ce
      // poll (nouvel appareil/session) n'a par définition aucun historique à
      // contredire — on fait confiance à ESPN comme avant ce correctif.
      if (
        !alreadyEnded &&
        isTrackedLive(mid) &&
        (espnStatus === 'STATUS_FINAL_AET' || espnStatus === 'STATUS_FINAL_PEN') &&
        prevState.espnPeriod !== 3 &&
        prevState.espnPeriod !== 4
      ) {
        delete pendingFt[mid]
        markLive(match)
        if (!isStaleFtReversal) clearFtFlags(mid)
        setEspnData(mid, { espnClock: '90:00', espnStatus: 'STATUS_END_PERIOD', espnPeriod: prevState.espnPeriod ?? 2 })
        continue
      }

      // ════════════════════════════════════════════════════════════════════
      // CAS 2 : FT / ANNULÉ / REPORTÉ
      // STATUS_FINAL_AET (après prolongations) et STATUS_FINAL_PEN (après tirs au
      // but) sont les statuts réels renvoyés par ESPN pour un match de phase à
      // élimination directe qui ne se termine pas en 90min — vérifiés sur de
      // vrais matchs (finale CM 2022, CWC 2025). Sans eux, un match qui va en
      // prolongations/tab n'atteignait JAMAIS ce bloc (ni CAS 1, qui ne les
      // reconnaît pas non plus) : confirmFt() n'était jamais appelé par ce
      // chemin, on dépendait uniquement des garde-fous de secours.
      // ════════════════════════════════════════════════════════════════════
      if (
        espnStatus === 'STATUS_FINAL' ||
        espnStatus === 'STATUS_FULL_TIME' ||
        espnStatus === 'STATUS_FINAL_AET' ||
        espnStatus === 'STATUS_FINAL_PEN' ||
        espnStatus === 'STATUS_POSTPONED' ||
        espnStatus === 'STATUS_CANCELED'
      ) {
        if (!isTrackedLive(mid)) continue
        if (getLiveState(mid).state === 'ended') continue

        const prevCache = espnScoresCache[mid]
        const prevStats = prevCache?.stats ?? null

        // Toujours mettre à jour le score (le but est peut-être dans ce poll)
        // — valeurs serveur directement, voir commentaire en tête de fichier
        // ("Score/buteurs : on fait confiance directement au serveur").
        // Même garde anti-régression pour le score des tab (dernier tir décisif
        // pouvant arriver dans le même poll que la confirmation STATUS_FINAL_PEN) :
        // un compteur de tab qui redescend n'est pas un scénario réaliste,
        // contrairement au score classique (annulation VAR déjà gérée côté
        // serveur), donc gardé tel quel ici.
        const ftSafeHomeShootout =
          prevCache?.homeShootout != null && homeShootout != null
            ? Math.max(homeShootout, prevCache.homeShootout)
            : (homeShootout ?? prevCache?.homeShootout ?? null)
        const ftSafeAwayShootout =
          prevCache?.awayShootout != null && awayShootout != null
            ? Math.max(awayShootout, prevCache.awayShootout)
            : (awayShootout ?? prevCache?.awayShootout ?? null)
        espnScoresCache[mid] = {
          ...(prevCache ?? {}),
          home: home,
          away: away,
          // But annulé juste avant le coup de sifflet final (relecture 13/12) : même plafond qu'en direct.
          homeCap: nextScoreCap(prevCache?.homeCap, prevCache?.home, home, now),
          awayCap: nextScoreCap(prevCache?.awayCap, prevCache?.away, away, now),
          scorers: scorers,
          cards: cards,
          stats: stats ?? prevStats,
          homeShootout: ftSafeHomeShootout,
          awayShootout: ftSafeAwayShootout,
          espnEventId: data.espnEventId,
          espnSlug: data.espnSlug,
        }

        if (espnStatus === 'STATUS_POSTPONED' || espnStatus === 'STATUS_CANCELED') {
          setLiveState(mid, 'ended', { endedAt: now })
          setTimeout(() => {
            markEnded(mid)
            clearMatchState(mid)
          }, 5 * 60_000)
          continue
        }

        // Étape 2 (voir isServerManaged) : ESPN annonce la fin, mais pour un match suivi par le serveur,
        // c'est lui qui tranche (sv.final est traité plus haut, avant CAS 1).
        if (sv.seenAt) {
          delete pendingFt[mid]
          if (sv.live) {
            // Le serveur le voit encore en cours : fausse fin ESPN, le match reste en direct.
            delete espnFinalSince[mid]
            markLive(match)
            if (!isStaleFtReversal) clearFtFlags(mid)
            continue
          }
          espnFinalSince[mid] ??= now
          if (now - espnFinalSince[mid] < SERVER_FT_FALLBACK_MS) continue // on attend la confirmation serveur
          console.log(
            `[useLiveMinute] Fin ESPN depuis ${Math.round((now - espnFinalSince[mid]) / 60000)} min sans confirmation serveur → FT local — match ${mid}`,
          )
          delete espnFinalSince[mid]
          noteLegacyFt('fin ESPN sans confirmation serveur (10 min)', match)
          confirmFt(match, now, queryClient, data.espnEventId)
          continue
        }

        // ── Garde : score à égalité en phase à élimination directe ──────────────
        // Un match à élimination directe (8es de finale et plus) ne peut JAMAIS
        // se terminer à égalité après les prolongations : la séance de tirs au
        // but est obligatoire. Si ESPN envoie un simple STATUS_FINAL/FULL_TIME
        // (pas STATUS_FINAL_AET ni STATUS_FINAL_PEN, qui restent des signaux de
        // fin réelle) alors que le score fusionné est encore à égalité, ce n'est
        // pas un vrai FT — ESPN n'a pas encore confirmé le passage aux tab (bug
        // signalé : le match affichait "Terminé" 1-1 juste après le 120e, sans
        // jamais montrer "T.A.B."). On force le passage en tab plutôt que de
        // confirmer un FT qu'on sait impossible.
        const isKnockout = KNOCKOUT_STAGES.includes(match.stage)
        // BUG CORRIGÉ (audit robustesse) : référençait ftSafeHome/ftSafeAway,
        // jamais déclarées nulle part dans ce fichier (seules
        // ftSafeHomeShootout/ftSafeAwayShootout, un concept différent —
        // score des tirs au but — existent). ReferenceError garanti à CHAQUE
        // match atteignant STATUS_FINAL/FULL_TIME/AET/PEN, avalé par le
        // try/catch englobant (plus bas) mais qui interrompait alors le
        // traitement de TOUS les autres matchs restants dans la même boucle
        // Object.entries(liveData) de ce poll — pas juste celui en erreur.
        // Le score déjà fusionné à comparer est `home`/`away`
        // (déstructurés de `data` en haut de la boucle, voir plus haut).
        const scoresStillTied = home != null && away != null && home === away
        if ((espnStatus === 'STATUS_FINAL' || espnStatus === 'STATUS_FULL_TIME') && isKnockout && scoresStillTied) {
          delete pendingFt[mid]
          markLive(match)
          if (!isStaleFtReversal) clearFtFlags(mid)
          setEspnData(mid, { espnClock: '120:00', espnStatus: 'STATUS_SHOOTOUT', espnPeriod: 5 })
          continue
        }

        // DÉTECTION FT : horloge >= 85min OU match vieux de >= 85min depuis le KO prévu.
        // Source FIFA : MatchTime='FT' → fifaToClock renvoie '' → mins=null.
        //   Dans ce cas, on se rabat sur l'âge du match (utcDate + 85min).
        // ⚠️ isFifaSource ne lève PAS le garde à lui seul : FIFA peut retourner
        //   MatchStatus=3/Period=8 lors d'une transition (but, VAR) même à la 21ème min.
        const mins = parseClockMins(espnClock)
        // matchAge déjà calculé en haut du bloc (réutilisé ici)
        // timePlausible : horloge >= 85min OU match vieux >= 85min depuis le KO prévu
        // ⚠️ ne pas bypass avec isFifaSource seul : FIFA peut retourner Status=3/Period=8
        //    lors de transitions (but, VAR) même à la 21ème min → faux FT.
        const timePlausible = (mins !== null && mins >= 85) || matchAge >= 85

        if (!timePlausible) {
          delete pendingFt[mid]
          markLive(match)
          if (!isStaleFtReversal) clearFtFlags(mid)
          // Override espnStatus → STATUS_IN_PROGRESS pour que calcMinute ne retourne
          // pas null (STATUS_FINAL → null). Si espnClock est vide, on dérive depuis utcDate.
          const ftMins = espnClock ? parseClockMins(espnClock) : null
          const safeClock =
            ftMins != null && ftMins > 0
              ? espnClock
              : `${Math.max(1, Math.floor((now - new Date(match.utcDate)) / 60_000))}:00`
          // Corriger aussi espnPeriod : espnPeriod peut valoir 3 si FIFA envoie Period=4
          // (faux STATUS_EXTRA_TIME) en même temps que Status=3 (faux FT) → "Prolongations".
          // Estimation depuis matchAge : < 50min = 1ère MT, ≥ 50min = 2ème MT.
          const implausiblePeriod = matchAge < 50 ? 1 : 2
          setEspnData(mid, { espnClock: safeClock, espnStatus: 'STATUS_IN_PROGRESS', espnPeriod: implausiblePeriod })
          // Initialiser kickoffAt si absent (effacé après clearMatchState post-FT)
          const safeMins = parseClockMins(safeClock)
          if (safeMins) setKickoffAt(mid, now - safeMins * 60_000)
          continue
        }

        const prevScore = prevCache ? `${prevCache.home}-${prevCache.away}` : null
        const currentScore = `${home}-${away}`

        if (prevScore !== null && prevScore !== currentScore) {
          // But tardif dans le même poll → rester live
          delete pendingFt[mid]
          markLive(match)
          if (!isStaleFtReversal) clearFtFlags(mid)
          continue
        }

        // STATUS_FINAL + score inchangé + horloge >= 85 → FT POTENTIEL.
        // ⚠️ AJOUT (retour utilisateur : "j'ai eu comme quoi le match est
        // fini alors qu'il est pas fini, on est encore dans le temps
        // additionnel, c'est pas normal") : ESPN peut renvoyer STATUS_FINAL
        // de façon transitoire pendant un seul poll (glitch ponctuel côté
        // API, déjà rencontré pour d'autres symptômes — voir Safeguard 3
        // plus bas, "FD.org réplique parfois les faux STATUS_FINAL"). Avant
        // ce fix, confirmFt() était appelé dès CE poll — un unique glitch
        // suffisait à passer le match "Terminé" pour de bon. `pendingFt`
        // existe déjà dans ce fichier depuis un moment (structure + Safeguard
        // 1, le timeout 45s plus haut) mais n'était jamais RENSEIGNÉ ici :
        // le mécanisme de confirmation à 2 polls était construit mais jamais
        // câblé. Corrigé : 1er poll STATUS_FINAL → mémorisé comme "pending"
        // (pas encore confirmé) ; confirmé seulement si un poll SUIVANT
        // revoit STATUS_FINAL avec le même score (ou après 45s sans
        // infirmation, via Safeguard 1 — filet de sécurité si aucun poll
        // suivant n'arrive, ex. app en arrière-plan).
        const pft = pendingFt[mid]
        if (pft && pft.score === currentScore) {
          delete pendingFt[mid]
          noteLegacyFt('double confirmation locale (match sans état serveur)', match)
          confirmFt(match, now, queryClient, data.espnEventId)
        } else {
          pendingFt[mid] = { since: now, score: currentScore }
        }
      }

      // ── FALLBACK J-1 : STATUS_SCHEDULED mais FD.org sait que c'est live ──
      // alreadyEnded exclu : FD.org peut mettre du temps à passer un match en
      // FINISHED (délai connu, hors de notre contrôle) et le renvoyer encore
      // IN_PLAY après qu'on ait déjà confirmé le FT côté ESPN — sans ce garde,
      // ce fallback remettait le match en live avec le score FD.org (pas
      // forcément le score final) juste après une confirmation FT correcte.
      if (
        !alreadyEnded &&
        espnStatus === 'STATUS_SCHEDULED' &&
        (match.status === 'IN_PLAY' || match.status === 'PAUSED' || isTrackedLive(mid))
      ) {
        if (!espnScoresCache[mid]) {
          espnScoresCache[mid] = { home: null, away: null, scorers: [], stats: null }
        }
        if (!espnScoresCache[mid].espnEventId) {
          espnScoresCache[mid] = {
            ...espnScoresCache[mid],
            espnEventId: data.espnEventId,
            espnSlug: data.espnSlug,
          }
        }
        // FD.org confirme IN_PLAY mais FIFA/ESPN retourne encore SCHEDULED
        // (lag FIFA ou fuzzy-match partiel) → marquer comme live quand même
        if (match.status === 'IN_PLAY' || match.status === 'PAUSED') {
          markLive(match)
        }
      }
    }

    // ── Compteur d'échecs de matching consécutifs (voir matchUtils.js/calcMinute,
    // ESPN_MISS_STREAK/MAX_ESPN_MISS_STREAK — constat utilisateur : "la minute
    // ne se recalibre jamais par rapport à ESPN") : ce POLL GLOBAL a réussi
    // (on est dans le bloc try, liveData a bien été parsé), mais un match déjà
    // suivi en direct peut être absent de CETTE réponse précise (event ESPN
    // revendiqué par une autre entrée, sorti temporairement du scoreboard...
    // voir api/fifa-live.js). Sans ce compteur, calcMinute() n'avait aucun
    // moyen de savoir que espnStatus/espnClock (sticky en localStorage) ne
    // correspondaient plus à des données rafraîchies. `isTrackedLive(mid)`
    // exclut les matchs pas encore commencés (normal qu'ils soient absents).
    for (const match of toTrack) {
      if (liveData[match.id] !== undefined) continue
      if (isTrackedLive(match.id)) recordEspnMiss(match.id)
    }

    // ── FD.org fallback global : match IN_PLAY selon FD.org mais absent de liveData ──
    // Peut arriver si fuzzy-match FIFA échoue côté serveur ou si FIFA API lag.
    // isEspnWorking()=true bloque useLiveMatches → ce fallback prend le relais.
    for (const match of toTrack) {
      const mid = match.id
      if (match.status !== 'IN_PLAY' && match.status !== 'PAUSED') continue
      if (isTrackedLive(mid)) continue // déjà suivi → ok
      if (getLiveState(mid).state === 'ended') continue
      // Initialiser avec le score FD.org si disponible (visible dans le panel)
      if (!espnScoresCache[mid]) {
        espnScoresCache[mid] = {
          home: match.score?.fullTime?.home ?? null,
          away: match.score?.fullTime?.away ?? null,
          scorers: [],
          stats: null,
        }
      }
      console.log(
        `[useLiveMinute] FD.org fallback → markLive match ${mid} (${match.homeTeam?.name} vs ${match.awayTeam?.name})`,
      )
      markLive(match)
    }

    // ⚠️ AJOUT (demande utilisateur : "au retour d'arrière-plan, si le match
    // est déjà à plus de 90' et qu'on ne reçoit plus rien sur lui, faire
    // disparaître direct plutôt que d'attendre") : Safeguard 4 plus bas
    // (_runFtSafeguards, "disparu du scoreboard ESPN depuis > 5min") existe
    // déjà pour ce cas précis, mais exige 5min d'ABSENCE ACCUMULÉE via
    // lastSeenInEspn — inadapté après une longue mise en arrière-plan : le
    // polling est suspendu tout ce temps (aucun tick ne tourne), donc rien ne
    // s'accumule — le TOUT PREMIER poll au retour (forceFresh, voir onVisible
    // plus bas dans ce fichier) peut légitimement ne rien montrer pour un
    // match qui a fini PENDANT la pause, sans jamais avoir eu l'occasion
    // d'accumuler ces 5min de tentatives réelles.
    // Seulement si CE poll précis vient d'un retour au premier plan
    // (forceFresh — jamais sur un tick normal 10-30s, pas de vérification
    // systématique à chaque poll comme demandé) ET le match suivi est absent
    // de CETTE réponse fraîche ET son âge dépasse 90min (donc déjà en temps
    // additionnel de la 2e MT au plus tôt, jamais avant un match qui tarde
    // simplement à démarrer ou une pause mi-temps normale) : on recule
    // artificiellement lastSeenInEspn pour que Safeguard 4 déclenche
    // IMMÉDIATEMENT sur cette même passe au lieu d'attendre 5min de plus —
    // réutilise telle quelle sa double garde (âge + absence) déjà éprouvée,
    // seul le délai d'accumulation est court-circuité pour ce cas précis.
    if (forceFresh) {
      for (const match of toTrack) {
        if (liveData[match.id] !== undefined) continue
        if (!isTrackedLive(match.id)) continue
        const ageMin = (now - new Date(match.utcDate)) / 60_000
        if (ageMin < 90) continue
        const lastSeen = lastSeenInEspn[match.id]
        if (lastSeen != null && now - lastSeen >= 5 * 60_000) continue // déjà acquis normalement
        lastSeenInEspn[match.id] = now - 5 * 60_000 - 1_000
      }
    }
  } catch (err) {
    console.warn('[useLiveMinute] /api/fifa-live erreur :', err.message)
    espnFailStreak++
    if (espnFailStreak >= 3) {
      setEspnWorking(false)
      _wasEspnStruggling = true
    }
  }

  // Safeguards après traitement ESPN
  _runFtSafeguards(allMatches, now, queryClient)

  // Pousser les scores dans React Query
  queryClient.setQueryData(['espnScores'], { ...espnScoresCache })
  try {
    localStorage.setItem('espn_scores_cache', JSON.stringify(espnScoresCache))
  } catch {}
}

// ── Wrapper avec poll lock ─────────────────────────────────────────────────────
// Empêche deux appels simultanés à _doPollESPN (race condition visibilitychange + Worker).
// Si un poll NORMAL est déjà en cours, on mémorise qu'un nouveau poll est souhaité
// (_pollQueued) et on le lancera dès que le poll courant se termine — un forceFresh
// ne passe plus jamais par cette file (voir plus bas, bypass inconditionnel), donc
// un poll mis en file est toujours un poll normal (jamais forceFresh).

async function pollESPN(matches, queryClient, forceFresh = false) {
  if (_pollInProgress) {
    // Un forceFresh (retour au premier plan) ne doit JAMAIS attendre un poll
    // déjà en cours — qu'il soit un fetch gelé par la suspension réseau iOS
    // pendant l'arrière-plan, ou simplement un poll normal démarré il y a
    // 1-2s : dans les 2 cas, le forceFresh veut la donnée la plus fraîche
    // possible MAINTENANT, pas dans jusqu'à 10s (timeout du fetch en cours).
    // Bypass désormais inconditionnel sur forceFresh (voir le commentaire de
    // STALE_LOCK_MS plus haut, 14/10 — l'ancien seuil à 4000ms laissait une
    // fenêtre de 0-4s où ce bypass ne se déclenchait pas). Le poll en cours
    // continue de tourner en arrière-plan (jamais annulé, pas d'AbortController
    // partagé) et écrira son résultat normalement à sa résolution — au pire
    // une écriture de plus, sans incohérence (même donnée ESPN à quelques
    // secondes d'écart).
    if (forceFresh) {
      console.warn(
        '[useLiveMinute] forceFresh → poll forcé sans attendre le verrou en cours (',
        Date.now() - _pollStartedAt,
        'ms)',
      )
      _pollInProgress = false
    } else {
      _pollQueued = true
      return
    }
  }
  _pollInProgress = true
  _pollStartedAt = Date.now()
  _pollQueued = false
  try {
    await _doPollESPN(matches, queryClient, forceFresh)
  } finally {
    _pollInProgress = false
    // Si un poll NORMAL était en attente pendant qu'on était occupé, on le lance
    // maintenant (jamais forceFresh ici, voir le commentaire plus haut)
    if (_pollQueued) {
      _pollQueued = false
      // Léger délai pour laisser React traiter le setQueryData précédent
      setTimeout(() => pollESPN(matches, queryClient, false), 150)
    }
  }
}

// api-football.com (fetch client + intervalle 60s) retiré : l'endpoint est
// PERMANENTLY_DISABLED (voir api/apifootball.js) et renvoie toujours une
// réponse vide — ce bloc ne faisait plus qu'un aller-retour réseau inutile
// toutes les 60s pour chaque utilisateur, en continu, sans jamais rien
// détecter. Kickoff/mi-temps/fin de match sont déjà couverts par ESPN
// (source primaire, voir pollESPN plus haut) et FIFA (api/fifa-live.js).

// ── Invalidation des stats live "à la demande" (fifaStats/espnSummary/aflStats) ──
// Ces 3 hooks (MatchModal.jsx / useApiFootball.js) sont des useQuery indépendants
// avec leur propre refetchInterval (45-90s) — contrairement au score (espnScores),
// ils ne font PAS partie du poll coordonné de useLiveMinute et n'étaient donc PAS
// concernés par le fix cold-start/forceFresh ci-dessus : à l'ouverture de l'app en
// plein match, le score se mettait à jour immédiatement mais les stats (possession,
// tirs, corners) pouvaient rester vides jusqu'à leur prochain cycle (jusqu'à 90s).
// On force ici un refetch immédiat, même logique que pour le score.
function invalidateLiveStatsQueries(queryClient) {
  queryClient.invalidateQueries({
    predicate: q => Array.isArray(q.queryKey) && ['fifaStats', 'espnSummary', 'aflStats'].includes(q.queryKey[0]),
  })
}

// ── Résync large après une vraie coupure/mauvaise réception ─────────────────
// Appelée quand espnFailStreak repasse de "en galère" (≥3 polls ratés) à un
// poll réussi — voir _wasEspnStruggling plus haut. Même invalidation que le
// retour au premier plan (onVisible, plus bas) : todayMatches, matches
// FINISHED, standings, forme récente, buteurs — tout ce qui a pu rater son
// cycle normal de rafraîchissement pendant la période de mauvaise connexion,
// sans dépendre d'un event navigateur qui ne se déclenche pas dans ce cas.
function forceFullResync(queryClient) {
  queryClient.invalidateQueries({ queryKey: ['todayMatches'] })
  queryClient.invalidateQueries({
    predicate: q =>
      Array.isArray(q.queryKey) &&
      ['matches', 'standings', 'teamForm2', 'scorers', 'wc-knockout', 'cup-knockout'].includes(q.queryKey[0]),
  })
  window.__liveStatsForceFreshUntil = Date.now() + 8_000
  invalidateLiveStatsQueries(queryClient)
}

// ─────────────────────────────────────────────
// Hook principal
// ─────────────────────────────────────────────

export function useLiveMinute(matches) {
  const queryClient = useQueryClient()
  const matchesRef = useRef(matches)
  matchesRef.current = matches

  // ── Seed immédiat depuis localStorage au montage ──
  // Évite le flash "stats vides" pendant le 1er poll réseau (~1-2s)
  useEffect(() => {
    if (Object.keys(espnScoresCache).length > 0) {
      queryClient.setQueryData(['espnScores'], { ...espnScoresCache })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // ── ESPN : Web Worker timer (non throttlé même en arrière-plan) ──
  // ⚠️ AJOUT (28/08, optimisation live/batterie) : ce tick tournait à 30s en
  // PERMANENCE, même app en arrière-plan — alors que les notifs ne dépendent
  // plus du tout de ce poll client depuis longtemps (100% côté cf-worker,
  // voir CLAUDE.md), et que la reprise au premier plan force déjà un poll
  // immédiat (voir onVisible plus bas, forceFresh). Un onglet/PWA laissé
  // ouvert en arrière-plan payait donc une invocation Vercel (le poste de
  // coût le plus lourd de toute l'app, une par CLIENT) + un réveil réseau
  // (batterie) toutes les 30s pour un écran que personne ne regarde.
  // Sans risque de fraîcheur perçue : si un AUTRE utilisateur suit le même
  // match au premier plan pendant que celui-ci est en arrière-plan, c'est
  // SON poll à lui qui détecte le changement et déclenche la publication
  // Ably — reçue ici même en arrière-plan (l'abonnement Ably plus bas ne
  // dépend pas de la visibilité, seul CE poll local est mis en pause). Seul
  // cas réellement moins frais : plus personne du tout (celui-ci compris,
  // vu qu'il ne regarde pas) ne suit ce match précis — et dans ce cas
  // précis, personne ne peut de toute façon constater le retard tant que
  // l'app reste en arrière-plan ; le retour au premier plan rattrape
  // immédiatement (forceFresh, déjà en place).
  useEffect(() => {
    // Longues sessions à l'écran (16/12, constat : Fluid Active CPU ×3 le week-end du 12-13/12, app
    // suivie des heures sur ordinateur — une page d'ordinateur reste « visible » tant que l'onglet est
    // ouvert, contrairement à un téléphone qui se met en veille) :
    // - jamais deux appels à moins de 12 s (le tick de base à 45 s doublonnait le rythme direct à 15 s) ;
    // - personne ne touche l'app depuis 10 min, ou la fenêtre n'a pas le focus (autre logiciel devant,
    //   second écran) → un appel toutes les 30 s au lieu de 15 s. Le moindre mouvement de souris, appui
    //   de touche ou retour sur la fenêtre relance aussitôt un appel et le rythme normal. Les notifs reçues
    //   et les réveils Ably (pollESPN direct, plus bas) ne passent pas par ici : toujours immédiats.
    const IDLE_MS = 10 * 60_000
    let lastInteractAt = Date.now()
    const isIdle = () =>
      Date.now() - lastInteractAt > IDLE_MS || (typeof document.hasFocus === 'function' && !document.hasFocus())
    const tick = () => {
      if (document.visibilityState === 'hidden') return
      // _pollStartedAt : début du dernier appel, quelle que soit son origine (Ably, notif, retour…).
      if (Date.now() - _pollStartedAt < (isIdle() ? 25_000 : 12_000)) return
      pollESPN(matchesRef.current, queryClient)
    }
    tick()

    const onInteract = () => {
      const wasIdle = Date.now() - lastInteractAt > IDLE_MS
      lastInteractAt = Date.now()
      if (wasIdle) tick()
    }
    // Retour sur la fenêtre : onVisible (plus bas) relance déjà l'appel — ici on note juste l'activité.
    const onFocus = () => {
      lastInteractAt = Date.now()
    }
    const INTERACT_EVENTS = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart']
    INTERACT_EVENTS.forEach(ev => window.addEventListener(ev, onInteract, { passive: true }))
    window.addEventListener('focus', onFocus)

    let worker = null
    let fallbackId = null
    const lastTickAt = { t: Date.now() }

    try {
      worker = new EspnTimerWorker()
      worker.onmessage = () => {
        lastTickAt.t = Date.now()
        tick()
      }
    } catch {
      fallbackId = setInterval(tick, 15_000)
    }

    // Watchdog : si le Worker se bloque, continuer depuis le main thread
    // ⚠️ Seuil relevé à 60s (le Worker tique maintenant lui-même toutes les
    // 30s, voir espnTimerWorker.js — réduit une 2e fois pour le Fluid Active
    // CPU Vercel, déjà dépassé) : même raisonnement qu'avant, garder le seuil
    // à 2x l'intervalle normal du Worker pour ne pas déclencher ce watchdog
    // sur du simple jitter et doubler les invocations pour rien.
    const watchdogId = setInterval(() => {
      if (Date.now() - lastTickAt.t > 60_000) tick()
    }, 60_000)

    // Rythme « direct » (16/11, constat utilisateur : scores qui ne bougent pas pendant plusieurs
    // minutes app ouverte, alors qu'un passage en arrière-plan puis retour les met à jour) : le tick de
    // base est à 45 s. Dès qu'un match est en cours et l'app à l'écran, on interroge toutes les 15 s.
    const liveTickId = setInterval(() => {
      if (document.visibilityState === 'hidden') return
      const anyLive = (matchesRef.current ?? []).some(
        m => m.status === 'IN_PLAY' || m.status === 'PAUSED' || isTrackedLive(m.id),
      )
      if (anyLive) tick()
    }, 15_000)

    return () => {
      worker?.terminate()
      if (fallbackId) clearInterval(fallbackId)
      clearInterval(watchdogId)
      clearInterval(liveTickId)
      INTERACT_EVENTS.forEach(ev => window.removeEventListener(ev, onInteract))
      window.removeEventListener('focus', onFocus)
    }
  }, [queryClient])

  // ── Notification reçue app ouverte (22/11) ────────────────────────────────────
  // Le service worker (public/sw-push.js) prévient l'app à chaque notif (but, carton, fin…). On relance
  // aussitôt une mise à jour FRAÎCHE du direct, puis une 2e quelques secondes plus tard : le Worker
  // Cloudflare envoie la notif AVANT de republier l'état officiel (pub:all, en fin de passe), donc le
  // 1er appel peut encore lire l'ancien état — le 2e attrape la publication. Rare (une notif), coût nul.
  useEffect(() => {
    const sw = typeof navigator !== 'undefined' ? navigator.serviceWorker : null
    if (!sw) return
    const timers = []
    const onMsg = ev => {
      if (ev?.data?.type !== 'sf-push') return
      if (document.visibilityState === 'hidden') return
      pollESPN(matchesRef.current, queryClient, true)
      timers.push(setTimeout(() => pollESPN(matchesRef.current, queryClient, true), 6_000))
    }
    sw.addEventListener('message', onMsg)
    return () => {
      sw.removeEventListener('message', onMsg)
      timers.forEach(clearTimeout)
    }
  }, [queryClient])

  // ── Ably : réveil instantané dès qu'un AUTRE utilisateur détecte un changement ──
  // Complément du poll ci-dessus, ne le remplace pas (voir commentaire sur
  // getAblyClient() plus haut). S'abonne uniquement aux matchs actuellement
  // suivis (live ou sur le point de l'être) — pas à tous les matchs du jour,
  // pour ne pas gaspiller de canaux/messages Ably pour rien.
  useEffect(() => {
    const relevant = matches.filter(m => m.status === 'IN_PLAY' || m.status === 'PAUSED' || isTrackedLive(m.id))
    const relevantIds = new Set(relevant.map(m => m.id))

    // Désabonner les matchs qui ne sont plus pertinents (terminés, etc.)
    for (const [id, channel] of _ablySubscribed) {
      if (!relevantIds.has(id)) {
        channel.unsubscribe()
        _ablySubscribed.delete(id)
      }
    }

    if (relevantIds.size === 0) return

    const client = getAblyClient()
    if (!client) return

    const wake = () => {
      const now = Date.now()
      if (now - _lastAblyWake < ABLY_WAKE_DEBOUNCE_MS) return
      _lastAblyWake = now
      pollESPN(matchesRef.current, queryClient)
    }

    for (const id of relevantIds) {
      if (_ablySubscribed.has(id)) continue
      try {
        // `live:` (espace de noms Ably) — voir la capability dans api/vapid-key.js.
        const channel = client.channels.get(`live:${id}`)
        // subscribe() renvoie une promesse : un refus d'Ably ne doit pas remonter en erreur non
        // gérée (le poll classique suffit seul).
        channel.subscribe('update', wake)?.catch?.(() => {})
        _ablySubscribed.set(id, channel)
      } catch {
        /* Ably indisponible → le poll classique suffit seul */
      }
    }
  }, [matches, queryClient])

  // ⚠️ AJOUT (audit robustesse) : l'effet Ably ci-dessus ne désabonne QUE les
  // canaux devenus non pertinents à chaque ré-exécution (matches/queryClient
  // changent) — il ne retournait aucune fonction de nettoyage pour le
  // démontage du composant lui-même, donc si LiveProvider (qui utilise ce
  // hook) venait un jour à se démonter (actuellement il ne se démonte jamais
  // en usage normal — monté une seule fois au-dessus du router — mais rien
  // ne le garantit indéfiniment, ex. un futur refactor ou le Fast Refresh en
  // dev), tous les canaux Ably encore abonnés restaient ouverts pour de bon.
  // Effet séparé, dépendances vides exprès : ne s'exécute qu'au montage, son
  // nettoyage qu'au démontage réel — désabonne tout ce qui reste dans la Map
  // partagée à ce moment-là, sans toucher à la logique de l'effet ci-dessus.
  useEffect(() => {
    return () => {
      for (const [, channel] of _ablySubscribed) {
        try {
          channel.unsubscribe()
        } catch {}
      }
      _ablySubscribed.clear()
    }
  }, [])

  // Re-poll ESPN dès que matches[] se peuple (cold start PWA : premier poll était sur tableau vide)
  const prevMatchesLen = useRef(0)
  useEffect(() => {
    // Cold start : matches[] vient de se charger (0 → N) → re-poll ESPN immédiatement
    // (même sans live en cours — pour détecter les pending kickoffs au bon moment)
    if (prevMatchesLen.current === 0 && matches.length > 0) {
      pollESPN(matches, queryClient)
      invalidateLiveStatsQueries(queryClient)
    }
    prevMatchesLen.current = matches.length
  }, [matches, queryClient])

  // ── Ancrage précoce de half2Start dès que FD.org confirme la reprise ──
  // ⚠️ BUG CORRIGÉ (constat utilisateur : "à la reprise de la mi-temps j'ai
  // genre 5min d'avance sur le temps", ex. 54' affiché alors que le vrai jeu
  // venait tout juste de reprendre à 46') : tant qu'aucun signal PRÉCIS
  // (ESPN period=2 ou api-football '2H' avec l'horloge exacte, voir plus haut
  // dans ce fichier) n'a positionné half2Start, calcMinute() se rabat sur
  // l'heuristique de matchUtils.js qui suppose une pause EXACTEMENT DE 15MIN
  // (pausedAt + 15min = coup d'envoi de la 2e MT). Si la vraie pause dure plus
  // longtemps (fréquent : mi-temps CM avec animation/VAR, souvent 16-20min),
  // dès que FD.org bascule IN_PLAY (confirmant que le jeu a réellement repris)
  // cette heuristique calcule le temps écoulé en 2e MT à partir d'une pause
  // supposée plus courte qu'en réalité → elle "rattrape" l'écart d'un coup et
  // affiche une minute en avance sur le vrai jeu, le temps qu'ESPN/api-football
  // arrivent avec l'horloge précise.
  // Fix : dès que FD.org (déjà réel, pas une supposition) confirme IN_PLAY
  // après une pause connue, on ancre half2Start à CET INSTANT (minute 46,
  // hypothèse la plus prudente : le jeu vient tout juste de reprendre) plutôt
  // que de laisser matchUtils.js deviner depuis une durée de pause fixe. Cet
  // ancrage précoce est ensuite écrasé par la détection ESPN/api-football plus
  // précise dès qu'elle arrive (setHalf2Start n'a pas de garde anti-écrasement).
  useEffect(() => {
    for (const match of matches) {
      if (match.status !== 'IN_PLAY') continue
      const state = getMatchState(match.id)
      // ⚠️ BUG CORRIGÉ (constat utilisateur : "à la mi-temps, la minute tourne
      // encore, ça affiche 46' au lieu de MT") : match.status vient de
      // useTodayMatches — un poll bien plus lent (jusqu'à 2min de retard,
      // voir ESPN_MATCHES_TTL/refetchInterval) que le poll live rapide
      // (~20-30s, api/fifa-live.js) qui pose pausedAt dès la confirmation
      // ESPN de la mi-temps. Juste après le VRAI début de la mi-temps,
      // match.status peut encore valoir 'IN_PLAY' (pas encore rafraîchi) —
      // sans ce garde-fou, cet ancrage se déclenchait AU DÉBUT de la
      // mi-temps au lieu d'attendre sa vraie fin, faisant tourner le chrono
      // dès la 1ère minute de pause. state.espnStatus (source rapide et
      // fiable, voir setEspnData) prime : tant qu'il vaut encore
      // STATUS_HALFTIME, on n'ancre jamais half2Start, quel que soit ce que
      // dit match.status.
      // ⚠️ canAnchorHalf2 REMPLACE le garde-fou d'origine
      // (`espnStatus !== 'STATUS_HALFTIME'` + pausedAt sans half2Start), qui
      // laissait ancrer half2Start DÈS LE DÉBUT de la mi-temps — voir le
      // commentaire détaillé de canAnchorHalf2 (matchUtils.js) pour les deux
      // symptômes que ça provoquait. Il exige maintenant une pause d'au moins
      // 10 min, ce qui rend l'ancrage impossible avant une vraie reprise.
      if (canAnchorHalf2(state)) {
        setHalf2Start(match.id, Date.now())
      }
    }
  }, [matches])

  // ── Cold start réseau pas prêt (iOS PWA) ──
  // Si le réseau est offline au montage du hook → attendre l'event 'online'
  // (iOS peut mettre 1-3s à établir la connexion après ouverture de la PWA)
  useEffect(() => {
    if (navigator.onLine) return
    const handler = () => pollESPN(matchesRef.current, queryClient)
    window.addEventListener('online', handler, { once: true })
    return () => window.removeEventListener('online', handler)
  }, [queryClient])

  // ── Repoll immédiat au retour sur l'app (PWA / Safari background) ──
  // iOS throttle les workers + timers en arrière-plan → score figé.
  // Dès que la page redevient visible, on force un poll ESPN immédiat
  // sans attendre le prochain tick (jusqu'à 15s de retard sinon).
  useEffect(() => {
    // Anti-doublon : sur iOS, 'visibilitychange' et 'focus'/'pageshow' peuvent
    // se déclencher quasi simultanément pour le même retour au premier plan
    // (on écoute les 3 events — voir plus bas — car 'visibilitychange' seul
    // n'est pas toujours fiable pour détecter la reprise après une longue
    // mise en arrière-plan iOS/PWA, cause plausible du score qui restait figé
    // indéfiniment plutôt que juste en retard de quelques secondes).
    let lastRunAt = 0
    const onVisible = async () => {
      if (document.visibilityState !== 'visible') return
      if (Date.now() - lastRunAt < 1_000) return
      lastRunAt = Date.now()

      // ⚠️ BUG CORRIGÉ (22/09, constat utilisateur : un match live affiché
      // "Terminé" à tort en revenant d'arrière-plan alors qu'il reste du
      // temps de jeu — correct après un redémarrage complet de l'app) —
      // root cause : `lastSeenInEspn` (Safeguard 4 de _runFtSafeguards,
      // "match disparu du scoreboard ESPN depuis > 5min") est une Map EN
      // MÉMOIRE, jamais mise à jour pendant que l'app est en arrière-plan
      // (aucun poll ne tourne). Revenir d'arrière-plan après ne serait-ce que
      // 5min+ de mise en veille (verrouillage d'écran ordinaire, rien
      // d'exceptionnel) fait mécaniquement dépasser le seuil de 5min de CE
      // garde-fou — non pas parce que le match a réellement disparu d'ESPN,
      // mais simplement parce que NOUS n'avons rien sondé pendant ce temps.
      // Combiné à `ageMin >= 90` (courant dès la 2e mi-temps), ce garde-fou
      // pouvait confirmer un FAUX FT dès la toute 1ère passe de sécurité
      // suivant la reprise, potentiellement avant même que le poll ESPN
      // déclenché juste en dessous n'ait eu le temps de rafraîchir cette
      // valeur. Fix : on retrempe `lastSeenInEspn` à l'instant présent pour
      // tous les matchs actuellement suivis comme live, AVANT de déclencher
      // quoi que ce soit d'autre — le compteur de 5min repart d'ici, jamais
      // du temps passé en arrière-plan. Un match VRAIMENT disparu d'ESPN sera
      // toujours détecté normalement 5min plus tard si le poll qui suit ne le
      // revoit jamais — cette remise à zéro ne fait que retirer le temps mort
      // de mise en veille du calcul, elle ne bloque aucune détection réelle.
      for (const lm of getLiveMatches()) {
        lastSeenInEspn[lm.id] = Date.now()
      }

      // Marquer les données ESPN comme périmées : empêche l'interpolation stale
      window.__espnNeedsRefresh = Date.now()
      // Stats live (possession/tirs/corners) — même fix que le score : ne pas
      // attendre leur cycle de refetch propre (jusqu'à 90s) après un retour au premier plan.
      // ⚠️ L'invalidation seule ne suffit pas (constat utilisateur : stats figées
      // après un passage en arrière-plan) : invalidateQueries relance bien un
      // fetch côté client, mais /api/fifa-lineups et /api/apifootball ont leur
      // propre cache Redis serveur (120s / 60s) — un refetch qui tombe dans
      // cette fenêtre reçoit la MÊME donnée périmée. Cette fenêtre (8s, le temps
      // du poll immédiat + du 2ème poll à 3s ci-dessous) dit aux queryFn stats
      // de contourner ce cache serveur via forceFresh=1 (voir useFifaStats /
      // useAflLiveStats et le paramètre forceFresh côté API).
      window.__liveStatsForceFreshUntil = Date.now() + 8_000
      invalidateLiveStatsQueries(queryClient)

      if (!navigator.onLine) {
        window.addEventListener('online', () => pollESPN(matchesRef.current, queryClient, true), { once: true })
        return
      }

      // Poll immédiat — le lock garantit qu'un tick Worker concurrent est mis en file
      // d'attente plutôt que de créer une race condition avec des données Redis décalées.
      // forceFresh=true : contourne le cache Redis serveur pour ce poll précis (voir
      // commentaire détaillé dans _doPollESPN).
      await pollESPN(matchesRef.current, queryClient, true)

      // 2ème poll pour rattraper les buts marqués pendant l'arrière-plan iOS, ET
      // pour confirmer un coup d'envoi qui aurait eu lieu pendant l'arrière-plan :
      // tant que cette 2e passe n'a pas vu ESPN confirmer STATUS_IN_PROGRESS
      // (state.espnStatus/kickoffAt, voir calcMinute dans matchUtils.js),
      // "Débute" reste affiché au lieu de la minute — comportement voulu
      // (évite d'afficher "1'" avant la vraie confirmation ESPN, voir le
      // commentaire de ce bloc dans matchUtils.js), mais retardé jusqu'à ce
      // 2e poll si le 1er (immédiat) n'a pas encore vu la bascule. ⚠️ Délai
      // resserré 3000→1500ms (14/10, constat utilisateur : "Débute" restait
      // affiché plusieurs secondes après un retour d'arrière-plan alors que
      // le score montrait déjà le but marqué) — rattrape la confirmation
      // ESPN deux fois plus vite si le 1er poll l'a manquée de peu, sans
      // changer la mécanique (toujours 2 polls, juste plus rapprochés).
      setTimeout(() => {
        if (document.visibilityState === 'visible') {
          pollESPN(matchesRef.current, queryClient, true)
        }
      }, 1_500)
      const now = Date.now()
      // Invalider todayMatches si données > 2min
      const todayState = queryClient.getQueryState(['todayMatches'])
      if (now - (todayState?.dataUpdatedAt ?? 0) > 120_000) {
        queryClient.invalidateQueries({ queryKey: ['todayMatches'] })
      }
      // Invalider TOUS les résultats FINISHED (toutes compétitions) si > 2min
      // (était hardcodé WC uniquement avant — fix pour Ligue 1, PL, etc.)
      queryClient.invalidateQueries({
        predicate: q =>
          Array.isArray(q.queryKey) &&
          q.queryKey[0] === 'matches' &&
          q.queryKey[2] === 'FINISHED' &&
          now - (q.state.dataUpdatedAt ?? 0) > 120_000,
      })
    }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('focus', onVisible)
    window.addEventListener('pageshow', onVisible)
    return () => {
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('focus', onVisible)
      window.removeEventListener('pageshow', onVisible)
    }
  }, [queryClient])

  // ── Filet de sécurité indépendant des events DOM ──
  // Bug WebKit documenté de longue date : sur iOS, visibilitychange (et
  // parfois focus/pageshow) ne se déclenche pas toujours de façon fiable pour
  // une PWA en mode standalone mise en arrière-plan brièvement via le
  // multitâche (contrairement à un verrouillage d'écran, plus fiable) — ce
  // qui correspond exactement au bug signalé : retour sur l'app après <5min
  // en arrière-plan, score/stats live pas rafraîchis, sans qu'aucun des 3
  // listeners ci-dessus ne se soit déclenché.
  // Ce filet ne dépend d'AUCUN event : un setInterval qui mesure l'écart RÉEL
  // entre deux tops (au lieu de faire confiance à l'intervalle programmé) se
  // détecte lui-même suspendu — si le JS était gelé (app en arrière-plan), le
  // prochain tick arrive bien après les 2s programmées dès que l'app redevient
  // active, ce qui EST la preuve qu'on sort d'une suspension, peu importe
  // qu'un event iOS se soit déclenché ou non.
  useEffect(() => {
    let lastAlive = Date.now()
    const GAP_THRESHOLD_MS = 4_000 // > intervalle programmé (2s) : suspension probable
    const id = setInterval(() => {
      const now = Date.now()
      const gap = now - lastAlive
      lastAlive = now
      if (gap > GAP_THRESHOLD_MS) {
        // ⚠️ Même correctif que `onVisible` plus haut (22/09, "match live
        // affiché Terminé à tort au retour d'arrière-plan") — ce filet capte
        // justement les reprises où `visibilitychange` ne s'est pas déclenché
        // (voir commentaire au-dessus), donc `onVisible` n'a PAS pu faire ce
        // reset lui-même : sans lui ici aussi, Safeguard 4 (lastSeenInEspn,
        // useLiveMinute.js) resterait exposé au même faux FT exactement dans
        // le cas que ce filet est censé couvrir.
        for (const lm of getLiveMatches()) {
          lastSeenInEspn[lm.id] = now
        }
        window.__espnNeedsRefresh = now
        // Même contournement du cache Redis stats que dans onVisible ci-dessus
        // (ce filet se déclenche justement quand visibilitychange n'a pas fired).
        window.__liveStatsForceFreshUntil = now + 8_000
        invalidateLiveStatsQueries(queryClient)
        pollESPN(matchesRef.current, queryClient, true)
      }
    }, 2_000)
    return () => clearInterval(id)
  }, [queryClient])

  // Recalibration manuelle
  // ─ Force un refetch FD.org pour récupérer les statuts IN_PLAY à jour,
  //   puis repoll ESPN → réaffiche les widgets live même après vidage de cache.
  // ─ Sans impact si pas de match en cours (refetch FD.org silencieux via cache Redis 2min).
  const recalibrate = useRef(async () => {
    clearAllMatchStates()
    // 1. Forcer un refetch FD.org → matchesRef se met à jour avec statuts IN_PLAY réels
    try {
      await queryClient.refetchQueries({ queryKey: ['todayMatches'] })
    } catch {}
    // 2. Attendre un tick que matchesRef.current soit mis à jour par le re-render React
    await new Promise(r => setTimeout(r, 200))
    // 3. Repoll ESPN avec les données fraîches
    await pollESPN(matchesRef.current, queryClient)
  })

  return { recalibrate: recalibrate.current }
}
