// api/fifa-live.js
// Source live : FIFA API officielle (primaire — couvre WC 2026 + toutes compétitions)
//               ESPN (fallback ligues club si match pas dans FIFA live)
// Fallback final : données Redis last-known
//
// Input:  POST { matches: FD_Match[] }
// Output: { [fdMatchId]: { espnStatus, espnClock, espnPeriod, home, away, scorers, stats, espnEventId, espnSlug } }

import { Redis } from '@upstash/redis'
import Ably from 'ably'
import { ESPN_SLUG_BY_COMP_ID, espnNativeSlug } from '../src/data/espnSlugs.js'
// ⚠️ BUG CORRIGÉ (audit période creuse) : ce fichier avait sa PROPRE copie de
// normalize()/fuzzyTeam(), divergente de celle utilisée par
// useLiveMinute.js/useMatchDetail.js — elle supprimait les espaces AVANT de
// découper en mots, donc un nom en 2 mots ("Ivory Coast") devenait un seul
// bloc ("ivorycoast") au lieu de deux mots comparés séparément. Résultat
// concret : le même rapprochement FD.org↔ESPN pouvait réussir dans un
// fichier et échouer dans l'autre pour EXACTEMENT le même nom d'équipe.
// Importée depuis la source unique (voir son commentaire pour le détail) —
// même comportement que celui déjà utilisé (et éprouvé toute la Coupe du
// Monde) par le reste de l'app pour ce même problème.
import { fuzzyTeam } from '../src/utils/espnSummaryParse.js'
import { workerKvGet } from '../src/utils/tursoCache.js'
import { withCpuMeter } from './_cpuMeter.js'
import { espnGetJson } from './_espnHttp.js'
import { saver } from './_cpuSaver.js'
import { overRateLimit } from './_rateLimit.js'

// ── État officiel des matchs (06/11, étape 1 « le serveur décide, le téléphone affiche ») ──────────
// Publié chaque minute par le Worker (cf-worker/src/index.js, publishLiveState) sous `pub:liveState` :
// { updatedAt, events: { [espnEventId]: { state, status, clock, period, home, away, final, seenAt } } }.
// Joint ici à chaque match de la réponse (`serverState`) quand son espnEventId y figure. Lu au plus une
// fois toutes les 10 s par instance (mémoire), pour ne pas ajouter une lecture Turso à chaque appel.
// Aucune donnée (Worker pas encore déployé, autre base…) → réponse strictement inchangée.
let _liveStateMemo = { at: 0, events: null }
async function getPublishedLiveState() {
  if (Date.now() - _liveStateMemo.at < 10_000) return _liveStateMemo.events
  let events
  try {
    // Clé commune `pub:all` (06/11, une seule écriture par passe côté Worker — plan gratuit Cloudflare).
    const raw = await workerKvGet('pub:all')
    events = raw ? (JSON.parse(raw)?.live?.events ?? null) : null
  } catch {
    events = null
  }
  _liveStateMemo = { at: Date.now(), events }
  return events
}
async function withServerState(payload) {
  const events = await getPublishedLiveState()
  if (!events) return payload
  for (const v of Object.values(payload)) {
    if (!v || v.espnEventId == null) continue
    const s = events[String(v.espnEventId)]
    if (s) v.serverState = s
  }
  return payload
}

const kv = new Redis({
  url: process.env.KV_REST_API_URL,
  token: process.env.KV_REST_API_TOKEN,
})

// ── Ably (temps quasi réel) ────────────────────────────────────────────────
// Client REST (pas Realtime) : chaque invocation de cette fonction serverless
// est un processus éphémère, une connexion persistante n'a aucun sens ici —
// le client REST fait un simple appel HTTP par publish, sans rien à fermer.
// ABLY_API_KEY absent (pas encore configuré) → ablyClient reste null, tout
// le reste du fichier continue de fonctionner exactement comme avant (aucune
// régression si Ably n'est pas configuré).
const ablyClient = process.env.ABLY_API_KEY ? new Ably.Rest(process.env.ABLY_API_KEY) : null

const FIFA_LIVE_URL = 'https://api.fifa.com/api/v3/live/football'
const FIFA_TTL = 6 // Cache Redis FIFA live (s)
const ESPN_BASE = 'https://site.api.espn.com/apis/site/v2/sports/soccer'
const ESPN_TTL = saver(8, 20) // Cache ESPN (s) — 20 s en mode économie (api/_cpuSaver.js)
const MATCH_TTL = 90 * 24 * 3600 // Données match persistées 90 jours (WC 2026)
const ESPN_TIMEOUT = 5_000
const FIFA_TIMEOUT = 7_000
// ⚠️ AJOUT (question utilisateur : "quand y'aura plein de matchs en même temps
// [reprise championnats club], ça va tenir le quota CPU ?") : marqueur séparé de
// fm:match:{id} — celui-ci indique juste QUAND le dernier calcul RÉEL (fetch
// ESPN/FIFA + matching + extraction) a eu lieu pour un match, peu importe si le
// contenu a changé. Sert au fast-path plus bas : si un autre utilisateur a déjà
// fait ce calcul il y a moins de FRESH_TTL secondes pour les mêmes matchs, on lui
// repique directement le résultat au lieu de tout refaire. Plus il y a de
// spectateurs simultanés sur les mêmes matchs, plus ce fast-path est efficace —
// l'inverse du problème actuel où chaque utilisateur ajoute du coût.
// ⚠️ RELEVÉ 12 → 18s (10/09, constat utilisateur : "244K commandes Upstash en
// 10 jours", plafond gratuit 500K/MOIS — vérifié sur upstash.com/pricing).
// Chaque poll qui rate le fast-path (fenêtre expirée) déclenche le pipeline
// complet (~15-20 commandes Redis : cache ESPN/FIFA par match, écritures
// fm:match/fm:fresh...) contre ~5 commandes pour un hit du fast-path
// (rate-limit, mget storedMatches, get freshbatch, tentative de verrou) — une
// fenêtre plus large fait retomber plus de polls sur le chemin bon marché.
// 18s reste largement sous le rythme perçu par l'utilisateur (le poll client
// lui-même tourne à 30-45s, voir espnTimerWorker.js, et Ably réveille de
// toute façon un client dès qu'un AUTRE utilisateur détecte un vrai
// changement) — aucune perte de fraîcheur perceptible attendue.
// 18 → 8 s (16/11) : avec le rythme « direct » à 15 s côté app, une copie de 18 s rendait la moitié des
// interrogations inutiles (même donnée renvoyée).
const FRESH_TTL = saver(8, 20) // 20 s en mode économie (api/_cpuSaver.js)

// ── Mémoire de l'instance (21/12, demande utilisateur : « un ordi ou un téléphone qui reste sur
// l'app pendant les matchs ne doit pas consommer plus que si on regarde de temps en temps, sans
// que le direct soit impacté ») ──
// Sur Vercel Fluid, la même instance sert les appels successifs (un écran ouvert l'appelle toutes
// les 15 s, ce qui la garde active). Le dernier résultat calculé par match est gardé ICI :
//   - tant qu'il a moins de FRESH_TTL, il est renvoyé tel quel : 0 commande Upstash ;
//   - plus vieux, il sert de « dernier état connu » (à la place du MGET Upstash) et le recalcul se
//     fait sans verrou Upstash (verrou en mémoire) ; seuls les VRAIS changements (but, minute…)
//     sont écrits dans Upstash, comme avant.
// Même fraîcheur qu'avant (même FRESH_TTL, mêmes caches ESPN) : le direct n'est pas ralenti. Une
// instance neuve (redémarrage) repart simplement par l'ancien chemin Upstash, inchangé.
const memMatch = new Map() // id du match → { data, at }
let memComputingAt = 0 // verrou en mémoire : un seul recalcul à la fois dans l'instance
const MEM_LOCK_MS = 5_000
const MEM_MAX = 500
function rememberMatch(id, data, at) {
  const key = String(id)
  // COPIE : la réponse (withServerState) ajoute ensuite `serverState` sur l'objet du résultat ; sans
  // copie, la base du recalcul suivant différait toujours (écriture Upstash + Ably à chaque fois,
  // relecture 21/12).
  memMatch.delete(key) // réinséré en fin : la Map reste rangée du plus ancien au plus récent
  memMatch.set(key, { data: data ? { ...data } : null, at })
  // Taille bornée (relecture 21/12 : ids inventés en rafale) : on retire les plus anciens.
  while (memMatch.size > MEM_MAX) memMatch.delete(memMatch.keys().next().value)
}
const memSummary = new Map() // eventId ESPN → { stats, exp } (stats du résumé, même durée que SUMMARY_TTL)

// ── Helpers ────────────────────────────────────────────────────────────────────

function safeJson(val) {
  if (!val) return null
  if (typeof val === 'string') {
    try {
      return JSON.parse(val)
    } catch {
      return null
    }
  }
  return val
}

