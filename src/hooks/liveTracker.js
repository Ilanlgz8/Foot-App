/**
 * liveTracker — source de vérité unique pour les matchs en cours.
 *
 * Principe : une Map simple persistée en localStorage.
 * markLive(match)  → le match est en cours
 * markEnded(id)    → le match est terminé
 * useLiveTracker() → hook React, disponible immédiatement au montage
 *
 * Aucune dépendance sur stickyLive, liveState, pendingEviction ou espnStatus.
 */

import { useState, useEffect } from 'react'
import { normalize } from '../utils/espnSummaryParse'

const STORAGE_KEY = 'foot_live_v2'
const TTL = 4 * 60 * 60_000 // 4h — un match ne dure pas plus longtemps
// ⚠️ AJOUT (constat utilisateur : un match reste affiché "Débute" pendant
// 30min+ sans jamais vraiment démarrer) : une entrée "pending" (coup d'envoi
// prévu atteint, mais ESPN n'a JAMAIS confirmé STATUS_IN_PROGRESS — voir
// markPendingKickoff) gardait jusqu'ici les mêmes seuils de purge qu'un
// match confirmé EN COURS (TTL 4h / kickoff+3h30) — pensés pour couvrir un
// vrai match qui dure (prolongations, tirs au but), pas pour une entrée qui
// n'a JAMAIS été confirmée. Si ESPN n'a toujours rien confirmé 1h après
// l'heure prévue, ce n'est plus un simple retard — soit la donnée d'origine
// est fausse (match non couvert par ESPN dont le statut/l'heure aurait été
// mal résolu), soit le match est reporté/annulé : dans les deux cas, rien à
// gagner à continuer d'afficher "Débute" jusqu'à 3h30-4h. Seuil bien plus
// court, uniquement pour le cas jamais confirmé (`pending: true`) — un
// match une fois passé en direct (markLive) reste sur les seuils normaux.
const PENDING_STALE_MS = 60 * 60_000 // 1h — largement suffisant pour un vrai KO retardé

// ── État module-level ─────────────────────────────────────────────────────────
// Partagé entre le hook React et les fonctions markLive/markEnded.
// Survit aux re-renders, mais reset au rechargement (récupéré depuis localStorage).
let _tracker = {}
const _listeners = new Set()

// Restauration immédiate depuis localStorage
// Filtres au reload pour éviter d'afficher un match déjà terminé :
//   1. ts trop vieux (> TTL 4h)
//   2. utcDate + 3h30 dépassé → match forcément terminé même sans polling (PC en veille)
//      (3h30 et non 3h : doit couvrir un match à prolongations + tirs au but, qui peut
//      dépasser 3h depuis le coup d'envoi en phase à élimination directe — sinon ce
//      cutoff "bête" purgeait le match avant même que useLiveMinute puisse confirmer
//      un vrai FT via ESPN)
//   3. liveState='ended' confirmé en localStorage
try {
  const raw = localStorage.getItem(STORAGE_KEY)
  if (raw) {
    const saved = JSON.parse(raw)
    const now = Date.now()
    for (const [id, entry] of Object.entries(saved)) {
      // Trop vieux
      if (entry.ts <= now - TTL) continue
      // utcDate + 3h30 dépassé → match forcément terminé
      if (entry.match?.utcDate) {
        const kickoff = new Date(entry.match.utcDate).getTime()
        if (now - kickoff > 3.5 * 60 * 60_000) continue
        // Jamais confirmé live (voir PENDING_STALE_MS ci-dessus) → seuil bien
        // plus court qu'un vrai match en cours.
        if (entry.pending && now - kickoff > PENDING_STALE_MS) continue
      }
      // liveState='ended' confirmé → grace period passée
      try {
        const ms = JSON.parse(localStorage.getItem(`foot_ms_${id}`) || '{}')
        if (ms.liveState === 'ended') continue
      } catch {}
      _tracker[id] = entry
    }
  }
} catch {}

