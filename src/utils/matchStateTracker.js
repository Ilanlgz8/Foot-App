// Mémorise les transitions d'état des matchs dans le localStorage.
// But : détecter PAUSED → IN_PLAY pour connaître l'heure exacte du début de la 2ème MT,
// et suivre la machine d'états live (unknown → live → pendingEnd → ended).

// ─── Santé ESPN ───────────────────────────────────────────────────────────────
// ⚠️ BUG CORRIGÉ (12/08, constat utilisateur : le même match live affiché en
// double sur Accueil/Live, avec deux minutes/statuts différents — capture à
// l'appui, reprise LaLiga) : ce flag démarrait à `false` par défaut à chaque
// chargement du module, jusqu'au tout premier sondage ESPN RÉUSSI
// (setEspnWorking(true), voir useLiveMinute.js) — un aller-retour réseau, pas
// instantané. useLiveMatches.js (repli FD.org) se déclenche lui immédiatement
// au montage, sans attendre ce 1er sondage : s'il s'exécute avant, il lit
// encore `false`, croit ESPN en panne à tort, et interroge football-data.org
// — qui renvoie ses PROPRES id de match, incompatibles avec les id ESPN déjà
// utilisés partout ailleurs pour les 6 grands championnats (voir
// ESPN_SOURCED_COMPS). Résultat : markLive() crée une 2e entrée pour le MÊME
// match réel, sous un id différent, jamais reconnue comme doublon (voir
// LiveProvider.jsx, dédup par `.id` uniquement) — invisible tant qu'aucun
// match n'était réellement en direct (semaines creuses), redevenu visible
// dès la reprise des championnats. Défaut passé à `true` (on suppose ESPN
// opérationnel tant que rien ne prouve le contraire, cohérent avec la vraie
// détection de panne ci-dessous — 3 échecs consécutifs RÉELS, inchangée) —
// un seul point de consommation de ce flag dans toute l'app (useLiveMatches.js),
// vérifié.
import { isOfficiallyFinished } from './officialFinished'
let _espnWorking = true
export const setEspnWorking = v => {
  _espnWorking = v
}
export const isEspnWorking = () => _espnWorking
// ─────────────────────────────────────────────────────────────────────────────

const key = id => `foot_ms_${id}`

// Abonnement aux changements d'état (15/11) : le compteur « en direct » de la barre du bas se recalcule
// dès qu'un poll ESPN écrit une donnée, au lieu d'attendre un autre rendu (constat utilisateur : le
// néon et le nombre restaient plusieurs minutes après la fin des matchs).
const _stateListeners = new Set()
export function onMatchStateChange(cb) {
  _stateListeners.add(cb)
  return () => _stateListeners.delete(cb)
}
export function emitMatchStateChange() {
  for (const cb of _stateListeners) {
    try {
      cb()
    } catch {
      /* ignore */
    }
  }
}

// ESPN annonce le match fini (coup de sifflet final), donnée récente. Plus rapide que la fin
// « confirmée » (double vérification, ~1-2 min de plus) : sert au compteur de la barre du bas, où un
// faux « fini » (rare) se corrige seul au poll suivant (15 s).
const ESPN_FINAL_STATUSES = new Set(['STATUS_FINAL', 'STATUS_FULL_TIME', 'STATUS_FINAL_AET', 'STATUS_FINAL_PEN'])
export function espnSaysFinal(matchId, nowMs = Date.now()) {
  const st = readState(matchId)
  return ESPN_FINAL_STATUSES.has(st.espnStatus) && nowMs - (st.espnCapturedAt ?? 0) < 30 * 60_000
}

// Lecture protégée de l'état stocké — un localStorage corrompu (écriture
// interrompue, quota dépassé, format d'une ancienne version de l'app...)
// ferait planter JSON.parse() sans catch ; comme getMatchState() est appelé
// dans le chemin chaud de quasiment tous les composants live (MatchCard,
// Live.jsx, LiveMatchPage.jsx, MatchPage.jsx, useLiveMinute.js...), une seule
// entrée corrompue pour un match aurait fait planter son affichage partout.
// Repli sûr : état vide, comme si le match n'avait encore jamais été suivi.
function readState(id) {
  try {
    return JSON.parse(localStorage.getItem(key(id)) || '{}')
  } catch {
    return {}
  }
}