function dateStr(d) {
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`
}

// ── FIFA fetch + cache ─────────────────────────────────────────────────────────

async function fetchFifaLive(bypassCache = false) {
  const cKey = 'fifa:live'
  if (!bypassCache) {
    try {
      const cached = await kv.get(cKey)
      if (cached) return { data: safeJson(cached), fromCache: true }
    } catch {}
  }

  try {
    const res = await fetch(FIFA_LIVE_URL, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(FIFA_TIMEOUT),
    })
    if (!res.ok) return { data: null, fromCache: false }
    const json = await res.json()
    const data = json.Results ?? []
    try {
      await kv.set(cKey, JSON.stringify(data), { ex: FIFA_TTL })
    } catch {}
    return { data, fromCache: false }
  } catch {
    return { data: null, fromCache: false }
  }
}

// ── FIFA status/period → ESPN-style ───────────────────────────────────────────
// MatchStatus : 0=pas commencé  1=en cours  3=terminé
// Period      : 1=1erMT  2=2èmeMT  3=pause MT  4=Prol MT1  5=pause Prol  6=Prol MT2  7=TAB  8=FT

function fifaToEspnStatus(m) {
  const s = m.MatchStatus,
    p = m.Period
  if (s === 3 || p === 8) return 'STATUS_FINAL'
  // Period=0 = pré-match : FIFA inclut le match avec MatchStatus=1 avant le vrai KO.
  // Traiter comme SCHEDULED pour éviter un faux STATUS_IN_PROGRESS qui déclencherait
  // markLive() + notifyKickoff() 5min avant l'heure.
  if (s !== 1 || p === 0) return 'STATUS_SCHEDULED'
  if (p === 3 || p === 5) return 'STATUS_HALFTIME'
  if (p === 4 || p === 6) return 'STATUS_EXTRA_TIME'
  if (p === 7) return 'STATUS_SHOOTOUT'
  return 'STATUS_IN_PROGRESS'
}

function fifaToClock(m) {
  const t = (m.MatchTime ?? '').replace(/'/g, '').trim()
  if (!t || t === 'HT' || t === 'FT') return ''
  // Préserver le temps additionnel : "45+2" → "45:00+2:00"
  // (sans ça, parseInt("45+2") = 45 → perd l'info stoppage, affiche "45'" figé)
  const plusIdx = t.indexOf('+')
  if (plusIdx !== -1) {
    const base = parseInt(t.slice(0, plusIdx), 10)
    const extra = parseInt(t.slice(plusIdx + 1), 10)
    if (!isNaN(base) && !isNaN(extra) && extra > 0) return `${base}:00+${extra}:00`
  }
  const mins = parseInt(t, 10)
  if (isNaN(mins)) return ''

  // FIFA envoie parfois les minutes en comptage linéaire pendant le temps additionnel
  // (ex: "49" pour la 4ème min de stoppage de la 1ère MT au lieu de "45+4").
  // Convertir en format "base:00+extra:00" selon la période en cours.
  const p = m.Period
  if (p === 1 && mins > 45 && mins <= 60) return `45:00+${mins - 45}:00`
  if (p === 2 && mins > 90 && mins <= 105) return `90:00+${mins - 90}:00`
  if (p === 4 && mins > 105 && mins <= 125) return `105:00+${mins - 105}:00`
  if (p === 6 && mins > 120 && mins <= 140) return `120:00+${mins - 120}:00`

  return `${mins}:00`
}

function fifaToPeriod(m) {
  const p = m.Period
  if (p === 4 || p === 6) return 3 // prolongations → period 3 (ET)
  if (p === 7) return 5 // TAB → period 5
  if (p === 2) return 2 // 2ème MT
  return 1
}

function fifaScore(m) {
  return { home: m.HomeTeam?.Score ?? 0, away: m.AwayTeam?.Score ?? 0 }
}

// Retourne TOUS les noms d'équipe disponibles dans toutes les locales.
// Permet de faire matcher "Iraq" (FD.org) avec "Irak" (FIFA locale fr), etc.
function fifaTeamNames(team) {
  const names = (team?.TeamName ?? []).map(t => t.Description).filter(Boolean)
  // Mettre l'anglais en premier si dispo
  const enIdx = (team?.TeamName ?? []).findIndex(t => /^en/i.test(t.Locale))
  if (enIdx > 0) {
    const en = names.splice(enIdx, 1)[0]
    names.unshift(en)
  }
  return names.length ? names : ['?']
}

function fifaPlayerName(goal) {
  // FIFA WC API peut utiliser différents formats selon la compétition / version API.
  // On essaie tous les champs connus dans l'ordre de préférence.
  return (
    // Format standard : tableau { Locale, Description }
    goal.PlayerName?.find(n => /^en/i.test(n.Locale))?.Description ??
    goal.PlayerName?.[0]?.Description ??
    // Format alternatif parfois utilisé en WC
    goal.ShortPlayerName?.find(n => /^en/i.test(n.Locale))?.Description ??
    goal.ShortPlayerName?.[0]?.Description ??
    // Champs plats éventuels
    goal.PlayerShortName ??
    goal.Name ??
    null // null = pas de nom connu → le widget cachera le scorer
  )
}

function extractFifaScorers(m) {
  const scorers = []
  try {
    for (const goal of m.HomeTeam?.Goals ?? []) {
      const name = fifaPlayerName(goal)
      if (!name) continue // but sans nom connu → ne pas afficher '?'
      scorers.push({
        name,
        minute: goal.Minute != null ? `${goal.Minute}'` : '',
        team: 'home',
        ownGoal: goal.OwnGoal === true,
        penaltyKick: goal.Penalty === true,
      })
    }
    for (const goal of m.AwayTeam?.Goals ?? []) {
      const name = fifaPlayerName(goal)
      if (!name) continue
      scorers.push({
        name,
        minute: goal.Minute != null ? `${goal.Minute}'` : '',
        team: 'away',
        ownGoal: goal.OwnGoal === true,
        penaltyKick: goal.Penalty === true,
      })
    }
    scorers.sort((a, b) => parseInt(a.minute) - parseInt(b.minute))
  } catch {}
  return scorers
}

// ── ESPN (source primaire pour statuts/clock) ──────────────────────────────────
// ESPN est la source principale pour espnStatus / espnClock / espnPeriod.
// WC 2026 : slug 'fifa.world' → ESPN couvre aussi la WC, statuts fiables.
// FIFA sert UNIQUEMENT pour le score + buteurs WC (plus réactif sur les buts).
// ⚠️ INCOHÉRENCE CORRIGÉE : ce mapping id FD.org → slug ESPN était dupliqué
// ici ET dans cron-goals.js (sous forme d'un simple tableau de slugs sans les
// id FD.org) — deux copies à tenir manuellement synchronisées, avec un vrai
// risque d'oubli si une compétition est ajoutée un jour dans un fichier sans
// penser à l'autre. Déplacé dans src/data/competitions.js (déjà la source
// pour TEAM_NAMES_FR partagée avec cron-goals.js) — source unique désormais.
const COMP_ESPN = ESPN_SLUG_BY_COMP_ID

// ── Normalisation statut ESPN ──────────────────────────────────────────────────
// ⚠️ BUG CORRIGÉ (constat en DIRECT sur France-Maroc, quart CM 2026 : fetch
// direct de site.api.espn.com pendant la 2e MT renvoyait
// type.name = "STATUS_SECOND_HALF" — PAS le générique "STATUS_IN_PROGRESS"
// que TOUT le pipeline attend (ce fichier, cron-goals.js, matchUtils.js côté
// client). Conséquence concrète et vérifiée : score/buteurs/stats plus mis à
// jour pendant toute la 2e MT (le bloc "CAS 1 : Match EN COURS" de
// useLiveMinute.js exige explicitement safeStatus === 'STATUS_IN_PROGRESS'),
// ET les notifs de but/mi-temps de cron-goals.js coupées (même check dans
// son Set LIVE_ESPN) — le match était traité comme "non reconnu" alors qu'il
// était bien en cours. `type.state` ('pre'/'in'/'post') est lui un champ
// générique et fiable côté ESPN quel que soit le libellé exact du statut →
// utilisé ici comme filet de sécurité pour tout statut "en cours" non mappé
// explicitement, en plus du mapping direct des variantes déjà repérées.
const KNOWN_ESPN_STATUS = new Set([
  'STATUS_SCHEDULED',
  'STATUS_IN_PROGRESS',
  'STATUS_HALFTIME',
  'STATUS_END_PERIOD',
  'STATUS_EXTRA_TIME',
  'STATUS_OVERTIME',
  'STATUS_SHOOTOUT',
  'STATUS_FINAL',
  'STATUS_FULL_TIME',
  'STATUS_FINAL_AET',
  'STATUS_FINAL_PEN',
  'STATUS_POSTPONED',
  'STATUS_CANCELED',
])
function normalizeEspnStatus(st) {
  const name = st?.type?.name ?? ''
  if (KNOWN_ESPN_STATUS.has(name)) return name
  // Variantes par mi-temps déjà repérées en direct
  if (name === 'STATUS_FIRST_HALF' || name === 'STATUS_SECOND_HALF') return 'STATUS_IN_PROGRESS'
  if (st?.type?.completed === true) return 'STATUS_FINAL'
  if (st?.type?.state === 'in') return 'STATUS_IN_PROGRESS'
  if (st?.type?.state === 'post') return 'STATUS_FINAL'
  return name || 'STATUS_SCHEDULED'
}

function parseEspnScore(raw) {
  if (raw == null) return 0
  if (typeof raw === 'number') return Math.round(raw)
  if (typeof raw === 'string') return parseInt(raw, 10) || 0
  if (typeof raw === 'object') return parseInt(raw.displayValue ?? raw.value ?? '0', 10) || 0
  return 0
}

// ── But annulé VAR : le score suit la valeur ESPN/FIFA la plus récente
// directement (pas d'historique anti-glitch sur le numérique — retour
// utilisateur : un glitch isolé s'auto-corrige au poll suivant, alors que le
// vrai bug à corriger ici (score qui reste bloqué des heures après une
// annulation VAR) est bien plus grave). Seule la liste de buteurs
// (buteurs/cartons) garde une confirmation sur 2 passes, via
// confirmedListOrLonger ci-dessous — nécessaire car ESPN/FIFA publient
// parfois un but sans nom de buteur avant de le compléter au poll suivant,
// et on ne veut pas qu'un retrait isolé de buteur (glitch) fasse
// disparaître un vrai but. Voir "BUT ANNULÉ VAR" dans handler() pour le
// compteur permanent qui compense le champ numérique qui ne se corrige
// jamais tout seul après une annulation.
function confirmedListOrLonger(fresh, cached, prevRawLen) {
  const freshList = fresh ?? []
  const cachedList = cached ?? []
  if (freshList.length < cachedList.length && freshList.length === prevRawLen) return freshList
  return freshList.length >= cachedList.length ? freshList : cachedList
}

// ⚠️ Copie locale de espnEventSide (src/utils/liveDetection.js) : ce fichier
// est une fonction serverless Vercel qui ne peut pas importer depuis src/ sans
// alourdir son bundle, d'où les extracteurs déjà dupliqués ici. La logique et
// le commentaire de référence sont dans liveDetection.js — toute correction
// doit être reportée aux deux endroits.
function espnEventSide(detail, homeTeamId, awayTeamId) {
  const id = detail?.team?.id
  if (id == null) return null
  if (homeTeamId != null && String(id) === String(homeTeamId)) return 'home'
  if (awayTeamId != null && String(id) === String(awayTeamId)) return 'away'
  if (awayTeamId == null && homeTeamId != null) return 'away'
  return null
}

function extractEspnScorers(comp, homeTeamId, awayTeamId) {
  return (comp.details ?? [])
    .filter(d => {
      const txt = (d.type?.text ?? '').toLowerCase()
      const id = String(d.type?.id ?? '')
      // ⚠️ BUG CORRIGÉ (constat utilisateur : "les buts marqués sur penalty,
      // ça ne s'affiche pas le buteur") : `txt === 'penaltykick'` exigeait une
      // égalité stricte SANS espace, alors qu'ESPN libelle ce type d'événement
      // avec un espace/tiret (ex: "Penalty - Scored", même style que "Yellow
      // Card"/"Red Card") — cette égalité ne matchait donc quasiment jamais en
      // pratique, et le but manquait silencieusement dans scorers[] (widget
      // live ET notif push, voir même fonction dupliquée dans cron-goals.js).
      // `txt.includes('penalty')` élargit la détection sans dépendre du format
      // exact — mais on exclut explicitement "miss" pour ne jamais compter un
      // penalty RATÉ comme un but marqué.
      return (
        txt.includes('goal') ||
        (txt.includes('penalty') && !txt.includes('miss')) ||
        id === '57' ||
        id === '58' ||
        id === '72'
      )
    })
    .map(d => {
      const ath = d.athletesInvolved?.[0]
      const txt = (d.type?.text ?? '').toLowerCase()
      const side = espnEventSide(d, homeTeamId, awayTeamId)
      if (!side) return null
      return {
        name: ath?.shortName ?? ath?.displayName ?? '?',
        minute: d.clock?.displayValue ?? '',
        team: side,
        ownGoal: d.ownGoal ?? txt.includes('own') ?? false,
        penaltyKick: d.penaltyKick ?? txt.includes('penalty') ?? false,
        // 18/11 : tir réussi de la SÉANCE de tirs au but (ESPN `shootout: true`, vérifié sur
        // Portugalete–Real Unión) — gardé pour l'affichage (« t.a.b. »), JAMAIS compté dans le score.
        shootout: d.shootout === true,
      }
    })
    .filter(Boolean)
}

// Cartons (jaune/rouge) — mêmes ids ESPN que ceux vérifiés en direct sur de vrais
// matchs (type.id "94"="Yellow Card", "93"="Red Card"). Pas d'équivalent FIFA
// fiable pour les cartons (contrairement aux buts) → ESPN uniquement.
function extractEspnCards(comp, homeTeamId, awayTeamId) {
  return (comp.details ?? [])
    .filter(d => {
      const id = String(d.type?.id ?? '')
      return id === '93' || id === '94'
    })
    .map(d => {
      const ath = d.athletesInvolved?.[0]
      const side = espnEventSide(d, homeTeamId, awayTeamId)
      if (!side) return null
      return {
        name: ath?.shortName ?? ath?.displayName ?? '?',
        minute: d.clock?.displayValue ?? '',
        team: side,
        red: d.redCard === true || String(d.type?.id) === '93',
      }
    })
    .filter(Boolean)
}