// ── Doublons ESPN / football-data.org (19/12, constat utilisateur : chaque match en direct
// affiché 2 fois, « Coventry » à jour et « Coventry City » figé à 90+4' avec un faux score) ──
// Le même match réel peut être suivi sous 2 ids (ESPN `espn-PL-123`, FD.org numérique). On ne
// garde qu'une entrée : celle d'ESPN (la source du direct), sinon une entrée confirmée plutôt
// qu'un « Débute », sinon la plus récente.
const isEspnId = id => String(id).startsWith('espn-')
function betterEntry(a, b) {
  if (isEspnId(a.match.id) !== isEspnId(b.match.id)) return isEspnId(a.match.id) ? a : b
  if (!!a.pending !== !!b.pending) return a.pending ? b : a
  return a.ts >= b.ts ? a : b
}
// Même club sous 2 sources : « Bournemouth » / « AFC Bournemouth », « Hull » / « Hull City »,
// « Man. City » / « Manchester City FC ». Chaque mot du nom le plus court doit se retrouver
// (entier, ou en début de mot pour une abréviation de 3 lettres ou plus) dans l'autre nom, hors
// sigles (FC, AFC…). Jamais un seul mot commun : « Borussia Dortmund » ≠ « Borussia
// Mönchengladbach », « Real Madrid » ≠ « Real Betis » (relecture 19/12, fuzzyTeam trop large).
const FILLER = new Set([
  'fc',
  'afc',
  'cf',
  'sc',
  'ac',
  'as',
  'ss',
  'ssc',
  'rc',
  'rcd',
  'club',
  'de',
  'the',
  'cd',
  'ud',
  'sv',
  'vfb',
  'vfl',
  'tsg',
  'fk',
  'sk',
  'bk',
])
function words(name) {
  return normalize(name ?? '')
    .replace(/[.\-']/g, ' ')
    .split(/\s+/)
    .filter(w => w && !FILLER.has(w))
}
export function sameClub(a, b) {
  const wa = words(a)
  const wb = words(b)
  if (!wa.length || !wb.length) return false
  const [short, long] = wa.length <= wb.length ? [wa, wb] : [wb, wa]
  return short.every(w => long.some(l => l === w || (w.length >= 3 && l.startsWith(w))))
}
const teamName = t => t?.name ?? t?.shortName ?? ''
// Uniquement une paire ESPN / football-data.org (2 matchs ESPN ne sont jamais le même), même
// compétition, coup d'envoi à moins de 3 h, et les DEUX équipes identiques.
function sameRealMatch(a, b) {
  if (a.id === b.id || isEspnId(a.id) === isEspnId(b.id)) return false
  const ca = a.competition?.code
  const cb = b.competition?.code
  if (ca && cb && ca !== cb) return false
  if (!a.utcDate || !b.utcDate) return false
  if (Math.abs(new Date(a.utcDate) - new Date(b.utcDate)) > 3 * 60 * 60_000) return false
  return sameClub(teamName(a.homeTeam), teamName(b.homeTeam)) && sameClub(teamName(a.awayTeam), teamName(b.awayTeam))
}
// Matchs ESPN terminés récemment : leur copie FD.org (statut souvent en retard) ne doit pas
// revenir seule « en direct » avec un score figé (relecture 19/12). Gardés 4 h.
const ENDED_KEY = 'foot_live_ended_v1'
let _endedEspn = []
try {
  _endedEspn = (JSON.parse(localStorage.getItem(ENDED_KEY) || '[]') || []).filter(e => e.ts > Date.now() - TTL)
} catch {}
function _rememberEnded(match) {
  _endedEspn = [
    ..._endedEspn.filter(e => e.ts > Date.now() - TTL && e.match.id !== match.id),
    { match, ts: Date.now() },
  ]
  try {
    localStorage.setItem(ENDED_KEY, JSON.stringify(_endedEspn))
  } catch {}
}
const endedOnEspn = match => !isEspnId(match.id) && _endedEspn.some(e => sameRealMatch(match, e.match))
// Ids des AUTRES entrées qui représentent le même match réel que `match`.
function duplicateIds(match) {
  return Object.keys(_tracker).filter(id => id !== String(match.id) && sameRealMatch(match, _tracker[id].match))
}
function _dedupeTracker() {
  let changed = false
  for (const id of Object.keys(_tracker)) {
    const entry = _tracker[id]
    if (!entry) continue
    for (const other of duplicateIds(entry.match)) {
      const keep = betterEntry(_tracker[id] ?? entry, _tracker[other])
      const drop = keep === _tracker[other] ? id : other
      delete _tracker[drop]
      changed = true
      if (drop === id) break
    }
  }
  return changed
}
// Nettoie aussi ce qui a déjà été enregistré en double sur le téléphone.
try {
  if (_dedupeTracker()) localStorage.setItem(STORAGE_KEY, JSON.stringify(_tracker))
} catch {}

// ── Fonctions internes ────────────────────────────────────────────────────────

function _persist() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(_tracker))
  } catch {}
}

function _notify() {
  _listeners.forEach(fn => fn())
}

// ── API publique ──────────────────────────────────────────────────────────────

/**
 * Marque un match comme "en cours".
 * Appelé à chaque poll ESPN IN_PROGRESS / HALFTIME / etc.
 * Met à jour le tracker ET persiste en localStorage.
 */
export function markLive(match) {
  if (!match?.id) return
  const dups = duplicateIds(match)
  // Copie FD.org d'un match déjà suivi (ou déjà terminé) via ESPN : ignorée (doublon, score figé).
  if (!isEspnId(match.id) && (endedOnEspn(match) || dups.some(id => isEspnId(id) && !_tracker[id].pending))) return
  for (const id of dups) delete _tracker[id]
  _tracker[match.id] = {
    match: {
      id: match.id,
      utcDate: match.utcDate,
      status: 'IN_PLAY',
      homeTeam: match.homeTeam,
      awayTeam: match.awayTeam,
      competition: match.competition,
      score: match.score,
      // ⚠️ AJOUT (27/10, constat utilisateur : 2 matchs Copa del Rey restés
      // bloqués "en direct" avec score figé et aucune stat live, persistant
      // même après fermeture/réouverture de l'app) — ce champ manquait ici,
      // voir le commentaire détaillé dans espnNativeSlug (src/data/
      // espnSlugs.js) : sans `isCup`, un match de coupe nationale reconstruit
      // depuis cette entrée perd toute chance de retrouver son vrai event
      // ESPN (slug résolu à `null`), donc plus aucune confirmation FINAL
      // possible — bloqué "en direct" pour de bon.
      isCup: match.isCup ?? false,
    },
    ts: Date.now(),
  }
  _persist()
  _notify()
}