// Auto-nettoyage au chargement : supprimer les états 'ended' de plus de 3h
// (ils bloquent la ré-injection si ESPN revient — inutile après 3h)
try {
  const cutoff = Date.now() - 3 * 60 * 60_000
  for (const k of Object.keys(localStorage)) {
    if (!k.startsWith('foot_ms_')) continue
    try {
      const st = JSON.parse(localStorage.getItem(k) || '{}')
      if (st.liveState === 'ended' && st.endedAt && st.endedAt < cutoff) {
        localStorage.removeItem(k)
      }
    } catch {}
  }
} catch {}

/**
 * Retourne l'état live d'un match :
 * { state: 'unknown' | 'live' | 'pendingEnd' | 'ended', since?, endedAt?, espnEventId? }
 *
 * - 'unknown'    : pas encore vu comme live
 * - 'live'       : ESPN a confirmé en cours au moins une fois
 * - 'pendingEnd' : ESPN dit FINAL depuis `since` ms (en attente confirmation 2min)
 * - 'ended'      : fin confirmée (espéré réel, pas un faux positif)
 *
 * L'état 'ended' auto-expire après 3h (nettoyé au module load ci-dessus).
 * espnEventId (state='ended' uniquement) : voir setLiveState — sert à distinguer
 * un vrai faux-positif (même event ESPN qui reprend) d'une résurrection illégitime
 * (mauvais matching/event différent), voir useLiveMinute.js.
 */
export function getLiveState(matchId) {
  try {
    const stored = readState(matchId)
    return {
      state: stored.liveState ?? 'unknown',
      since: stored.pendingEndSince ?? null,
      endedAt: stored.endedAt ?? null,
      espnEventId: stored.endedEspnEventId ?? null,
    }
  } catch {
    return { state: 'unknown', since: null, endedAt: null, espnEventId: null }
  }
}

/**
 * Écrit l'état live dans foot_ms_ (sans écraser les autres champs).
 *
 * @param {string} state - 'live' | 'pendingEnd' | 'ended'
 * @param {object} opts
 *   since       : timestamp de début de pendingEnd (pour state='pendingEnd')
 *   endedAt     : timestamp de fin confirmée (pour state='ended')
 *   espnEventId : id ESPN de l'event confirmé terminé (pour state='ended') — voir
 *                 useLiveMinute.js/isFalseEndedReversal, qui compare ce champ au
 *                 prochain poll pour détecter un faux FT (ESPN a confirmé FINAL
 *                 2 polls d'affilée par erreur, ex. juste après un but/carton
 *                 tardif en fin de temps additionnel, avant de reprendre le jeu).
 */
export function setLiveState(matchId, state, { since, endedAt, espnEventId } = {}) {
  if (!matchId) return
  try {
    const stored = readState(matchId)
    stored.liveState = state

    if (state === 'pendingEnd') {
      stored.pendingEndSince = since ?? stored.pendingEndSince ?? Date.now()
    } else {
      delete stored.pendingEndSince
    }

    if (state === 'ended') {
      stored.endedAt = endedAt ?? Date.now()
      if (espnEventId != null) stored.endedEspnEventId = espnEventId
    } else {
      delete stored.endedAt
      delete stored.endedEspnEventId
    }

    localStorage.setItem(key(matchId), JSON.stringify(stored))
  } catch {}
  emitMatchStateChange()
}

/**
 * À appeler à chaque fois qu'on reçoit des données fraîches sur un match en live.
 *
 * @param {number} [pausedAtOverride] - timestamp à utiliser pour pausedAt au lieu de
 *   Date.now(). Utile quand la mi-temps est détectée alors qu'elle a en réalité
 *   commencé plus tôt (app fermée/arrière-plan pendant le coup de sifflet) : sans
 *   ça, le countdown "reprise dans Xmin" repartirait de 15min à chaque réouverture
 *   au lieu de refléter le temps de pause déjà écoulé (bug signalé).
 */
export function trackMatchState(match, pausedAtOverride) {
  if (!match?.id) return
  const stored = readState(match.id)

  if (match.status === 'PAUSED' && !stored.pausedAt) {
    stored.pausedAt = pausedAtOverride ?? Date.now()
    localStorage.setItem(key(match.id), JSON.stringify(stored))
  }
}

/**
 * Force l'enregistrement de half2Start.
 */