// ── ESPN summary → stats live (possession, tirs, corners) ─────────────────────
// Le scoreboard ESPN n'inclut pas statistics[] pour le soccer.
// Les stats réelles sont dans l'endpoint /summary?event={espnEventId}.
// ⚠️ TTL abaissé de 30s à 10s (proche de ESPN_TTL=8s du score, marge de
// sécurité volontaire) : avant ce fix, la possession/tirs/corners pouvait
// traîner jusqu'à 30s de retard sur le score lui-même — signalé par
// l'utilisateur comme une asymétrie gênante en live. 10s plutôt que 8s :
// aucune limite de débit ESPN documentée publiquement, donc marge de
// prudence délibérée (25% de requêtes en moins qu'à 8s) pour une perte de
// fraîcheur perçue négligeable. Cache toujours PARTAGÉ entre tous les
// utilisateurs (une requête ESPN par fenêtre de 10s, pas par utilisateur).
const SUMMARY_TTL = saver(30, 120) // 120 s en mode économie (api/_cpuSaver.js) — Cache Redis summary (s) — 10 → 30 le 19/11 (CPU Vercel) : un résumé ESPN complet (centaines de Ko) était relu toutes les 10 s par match en direct, pour des stats (possession, tirs) qui n'ont pas besoin de cette fréquence. Buts, cartons, minute : inchangés (scoreboard, 8 s).

// ⚠️ AJOUT (constat utilisateur, chiffres réels : "33K commandes Redis pour 3
// matchs" — même diagnostic que freshIds plus bas dans le handler) : cette
// fonction faisait AUPARAVANT son propre `kv.get(cKey)` individuel, appelée
// une fois par match nécessitant les stats summary — un match de plus en
// direct simultané = une commande Redis de plus par cycle de calcul. Scindée
// en 2 : batchGetSummaryCache() lit TOUS les matchs concernés EN UNE SEULE
// commande (kv.mget, même principe déjà utilisé pour storedMatches/
// espnEvents), fetchEspnSummaryStatsNetwork() ne s'occupe plus QUE du fetch
// réseau ESPN + de l'écriture cache en cas de vrai cache miss (déjà rare et
// bornée par SUMMARY_TTL=10s partagé entre tous les utilisateurs, pas
// aggravée par ce changement).
async function batchGetSummaryCache(espnEventIds) {
  if (!espnEventIds.length) return {}
  const byId = {}
  // Mémoire de l'instance d'abord (21/12) : Upstash seulement pour ce qui n'y est pas.
  const now = Date.now()
  const missing = []
  for (const id of espnEventIds) {
    const m = memSummary.get(String(id))
    if (m && m.exp > now) byId[id] = m.stats
    else missing.push(id)
  }
  if (!missing.length) return byId
  try {
    const cached = await kv.mget(...missing.map(id => `espn:sum:${id}`))
    missing.forEach((id, i) => {
      if (cached[i] != null) {
        byId[id] = safeJson(cached[i]) // peut être null si match pas encore de stats
        // Durée restante inconnue côté Upstash : on la garde au plus un quart de SUMMARY_TTL.
        memSummary.set(String(id), { stats: byId[id], exp: now + (SUMMARY_TTL * 1000) / 4 })
        while (memSummary.size > 300) memSummary.delete(memSummary.keys().next().value)
      }
    })
  } catch {}
  return byId
}

async function fetchEspnSummaryStatsNetwork(slug, espnEventId) {
  if (!slug || !espnEventId) return null
  try {
    // 19/11 : connexion ESPN réutilisée (api/_espnHttp.js).
    const r = await espnGetJson(`${ESPN_BASE}/${slug}/summary?event=${espnEventId}`, ESPN_TIMEOUT)
    if (!r.ok || !r.json) return null
    const j = r.json

    // Les stats sont dans boxscore.teams[]
    const teams = j.boxscore?.teams ?? []
    const homeT = teams.find(t => t.homeAway === 'home')
    const awayT = teams.find(t => t.homeAway === 'away')
    const stats = extractBoxscoreStats(homeT?.statistics, awayT?.statistics)
    memSummary.set(String(espnEventId), { stats, exp: Date.now() + SUMMARY_TTL * 1000 })
    while (memSummary.size > 300) memSummary.delete(memSummary.keys().next().value)
    // Stocker même si null pour éviter de re-fetcher inutilement
    try {
      await kv.set(`espn:sum:${espnEventId}`, JSON.stringify(stats), { ex: SUMMARY_TTL })
    } catch {}
    return stats
  } catch {
    return null
  }
}

function extractBoxscoreStats(hArr, aArr) {
  if (!hArr?.length && !aArr?.length) return null

  function find(arr, ...names) {
    if (!arr) return null
    for (const name of names) {
      const s = arr.find(s => s.name === name || s.abbreviation === name)
      if (s == null) continue
      const v = parseFloat(s.displayValue ?? String(s.value ?? ''))
      if (!isNaN(v)) return v
    }
    return null
  }

  const hPoss = find(hArr, 'possessionPct', 'possession')
  const aPoss = find(aArr, 'possessionPct', 'possession')
  const hShots = find(hArr, 'totalShots', 'shotsTotal', 'shots')
  const aShots = find(aArr, 'totalShots', 'shotsTotal', 'shots')
  const hSOT = find(hArr, 'shotsOnTarget', 'shotsOnGoal', 'onGoalAttempts')
  const aSOT = find(aArr, 'shotsOnTarget', 'shotsOnGoal', 'onGoalAttempts')
  // 'wonCorners' = vrai nom de champ ESPN (vérifié sur un vrai match terminé) —
  // les anciens noms devinés ('cornerKicks' etc.) ne matchaient jamais, corners
  // toujours vide comme le xG. Gardés en repli au cas où ESPN varie par ligue.
  const hCorners = find(hArr, 'wonCorners', 'cornerKicks', 'cornerKick', 'cornersTotal', 'corners')
  const aCorners = find(aArr, 'wonCorners', 'cornerKicks', 'cornerKick', 'cornersTotal', 'corners')
  const hFouls = find(hArr, 'foulsCommitted', 'totalFouls', 'fouls', 'foulCommitted')
  const aFouls = find(aArr, 'foulsCommitted', 'totalFouls', 'fouls', 'foulCommitted')
  const hYellow = find(hArr, 'yellowCards', 'yellowCard')
  const aYellow = find(aArr, 'yellowCards', 'yellowCard')
  const hOffside = find(hArr, 'offsides', 'offside')
  const aOffside = find(aArr, 'offsides', 'offside')
  // xG retiré : jamais présent en pratique dans le tableau `statistics` du
  // boxscore ESPN (vérifié sur de vrais matchs terminés, toutes compétitions
  // — aucune clé 'expectedGoals'/'xg' ne remonte jamais), et l'app n'a aucune
  // autre source xG réelle malgré ce que suggérait la doc ("FotMob (xG)") —
  // aucune intégration FotMob n'a jamais existé dans le code.

  // Stats supplémentaires (retour utilisateur) — noms de champs vérifiés sur
  // un vrai match ESPN terminé (même méthode que pour le fix corners) : tous
  // présents dans le tableau `statistics` du boxscore, pas d'invention.
  const hPasses = find(hArr, 'totalPasses')
  const aPasses = find(aArr, 'totalPasses')
  const hPassPct = find(hArr, 'passPct')
  const aPassPct = find(aArr, 'passPct')
  const hTackles = find(hArr, 'totalTackles')
  const aTackles = find(aArr, 'totalTackles')
  const hInterceptions = find(hArr, 'interceptions')
  const aInterceptions = find(aArr, 'interceptions')
  const hCrosses = find(hArr, 'totalCrosses')
  const aCrosses = find(aArr, 'totalCrosses')
  const hCrossPct = find(hArr, 'crossPct')
  const aCrossPct = find(aArr, 'crossPct')
  const hLongBalls = find(hArr, 'totalLongBalls')
  const aLongBalls = find(aArr, 'totalLongBalls')
  const hLongBallPct = find(hArr, 'longballPct')
  const aLongBallPct = find(aArr, 'longballPct')
  const hTacklePct = find(hArr, 'tacklePct')
  const aTacklePct = find(aArr, 'tacklePct')
  const hRedCards = find(hArr, 'redCards')
  const aRedCards = find(aArr, 'redCards')
  const hSaves = find(hArr, 'saves')
  const aSaves = find(aArr, 'saves')
  const hClearances = find(hArr, 'effectiveClearance', 'totalClearance')
  const aClearances = find(aArr, 'effectiveClearance', 'totalClearance')
  const hBlockedShots = find(hArr, 'blockedShots')
  const aBlockedShots = find(aArr, 'blockedShots')

  if (hPoss == null && hShots == null && hCorners == null) return null

  return {
    home: {
      poss: hPoss,
      shots: hShots,
      shotsOnTarget: hSOT,
      corners: hCorners,
      fouls: hFouls,
      yellow: hYellow,
      offsides: hOffside,
      passes: hPasses,
      passPct: hPassPct,
      tackles: hTackles,
      tacklePct: hTacklePct,
      interceptions: hInterceptions,
      crosses: hCrosses,
      crossPct: hCrossPct,
      longBalls: hLongBalls,
      longBallPct: hLongBallPct,
      redCards: hRedCards,
      saves: hSaves,
      clearances: hClearances,
      blockedShots: hBlockedShots,
    },
    away: {
      poss: aPoss,
      shots: aShots,
      shotsOnTarget: aSOT,
      corners: aCorners,
      fouls: aFouls,
      yellow: aYellow,
      offsides: aOffside,
      passes: aPasses,
      passPct: aPassPct,
      tackles: aTackles,
      tacklePct: aTacklePct,
      interceptions: aInterceptions,
      crosses: aCrosses,
      crossPct: aCrossPct,
      longBalls: aLongBalls,
      longBallPct: aLongBallPct,
      redCards: aRedCards,
      saves: aSaves,
      clearances: aClearances,
      blockedShots: aBlockedShots,
    },
  }
}

// 19/11 (CPU Vercel, projet suspendu) : réécrit pour coûter moins cher à chaque calcul.
//  • Mémoire de l'instance (espnMem, même fraîcheur ESPN_TTL) au lieu de Redis : avant, chaque calcul
//    relisait depuis Redis les scoreboards ESPN complets (centaines de Ko, relus en objet) ou les
//    réécrivait (mis en texte + envoyés) — deux grosses passes de JSON par slug et par calcul.
//  • Connexions ESPN réutilisées (api/_espnHttp.js) : plus de poignée de main TLS par appel.
//  • Scoreboard de la veille seulement quand il peut servir (match commencé la veille, ou nuit UTC où
//    ESPN, à l'heure de New York, range encore les matchs du soir sous la date d'hier).
const espnMem = new Map()
async function espnDayEvents(slug, day, bypassCache) {
  const key = `${slug}:${day}`
  const hit = espnMem.get(key)
  if (!bypassCache && hit && hit.exp > Date.now()) return hit.events
  const r = await espnGetJson(`${ESPN_BASE}/${slug}/scoreboard?dates=${day}&limit=100`, ESPN_TIMEOUT)
  if (!r.ok || !r.json) return hit?.events ?? []
  const events = r.json.events ?? []
  if (espnMem.size > 400) espnMem.delete(espnMem.keys().next().value)
  espnMem.set(key, { events, exp: Date.now() + ESPN_TTL * 1000 })
  return events
}
async function fetchEspnEvents(slugSet, today, yesterday, bypassCache = false, needYesterday = true) {
  const allEvents = []
  const slugs = [...slugSet]
  await Promise.allSettled(
    slugs.map(async slug => {
      let events = []
      try {
        const [evT, evY] = await Promise.all([
          espnDayEvents(slug, today, bypassCache),
          needYesterday ? espnDayEvents(slug, yesterday, bypassCache) : Promise.resolve([]),
        ])
        events = [...evT, ...evY]
      } catch {
        events = []
      }
      for (const evt of events) allEvents.push({ slug, evt })
    }),
  )
  return allEvents
}