/**
 * Marque un match comme "coup d'envoi imminent" (heure atteinte, ESPN pas encore confirmé).
 * Affiche le widget avec "Débute" au lieu de la minute.
 * Remplacé par markLive() dès qu'ESPN confirme STATUS_IN_PROGRESS.
 */
export function markPendingKickoff(match) {
  if (!match?.id) return
  // Ne pas écraser une entrée existante (markLive a priorité), ni doubler un match déjà suivi
  // sous l'id de l'autre source (19/12).
  if (_tracker[match.id] || duplicateIds(match).length > 0 || endedOnEspn(match)) return
  _tracker[match.id] = {
    match: {
      id: match.id,
      utcDate: match.utcDate,
      status: 'SCHEDULED',
      homeTeam: match.homeTeam,
      awayTeam: match.awayTeam,
      competition: match.competition,
      score: match.score,
      // Voir le commentaire détaillé dans markLive() ci-dessus / espnNativeSlug
      // (src/data/espnSlugs.js) — même fix, même raison.
      isCup: match.isCup ?? false,
    },
    ts: Date.now(),
    pending: true,
  }
  _persist()
  _notify()
}

/**
 * Retire un match du tracker (fin de match confirmée).
 */
export function markEnded(matchId) {
  if (!matchId || !_tracker[matchId]) return
  if (isEspnId(matchId)) _rememberEnded(_tracker[matchId].match)
  delete _tracker[matchId]
  _persist()
  _notify()
}

/**
 * Vérifie si un match est suivi comme live.
 * Remplace isStickyLive().
 */
export function isTrackedLive(matchId) {
  return !!_tracker[matchId]
}

/**
 * Purge les matchs périmés du tracker (TTL ou utcDate+3h30 dépassé).
 * Appelé au réveil du PC (visibilitychange) pour nettoyer sans reload.
 */
function _purgeStale() {
  const now = Date.now()
  let changed = false
  for (const [id, entry] of Object.entries(_tracker)) {
    const staleTs = entry.ts <= now - TTL
    const kickoff = entry.match?.utcDate ? new Date(entry.match.utcDate).getTime() : null
    const staleKickoff = kickoff && now - kickoff > 3.5 * 60 * 60_000
    // Voir PENDING_STALE_MS plus haut : une entrée jamais confirmée live ne
    // doit pas attendre 3h30 comme un vrai match en cours.
    const stalePending = entry.pending && kickoff && now - kickoff > PENDING_STALE_MS
    if (staleTs || staleKickoff || stalePending) {
      delete _tracker[id]
      changed = true
    }
  }
  if (changed) {
    _persist()
    _notify()
  }
}

// ⚠️ AJOUT (constat utilisateur : match resté bloqué sur "Débute" pendant
// que l'app restait ouverte au premier plan) : _purgeStale() n'était appelé
// QU'au réveil du PC (visibilitychange) — inutile si l'utilisateur regarde
// l'app en continu sans jamais la mettre en arrière-plan. Exposé pour être
// aussi appelé à chaque cycle de poll live (voir _checkPendingKickoffs dans
// useLiveMinute.js), qui tourne déjà toutes les 10-30s pendant que l'app est
// ouverte — purge donc désormais aussi pendant une utilisation continue, pas
// seulement au retour au premier plan.
export function purgeStaleTracker() {
  _purgeStale()
}

// Nettoyer automatiquement au réveil du PC
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') _purgeStale()
  })
}

/**
 * Retourne les matchs en cours (filtrés par TTL).
 */
export function getLiveMatches() {
  const cutoff = Date.now() - TTL
  return Object.values(_tracker)
    .filter(e => e.ts > cutoff)
    .map(e => e.match)
}

/**
 * Hook React — retourne les matchs live et se met à jour automatiquement.
 *
 * Disponible IMMÉDIATEMENT au montage (lit depuis _tracker déjà initialisé
 * depuis localStorage) → widget affiché dès le premier render, sans attendre
 * le premier poll ESPN.
 */
export function useLiveTracker() {
  const [matches, setMatches] = useState(getLiveMatches)

  useEffect(() => {
    // Re-sync au cas où _tracker a changé entre module load et montage (HMR)
    setMatches(getLiveMatches())

    const handler = () => setMatches(getLiveMatches())
    _listeners.add(handler)
    return () => _listeners.delete(handler)
  }, [])

  return matches
}