export function setHalf2Start(matchId, half2Start) {
  if (!matchId) return
  const stored = readState(matchId)
  stored.half2Start = half2Start
  localStorage.setItem(key(matchId), JSON.stringify(stored))
}

/**
 * Mémorise le timestamp exact du coup d'envoi réel.
 */
export function setKickoffAt(matchId, kickoffAt, { force = false } = {}) {
  if (!matchId) return
  const stored = readState(matchId)
  if (stored.kickoffAt && !force) return
  stored.kickoffAt = kickoffAt
  localStorage.setItem(key(matchId), JSON.stringify(stored))
}

/**
 * Met à jour les données ESPN en direct (espnClock, espnStatus).
 * Remet espnMissStreak à 0 (voir recordEspnMiss) : ce poll vient de réussir
 * pour ce match précis, quel que soit le nombre d'échecs qui précédaient.
 */
export function setEspnData(matchId, { espnClock, espnStatus, espnPeriod }) {
  if (!matchId) return
  const stored = readState(matchId)
  stored.espnClock = espnClock
  stored.espnStatus = espnStatus
  stored.espnCapturedAt = Date.now()
  stored.espnMissStreak = 0
  if (espnPeriod != null) stored.espnPeriod = espnPeriod
  localStorage.setItem(key(matchId), JSON.stringify(stored))
  emitMatchStateChange()
}

/**
 * Incrémente le compteur d'échecs de matching ESPN↔FD.org consécutifs pour ce
 * match — à appeler uniquement quand un poll GLOBAL a réussi (réponse /api/
 * fifa-live reçue) mais que CE match précis était absent de cette réponse.
 * Consommé par calcMinute() (matchUtils.js) pour cesser de faire confiance à
 * un espnStatus devenu obsolète après plusieurs échecs d'affilée, sans
 * jamais pénaliser une mise en veille prolongée (aucun poll tenté du tout
 * dans ce cas, donc cette fonction n'est simplement jamais appelée).
 */
export function recordEspnMiss(matchId) {
  if (!matchId) return
  const stored = readState(matchId)
  stored.espnMissStreak = (stored.espnMissStreak ?? 0) + 1
  localStorage.setItem(key(matchId), JSON.stringify(stored))
}

/**
 * Retourne toutes les données mémorisées pour un match.
 */
export function getMatchState(matchId) {
  return readState(matchId)
}

// ── Fenêtre de grâce "Terminé" ──────────────────────────────────────────────
// Avant : un match ft===true restait affiché "en direct" (Live.jsx,
// LiveSidebar, LiveMatchPage) jusqu'à l'éviction complète du tracker
// (5min — délai gardé pour laisser le temps à FD.org/classement/forme de se
// mettre à jour, voir confirmFt dans useLiveMinute.js). Résultat : le badge
// passait bien à "Terminé" immédiatement, mais restait visible dans ces
// widgets jusqu'à 5min après la fin réelle → confusion signalée par
// l'utilisateur ("ça a l'air encore en direct"). Cette fenêtre courte permet
// aux widgets live d'afficher "Terminé" quelques secondes puis de disparaître,
// indépendamment du délai (toujours 5min) avant l'éviction réelle du tracker.
export const TERMINE_GRACE_MS = 8_000

/**
 * True si le match vient de passer "Terminé" il y a moins de `graceMs`.
 */
export function isRecentlyFinished(matchId, graceMs = TERMINE_GRACE_MS) {
  const st = getMatchState(matchId)
  if (st.ft !== true) return false
  const termineAt = st.termineAt ?? 0
  return Date.now() - termineAt < graceMs
}

// ── Fin de match connue de ce téléphone (09/12) ─────────────────────────────
// Constat utilisateur du 09/12 (Rayo–Athletic) : le nettoyage 5 min après la fin (clearMatchState
// preserveEnded) retirait `ft` ; tout ce qui lit `ft` (listes de l'Accueil et de la page Direct, cartes,
// minute, cotes…) pouvait alors réafficher le match « en direct » s'il n'était pas encore FINISHED côté
// football-data.org, pendant que « Résultats récents » le donnait « Terminé ». `ft` est désormais
// GARDÉ jusqu'à l'expiration de l'état (3 h) ; seul un faux FT corrigé (clearFtFlags) l'enlève.
// Règle d'affichage partagée par l'Accueil et la page Direct : un match fini reste visible le temps
// de sa fenêtre « Terminé » (isRecentlyFinished), puis plus jamais.
export function hasEndedHere(matchId) {
  return getMatchState(matchId).ft === true
}

