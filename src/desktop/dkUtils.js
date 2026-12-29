// Petites fonctions des cartes ordinateur (séparées des composants pour le rechargement à chaud).
import { translateTeam } from '../data/teamNames'
import { compForMatch } from '../data/competitions'
import { accentFor } from '../utils/competitionGroups'
import { getMatchState } from '../utils/matchStateTracker'
import { isCardLive } from '../utils/matchUtils'
import { shortenName } from '../utils/shortenName'
import ligue1Tile from '../assets/leagues/ligue1-2026.png'
import ligue1Clean from '../assets/leagues/ligue1-2026-transparent.png'

export const teamLabel = t => shortenName(translateTeam(t?.shortName || t?.name || '?'))

export const kickoffHour = utcDate =>
  new Date(utcDate).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })

export const compAccent = match => accentFor(match?.competition?.code)

export function compName(match) {
  if (match?.isCup) return match.competition?.name ?? ''
  return compForMatch(match)?.name ?? match?.competition?.name ?? ''
}

// Minute affichée par une carte : « 71' », « MT »… ; ton jaune à la mi-temps (comme le mobile).
export function liveLabel(view) {
  const label = view.minute ?? (view.isHalftime ? 'MT' : '–')
  const tone = label === 'MT' || label === 'Pause' || view.isHalftime ? 'ht' : 'live'
  return { label, tone }
}

// Statut écrit en haut à droite des lignes du direct (Accueil ordinateur) : déduit de la minute
// affichée (« 67' », « 45+2' », « 105' »…) — même source que la minute, jamais d'incohérence.
export function liveStatusText(view) {
  if (view.isHalftime) return 'Mi-temps'
  const m = String(view.minute ?? '')
  if (m === 'Pause') return 'Pause'
  if (m === 'Retardé') return 'Retardé'
  const n = parseInt(m, 10)
  if (!Number.isFinite(n)) return m === 'Débute' ? "Coup d'envoi" : 'En direct'
  if (n <= 45) return '1re mi-temps'
  if (n <= 90) return '2e mi-temps'
  return 'Prolongations'
}

// État d'un match pour l'affichage : en direct / terminé / à venir.
export function matchPhase(match) {
  if (isCardLive(match)) return 'live'
  if (match.status === 'FINISHED' || getMatchState(match.id).ft === true) return 'done'
  return 'upcoming'
}

// Match terminé : score 120 min + tirs au but à part (règle CLAUDE.md, jamais mergeScore).
export function finishedView(match, finalScore) {
  const fs = finalScore(match.score)
  const pens = match.score?.duration === 'PENALTY_SHOOTOUT'
  const hp = match.score?.penalties?.home ?? null
  const ap = match.score?.penalties?.away ?? null
  let winSide = null
  if (pens && hp != null && ap != null) winSide = hp > ap ? 'h' : ap > hp ? 'a' : null
  return {
    hs: fs.home,
    as_: fs.away,
    winSide,
    note:
      pens && hp != null && ap != null
        ? `T.A.B (${hp}-${ap})`
        : match.score?.duration === 'EXTRA_TIME'
          ? 'Après prol.'
          : null,
  }
}

// Logo de la compétition d'un match (même choix que les blocs du mobile, Cocoon : logo Ligue 1 détouré).
export function compEmblem(match) {
  const e = match?.isCup
    ? (match.competition?.emblem ?? compForMatch(match)?.emblem)
    : (compForMatch(match)?.emblem ?? match?.competition?.emblem)
  return e === ligue1Tile ? ligue1Clean : (e ?? null)
}

// Logo « à fond plein » (tuile Bundesliga, Premier League, Serie A…) : coins arrondis comme sur
// mobile (.hubCocoon__logo--opaque). Le logo Ligue 1 est détouré (ligue1Clean) : pas de tuile.
export function compEmblemOpaque(match) {
  if (compEmblem(match) === ligue1Clean) return false
  const comp = compForMatch(match)
  return match?.isCup ? false : comp?.emblemOpaque === true
}
export const isLigue1Clean = src => src === ligue1Clean
export const cleanEmblem = src => (src === ligue1Tile ? ligue1Clean : src)