// Veille utile ? (voir fetchEspnEvents) — en cas de doute, oui.
function yesterdayNeeded(matches, now = new Date()) {
  if (now.getUTCHours() < 8) return true
  const todayStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
  return matches.some(m => {
    const t = Date.parse(m?.utcDate ?? '')
    return !Number.isFinite(t) || t < todayStart + 6 * 3600_000
  })
}

async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store')
  if (req.method !== 'POST') return res.status(405).end()

  // Rate limiting : 60 req / IP / minute
  const ip = (req.headers['x-forwarded-for'] ?? '').split(',')[0].trim() || 'unknown'
  const rlKey = `ratelimit:espnlive:${ip}`
  // En mémoire (api/_rateLimit.js, 21/12) : plus aucune commande Upstash par appel.
  if (overRateLimit(rlKey, 60, 60)) return res.status(429).json({ error: 'Trop de requêtes' })

  // forceFresh : envoyé par le client au retour au premier plan (voir onVisible
  // dans useLiveMinute.js) — contourne le cache Redis (6-8s) pour CET appel
  // précis, afin de ne pas rater un but marqué juste avant/pendant l'arrière-plan
  // si ce cache a été rafraîchi par un autre appel juste avant notre retour.
  const { matches, forceFresh } = req.body ?? {}
  if (!Array.isArray(matches) || !matches.length) return res.json({})
  // ⚠️ BUG CORRIGÉ (question utilisateur : "l'app va supporter d'avoir genre
  // 30 matchs par jour ?") : ce plafond était à 20 — un simple samedi après-
  // midi avec plusieurs championnats club en simultané (PL + Bundesliga +
  // Serie A + Ligue 1 + coupes européennes...) peut largement dépasser ce
  // nombre de matchs "à suivre" au même moment (fenêtre 0-150min après KO,
  // voir toTrack dans useLiveMinute.js). Conséquence AVANT ce fix : la
  // requête entière échouait (400), donc PLUS AUCUN match ne recevait de
  // score/stats ce jour-là, pas juste les matchs en trop. Relevé à 60 — large
  // marge pour un jour très chargé, tout en gardant un plafond de sécurité
  // contre un payload abusif. Le vrai coût serveur ne scale de toute façon
  // pas linéairement avec le nombre de matchs (voir fetchEspnSummaryStats
  // désormais parallélisé plus bas), donc ce plafond n'est qu'un garde-fou,
  // pas une contrainte de performance réelle.
  if (matches.length > 60) return res.status(400).json({ error: 'Trop de matchs (max 60)' })

  const now = new Date()
  const today = dateStr(now)
  const yesterday = dateStr(new Date(now - 86_400_000))

  // ⚠️ AJOUT (30/09, audit "Fluid Active CPU"/Upstash demandé par l'utilisateur,
  // qui a explicitement choisi de rester sur le plan Redis gratuit plutôt que
  // passer sur un forfait payant) : ce fichier est de loin le plus sollicité de
  // toute l'app — CHAQUE client qui regarde un match en direct l'appelle toutes
  // les 30-45s (voir espnTimerWorker.js), donc son coût PLANCHER (les commandes
  // payées à CHAQUE appel, même quand le fast-path fait gagner tout le reste)
  // domine la facture Upstash bien plus que n'importe quel pic ponctuel. Avant
  // ce fix, ce plancher était de 2 lectures séparées : `kv.mget(...matchKeys)`
  // (juste en dessous) PUIS, plus loin, `kv.get('fm:freshbatch')` pour le
  // fast-path — 2 commandes facturées séparément par Upstash (qui facture
  // chaque commande, pas la quantité de clés qu'elle touche : un MGET sur 1 clé
  // ou sur 50 coûte pareil). Fusionnées en UN SEUL `kv.mget` (clés des matchs +
  // 'fm:freshbatch' ensemble) : 1 seule commande au lieu de 2, sur LE chemin le
  // plus emprunté de toute l'app — un client qui poll toutes les 30s pendant 1h
  // de match passe de 120 à 60 commandes rien que sur ce plancher, avant même
  // de compter le rate-limit. Aucun changement de comportement : mêmes données
  // lues, juste regroupées en un aller-retour Redis au lieu de deux.
  // ── Mémoire de l'instance (21/12, voir memMatch plus haut) ──
  const memNow = Date.now()
  const memEntries = matches.map(m => memMatch.get(String(m.id)))
  const allInMemory = memEntries.every(Boolean)
  if (!forceFresh && allInMemory && memEntries.every(e => memNow - e.at < FRESH_TTL * 1000)) {
    const fromMem = {}
    matches.forEach((m, i) => {
      // data null : match introuvable chez ESPN au dernier calcul → absent de la réponse, comme avant.
      if (memEntries[i].data) fromMem[m.id] = { ...memEntries[i].data, fromCache: true }
    })
    return res.json(await withServerState(fromMem))
  }

  const matchKeys = matches.map(m => `fm:match:${m.id}`)
  let storedMatches = Array(matches.length).fill(null)
  let freshBatchRaw = null
  // Tous les matchs déjà connus de l'instance : leur dernier état sert de base, sans lecture Upstash.
  if (!allInMemory) {
    try {
      const combined = await kv.mget(...matchKeys, 'fm:freshbatch')
      storedMatches = combined.slice(0, matches.length)
      freshBatchRaw = combined[matches.length]
    } catch {}
  }

  const storedData = {}
  matches.forEach((m, i) => {
    const d = allInMemory ? memEntries[i]?.data : safeJson(storedMatches[i])
    if (d) storedData[m.id] = d
  })

  const result = {}

  // ── Fast-path : réutiliser un calcul tout juste fait par un AUTRE utilisateur ──
  // Voir commentaire de FRESH_TTL plus haut. Tout ou rien (pas de fast-path
  // partiel match par match) : si ne serait-ce qu'UN match manque de fraîcheur,
  // on retombe sur le pipeline complet ci-dessous, strictement inchangé — choix
  // délibéré pour ne prendre aucun risque de régression sur le matching FIFA/ESPN
  // déjà éprouvé (buts, cartons, désync score/buteur, tirs au but…).
  // forceFresh (retour au premier plan) contourne toujours ce fast-path, comme il
  // contourne déjà le cache ESPN/FIFA plus bas — même intention.
  // ⚠️ `freshBatchRaw` vient maintenant du mget combiné ci-dessus (voir son
  // commentaire) — plus aucune commande Redis séparée ici, cette section ne
  // fait plus que de la lecture en mémoire sur une valeur déjà en main.
  if (!forceFresh && !allInMemory) {
    const freshIdSet = new Set(safeJson(freshBatchRaw) ?? [])
    const allFresh = matches.every(m => freshIdSet.has(String(m.id)) && storedData[m.id])
    if (allFresh) {
      const fast = {}
      matches.forEach(m => {
        fast[m.id] = { ...storedData[m.id], fromCache: true }
      })
      return res.json(await withServerState(fast))
    }
  }

  // ── Verrou anti-doublon (constat utilisateur : "peu importe le nombre de
  // personnes sur l'app, ça doit consommer pareil") : sans ça, dès que la
  // fenêtre de fraîcheur (FRESH_TTL=12s) vient d'expirer, TOUS les clients qui
  // pollent à ce moment-là (potentiellement des dizaines/centaines sur un
  // match très suivi) déclenchent CHACUN le pipeline complet ci-dessous en
  // parallèle — même si chaque sous-étape retombe sur SON PROPRE cache Redis
  // à courte durée (fifa:live, espn:fb:*, espn:sum:*, cache HIT donc aucun
  // fetch dupliqué vers FIFA/ESPN), chaque utilisateur paie quand même sa
  // propre commande Redis pour CHAQUE lecture ET ré-écrit fm:fresh/fm:match en
  // double pour rien — le coût multiplie littéralement par le nombre de
  // spectateurs simultanés dans ce trou de ~12s, exactement le problème
  // signalé. Un verrou global (SET NX, TTL court) fait qu'un SEUL client à la
  // fois effectue le pipeline complet ; les autres qui arrivent pendant qu'il
  // tourne reçoivent directement storedData (déjà en main via le mget
  // ci-dessus, aucun coût de plus) — rafraîchi de toute façon en général au
  // prochain de LEURS polls (~30s), une fois que le premier a fini et posé
  // fm:fresh pour tout le monde (le fast-path ci-dessus prend alors le relais
  // normalement). Verrou GLOBAL (pas par match) délibérément : rester aussi
  // simple que possible plutôt que fragmenter la logique de matching FIFA/ESPN
  // (voir le commentaire juste au-dessus sur le choix "tout ou rien") — pire
  // cas si 2 matchs sans rapport se disputent le verrou en même temps :
  // quelques secondes de donnée légèrement moins fraîche pour l'un des deux,
  // auto-corrigé au poll suivant, jamais une donnée fausse ou un vrai retard
  // perçu. forceFresh (retour au premier plan) ignore ce verrou comme il
  // ignore déjà le fast-path ci-dessus — sa garantie "toujours frais" ne doit
  // jamais dépendre d'un verrou pris par quelqu'un d'autre.
  const COMPUTE_LOCK_TTL_MS = 5_000
  // Matchs connus de l'instance : verrou en mémoire (un seul recalcul à la fois ici), pas Upstash.
  if (!forceFresh && allInMemory) {
    if (memNow - memComputingAt < MEM_LOCK_MS) {
      const fallback = {}
      matches.forEach(m => {
        if (storedData[m.id]) fallback[m.id] = { ...storedData[m.id], fromCache: true }
      })
      return res.json(await withServerState(fallback))
    }
    memComputingAt = memNow
  } else if (!forceFresh) {
    let lockAcquired
    try {
      lockAcquired = await kv.set('fm:computelock', '1', { px: COMPUTE_LOCK_TTL_MS, nx: true })
    } catch {
      lockAcquired = true /* KV indisponible → ne pas bloquer, comportement inchangé */
    }
    if (!lockAcquired) {
      const fallback = {}
      matches.forEach(m => {
        if (storedData[m.id]) fallback[m.id] = { ...storedData[m.id], fromCache: true }
      })
      return res.json(await withServerState(fallback))
    }
  }

  // ══════════════════════════════════════════════════════════════════════════
  // PHASE 1 : FIFA live → score + buteurs + IDs (WC uniquement)
  // FIFA est UNIQUEMENT utilisé pour les données de score/buteurs WC.
  // Les statuts (espnStatus/espnClock/espnPeriod) viennent d'ESPN — plus fiables.
  // ══════════════════════════════════════════════════════════════════════════
  // ⚠️ AJOUT (question utilisateur : "la CM 2026 est finie, l'API FIFA sert à
  // rien maintenant, ça gaspille pas des commandes ?" — bonne intuition,
  // confirmée en lisant le code) : fetchFifaLive() était appelé SANS
  // CONDITION, à chaque cycle de calcul, même quand `matches` ne contient
  // AUCUN match CM (id=2000, seul competition.id jamais consulté depuis
  // fifaByFdId, voir le filtre juste plus bas) — un kv.get('fifa:live')
  // systématique (1 commande Redis) + un vrai appel réseau vers l'API FIFA
  // toutes les 6s (FIFA_TTL) partagé entre tous les utilisateurs, pour rien,
  // tant qu'aucune CM/Euro-like FIFA n'est suivie. id=2000 est l'id
  // PERMANENT football-data.org de la Coupe du Monde (pas propre à l'édition
  // 2026) — resservira à la prochaine CM, ce chemin n'est donc pas supprimé,
  // juste sauté tant qu'aucun match CM n'est dans la liste envoyée par le client.
  const hasWcMatch = matches.some(m => m.competition?.id === 2000)
  const { data: fifaLive, fromCache: fifaCached } = hasWcMatch
    ? await fetchFifaLive(!!forceFresh)
    : { data: null, fromCache: false }

  // Index FIFA par fdMatchId : score + buteurs + IDs FIFA pour les compos/stats
  const fifaByFdId = {}
  if (fifaLive?.length > 0) {
    const usedFifaIds = new Set()
    for (const fdMatch of matches) {
      if (fdMatch.competition?.id !== 2000) continue // WC seulement

      const fdHome = fdMatch.homeTeam?.name ?? fdMatch.homeTeam?.shortName ?? ''
      const fdAway = fdMatch.awayTeam?.name ?? fdMatch.awayTeam?.shortName ?? ''
      if (!fdHome || !fdAway) continue

      const fifaMatch = fifaLive.find(m => {
        if (usedFifaIds.has(m.IdMatch)) return false
        const homeNames = fifaTeamNames(m.HomeTeam)
        const awayNames = fifaTeamNames(m.AwayTeam)
        return homeNames.some(n => fuzzyTeam(fdHome, n)) && awayNames.some(n => fuzzyTeam(fdAway, n))
      })
      if (!fifaMatch) continue

      usedFifaIds.add(fifaMatch.IdMatch)
      const { home, away } = fifaScore(fifaMatch)

      fifaByFdId[fdMatch.id] = {
        home,
        away,
        scorers: extractFifaScorers(fifaMatch),
        fifaMatchId: fifaMatch.IdMatch,
        fifaCompId: fifaMatch.IdCompetition ?? null,
        fifaSeasonId: fifaMatch.IdSeason ?? null,
        fifaStageId: fifaMatch.IdStage ?? null,
        fifaRaw: fifaMatch, // gardé pour fallback statut
        fromCache: fifaCached,
      }
    }
  }

  // ══════════════════════════════════════════════════════════════════════════
  // PHASE 2 : ESPN → statuts + clock + period (source primaire pour TOUS)
  // WC inclus via slug 'fifa.world'. Pas de faux STATUS_FINAL / STATUS_EXTRA_TIME.
  // ══════════════════════════════════════════════════════════════════════════
  const slugSet = new Set()
  for (const m of matches) {
    const s = COMP_ESPN[m.competition?.id] ?? espnNativeSlug(m)
    if (s) slugSet.add(s)
  }

  const espnEvents =
    slugSet.size > 0
      ? await fetchEspnEvents(slugSet, today, yesterday, !!forceFresh, yesterdayNeeded(matches, now))
      : []

  // Matcher chaque match FD.org avec un event ESPN
  // ⚠️ BUG CORRIGÉ (10/09, signalement utilisateur : 4 matchs Ligue des
  // Champions démarrant à la même minute restés bloqués sur "Débute" même
  // après avoir fermé/rouvert l'app plusieurs fois — débloqué tout seul bien
  // plus tard). Cause : la résolution se faisait un match FD.org à la fois,
  // DANS L'ORDRE du tableau `matches` — un match qui échouait son match
  // strict (2 côtés, par noms d'équipe) retombait sur un repli plus faible
  // (1 seul côté + horaire ESPN à ±10min, voir passe 3 plus bas) qui pouvait
  // revendiquer (usedEspnIds) l'event ESPN d'un AUTRE match plus loin dans le
  // tableau — un match qui, lui, aurait matché PARFAITEMENT en strict. Ce
  // dernier se retrouvait alors sans aucun event disponible, bloqué
  // indéfiniment (bug déterministe : mêmes données en entrée à chaque poll →
  // même collision, jamais résolue toute seule — contrairement à un simple
  // glitch réseau ; le déblocage observé n'est arrivé qu'une fois qu'un
  // facteur externe, ex. un des matchs ayant changé d'état, a changé l'ordre/
  // le contenu des candidats ESPN). Risque maximal justement quand PLUSIEURS
  // matchs partagent exactement le même horaire (le repli ±10min devient
  // alors peu discriminant entre eux) — le cas typique d'une journée de poule
  // où tous les matchs d'un même groupe démarrent à la même heure (Ligue des
  // Champions/Europa/Conference notamment).
  // Fix : résoudre TOUS les matchs FD.org en 3 passes de confiance
  // DÉCROISSANTE (id exact → fuzzy strict 2 côtés → repli 1 côté+horaire) —
  // une passe ne peut revendiquer un event que parmi ceux encore libres
  // APRÈS la passe précédente, donc un match plus fiable ne peut plus jamais
  // se faire voler son event par un match moins fiable traité avant lui dans
  // le tableau, quel que soit l'ordre.
  const usedEspnIds = new Set()
  const matchedByFdId = {} // fdMatch.id → { slug, evt } | undefined

  // ── Passe 1 : ids EXACTS (natifs ou réutilisés d'un poll précédent) ──────
  // Comparaison d'id, pas de nom → aucune ambiguïté possible, safe à
  // résoudre dans n'importe quel ordre.
  const unresolvedAfter1 = []
  for (const fdMatch of matches) {
    // ⚠️ AJOUT (demande utilisateur : "mets les coupes/NL/CAN/COPA sur le
    // système rapide aussi, sans rien casser") : ces matchs sont DÉJÀ
    // sourcés depuis ESPN (voir espnAdapter.js) — leur event ESPN exact est
    // connu d'avance (id embarqué dans fdMatch.id, ex: `espn-FL1-cup-
    // 401693213` → dernier segment), pas besoin de deviner par nom d'équipe
    // comme pour un match football-data.org ci-dessous.
    const nativeSlug = espnNativeSlug(fdMatch)
    const slug = nativeSlug ?? COMP_ESPN[fdMatch.competition?.id]
    if (!slug) continue

    const fdHome = fdMatch.homeTeam?.name ?? fdMatch.homeTeam?.shortName ?? ''
    const fdAway = fdMatch.awayTeam?.name ?? fdMatch.awayTeam?.shortName ?? ''

    let found
    // ⚠️ BUG CORRIGÉ (15/08, signalement utilisateur : "j'ai même plus de
    // match en live") : ce raccourci id-exact (fiable à 100% normalement)
    // faisait `continue` IMMÉDIATEMENT s'il échouait, SANS repli sur le
    // fuzzy-match par nom — le match disparaissait alors ENTIÈREMENT du
    // suivi live. Tenté EN PREMIER (le cas normal, sans collision, reste
    // aussi rapide/fiable qu'avant) — mais s'il échoue, repli sur les passes
    // 2/3 plus bas comme pour un match football-data.org classique.
    if (nativeSlug) {
      const nativeEventId = String(fdMatch.id).split('-').pop()
      found = espnEvents.find(
        ({ slug: s, evt }) => s === nativeSlug && String(evt.id) === nativeEventId && !usedEspnIds.has(evt.id),
      )
    }

    // ── Raccourci : ré-utiliser l'ID ESPN déjà résolu lors d'un poll précédent ──
    // Root cause d'une bonne partie des bugs "intermittents" déjà corrigés
    // (matchs simultanés, noms légèrement différents...) : le fuzzy-match par
    // NOM était re-exécuté à chaque poll, y compris pour des matchs déjà
    // identifiés avec certitude auparavant — ré-tenter un pari probabiliste en
    // boucle indéfiniment, c'est mathématiquement garanti de finir par tomber
    // sur le mauvais tirage tôt ou tard. On ne devrait avoir à "deviner"
    // qu'UNE SEULE FOIS par match, puis se souvenir du bon ID ESPN.
    // (espnRealEventId ≠ le champ espnEventId du résultat final, qui contient
    // l'ID FIFA pour la CM — deux systèmes d'ID différents, à ne pas confondre.)
    if (!found && fdHome && fdAway) {
      const prevRealId = storedData[fdMatch.id]?.espnRealEventId ?? null
      found =
        prevRealId != null
          ? espnEvents.find(({ slug: s, evt }) => s === slug && evt.id === prevRealId && !usedEspnIds.has(evt.id))
          : null
    }

    if (found) {
      usedEspnIds.add(found.evt.id)
      matchedByFdId[fdMatch.id] = found
    } else {
      unresolvedAfter1.push({ fdMatch, slug, fdHome, fdAway })
    }
  }

  // ── Passe 2 : fuzzy STRICT (les 2 côtés doivent matcher) ─────────────────
  const unresolvedAfter2 = []
  for (const entry of unresolvedAfter1) {
    const { fdMatch, slug, fdHome, fdAway } = entry
    let found = null
    if (fdHome && fdAway) {
      found = espnEvents.find(({ slug: s, evt }) => {
        if (s !== slug) return false
        if (usedEspnIds.has(evt.id)) return false
        const comp = evt.competitions?.[0]
        const homeC = comp?.competitors?.find(c => c.homeAway === 'home')
        const awayC = comp?.competitors?.find(c => c.homeAway === 'away')
        const eHome = homeC?.team?.displayName ?? homeC?.team?.name ?? ''
        const eAway = awayC?.team?.displayName ?? awayC?.team?.name ?? ''
        return fuzzyTeam(fdHome, eHome) && fuzzyTeam(fdAway, eAway)
      })
    }
    if (found) {
      usedEspnIds.add(found.evt.id)
      matchedByFdId[fdMatch.id] = found
    } else {
      unresolvedAfter2.push(entry)
    }
  }

  // ── Passe 3 (repli le plus faible) : 1 SEUL côté + horaire ESPN à ±10min ──
  // Le fuzzy-match strict (2 côtés) peut échouer sur un des deux matchs quand
  // plusieurs commencent à la même minute — situation garantie pour les
  // derniers matchs de poule (kickoff simultané obligatoire), pas juste un
  // hasard. N'exige qu'UN des deux côtés + un coup d'envoi ESPN à ±10min du
  // nôtre (assez précis pour ne pas accrocher un mauvais match, assez large
  // pour couvrir les petits écarts de synchro d'horloge entre FD.org et
  // ESPN). Ne tourne qu'APRÈS les passes 1 et 2 pour TOUS les matchs — ne
  // peut donc plus jamais voler l'event d'un match qui aurait matché en
  // strict, quel que soit l'ordre du tableau `matches`.
  // ⚠️ AJOUT diagnostic (signalement utilisateur : match resté bloqué sur
  // "Débute" longtemps après le vrai coup d'envoi, buts/score très en
  // retard). Aucune certitude sur la cause exacte sans logs réels (pas
  // d'accès Vercel/production depuis cet environnement) — ce log capture les
  // faits utiles la PROCHAINE fois que ça se reproduit (candidats disponibles
  // pour ce slug, déjà pris par un autre match ou vraiment absents du
  // scoreboard ESPN) au lieu de deviner. Uniquement pour un match déjà censé
  // être en cours (>=0min après utcDate) : avant le coup d'envoi, ne pas
  // trouver l'event est normal, pas la peine de logguer.
  for (const entry of unresolvedAfter2) {
    const { fdMatch, slug, fdHome, fdAway } = entry
    let found = null
    if (fdHome && fdAway) {
      const fdKickoff = new Date(fdMatch.utcDate).getTime()
      found = espnEvents.find(({ slug: s, evt }) => {
        if (s !== slug) return false
        if (usedEspnIds.has(evt.id)) return false
        const comp = evt.competitions?.[0]
        const homeC = comp?.competitors?.find(c => c.homeAway === 'home')
        const awayC = comp?.competitors?.find(c => c.homeAway === 'away')
        const eHome = homeC?.team?.displayName ?? homeC?.team?.name ?? ''
        const eAway = awayC?.team?.displayName ?? awayC?.team?.name ?? ''
        if (!fuzzyTeam(fdHome, eHome) && !fuzzyTeam(fdAway, eAway)) return false
        const rawKickoff = evt.date ?? comp?.date
        if (!rawKickoff) return false
        const evtKickoff = new Date(rawKickoff).getTime()
        return Math.abs(evtKickoff - fdKickoff) <= 10 * 60_000
      })
    }
    if (found) {
      usedEspnIds.add(found.evt.id)
      matchedByFdId[fdMatch.id] = found
    } else {
      const minsSinceKO = Math.round((Date.now() - new Date(fdMatch.utcDate).getTime()) / 60_000)
      if (minsSinceKO >= 0) {
        const slugEvents = espnEvents.filter(({ slug: s }) => s === slug)
        const claimedByOther = slugEvents.filter(({ evt }) => usedEspnIds.has(evt.id))
        console.log(
          `[fifa-live] NON MATCHÉ: fdId=${fdMatch.id} "${fdHome}" - "${fdAway}" slug=${slug} ` +
            `minsSinceKO=${minsSinceKO} eventsSlug=${slugEvents.length} déjàPris=${claimedByOther.length} ` +
            `candidats=${JSON.stringify(
              slugEvents.map(({ evt }) => {
                const c = evt.competitions?.[0]
                const h = c?.competitors?.find(x => x.homeAway === 'home')?.team
                const a = c?.competitors?.find(x => x.homeAway === 'away')?.team
                return `${h?.displayName ?? h?.name}-${a?.displayName ?? a?.name}(id=${evt.id},pris=${usedEspnIds.has(evt.id)})`
              }),
            )}`,
        )
      }
    }
  }

  // ⚠️ PERF (question utilisateur sur la tenue en charge avec beaucoup de
  // matchs simultanés) : les fetchEspnSummaryStats() nécessaires plus bas
  // dans cette boucle ne sont PLUS attendus (`await`) un par un — ça
  // sérialisait un aller-retour réseau PAR MATCH (ex: 20 matchs en direct
  // sans stats scoreboard × ~300-500ms chacun = jusqu'à 10s rien que pour
  // cette étape, risquant de dépasser le timeout par défaut d'une fonction
  // Vercel Hobby et de faire échouer TOUTE la réponse). Le fetch est lancé
  // immédiatement (la requête réseau part tout de suite) mais collecté ici
  // pour être résolu APRÈS la boucle, en parallèle pour tous les matchs qui
  // en ont besoin — le temps total ne dépend plus du nombre de matchs mais
  // du plus lent des appels ESPN.
  const pendingStatsFetches = []
  for (const fdMatch of matches) {
    const found = matchedByFdId[fdMatch.id]
    if (!found) continue

    const comp = found.evt.competitions[0]
    const st = comp.status
    const espnStatus = normalizeEspnStatus(st)
    const espnClock = st?.displayClock ?? ''
    const espnPeriod = st?.period ?? null

    const homeC = comp.competitors?.find(c => c.homeAway === 'home')
    const awayC = comp.competitors?.find(c => c.homeAway === 'away')

    const isWC = fdMatch.competition?.id === 2000
    const fifaD = isWC ? fifaByFdId[fdMatch.id] : null
    const prevData = storedData[fdMatch.id]

    // WC : si ESPN retourne encore STATUS_SCHEDULED mais que FIFA confirme Period=1
    // (match réellement commencé), utiliser le statut FIFA pour ne pas attendre
    // le lag ESPN (~4min). Le garde Period=0 → SCHEDULED est déjà dans fifaToEspnStatus.
    let finalEspnStatus = espnStatus
    let finalEspnClock = espnClock
    let finalEspnPeriod = espnPeriod
    if (isWC && espnStatus === 'STATUS_SCHEDULED' && fifaD?.fifaRaw) {
      const fifaStatus = fifaToEspnStatus(fifaD.fifaRaw)
      if (fifaStatus === 'STATUS_IN_PROGRESS' || fifaStatus === 'STATUS_HALFTIME') {
        finalEspnStatus = fifaStatus
        finalEspnClock = fifaToClock(fifaD.fifaRaw)
        finalEspnPeriod = fifaToPeriod(fifaD.fifaRaw)
      }
    }

    // ⚠️ FIX retard fin de tirs au but (~7min, vérifié sur un vrai match CM 2026 :
    // dernier tir réel confirmé par le wallclock ESPN lui-même à 22:50:28Z, mais
    // ESPN ne bascule son statut scoreboard en STATUS_FINAL_PEN que vers 22:57:27Z —
    // ESPN a du retard sur SES PROPRES données détaillées pour confirmer la fin aux
    // tab). Contrairement à l'usage normal de fifaToEspnStatus() (jamais fiable pour
    // déclarer une fin de match en cours de jeu — VAR pouvant faussement ressembler à
    // Period=8), cette fenêtre est sûre : on ne l'utilise QUE quand ESPN nous a déjà
    // confirmé nous-mêmes être en tirs au but (STATUS_SHOOTOUT) — donc après 120min+
    // confirmées par ESPN, où aucune transition de jeu normal ne peut se produire.
    if (isWC && espnStatus === 'STATUS_SHOOTOUT' && fifaD?.fifaRaw?.MatchStatus === 3 && fifaD.fifaRaw.Period === 8) {
      finalEspnStatus = 'STATUS_FINAL_PEN'
    }

    // Score : FIFA si WC (plus réactif sur les buts), ESPN sinon
    // Pour WC : max(FIFA, ESPN) → le premier à détecter le but gagne
    // Évite d'attendre FIFA si ESPN a déjà mis à jour (ou inversement)
    let rawHome, rawAway, scorers
    if (fifaD) {
      const espnHome = parseEspnScore(homeC?.score) ?? 0
      const espnAway = parseEspnScore(awayC?.score) ?? 0
      rawHome = Math.max(fifaD.home ?? 0, espnHome)
      rawAway = Math.max(fifaD.away ?? 0, espnAway)
      // ⚠️ AMÉLIORATION (question utilisateur : "pour avoir le score plus
      // rapidement c'est FIFA ou ESPN ?") : le score numérique (ligne
      // ci-dessus) prenait déjà le max des deux sources — le premier arrivé
      // gagne. Mais le NOM du buteur ne suivait pas la même logique : FIFA
      // était toujours préféré dès qu'il avait au moins 1 but connu, même si
      // ESPN avait DÉJÀ le nom et que FIFA était encore vide/en retard sur ce
      // but précis. Même principe "le plus complet des deux gagne" appliqué
      // ici : on prend la liste la plus longue (donc la plus à jour) entre
      // FIFA et ESPN, à égalité on garde FIFA (déjà jugé plus fiable pour les
      // noms sur la CM).
      const fifaScorers = fifaD.scorers
      const espnScorersNow = extractEspnScorers(comp, homeC?.team?.id, awayC?.team?.id)
      scorers = fifaScorers.length >= espnScorersNow.length ? fifaScorers : espnScorersNow
    } else {
      rawHome = parseEspnScore(homeC?.score)
      rawAway = parseEspnScore(awayC?.score)
      scorers = extractEspnScorers(comp, homeC?.team?.id, awayC?.team?.id)
    }

    // ⚠️ BUT ANNULÉ VAR (constat utilisateur, plusieurs itérations — 2
    // versions précédentes basées sur "protéger le numérique d'un pic isolé
    // via un historique Math.max/confirmation" n'ont pas fonctionné en
    // conditions réelles, probablement car ce champ n'est pas aussi stable
    // d'une passe à l'autre que supposé). Simplifié sur retour utilisateur
    // ("on poll bien le score non ? pourquoi pas prendre le plus récent") :
    // on fait maintenant confiance DIRECTEMENT à la valeur la plus récente
    // (rawHome/rawAway, sans historique de protection) — un glitch isolé
    // d'un poll (rare) s'auto-corrige de toute façon au poll suivant,
    // contrairement au vrai bug qu'on cherche à corriger ici (bloqué des
    // heures). Le SEUL historique conservé : le compteur "buts annulés",
    // nécessaire car LUI répond à un problème réel et confirmé (le champ
    // numérique ESPN/FIFA ne se corrige typiquement jamais tout seul après
    // une annulation VAR) :
    //
    // 1. bestScorers (voir confirmedListOrLonger, déjà fiable en soi — 2
    //    passes de confirmation intégrées) EST la source de vérité pour le
    //    nombre de buts d'un camp. Dès qu'il baisse par rapport à la passe
    //    précédente STOCKÉE, c'est un but confirmé annulé — mémorisé en
    //    PERMANENCE (compteur qui ne fait qu'augmenter, jamais réinitialisé,
    //    même si un nouveau but fait remonter bestScorers ensuite).
    // 2. ⚠️ RETIRÉ le 15/08 (bug confirmé, signalement utilisateur : score
    //    correct 0-1 affiché brièvement puis retombe à 0-0 quelques secondes
    //    après, sur un match dont le matching ESPN venait tout juste de
    //    réussir après être resté bloqué sur "Débute" un moment) : cette
    //    "migration" comparait le numérique ESPN à bestScorers dès la TOUTE
    //    1ère passe réussie pour un match (prevData totalement absent) et
    //    traitait tout écart comme un but "déjà annulé avant même le début
    //    du suivi" — pensée à l'origine pour un cas de migration ponctuel
    //    (le jour du déploiement de ce mécanisme). Mais un match dont le
    //    matching ESPN réussit SEULEMENT après un but déjà marqué (ex :
    //    matching resté en échec un moment, but marqué entre-temps) vit
    //    EXACTEMENT le même scénario à sa 1ère passe : numérique déjà à 1,
    //    mais le tableau détaillé des buteurs (details[]) pas encore
    //    synchro sur CETTE réponse ESPN précise → 0 but détecté côté
    //    bestScorers → l'ancien code déduisait "1 but déjà annulé" à tort,
    //    et ce compteur ne se réinitialisant JAMAIS, le score restait
    //    bloqué 1 point en dessous de la réalité en permanence, même une
    //    fois le buteur détecté au poll suivant. Sans ce terme, une 1ère
    //    passe ne peut plus jamais générer de fausse annulation : le score
    //    utilise directement le plancher `Math.max(numérique, buteurs)`
    //    plus bas, correct dès l'affichage. La détection d'annulation VAR
    //    réelle (baisse confirmée du nombre de buteurs ENTRE deux passes,
    //    terme resté ci-dessous) n'est pas affectée, seul ce cas de
    //    "migration" ponctuel — obsolète depuis longtemps — est retiré.
    const bestScorers = confirmedListOrLonger(scorers, prevData?.scorers, prevData?.rawScorersLen)
    // Tirs au but exclus du comptage (18/11 : score gonflé à 4-1 au lieu de 0-0 pendant/après la séance).
    const homeGoalsFromScorers = bestScorers.filter(s => s.team === 'home' && !s.shootout).length
    const awayGoalsFromScorers = bestScorers.filter(s => s.team === 'away' && !s.shootout).length

    // Valeur la plus récente, sans protection anti-glitch historique (voir
    // commentaire ci-dessus).
    const homeNumeric = rawHome
    const awayNumeric = rawAway

    const prevHomeScorersLen = (prevData?.scorers ?? []).filter(s => s.team === 'home' && !s.shootout).length
    const prevAwayScorersLen = (prevData?.scorers ?? []).filter(s => s.team === 'away' && !s.shootout).length
    const homeNewlyCancelled = Math.max(prevHomeScorersLen - homeGoalsFromScorers, 0)
    const awayNewlyCancelled = Math.max(prevAwayScorersLen - awayGoalsFromScorers, 0)
    const homeCancelledGoals = (prevData?.homeCancelledGoals ?? 0) + homeNewlyCancelled
    const awayCancelledGoals = (prevData?.awayCancelledGoals ?? 0) + awayNewlyCancelled

    // Score final : valeur numérique la plus récente MOINS les buts
    // confirmés annulés, avec les buteurs confirmés comme plancher.
    //
    // ⚠️ Fix désync score/buteur (constat utilisateur historique : le nom du
    // buteur et la minute s'affichent déjà mais le score reste bloqué à
    // l'ancienne valeur, ~20s de retard) : le tableau Goals[] peut
    // apparaître avant que le champ Score FIFA/ESPN s'incrémente réellement
    // → un buteur déjà connu (et confirmé) pour un camp est en soi la preuve
    // qu'un but a été marqué, même si le champ numérique n'a pas encore
    // suivi.
    let home = Math.max(homeNumeric - homeCancelledGoals, homeGoalsFromScorers)
    let away = Math.max(awayNumeric - awayCancelledGoals, awayGoalsFromScorers)

    // ⚠️ Log diagnostic TEMPORAIRE — à retirer une fois confirmé que le
    // score suit bien une vraie annulation en conditions réelles.
    if (homeCancelledGoals > 0 || awayCancelledGoals > 0 || homeNewlyCancelled > 0 || awayNewlyCancelled > 0) {
      console.log(
        `[VAR-DEBUG] ${fdMatch.id} ${fdMatch.homeTeam?.name ?? homeC?.team?.name}-${fdMatch.awayTeam?.name ?? awayC?.team?.name} ` +
          `rawHome=${rawHome} homeNumeric=${homeNumeric} prevScorersLen=${prevHomeScorersLen} bestScorersHome=${homeGoalsFromScorers} ` +
          `homeNewlyCancelled=${homeNewlyCancelled} homeCancelledGoals=${homeCancelledGoals} finalHome=${home}`,
      )
    }

    // Cartons — ESPN uniquement (voir extractEspnCards ci-dessus). Pas de
    // scénario VAR réaliste pour un carton annulé → confirmation non requise,
    // même garde simple qu'avant.
    const cards = extractEspnCards(comp, homeC?.team?.id, awayC?.team?.id)
    const bestCards = cards.length >= (prevData?.cards?.length ?? 0) ? cards : (prevData?.cards ?? [])

    // ── Score des tirs au but ────────────────────────────────────────────────
    // ESPN expose un champ dédié `shootoutScore` sur chaque compétiteur (vérifié
    // sur un vrai match : finale CM 2022, Argentine 4 - France 2). FIFA n'a pas
    // d'équivalent confirmé pour ce champ précis (contrairement au score/buteurs
    // où FIFA est privilégié) — et ses transitions de période sont déjà connues
    // pour avoir des ratés (cf plus haut STATUS_EXTRA_TIME/STATUS_FINAL foireux).
    // Donc ESPN uniquement ici, avec le même garde anti-régression que le score
    // (le compteur de tab ne peut que monter, jamais redescendre).
    const rawHomeShootout = homeC?.shootoutScore ?? null
    const rawAwayShootout = awayC?.shootoutScore ?? null
    const prevHomeShootout = prevData?.homeShootout ?? null
    const prevAwayShootout = prevData?.awayShootout ?? null
    const homeShootout =
      rawHomeShootout != null && prevHomeShootout != null
        ? Math.max(rawHomeShootout, prevHomeShootout)
        : (rawHomeShootout ?? prevHomeShootout)
    const awayShootout =
      rawAwayShootout != null && prevAwayShootout != null
        ? Math.max(rawAwayShootout, prevAwayShootout)
        : (rawAwayShootout ?? prevAwayShootout)

    // Stats : scoreboard ESPN d'abord
    // Si scoreboard vide (WC et beaucoup de ligues club) ET match en cours
    // → appel summary endpoint ESPN (cached 30s Redis) qui contient boxscore complet
    let matchStats = extractBoxscoreStats(homeC?.statistics, awayC?.statistics)
    let needsStatsFetch = false
    if (
      !matchStats &&
      (finalEspnStatus === 'STATUS_IN_PROGRESS' ||
        finalEspnStatus === 'STATUS_HALFTIME' ||
        finalEspnStatus === 'STATUS_END_PERIOD')
    ) {
      // found.slug = 'fifa.world' pour WC, 'fra.1' etc pour club
      // Pas de fetch ici — juste noté pour être résolu APRÈS la boucle, en un
      // seul batch (voir batchGetSummaryCache/pendingStatsFetches plus haut
      // et le commentaire détaillé sur ce choix).
      needsStatsFetch = true
    }
    // Valeur temporaire tant que la résolution différée n'a pas eu lieu (voir
    // plus bas, après la boucle) — jamais renvoyée telle quelle au client si
    // un fetch est en cours : écrasée par le vrai résultat une fois résolu.
    matchStats = matchStats ?? prevData?.stats ?? null

    result[fdMatch.id] = {
      // IDs : FIFA match ID pour WC (nécessaire pour les compos), ESPN sinon.
      // Si fifaD absent (FIFA live cache stale), on préserve l'ID FIFA depuis prevData
      // pour ne pas écraser un bon espnEventId par un ID ESPN inutilisable.
      espnEventId: fifaD?.fifaMatchId ?? (isWC ? prevData?.espnEventId : null) ?? found.evt.id,
      espnSlug: isWC ? 'fifa' : found.slug,
      // ID ESPN "brut" — distinct de espnEventId ci-dessus (qui est l'ID FIFA
      // pour la CM) — mémorisé pour éviter de re-fuzzy-matcher ce match par nom
      // à chaque poll (voir commentaire plus haut sur le raccourci de matching).
      espnRealEventId: found.evt.id,
      // Statut : ESPN primaire, mais si ESPN lag au KO WC → FIFA Period=1 utilisé
      espnStatus: finalEspnStatus,
      espnClock: finalEspnClock,
      espnPeriod: finalEspnPeriod,
      // Score FIFA (WC) ou ESPN (club)
      home,
      away,
      scorers: bestScorers,
      cards: bestCards,
      // rawScorersLen : longueur BRUTE (pas bestScorers) de CETTE passe —
      // sert à confirmedListOrLonger à la PROCHAINE passe pour détecter une
      // baisse confirmée. rawHome/rawAway conservés à titre informatif.
      rawHome,
      rawAway,
      rawScorersLen: scorers.length,
      // Compteur permanent de buts annulés confirmés (voir commentaire "BUT
      // ANNULÉ VAR" plus haut) — ne fait qu'augmenter, jamais réinitialisé.
      homeCancelledGoals,
      awayCancelledGoals,
      // Tirs au but (ESPN uniquement — voir commentaire ci-dessus)
      homeShootout,
      awayShootout,
      // Stats : summary ESPN (possession, tirs, corners) — scoreboard souvent vide en soccer
      stats: matchStats,
      // IDs FIFA pour api/fifa-lineups.js — préserver depuis prevData si fifaD absent
      ...(fifaD
        ? {
            fifaCompId: fifaD.fifaCompId,
            fifaSeasonId: fifaD.fifaSeasonId,
            fifaStageId: fifaD.fifaStageId,
          }
        : isWC && prevData?.fifaCompId
          ? {
              fifaCompId: prevData.fifaCompId,
              fifaSeasonId: prevData.fifaSeasonId,
              fifaStageId: prevData.fifaStageId,
            }
          : {}),
    }

    if (needsStatsFetch) {
      pendingStatsFetches.push({
        fdMatchId: fdMatch.id,
        slug: found.slug,
        eventId: found.evt.id,
        prevStats: prevData?.stats ?? null,
      })
    }
  }

  // Résout tous les fetchs de stats ESPN collectés ci-dessus.
  // ⚠️ AJOUT : le cache Redis (espn:sum:{eventId}) est maintenant vérifié
  // EN UN SEUL kv.mget pour TOUS les matchs qui en ont besoin (batchGetSummaryCache,
  // voir son commentaire détaillé plus haut) au lieu d'un kv.get individuel par
  // match — seuls les vrais cache miss déclenchent un appel réseau ESPN
  // (fetchEspnSummaryStatsNetwork), en parallèle comme avant.
  if (pendingStatsFetches.length > 0) {
    const summaryCache = await batchGetSummaryCache(pendingStatsFetches.map(p => p.eventId))
    const settled = await Promise.allSettled(
      pendingStatsFetches.map(p => {
        const cached = summaryCache[p.eventId]
        return cached !== undefined ? Promise.resolve(cached) : fetchEspnSummaryStatsNetwork(p.slug, p.eventId)
      }),
    )
    settled.forEach((r, i) => {
      const { fdMatchId, prevStats } = pendingStatsFetches[i]
      const fresh = r.status === 'fulfilled' ? r.value : null
      if (result[fdMatchId]) result[fdMatchId].stats = fresh ?? prevStats
    })
  }

  // ══════════════════════════════════════════════════════════════════════════
  // PHASE 3 : Fallback FIFA pour matchs WC non trouvés dans ESPN
  // Si ESPN ne retourne pas encore le match (lag ou match tout juste commencé)
  // → utiliser FIFA status en dernier recours (plutôt que rien).
  // ══════════════════════════════════════════════════════════════════════════
  for (const fdMatch of matches) {
    if (result[fdMatch.id]) continue
    const fifaD = fifaByFdId[fdMatch.id]
    if (!fifaD?.fifaRaw) continue

    const fm = fifaD.fifaRaw
    const prevData = storedData[fdMatch.id]
    // Même correctif "but annulé VAR" (transition + migration, voir
    // commentaire détaillé dans la branche principale ci-dessus) — ce
    // chemin de repli dépend UNIQUEMENT de FIFA (ESPN pas matché), même
    // exposé au même risque de score/buteur bloqué.
    const bestScorers = confirmedListOrLonger(fifaD.scorers, prevData?.scorers, prevData?.rawScorersLen)
    const fbHomeGoals = bestScorers.filter(s => s.team === 'home').length
    const fbAwayGoals = bestScorers.filter(s => s.team === 'away').length
    const rawFbHome = fifaD.home ?? 0
    const rawFbAway = fifaD.away ?? 0
    // Valeur la plus récente, sans protection anti-glitch historique (voir
    // commentaire détaillé dans la branche principale ci-dessus).
    const fbHomeNumeric = rawFbHome
    const fbAwayNumeric = rawFbAway
    const prevFbHomeScorersLen = (prevData?.scorers ?? []).filter(s => s.team === 'home').length
    const prevFbAwayScorersLen = (prevData?.scorers ?? []).filter(s => s.team === 'away').length
    // ⚠️ Même retrait que dans la branche principale (voir son commentaire
    // détaillé) : le terme "1ère passe" faisait exactement le même faux
    // positif ici (repli FIFA, matchs WC quand ESPN n'a pas matché).
    const fbHomeNewlyCancelled = Math.max(prevFbHomeScorersLen - fbHomeGoals, 0)
    const fbAwayNewlyCancelled = Math.max(prevFbAwayScorersLen - fbAwayGoals, 0)
    const fbHomeCancelledGoals = (prevData?.homeCancelledGoals ?? 0) + fbHomeNewlyCancelled
    const fbAwayCancelledGoals = (prevData?.awayCancelledGoals ?? 0) + fbAwayNewlyCancelled
    const fbHome = Math.max(fbHomeNumeric - fbHomeCancelledGoals, fbHomeGoals)
    const fbAway = Math.max(fbAwayNumeric - fbAwayCancelledGoals, fbAwayGoals)

    result[fdMatch.id] = {
      espnEventId: fifaD.fifaMatchId,
      espnSlug: 'fifa',
      espnStatus: fifaToEspnStatus(fm),
      espnClock: fifaToClock(fm),
      espnPeriod: fifaToPeriod(fm),
      home: fbHome,
      away: fbAway,
      scorers: bestScorers,
      rawHome: rawFbHome,
      rawAway: rawFbAway,
      rawScorersLen: fifaD.scorers.length,
      homeCancelledGoals: fbHomeCancelledGoals,
      awayCancelledGoals: fbAwayCancelledGoals,
      // Pas de source fiable pour les cartons ici (fallback FIFA sans ESPN) →
      // on préserve juste la dernière valeur ESPN connue plutôt que de la perdre.
      cards: prevData?.cards ?? [],
      stats: prevData?.stats ?? null,
      // Pas de source fiable pour le score des tab ici (fallback FIFA sans ESPN)
      // → on préserve juste la dernière valeur ESPN connue plutôt que de la perdre.
      homeShootout: prevData?.homeShootout ?? null,
      awayShootout: prevData?.awayShootout ?? null,
      // Préserver l'ID ESPN déjà résolu (voir raccourci de matching plus haut) —
      // sinon un aller-retour en fallback FIFA (ex: fetch ESPN temporairement en
      // échec) ferait perdre le raccourci et forcerait un nouveau fuzzy-match.
      espnRealEventId: prevData?.espnRealEventId ?? null,
      fifaCompId: fifaD.fifaCompId,
      fifaSeasonId: fifaD.fifaSeasonId,
      fifaStageId: fifaD.fifaStageId,
      fromCache: fifaD.fromCache,
      source: 'fifa_fallback',
    }
  }

  // ── Persistance Redis ─────────────────────────────────────────────────────
  // ⚠️ AMÉLIORATION (question utilisateur : "avec plus de matchs, ça va pas
  // exploser le quota Redis ?") : ce coût-là scale VRAIMENT avec le nombre de
  // matchs (contrairement au poll lui-même, dominé par le nombre de
  // compétitions distinctes, pas de matchs) — un kv.set était écrit à CHAQUE
  // poll pour CHAQUE match, même quand rien n'avait changé depuis le poll
  // précédent (cas ultra majoritaire : la plupart des polls d'un match ne
  // voient aucun but/carton/changement de statut). On réécrit maintenant
  // uniquement si le contenu a réellement changé — `fromCache` est exclu de
  // la comparaison (bascule true/false selon le cache FIFA interne sans
  // rapport avec une vraie évolution du match, ce qui aurait fait réécrire
  // à chaque poll quand même). Avec beaucoup de matchs simultanés, la
  // majorité des writes sont désormais évités plutôt que multipliés.
  const stableFields = data => {
    // fromCache exclu volontairement (voir commentaire ci-dessus), pas une variable oubliée.
    // eslint-disable-next-line no-unused-vars
    const { fromCache, ...rest } = data
    return JSON.stringify(rest)
  }
  const writes = []
  // ── Publication Ably (temps quasi réel) ───────────────────────────────────
  // Même condition que le write-skip Redis ci-dessus (donnée réellement
  // changée) : publiée UNIQUEMENT quand ce poll précis vient de détecter un
  // vrai changement (score, statut, buteur...), jamais à chaque poll pour
  // rien. Effet recherché : le premier client dont le poll tombe sur un cache
  // Redis expiré (donc un vrai fetch upstream) prévient TOUS les autres
  // utilisateurs abonnés au même match instantanément, sans qu'ils aient à
  // attendre leur propre prochain cycle de poll (jusqu'à ~10-20s de moins
  // dans le pire cas). Signal minimal (pas les données complètes) : le
  // client réagit en relançant son poll normal, qui retombera de toute façon
  // sur un cache Redis tout juste rafraîchi (rapide, pas cher) — évite de
  // dupliquer toute la logique de traitement (regression guards, etc.) côté
  // serveur ET côté client sur 2 chemins différents.
  // ⚠️ ÉTUDIÉ ET ABANDONNÉ (28/08, piste "envoyer le payload complet ici pour
  // se passer du refetch") : lu en détail useLiveMinute.js/_doPollESPN — le
  // traitement par match (verrou anti-résurrection post-FT, correction des
  // statuts FIFA implausibles, confirmation FT à 2 polls différents...) est
  // une grosse machine à états durcie au fil de nombreux bugs réels. Le
  // dupliquer pour consommer le payload Ably directement (au lieu de
  // redéclencher pollESPN()) aurait réintroduit un risque de régression sur
  // du code déjà éprouvé, pour un gain réel minime : Ably déclenche déjà un
  // refetch IMMÉDIAT (pas d'attente du prochain cycle 10-30s) — le seul gain
  // possible aurait été le temps d'un aller-retour HTTP en plus (~100-300ms),
  // pas "un cycle de poll entier" comme évalué trop vite au départ. Pas assez
  // pour justifier de dupliquer cette logique. Signal minimal conservé tel quel.
  const ablyPublishes = []
  // Marqueurs de fraîcheur (voir FRESH_TTL/fast-path plus haut) — pour TOUS les
  // matchs réellement (re)calculés cette passe (phases 1-3), changés ou pas :
  // seule une VRAIE tentative de calcul justifie de dire "c'est frais", pas
  // juste la persistance Redis (qui elle reste conditionnelle, volontairement,
  // pour ne pas faire remonter le nombre de commandes Redis).
  // ⚠️ AJOUT (constat utilisateur, chiffres réels : "33K commandes pour 3
  // matchs un dimanche" — coût qui scale avec le nombre de matchs suivis EN
  // PLUS du nombre d'utilisateurs, malgré le verrou anti-doublon déjà en
  // place) : ce marqueur était écrit un par un, `kv.set(fm:fresh:{id})` DANS
  // la boucle — un match de plus = une commande Redis de plus, à CHAQUE
  // cycle de calcul (~toutes les 12s, tout au long du direct). Un MGET groupé
  // existe déjà pour la LECTURE (voir plus haut, fast-path) — mais rien
  // d'équivalent n'existe pour l'écriture en Redis natif (MSET ne supporte
  // pas de TTL par clé). Regroupé dans UNE seule clé (`fm:freshbatch`,
  // liste JSON des ids frais) avec UN seul TTL partagé — le coût de ce
  // marqueur devient constant (1 commande), quel que soit le nombre de
  // matchs suivis simultanément, au lieu de scaler avec N.
  // Lu-fusionné (pas juste écrasé) avant d'écrire : 2 requêtes /api/fifa-live
  // portant sur des matchs DIFFÉRENTS peuvent toutes les deux vouloir marquer
  // leurs propres matchs comme frais dans la même fenêtre de 12s — un simple
  // kv.set() qui écrase perdrait les ids de l'autre requête. Contrepartie
  // mineure et sans risque réel assumée sciemment : comme tous les ids
  // partagent désormais UN SEUL TTL (celui de la dernière écriture), la
  // fraîcheur d'un match peut être prolongée de quelques secondes de plus
  // par l'activité d'un AUTRE match sans rapport — jamais une donnée fausse
  // affichée, juste un fast-path qui reste valide un peu plus longtemps que
  // les 12s visées dans de rares cas, largement acceptable vu le TTL déjà
  // très court.
  const freshIds = []
  for (const [midStr, data] of Object.entries(result)) {
    const prev = storedData[midStr]
    freshIds.push(midStr)
    rememberMatch(midStr, data, Date.now())
    if (prev && stableFields(data) === stableFields(prev)) continue
    writes.push(kv.set(`fm:match:${midStr}`, JSON.stringify(data), { ex: MATCH_TTL }))
    if (ablyClient) {
      ablyPublishes.push(
        ablyClient.channels
          .get(`live:${midStr}`)
          .publish('update', { t: Date.now() })
          .catch(() => {}),
      )
    }
  }
  if (writes.length > 0) await Promise.allSettled(writes)
  // Lu-fusionné avant d'écrire (voir commentaire détaillé plus haut sur
  // freshIds) : 1 SET, TOUJOURS, quel que soit le nombre de matchs — remplace
  // les N kv.set individuels d'avant.
  // ⚠️ AJOUT (30/09, même audit Upstash que le mget combiné plus haut) :
  // réutilise `freshBatchRaw` déjà lu EN DÉBUT de requête au lieu de refaire un
  // `kv.get('fm:freshbatch')` ici — 1 commande Redis économisée à chaque fois
  // que le pipeline complet s'exécute (le chemin déjà le plus coûteux, donc
  // celui où chaque commande évitée compte le plus). Sûr dans l'immense
  // majorité des cas : le verrou `fm:computelock` garantit qu'UN SEUL client à
  // la fois exécute cette section (tous les autres reçoivent le fallback
  // beaucoup plus tôt, voir plus haut) — aucun autre écrivain ne peut modifier
  // `fm:freshbatch` entre notre lecture du début et cette écriture. Seule
  // exception, déjà tolérée ailleurs dans ce fichier : plusieurs appels
  // `forceFresh` concurrents (retour au premier plan sur des matchs
  // différents) contournent le verrou — dans ce cas rare, une valeur lue plus
  // tôt qu'avant pourrait manquer les ids ajoutés par un AUTRE appel
  // `forceFresh` entre-temps ; conséquence bénigne et auto-corrigée (le
  // fast-path de CE match reste juste indisponible quelques secondes de plus,
  // jamais une donnée fausse affichée), cohérente avec le niveau de tolérance
  // déjà assumé pour ce mécanisme (voir le commentaire d'origine juste au-dessus).
  // Matchs servis depuis la mémoire de l'instance (21/12) : le marqueur Upstash ne sert qu'aux
  // autres instances, il n'est écrit que sur l'ancien chemin (instance qui ne connaissait pas ces matchs).
  if (freshIds.length > 0 && !allInMemory) {
    try {
      const existingIds = safeJson(freshBatchRaw) ?? []
      const mergedIds = [...new Set([...existingIds, ...freshIds])]
      await kv.set('fm:freshbatch', JSON.stringify(mergedIds), { ex: FRESH_TTL })
    } catch {}
  }
  if (ablyPublishes.length > 0) await Promise.allSettled(ablyPublishes)

  // ── Redis last-known pour matchs non trouvés ──────────────────────────────
  for (const m of matches) {
    if (result[m.id]) continue
    const stored = storedData[m.id]
    // Gardé en mémoire aussi (21/12), même introuvable : sinon un seul match absent chez ESPN
    // (pas encore commencé, déjà sorti du calendrier) renverrait tout l'écran sur le chemin Upstash.
    rememberMatch(m.id, stored ?? null, Date.now())
    if (stored) result[m.id] = { ...stored, fromCache: true }
  }

  if (allInMemory && !forceFresh) memComputingAt = 0
  return res.json(await withServerState(result))
}

// Compteur de CPU par fonction (19/11, voir api/_cpuMeter.js)
export default withCpuMeter('fifa-live', handler)