export function visibleUntilEnd(matchId) {
  return hasEndedHere(matchId) ? isRecentlyFinished(matchId) : true
}

// ── Décision unique : faut-il encore afficher ce match comme "en direct" ───
// ⚠️ AJOUT (constat utilisateur : le widget de la page Live réapparaissait
// après être passé par l'Accueil et être revenu, alors que la card Accueil,
// elle, avait bien disparu pour de bon) : Live.jsx et Accueil.jsx (grille
// desktop) recalculaient chacun leur propre expression pour la même
// décision ("m.status === IN_PLAY/PAUSED/SCHEDULED || isRecentlyFinished")
// — deux copies dupliquées, qui pouvaient diverger entre elles ou reposer
// différemment sur la fenêtre de 8s de isRecentlyFinished (GLISSANTE,
// recalculée à chaque rendu, sans mémoire qu'un match avait déjà fini de
// s'afficher une première fois). Proposition utilisateur, plus simple :
// une seule décision, utilisée PARTOUT, pour que les deux endroits ne
// puissent plus jamais diverger. `_dismissedFt` (module-level, partagé par
// TOUS les appelants de cette fonction, survit aux montages/démontages de
// n'importe quelle page) mémorise le termineAt déjà vu "disparaître" par
// match : une fois dismiss, ne réapparaît plus pour CE MÊME événement de
// fin, quoi qu'il arrive ailleurs entre-temps (repli FD.org qui retouche
// liveTracker, etc. — plusieurs chemins existent, voir useLiveMinute.js).
// Une vraie résurrection légitime (faux FT corrigé, ft repasse à false)
// nettoie l'entrée mémorisée et réaffiche normalement via le statut
// IN_PLAY/PAUSED.
// ⚠️ RENFORCÉ (constat utilisateur : le widget clignote — disparaît/
// réapparaît — pendant jusqu'à 2min après la vraie fin d'un match, au lieu
// de disparaître une fois pour de bon). Root cause : `_dismissedFt` était un
// Map matchId→termineAt EXACT, mais `confirmFt()` (useLiveMinute.js) peut
// être ré-appelé plusieurs fois pour la MÊME fin de match réelle par
// différents garde-fous/chemins (pendingFt timeout, durée max live, FD.org
// FINISHED, disparu du scoreboard ESPN...) — CHAQUE appel pose un `termineAt:
// Date.now()` FRAIS, donc une valeur DIFFÉRENTE à chaque fois. Un dismiss
// matché sur la valeur exacte de termineAt ne protégeait donc jamais contre
// une re-confirmation : chaque nouveau termineAt réarmait la fenêtre de 8s
// (isRecentlyFinished) comme si c'était un tout nouvel événement de fin,
// d'où le clignotement répété observé sur toute la fenêtre où ces
// re-confirmations arrivent (jusqu'à plusieurs minutes). Fix : `_dismissedFt`
// est maintenant un Set (juste matchId, plus de valeur associée) — dismiss
// PAR MATCH, sticky pour toute la session, quel que soit le nombre de
// re-confirmations ultérieures de la même fin. Seule sortie légitime :
// clearFtFlags() (faux FT VÉRIFIÉ et corrigé, voir plus bas) — pas un simple
// flip ft=false coïncident (ex: éviction 5min via clearMatchState), qui ne
// doit PAS réautoriser le réaffichage d'un match réellement terminé.
const _dismissedFt = new Set()

export function shouldShowLiveWidget(match) {
  if (!match?.id) return false
  // Vérifié EN PREMIER, avant même de regarder l'état ft/status courant :
  // sinon un ft qui redevient falsy par un autre chemin que clearFtFlags()
  // (ex: éviction 5min, `match.status` figé "IN_PLAY" côté liveTracker comme
  // c'est le cas en prod) retomberait sur la branche status ci-dessous SANS
  // jamais consulter le dismiss — recréant exactement le clignotement que ce
  // Set est censé empêcher.
  if (_dismissedFt.has(match.id)) return false
  const state = getMatchState(match.id)
  // 13/12 : déjà donné terminé par la liste du jour (Résultats récents l'affiche « Terminé ») →
  // plus dans le direct, sans attendre la confirmation de fin du suivi en direct. Seulement si ce
  // suivi n'a pas encore conclu : sinon la courte fenêtre « Terminé » ci-dessous garde la main.
  if (state.ft !== true && isOfficiallyFinished(match)) return false
  if (state.ft === true) {
    const recent = isRecentlyFinished(match.id)
    if (!recent) _dismissedFt.add(match.id)
    return recent
  }
  return match.status === 'IN_PLAY' || match.status === 'PAUSED' || match.status === 'SCHEDULED'
}

/**
 * Efface uniquement les flags ft/termineAt sans toucher le reste du state.
 * Utilisé quand ESPN revient en IN_PLAY après un faux STATUS_FINAL :
 * on veut supprimer le flag "Terminé" sans perdre liveState, matchSnapshot,
 * kickoffAt, pausedAt, espnClock, etc.
 */
export function clearFtFlags(matchId) {
  if (!matchId) return
  // Le pont Résultats longue durée (voir markRecentlyFinished plus bas) n'est
  // écrit QUE depuis confirmFt — si ESPN se corrige et qu'on efface le flag
  // "Terminé" ici, il doit aussi disparaître de ce pont, sinon un faux FT
  // corrigé (match en réalité toujours en cours) resterait affiché comme
  // "Terminé" en Résultats jusqu'à expiration du TTL (45min).
  clearRecentlyFinished(matchId)
  // Voir _dismissedFt/shouldShowLiveWidget plus haut — seule sortie légitime
  // du dismiss sticky : un faux FT VÉRIFIÉ (même espnEventId qui redevient
  // actif, voir isFalseEndedReversal dans useLiveMinute.js) doit pouvoir
  // réautoriser le widget à réapparaître, contrairement à une simple
  // re-confirmation coïncidente de la même vraie fin.
  _dismissedFt.delete(matchId)
  try {
    const stored = readState(matchId)
    if (!stored.ft && !stored.termineAt) return // rien à faire
    delete stored.ft
    delete stored.termineAt
    localStorage.setItem(key(matchId), JSON.stringify(stored))
  } catch {}
}

/**
 * Nettoie l'état d'un match.
 *
 * @param {object} opts
 *   preserveEnded : si true et que liveState === 'ended', conserve uniquement
 *                   { liveState, endedAt, endedEspnEventId } — utilisé après
 *                   la grace period pour bloquer toute ré-injection ESPN
 *                   post-FT sans perdre l'info.
 */
export function clearMatchState(matchId, { preserveEnded = false } = {}) {
  if (preserveEnded) {
    try {
      const stored = readState(matchId)
      if (stored.liveState === 'ended') {
        // Garder l'info de fin — efface kickoffAt, pausedAt, espnClock, ft,
        // etc. endedEspnEventId conservé : sans lui, isFalseEndedReversal
        // (useLiveMinute.js) ne pourrait plus détecter un faux FT au-delà de
        // ce nettoyage à 5min (bien avant REVERSAL_GRACE_MS, 20min).
        localStorage.setItem(
          key(matchId),
          JSON.stringify({
            liveState: 'ended',
            endedAt: stored.endedAt ?? Date.now(),
            endedEspnEventId: stored.endedEspnEventId ?? null,
            // 09/12 : `ft` gardé (voir hasEndedHere) — sans `termineAt`, donc pas de nouvelle
            // fenêtre « Terminé » de 8 s (isRecentlyFinished reste faux).
            ...(stored.ft === true ? { ft: true } : {}),
          }),
        )
        return
      }
    } catch {}
  }
  localStorage.removeItem(key(matchId))
}

/**
 * Efface tous les états de matchs (foot_ms_*).
 */
export function clearAllMatchStates() {
  Object.keys(localStorage)
    .filter(k => k.startsWith('foot_ms_'))
    .forEach(k => localStorage.removeItem(k))
}

// ── Pont Résultats : matchs terminés (ft confirmé) pas encore repris par
// FD.org ──────────────────────────────────────────────────────────────────
// Bug réel signalé : un match vraiment terminé s'affichait 1s dans la page
// Résultats (via le pont ft/liveMatches de Resultat.jsx) puis disparaissait
// et restait invisible même 1h+ après. Root cause : le pont s'appuie sur
// `liveMatches` (liveTracker) + `foot_ms_{id}.ft`, tous deux effacés/évincés
// après 5min (grace period, voir confirmFt dans useLiveMinute.js) — un délai
// pensé pour le cas normal, mais trop court quand football-data.org met plus
// de 5min à confirmer FINISHED (constaté sur ce match à prolongations). Passé
// ce délai, plus aucune trace du match nulle part pour Resultat.jsx (ni dans
// fdMatches, ni dans liveMatches) → invisible jusqu'à ce que FD.org catche up
// PAR LUI-MÊME ET qu'un remount déclenche un nouveau fetch (staleTime 2min).
// Ce petit magasin dédié conserve un snapshot minimal du match bien au-delà
// de l'éviction du liveTracker (45min, largement au-delà du délai FD.org
// observé), pour que Resultat.jsx puisse continuer à l'afficher pendant
// l'attente — indépendant de `foot_ms_{id}` (qui, lui, reste sur son propre
// cycle de vie 5min/3h, utilisé ailleurs pour d'autres besoins).
const RECENT_FT_PREFIX = 'foot_recentft_'
const RECENT_FT_TTL = 45 * 60_000

export function markRecentlyFinished(match) {
  if (!match?.id) return
  try {
    localStorage.setItem(
      `${RECENT_FT_PREFIX}${match.id}`,
      JSON.stringify({
        match: {
          id: match.id,
          utcDate: match.utcDate,
          homeTeam: match.homeTeam,
          awayTeam: match.awayTeam,
          competition: match.competition,
          score: match.score,
          // ⚠️ AJOUT (constat utilisateur : un match passé par ce pont — voir
          // Resultat.jsx, "extra" — apparaissait dans SA PROPRE case "15 août"
          // au lieu de rejoindre "Journée 1", avec un score figé au moment du
          // pont) : ce snapshot ne portait ni matchday ni stage, alors que
          // `match` (déjà chargé côté FD.org à ce stade — voir allMatches dans
          // useLiveMinute.js) les a presque toujours. groupRounds (useMatchs.js)
          // classe tout objet SANS matchday/stage dans un groupe "par jour" à
          // part entière — exactement ce qui donnait cette 2e entrée confuse.
          // Les reporter ici suffit à ce que ce match rejoigne directement la
          // bonne "Journée X" dès sa création, sans attendre que FD.org
          // confirme FINISHED.
          matchday: match.matchday ?? null,
          stage: match.stage ?? null,
        },
        ts: Date.now(),
      }),
    )
  } catch {}
  // 06/11 (constat utilisateur : « la card d'un match fini reste, je dois changer de page pour qu'elle
  // parte ») : prévient les pages affichées qu'un match vient de finir, pour qu'elles se mettent à jour
  // tout de suite puis à la fin de la fenêtre « Terminé » (TERMINE_GRACE_MS), sans attendre de
  // nouvelles données. Voir Accueil.jsx / Live.jsx (useMatchEndedRefresh).
  try {
    window.dispatchEvent(new CustomEvent(MATCH_ENDED_EVENT, { detail: { id: match.id } }))
  } catch {
    /* hors navigateur */
  }
}

export const MATCH_ENDED_EVENT = 'sf:matchEnded'

/**
 * Matchs récemment confirmés terminés (ft) mais pas encore repris par FD.org,
 * pour une compétition donnée (ou toutes si omis). Auto-nettoie les entrées
 * périmées au passage.
 */
export function getRecentlyFinishedMatches(competitionCode) {
  const now = Date.now()
  const out = []
  for (const k of Object.keys(localStorage)) {
    if (!k.startsWith(RECENT_FT_PREFIX)) continue
    try {
      const entry = JSON.parse(localStorage.getItem(k) || 'null')
      if (!entry || now - entry.ts > RECENT_FT_TTL) {
        localStorage.removeItem(k)
        continue
      }
      if (competitionCode && entry.match?.competition?.code !== competitionCode) continue
      out.push(entry.match)
    } catch {}
  }
  return out
}

/**
 * À appeler dès que le match apparaît dans les données FD.org (fdMatches) —
 * plus besoin du pont, nettoyage immédiat sans attendre le TTL.
 */
export function clearRecentlyFinished(matchId) {
  if (!matchId) return
  try {
    localStorage.removeItem(`${RECENT_FT_PREFIX}${matchId}`)
  } catch {}
}
