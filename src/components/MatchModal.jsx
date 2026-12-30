import { useState } from 'react'
import { oddsLabel } from '../utils/oddsLabel'
import { formatGroupName } from '../utils/groupName'
import { fdFetch, fdUrl } from '../utils/fdFetch'
import { useQuery } from '@tanstack/react-query'
import {
  useLineups,
  useFifaStats,
  useH2H,
  useEspnMatchStats,
  useProbableLineups,
  useFdLineups,
  isFinishedFdSnapshot,
} from '../hooks/useMatchDetail'
import { useAflLiveStats, useAflLineups, useAflMatchStats, useAflProbableLineups } from '../hooks/useApiFootball'
import LineupPitch from './LineupPitch'
import { StandingsTable } from './StandingsTable'
import { getStandingsRules } from '../data/standingsRules'
import { useMatchStandingsData } from '../hooks/useMatchStandingsData'
import { translateTeam } from '../data/teamNames'
import { getLiveState, getMatchState } from '../utils/matchStateTracker'
import { finalScore, outcomeForTeam, isNationalTeamComp, resolveFdMatchId, resolveFdTeamId } from '../utils/matchUtils'
import { pronoToOdds, pronoIntensity, pronoGlowShadow, pronoFavoriteKey, qualificationOdds } from '../utils/calcProno'
import { getMatchTeamColors } from '../data/teamPhotos'
import { fuzzyTeam, substitutionsFromLineups } from '../utils/espnSummaryParse'
import { FDCOUK_LEAGUE_FILE, toFdcoukName } from '../data/fdcoukTeamNames'
import { groupScorers } from '../utils/groupScorers'
import './../matchModal.css'
import { frNum, frOdd } from '../utils/frNum'
import { useMatchOdds } from '../hooks/useMatchOdds'
import { AnimatedOdd } from './AnimatedOdd'

// ── Lecture des données ESPN persistées au moment du FT ──────────────────────
// Sauvegardées par useLiveMinute dans foot_espn_{matchId} lors de la détection FT.
export function getEspnData(matchId) {
  if (!matchId) return null
  try {
    const raw = localStorage.getItem(`foot_espn_${matchId}`)
    return raw ? JSON.parse(raw) : null
  } catch {
    return null
  }
}

// ── Buteurs ESPN (format espnScoresCache.scorers) ────────────────────────────
// ESPN scorers : { name, minute (ex "24:00"), team ('home'|'away'), ownGoal, penaltyKick }
export function ESPNScorers({ scorers: allScorers = [] }) {
  const scorers = allScorers.filter(s => !s.shootout) // tirs au but : pas des buts du match (18/11)
  if (scorers.length === 0) return null

  const homeGoals = groupScorers(scorers.filter(s => s.team === 'home'))
  const awayGoals = groupScorers(scorers.filter(s => s.team === 'away'))
  if (homeGoals.length === 0 && awayGoals.length === 0) return null

  const fmtMin = m => {
    const base = (m ?? '').split(':')[0]
    return base ? `${base}'` : ''
  }
  const fmtType = s => (s.ownGoal ? ' (csc)' : s.penaltyKick ? ' (pen)' : '')
  // Doublé/triplé : une seule ligne, minutes séparées par une virgule
  // (demande utilisateur 09/09) — au lieu de répéter le nom du buteur.
  const fmtMinutes = g => g.entries.map(s => `${fmtMin(s.minute)}${fmtType(s)}`).join(', ')

  return (
    <div className="modal__stats">
      <div className="modal__statsCol modal__statsCol--home">
        {homeGoals.map((g, i) => (
          <div key={i} className="modal__goalRow">
            <span className="modal__goalName">{g.name}</span>
            <span className="modal__goalMeta">{fmtMinutes(g)}</span>
            <span className="modal__goalIcon" aria-hidden="true">
              ⚽
            </span>
          </div>
        ))}
      </div>
      <div className="modal__statsDivider" />
      <div className="modal__statsCol modal__statsCol--away">
        {awayGoals.map((g, i) => (
          <div key={i} className="modal__goalRow modal__goalRow--away">
            <span className="modal__goalIcon" aria-hidden="true">
              ⚽
            </span>
            <span className="modal__goalMeta">{fmtMinutes(g)}</span>
            <span className="modal__goalName">{g.name}</span>
          </div>
        ))}
      </div>
    </div>
  )
}

// ── Stats ESPN (possession, tirs, corners) ───────────────────────────────────
// Design "table minimaliste" : une ligne par stat, valeur dom. à gauche,
// libellé au centre, valeur ext. à droite — la valeur la plus haute est
// mise en avant (couleur + gras). Remplace l'ancienne barre de progression
// (jugée trop chargée par rapport à ce format plus lisible d'un coup d'œil).
// parseStatNum : lit une valeur affichée ("58%", "14", "–") en nombre pour
// calculer les proportions de la barre — null si non exploitable (valeur
// manquante ou "–"), auquel cas aucune barre n'est dessinée pour cette ligne
// (comme avant, seuls les chiffres restent affichés).
function parseStatNum(v) {
  if (v == null) return null
  const n = parseFloat(String(v).replace('%', ''))
  return Number.isNaN(n) ? null : n
}

// ── Piste colorée sous chaque ligne de stat : part du centre, s'étend vers
// le camp de chaque équipe proportionnellement à sa part de la stat.
// Retour utilisateur : pas la couleur de l'équipe (drapeau), mais une paire
// fixe bleu clair (domicile) / rose-violet clair (extérieur), gérée entièrement
// en CSS (.statBar__home/.statBar__away) — homeColor/awayColor ne servent
// plus qu'aux chiffres (voir StatBar), pas à la piste. Exportée : réutilisée
// telle quelle par MpStatRow (MatchPage.jsx, stats match terminé/saison) —
// une seule implémentation du calcul de proportions pour toute l'app.
export function StatTrack({ homeVal, awayVal, noCompare = false }) {
  if (noCompare) return null
  const hNum = parseStatNum(homeVal)
  const aNum = parseStatNum(awayVal)
  if (hNum == null || aNum == null) return null
  const total = hNum + aNum
  if (total <= 0) return null
  const hPct = (hNum / total) * 100
  const aPct = (aNum / total) * 100
  return (
    <div className="statBar__track">
      <span className="statBar__home" style={{ width: `${hPct / 2}%` }} />
      <span className="statBar__away" style={{ width: `${aPct / 2}%` }} />
      <span className="statBar__mid" />
    </div>
  )
}

// homeColor/awayColor ici ne sont PLUS la couleur de l'équipe (retour
// utilisateur : "pas par rapport au drapeau") — ils ne servent que pour les
// rares lignes à couleur sémantique dédiée (ex. "Série en cours" V/N/D en
// vert/jaune/rouge, voir SeasonStatsTab). Par défaut (aucune couleur passée),
// les chiffres restent blancs via les classes CSS .modal__statTableVal(--home/--away).
function StatBar({ homeVal, awayVal, label, noCompare = false, homeColor = null, awayColor = null }) {
  const hNum = parseFloat(homeVal)
  const aNum = parseFloat(awayVal)
  const hasNums = !noCompare && !Number.isNaN(hNum) && !Number.isNaN(aNum)
  const homeLeads = hasNums && hNum > aNum
  const awayLeads = hasNums && aNum > hNum
  return (
    <div className="statBar__wrap">
      <div className="modal__statTableRow">
        <span
          className={`modal__statTableVal${homeLeads ? ' modal__statTableVal--home' : ''}`}
          style={homeColor ? { color: homeColor } : undefined}
        >
          {frNum(homeVal) ?? '–'}
        </span>
        <span className="modal__statTableLabel">{label}</span>
        <span
          className={`modal__statTableVal modal__statTableVal--right${awayLeads ? ' modal__statTableVal--away' : ''}`}
          style={awayColor ? { color: awayColor } : undefined}
        >
          {frNum(awayVal) ?? '–'}
        </span>
      </div>
      <StatTrack homeVal={homeVal} awayVal={awayVal} noCompare={noCompare} />
    </div>
  )
}

function ESPNStats({ stats }) {
  if (!stats) return null
  const { home: h, away: a } = stats
  const rows = [
    { label: 'Possession', hv: h.poss != null ? `${h.poss}%` : null, av: a.poss != null ? `${a.poss}%` : null },
    { label: 'Tirs', hv: h.shots != null ? `${h.shots}` : null, av: a.shots != null ? `${a.shots}` : null },
    {
      label: 'Tirs cadrés',
      hv: h.shotsOnTarget != null ? `${h.shotsOnTarget}` : null,
      av: a.shotsOnTarget != null ? `${a.shotsOnTarget}` : null,
    },
    { label: 'Corners', hv: h.corners != null ? `${h.corners}` : null, av: a.corners != null ? `${a.corners}` : null },
    { label: 'Passes', hv: h.passes != null ? `${h.passes}` : null, av: a.passes != null ? `${a.passes}` : null },
    {
      label: 'Précision passes',
      hv: h.passPct != null ? `${h.passPct}%` : null,
      av: a.passPct != null ? `${a.passPct}%` : null,
    },
    { label: 'Tacles', hv: h.tackles != null ? `${h.tackles}` : null, av: a.tackles != null ? `${a.tackles}` : null },
    {
      label: '% Tacles réussis',
      hv: h.tacklePct != null ? `${h.tacklePct}%` : null,
      av: a.tacklePct != null ? `${a.tacklePct}%` : null,
    },
    {
      label: 'Interceptions',
      hv: h.interceptions != null ? `${h.interceptions}` : null,
      av: a.interceptions != null ? `${a.interceptions}` : null,
    },
    { label: 'Centres', hv: h.crosses != null ? `${h.crosses}` : null, av: a.crosses != null ? `${a.crosses}` : null },
    {
      label: '% Centres réussis',
      hv: h.crossPct != null ? `${h.crossPct}%` : null,
      av: a.crossPct != null ? `${a.crossPct}%` : null,
    },
    {
      label: 'Longs ballons',
      hv: h.longBalls != null ? `${h.longBalls}` : null,
      av: a.longBalls != null ? `${a.longBalls}` : null,
    },
    {
      label: '% Longs ballons réussis',
      hv: h.longBallPct != null ? `${h.longBallPct}%` : null,
      av: a.longBallPct != null ? `${a.longBallPct}%` : null,
    },
    {
      label: 'Dégagements',
      hv: h.clearances != null ? `${h.clearances}` : null,
      av: a.clearances != null ? `${a.clearances}` : null,
    },
    {
      label: 'Tirs contrés',
      hv: h.blockedShots != null ? `${h.blockedShots}` : null,
      av: a.blockedShots != null ? `${a.blockedShots}` : null,
    },
    { label: 'Arrêts', hv: h.saves != null ? `${h.saves}` : null, av: a.saves != null ? `${a.saves}` : null },
    { label: 'Fautes', hv: h.fouls != null ? `${h.fouls}` : null, av: a.fouls != null ? `${a.fouls}` : null },
    {
      label: 'Hors-jeu',
      hv: h.offsides != null ? `${h.offsides}` : null,
      av: a.offsides != null ? `${a.offsides}` : null,
    },
    {
      label: 'Cartons rouges',
      hv: h.redCards != null ? `${h.redCards}` : null,
      av: a.redCards != null ? `${a.redCards}` : null,
    },
  ].filter(r => r.hv != null || r.av != null)

  if (rows.length === 0) return null

  return (
    <div className="modal__espnStats">
      {rows.map(({ label, hv, av }) => (
        <StatBar key={label} label={label} homeVal={hv} awayVal={av} />
      ))}
    </div>
  )
}

// ── Skeletons de chargement — remplacent les anciens spinners "Chargement…"
// par des placeholders qui reprennent la forme exacte du contenu final
// (mêmes classes CSS que le contenu réel), avec le shimmer .sk déjà utilisé
// dans Classement.jsx/Resultat.jsx. Perçu comme plus premium et évite le
// petit "saut" de layout au moment où le vrai contenu apparaît. ──────────────
function StatsSkeleton() {
  return (
    <div className="modal__espnStats">
      {Array.from({ length: 6 }).map((_, i) => (
        <div key={i} className="modal__statTableRow">
          <div className="sk" style={{ width: '1.6rem', height: '0.9rem', marginLeft: 'auto' }} />
          <div className="sk" style={{ width: '4.4rem', height: '0.6rem' }} />
          <div className="sk" style={{ width: '1.6rem', height: '0.9rem' }} />
        </div>
      ))}
    </div>
  )
}

function CompsSkeleton() {
  const rows = [1, 4, 3, 3]
  return (
    <div className="pitch__sk">
      {['home', 'away'].map(side => (
        <div key={side} className={`pitch__skHalf pitch__skHalf--${side}`}>
          {rows.map((n, ri) => (
            <div key={ri} className="pitch__skRow">
              {Array.from({ length: n }).map((_, i) => (
                <div key={i} className="sk pitch__skDot" />
              ))}
            </div>
          ))}
        </div>
      ))}
    </div>
  )
}

function ClassementSkeleton({ rows = 6 }) {
  return (
    <div className="classement__tableWrap">
      <table className="classement__table">
        <thead>
          <tr>
            <th>Pos</th>
            <th>Équipe</th>
            <th>MJ</th>
            <th>Pts</th>
            <th>V</th>
            <th>N</th>
            <th>D</th>
            <th>Diff</th>
            <th>BM</th>
            <th>Forme</th>
          </tr>
        </thead>
        <tbody>
          {Array.from({ length: rows }).map((_, i) => (
            <tr key={i} className="classement__row">
              <td>
                <div className="sk" style={{ width: '1.2rem', height: '0.8rem' }} />
              </td>
              <td>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                  <div
                    className="sk"
                    style={{ width: '1.5rem', height: '1.5rem', borderRadius: '50%', flexShrink: 0 }}
                  />
                  <div className="sk" style={{ width: `${5 + (i % 3)}rem`, height: '0.8rem' }} />
                </div>
              </td>
              {Array.from({ length: 7 }).map((_, j) => (
                <td key={j}>
                  <div className="sk" style={{ width: '1.5rem', height: '0.8rem', margin: '0 auto' }} />
                </td>
              ))}
              <td>
                <div style={{ display: 'flex', gap: '0.2rem' }}>
                  {Array.from({ length: 5 }).map((_, k) => (
                    <div
                      key={k}
                      className="sk"
                      style={{ width: '1.35rem', height: '1.35rem', borderRadius: '0.3rem' }}
                    />
                  ))}
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function PmStatsSkeleton() {
  const widths = [40, 65, 30, 50, 35]
  return (
    <div className="pm__statTable">
      {widths.map((w, i) => (
        <div key={i} className="pm__statRow">
          <div className="sk" style={{ width: '1.6rem', height: '0.85rem', marginLeft: 'auto' }} />
          <div className="sk" style={{ width: '4.2rem', height: '0.56rem' }} />
          <div className="sk" style={{ width: '1.6rem', height: '0.85rem' }} />
        </div>
      ))}
    </div>
  )
}

function H2HSkeleton() {
  return (
    <div className="h2h__list">
      {[0, 1, 2].map(i => (
        <div key={i} className="h2h__row">
          <div className="sk" style={{ width: '7rem', height: '0.5rem', marginBottom: '0.5rem' }} />
          <div className="h2h__lineup">
            <div className="sk" style={{ width: '4.5rem', height: '0.72rem', justifySelf: 'end' }} />
            <div className="sk" style={{ width: '2.4rem', height: '0.9rem' }} />
            <div className="sk" style={{ width: '4.5rem', height: '0.72rem' }} />
          </div>
        </div>
      ))}
    </div>
  )
}

// ── Timeline des buts FD.org (fallback) ──────────────────────────────────────
export function GoalTimeline({ goals = [], homeId }) {
  if (goals.length === 0) return null

  // ⚠️ Regroupement par buteur : `groupScorers` regroupe sur `s.name`, donc
  // on projette d'abord chaque but FD.org vers ce même champ (avant de
  // regrouper) plutôt que d'appeler goalLabel APRÈS le groupement.
  const toEntry = g => ({
    name: g.scorer?.shortName ?? g.scorer?.name ?? '?',
    minute: g.minute ? `${g.minute}'` : '',
    ownGoal: g.type === 'OWN_GOAL',
    penaltyKick: g.type === 'PENALTY',
  })
  const homeGoals = groupScorers(goals.filter(g => g.team?.id === homeId).map(toEntry))
  const awayGoals = groupScorers(goals.filter(g => g.team?.id !== homeId).map(toEntry))
  if (Math.max(homeGoals.length, awayGoals.length) === 0) return null

  const suffix = s => (s.ownGoal ? ' (csc)' : s.penaltyKick ? ' (pen)' : '')
  // Doublé/triplé : une seule ligne, minutes séparées par une virgule
  // (demande utilisateur 09/09) — au lieu de répéter le nom du buteur.
  const minutesLabel = g => g.entries.map(s => `${s.minute}${suffix(s)}`).join(', ')

  return (
    <div className="modal__stats">
      <div className="modal__statsCol modal__statsCol--home">
        {homeGoals.map((g, i) => (
          <div key={i} className="modal__goalRow">
            <span className="modal__goalName">{g.name}</span>
            <span className="modal__goalMeta">{minutesLabel(g)}</span>
            <span className="modal__goalIcon" aria-hidden="true">
              ⚽
            </span>
          </div>
        ))}
      </div>
      <div className="modal__statsDivider" />
      <div className="modal__statsCol modal__statsCol--away">
        {awayGoals.map((g, i) => (
          <div key={i} className="modal__goalRow modal__goalRow--away">
            <span className="modal__goalIcon" aria-hidden="true">
              ⚽
            </span>
            <span className="modal__goalMeta">{minutesLabel(g)}</span>
            <span className="modal__goalName">{g.name}</span>
          </div>
        ))}
      </div>
    </div>
  )
}

// ── Fil du match : buts + cartons + remplacements, triés par minute ──────────
// Buts/cartons : ESPN en priorité (matchs suivis en live ou re-fetchés à la
// demande — voir useEspnMatchDetail.js/api/fifa-live.js), fallback FD.org.
// Remplacements : FD.org uniquement — ESPN n'expose aucune donnée de
// remplacement dans son scoreboard/summary soccer (vérifié, aucune occurrence
// avec 2+ athlètes dans details[]/plays[] sur plusieurs matchs réels testés).
function minuteSort(raw) {
  if (raw == null) return 9999
  const m = String(raw).match(/(\d+)(?:[+:](\d+))?/)
  if (!m) return 9999
  return parseInt(m[1], 10) + (m[2] ? parseInt(m[2], 10) / 100 : 0)
}
function espnMinuteLabel(raw) {
  const base = String(raw ?? '').split(':')[0]
  if (!base) return raw || ''
  // ⚠️ BUG CORRIGÉ (constat utilisateur, capture à l'appui : "36''",
  // "45'+2''") : ESPN renvoie déjà la minute pré-formatée avec son
  // apostrophe (clock.displayValue = "36'", "45'+2'", "93'"...) — on en
  // rajoutait systématiquement une 2e sans vérifier, d'où le doublon visible
  // en fin de chaîne. On n'ajoute l'apostrophe que si elle n'y est pas déjà.
  return base.endsWith(`'`) ? base : `${base}'`
}

// Exportée : réutilisée par MatchPage.jsx pour fusionner buts + cartons dans
// le hero (au lieu de n'y afficher que les buts), triés par minute — même
// logique que le Fil du match, sans dupliquer le parsing des minutes.
// Remplacements ESPN (20/11) : tirés des compos (lineups.home/away.changes, voir espnSummaryParse.js).
export { substitutionsFromLineups }

export function buildMatchEvents({
  espnScorers = [],
  espnCards = [],
  fdGoals = [],
  fdBookings = [],
  fdSubs = [],
  espnSubs = [],
  homeId,
}) {
  const events = { home: [], away: [] }
  let k = 0

  // Doublé/triplé : un seul évènement ⚽ par buteur, minutes séparées par
  // une virgule (demande utilisateur 09/09) — sa position dans le fil est
  // celle de son PREMIER but (les cartons/remplacements intercalés gardent
  // leur propre évènement, seuls les buts d'un même joueur sont fusionnés).
  const pushGroupedGoals = (list, side) => {
    groupScorers(list).forEach(g => {
      const suffix = s => (s.ownGoal ? ' (csc)' : s.penaltyKick ? ' (pen)' : '')
      const minuteLabel = g.entries.map(s => `${s._label}${suffix(s)}`).join(', ')
      const sort = Math.min(...g.entries.map(s => s._sort))
      events[side].push({ key: `e${k++}`, sort, minute: minuteLabel, icon: '⚽', name: g.name })
    })
  }

  // 18/11 (demande utilisateur) : les tirs réussis de la séance de tirs au but ne sont PAS des buts
  // du match — retirés des buts, puis affichés à part tout en bas, avec la mention « t.a.b. ».
  const shootoutKicks = espnScorers.filter(s => s.shootout)
  espnScorers = espnScorers.filter(s => !s.shootout)
  if (espnScorers.length > 0) {
    const withMeta = espnScorers.map(s => ({ ...s, _sort: minuteSort(s.minute), _label: espnMinuteLabel(s.minute) }))
    pushGroupedGoals(
      withMeta.filter(s => s.team === 'home'),
      'home',
    )
    pushGroupedGoals(
      withMeta.filter(s => s.team !== 'home'),
      'away',
    )
  } else {
    const withMeta = fdGoals.map(g => ({
      name: g.scorer?.shortName ?? g.scorer?.name ?? '?',
      ownGoal: g.type === 'OWN_GOAL',
      penaltyKick: g.type === 'PENALTY',
      isHome: g.team?.id === homeId,
      _sort: minuteSort(g.minute),
      _label: g.minute ? `${g.minute}'` : '',
    }))
    pushGroupedGoals(
      withMeta.filter(g => g.isHome),
      'home',
    )
    pushGroupedGoals(
      withMeta.filter(g => !g.isHome),
      'away',
    )
  }

  if (espnCards.length > 0) {
    espnCards.forEach(c => {
      events[c.team === 'home' ? 'home' : 'away'].push({
        key: `e${k++}`,
        sort: minuteSort(c.minute),
        minute: espnMinuteLabel(c.minute),
        icon: c.red ? '🟥' : '🟨',
        name: c.name,
      })
    })
  } else {
    fdBookings.forEach(b => {
      const isHome = b.team?.id === homeId
      const isRed = b.card === 'RED_CARD' || b.card === 'YELLOW_RED_CARD'
      events[isHome ? 'home' : 'away'].push({
        key: `e${k++}`,
        sort: minuteSort(b.minute),
        minute: b.minute ? `${b.minute}'` : '',
        icon: isRed ? '🟥' : '🟨',
        name: b.player?.shortName ?? b.player?.name ?? '?',
      })
    })
  }

  // Remplacements : ESPN en priorité, football-data.org en repli. kind 'sub' : rendu sur 2 lignes
  // (entrant ↑ vert, sortant ↓ rouge) avec l'icône double flèche (SubIcon).
  if (espnSubs.length > 0) {
    espnSubs.forEach(s => {
      events[s.side === 'home' ? 'home' : 'away'].push({
        key: `e${k++}`,
        sort: minuteSort(s.minute),
        minute: espnMinuteLabel(s.minute),
        icon: '🔁',
        kind: 'sub',
        name: `${s.in?.shortName ?? '?'} ↔ ${s.out?.shortName ?? '?'}`,
        inName: s.in?.shortName ?? s.in?.name ?? '?',
        outName: s.out?.shortName ?? s.out?.name ?? '?',
      })
    })
  } else {
    fdSubs.forEach(s => {
      const isHome = s.team?.id === homeId
      const inName = s.playerIn?.shortName ?? s.playerIn?.name ?? '?'
      const outName = s.playerOut?.shortName ?? s.playerOut?.name ?? '?'
      events[isHome ? 'home' : 'away'].push({
        key: `e${k++}`,
        sort: minuteSort(s.minute),
        minute: s.minute ? `${s.minute}'` : '',
        icon: '🔁',
        kind: 'sub',
        name: `${inName} ↔ ${outName}`,
        inName,
        outName,
      })
    })
  }

  // 12/11 (demande utilisateur) : les BUTS d'abord, puis les cartons, puis les remplacements —
  // chaque groupe dans l'ordre des minutes — pour lire les buteurs sans qu'ils soient mélangés.
  const rank = e => (e.icon === '⚽' ? 0 : e.icon === '🔁' ? 2 : 1)
  const byKindThenMinute = (a, b) => rank(a) - rank(b) || a.sort - b.sort
  events.home.sort(byKindThenMinute)
  events.away.sort(byKindThenMinute)
  // Tirs au but réussis : tout en bas, séparés (kind 'tab'), sans minute (« 120' » ne veut rien dire
  // ici) mais avec la mention « t.a.b. » pour qu'on ne les prenne jamais pour des buts du match.
  shootoutKicks.forEach(s => {
    events[s.team === 'home' ? 'home' : 'away'].push({
      key: `e${k++}`,
      sort: 999,
      minute: 't.a.b.',
      icon: '⚽',
      name: s.name,
      kind: 'tab',
    })
  })
  return events
}

// Icône d'un événement du déroulement (29/12, demande utilisateur : « un carré jaune ou rouge c'est
// moche ») : les cartons ne sont plus les emojis 🟨/🟥 (carrés sur iPhone) mais une vraie forme de
// carton, plus haute que large, comme sur ordinateur (.dk-yellowcard / .dk-redcard). `e.icon` garde
// l'emoji comme identifiant (tri, séparateurs) ; seul l'affichage change.
export function EventIcon({ e, subSize }) {
  if (e.kind === 'sub') return <SubIcon size={subSize} />
  if (e.icon === '🟨' || e.icon === '🟥') {
    const red = e.icon === '🟥'
    return (
      <span
        className={`sf-card sf-card--${red ? 'red' : 'yellow'}`}
        role="img"
        aria-label={red ? 'Carton rouge' : 'Carton jaune'}
      />
    )
  }
  return e.icon
}

// Icône remplacement (20/11) : flèche verte vers le haut (entrant) + flèche rouge vers le bas (sortant).
export function SubIcon({ size = 16 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" aria-hidden="true" style={{ flexShrink: 0, display: 'block' }}>
      <path
        d="M6 16V5M6 5 2.8 8.2M6 5l3.2 3.2"
        fill="none"
        stroke="#22c55e"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M14 4v11m0 0-3.2-3.2M14 15l3.2-3.2"
        fill="none"
        stroke="#ef4444"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function SubNames({ e, home }) {
  return (
    <span className={`modal__subNames${home ? ' modal__subNames--home' : ''}`}>
      <span className="modal__subIn">
        {home ? (
          <>
            {e.inName}
            <i>↑</i>
          </>
        ) : (
          <>
            <i>↑</i>
            {e.inName}
          </>
        )}
      </span>
      <span className="modal__subOut">
        {home ? (
          <>
            {e.outName}
            <i>↓</i>
          </>
        ) : (
          <>
            <i>↓</i>
            {e.outName}
          </>
        )}
      </span>
    </span>
  )
}

const selectSubs = d => substitutionsFromLineups(d?.lineups)

// Remplacements repliés dans le déroulement (22/11) : bouton « Remplacements (5 · 5) » sous les buts
// et cartons. Choix PAR MATCH (demande utilisateur : « si une personne veut voir pour un match mais
// pas les autres ») : chaque match s'ouvre replié ; un match déplié le reste si on y revient pendant
// la même session (mémoire simple, rien d'enregistré sur le téléphone).
const openSubsMatches = new Set()
export function useShowSubs(matchId) {
  const key = String(matchId ?? '')
  const [open, setOpen] = useState(() => openSubsMatches.has(key))
  const toggle = () =>
    setOpen(o => {
      const n = !o
      if (n) openSubsMatches.add(key)
      else openSubsMatches.delete(key)
      return n
    })
  return [open, toggle]
}

export function SubsToggle({ subs, open, onToggle }) {
  if (!subs?.length) return null
  const nh = subs.filter(s => s.side === 'home').length
  const na = subs.length - nh
  return (
    <button type="button" className="lmp__subsToggle" onClick={onToggle} aria-expanded={open}>
      <SubIcon size={14} />
      <span>{open ? 'Masquer les remplacements' : `Remplacements (${nh} · ${na})`}</span>
      <span className="lmp__subsToggleChev" aria-hidden="true">
        {open ? '▴' : '▾'}
      </span>
    </button>
  )
}

// Remplacements en direct (20/11) : affichés dans le déroulement du hero de LiveMatchPage, avec les
// buts et les cartons. Même requête (et même cache) que les stats live détaillées : résumé ESPN,
// rafraîchi chaque minute. Jamais pour les matchs FIFA (pas d'id ESPN).
export function useLiveSubstitutions(espnScore, enabled = true) {
  const ok = enabled && espnScore?.espnSlug !== 'fifa'
  return useEspnSummaryStats(espnScore?.espnEventId, espnScore?.espnSlug, ok, selectSubs)
}

// Compo du direct (16/12) : MÊME requête que useLiveSubstitutions (même clé, rafraîchie chaque
// minute) — aucune requête en plus. Sans ça, la compo (useLineups) ne se rechargeait que tant
// qu'elle était vide : un remplacement n'apparaissait sur le terrain qu'en revenant sur la page.
const selectLineups = d => (d?.lineups?.home?.starters?.length ? d.lineups : null)
export function useLiveLineups(espnScore, enabled = true) {
  const ok = enabled && espnScore?.espnSlug !== 'fifa'
  return useEspnSummaryStats(espnScore?.espnEventId, espnScore?.espnSlug, ok, selectLineups)
}

export function MatchTimeline({ espnScorers, espnCards, fdGoals, fdBookings, fdSubs, espnSubs, homeId }) {
  const { home, away } = buildMatchEvents({ espnScorers, espnCards, fdGoals, fdBookings, fdSubs, espnSubs, homeId })
  if (home.length === 0 && away.length === 0) return null

  return (
    <div className="modal__stats">
      <div className="modal__statsCol modal__statsCol--home">
        {home.map(e => (
          <div key={e.key} className="modal__goalRow">
            {e.kind === 'sub' ? <SubNames e={e} home /> : <span className="modal__goalName">{e.name}</span>}
            <span className="modal__goalMeta">{e.minute}</span>
            <span className="modal__goalIcon" aria-hidden="true">
              <EventIcon e={e} />
            </span>
          </div>
        ))}
      </div>
      <div className="modal__statsDivider" />
      <div className="modal__statsCol modal__statsCol--away">
        {away.map(e => (
          <div key={e.key} className="modal__goalRow modal__goalRow--away">
            <span className="modal__goalIcon" aria-hidden="true">
              <EventIcon e={e} />
            </span>
            <span className="modal__goalMeta">{e.minute}</span>
            {e.kind === 'sub' ? <SubNames e={e} /> : <span className="modal__goalName">{e.name}</span>}
          </div>
        ))}
      </div>
    </div>
  )
}

// ── Stats ESPN summary ──────────────────────────────────────────────────────
// Fetché à la demande quand espnEventId est connu mais le scoreboard n'a pas les stats.
//
// ⚠️ Depuis la compaction du cache ESPN (voir api/espn.js/
// src/utils/espnSummaryParse.js — demande utilisateur : cache Redis
// permanent sans exploser le stockage Upstash) : /espn?eventId=... renvoie
// désormais directement { scorers, cards, stats, lineups } déjà extrait
// côté serveur (boxscore.teams en priorité, header.competitions en repli —
// voir compactEspnSummary), au format `stats.home`/`stats.away` attendu ici
// tel quel. Plus besoin de reparser boxscore.teams à la main.
// 20/11 : la requête renvoie le résumé complet (stats + compos, dont les remplacements) ; chaque
// appelant en extrait ce qu'il lui faut via `select` — une seule requête réseau pour les deux.
function useEspnSummaryStats(espnEventId, espnSlug, enabled, select = d => d?.stats ?? null) {
  return useQuery({
    queryKey: ['espnSummary2', espnEventId],
    select,
    queryFn: async () => {
      // Retour d'arrière-plan récent (voir useLiveMinute.js onVisible) : on
      // contourne le cache Redis serveur du summary ESPN pour ne pas
      // resservir les mêmes stats périmées qu'avant la mise en arrière-plan.
      const forceFresh =
        typeof window !== 'undefined' &&
        window.__liveStatsForceFreshUntil &&
        Date.now() < window.__liveStatsForceFreshUntil
      const url = `/espn?slug=${espnSlug}&eventId=${espnEventId}` + (forceFresh ? '&forceFresh=1' : '')
      const res = await fetch(url)
      if (!res.ok) return null
      const json = await res.json()
      return json ? { stats: json.stats ?? null, lineups: json.lineups ?? null } : null
    },
    enabled: enabled && !!espnEventId && !!espnSlug,
    staleTime: 30_000,
    refetchInterval: enabled ? 60_000 : false,
    retry: false,
  })
}

// ── Onglet Stats Live ─────────────────────────────────────────────────────────
// Priorité : ESPN (déjà fetché par LiveProvider, 0 quota) → api-football fallback
const STAT_KEYS = ['Ball possession', 'Total shots', 'Shots on target', 'Corner kicks', 'Fouls']
const STAT_FR = {
  'Ball possession': 'Possession',
  'Total shots': 'Tirs',
  'Shots on target': 'Tirs cadrés',
  'Corner kicks': 'Corners',
  Fouls: 'Fautes',
}

// compMatches, hForm, aForm : ré-utilisés depuis le 15/07 (retour utilisateur)
// pour le pronostic live (voir LiveProno plus bas) — compMatches sert de prior
// pré-match (calcPronoAdvanced) à faire glisser vers le score réel, hForm/aForm
// sont le repli si compMatches est insuffisant (calcProno, forme récente).
// L'historique des confrontations affiché à l'écran reste dans son propre
// onglet (H2HTabContent), mais h2hRows (mêmes données, déjà chargées par
// useH2HRows côté appelant) sert maintenant AUSSI de fullH2H pour le prono
// (voir calcProno.js) — corrige les probabilités identiques en début de
// saison (compMatches vide) en s'appuyant sur l'historique réel toutes
// compétitions confondues plutôt que la seule forme récente neutre.
// ⚠️ `pronoH2H` (ajouté 02/09) — voir le commentaire détaillé sur `fullH2H`
// plus bas, au niveau de calcLiveProno : l'historique utilisé pour CALCULER
// la cote n'est pas forcément celui AFFICHÉ dans l'onglet Historique.
// compMatches / hForm / aForm / h2hRows / pronoH2H / lowerDivMatches : encore passés par les pages,
// plus utilisés ici depuis le 18/11 (cotes = useMatchOdds, qui charge les mêmes données que les cartes).
// hideScorers (version ordinateur, 12/12) : la liste des buteurs est déjà dans le bandeau.
export function LiveStatsTab({ match, espnScore, hideScorers = false }) {
  // isLive : vrai si FD.org dit IN_PLAY/PAUSED OU si le tracker local sait que c'est live
  // (cas où FD.org est temporairement en retard ou rapporte un statut différent)
  const isLive = match.status === 'IN_PLAY' || match.status === 'PAUSED' || getLiveState(match.id).state === 'live'
  // WC 2026 = competition.id 2000 → toujours traiter comme FIFA même si espnSlug
  // pas encore rempli (cas FD.org fallback avant le premier poll FIFA réussi)
  const isFifaMatch = espnScore?.espnSlug === 'fifa' || match.competition?.id === 2000
  const hasEspn = !!espnScore?.stats
  // Pour les matchs FIFA, espnEventId est un FIFA IdMatch (pas un event ESPN) →
  // ne pas appeler useEspnSummaryStats qui ferait une req ESPN inutile
  const hasEspnId = !isFifaMatch && !!(espnScore?.espnEventId && espnScore?.espnSlug)

  // ── Stats FIFA (WC 2026 uniquement) ──
  // Fetché depuis /api/fifa-lineups qui lit le cache Redis du match FIFA live.
  const { data: fifaStats, isLoading: fifaStatsLoading } = useFifaStats(match, isFifaMatch && isLive)

  // BUG CORRIGÉ (constat utilisateur : "même sur LiveMatchPage j'avais que
  // possession/tirs/tirs cadrés/fautes/corners") : cette requête n'était
  // activée QUE si `!hasEspn` — dès que le scoreboard ESPN avait ne serait-ce
  // que la possession/les tirs (l'ancienne "Priorité 1" plus bas, réputée
  // "rare" dans un vieux commentaire mais en fait fréquente en pratique), la
  // version enrichie (passes/tacles/interceptions/centres/longs ballons/
  // dégagements/tirs contrés/arrêts — 19 champs contre 6) n'était JAMAIS
  // interrogée : le scoreboard basique gagnait toujours la course et
  // affichait ses seuls 6 champs, pour toute la durée du match. Elle se
  // déclenche maintenant dès qu'on a un event ID, qu'il y ait déjà ou non
  // des stats basiques du scoreboard — c'est un sur-ensemble strict des
  // stats scoreboard, donc toujours préférable quand disponible (voir ordre
  // de priorité ci-dessous, également corrigé).
  const { data: summaryStats, isLoading: summaryLoading } = useEspnSummaryStats(
    espnScore?.espnEventId,
    espnScore?.espnSlug,
    isLive && hasEspnId,
  )

  // Fallback api-football — si ESPN n'a rien (ni scoreboard ni summary) et pas FIFA
  const espnSummaryFailed = !summaryLoading && !summaryStats
  const { data: statsData, isLoading: aflLoading } = useAflLiveStats(
    match,
    isLive && !isFifaMatch && !hasEspn && (!hasEspnId || espnSummaryFailed),
  )

  // ── Pronostic live façon "côtes bookmaker" (retour utilisateur : afficher
  // le calcul au-dessus des stats, recalculé selon le score actuel, les
  // cartons rouges, la possession/pression adverse — pas juste figé au
  // pré-match). Calculé ICI (pas dans le parent LiveMatchPage) car c'est ici
  // qu'on a déjà les stats live (redCards/poss) sous la main, quelle que
  // soit la source qui a fini de charger — et affiché AVANT même que les
  // stats détaillées soient prêtes : le score/la minute arrivent toujours
  // en premier (voir espnScore, déjà dispo dès le montage), pas besoin
  // d'attendre fifaStats/summaryStats pour montrer un premier résultat.
  // espnScore?.stats (scoreboard ESPN, déjà dans le cache live global —
  // aucun fetch supplémentaire) suffit pour redCards/poss/shotsOnTarget :
  // mêmes noms de champs que fifaStats/mergedStats (voir extractBoxscoreStats,
  // api/fifa-live.js), donc valable quelle que soit la source finale des
  // stats détaillées affichées plus bas.
  // ⚠️ AJOUT `marketPre` (constat utilisateur, 20/08 : "les pronos côte en
  // live dans la page LiveMatchPage sont pas les mêmes que dans Accueil sur
  // les cards des matchs en live") : MatchPoster.jsx/MatchDuJourCard.jsx
  // (cards Accueil) réinjectent déjà la vraie cote de marché ESPN comme point
  // de départ du calcul live (fix Lens-PSG, voir leur commentaire détaillé) —
  // ce composant-ci (LiveStatsTab, partagé par MatchModal ET LiveMatchPage.jsx)
  // ne l'a jamais fait, donc calculait toujours à partir du seul prior interne
  // (calcPronoAdvanced/forme récente), qui peut diverger du marché — d'où des
  // pourcentages différents pour EXACTEMENT le même match selon l'endroit
  // consulté. Même hook, même TTL, même repli — juste jamais branché ici.
  // ⚠️ BUG CORRIGÉ (constat utilisateur, 30/09 : "les côtes dans accueil
  // etait pas les memes que dans livematch page") — root cause : cette
  // requête était activée UNIQUEMENT quand `isLive` (donc jamais avant le
  // coup d'envoi), et `marketPre` lisait `espnOdds?.pct` EN DIRECT, sans le
  // figer — exactement les 2 défauts déjà corrigés dans MatchPoster.jsx/
  // MatchDuJourCard.jsx le 29/09 pour le même symptôme ("la cote saute au
  // coup d'envoi"), jamais reportés ici (déjà documenté comme non fait dans
  // CLAUDE.md, faute de demande précise à l'époque). Résultat concret : (1)
  // LiveMatchPage ne captait jamais la vraie cote de marché AVANT le coup
  // d'envoi (seul un éventuel cache localStorage écrit par une visite
  // préalable de la card Accueil pouvait la fournir), et (2) même quand une
  // valeur existait, elle pouvait disparaître pile au coup d'envoi (ESPN
  // relabellise la ligne en "*Live Odds*", filtrée par `useEspnPregameOdds`)
  // sans jamais être figée — recalcul sur le prior interne, cote différente
  // de celle affichée sur l'Accueil pour le MÊME match. Corrigé en reprenant
  // EXACTEMENT le même mécanisme que MatchPoster.jsx : `enabled: !isFinished`
  // (actif pré-match ET en live, pas seulement en live) + state figé sur la
  // dernière valeur valide vue, mis à jour PENDANT le rendu (pattern React
  // officiel, mêmes raisons déjà documentées côté MatchPoster.jsx : useState
  // plutôt que useRef à cause de react-hooks/refs, pendant le rendu plutôt
  // qu'un useEffect à cause de react-hooks/set-state-in-effect).
  // 18/11 : cotes via le hook PARTAGÉ useMatchOdds — EXACTEMENT les mêmes chiffres que les cartes
  // de l'Accueil / de la page Match (constat utilisateur : « c'est pas les mêmes cotes »). L'ancien
  // calcul local (ids, H2H, score et cote de marché pris à d'autres sources) est retiré.
  // (22/11 : les cotes sont affichées par LiveOddsBlock, au-dessus des sous-onglets de LiveMatchPage.)

  // ── Priorité 1 : Stats FIFA live (WC 2026) — vérifié AVANT le scoreboard
  // basique ci-dessous (l'ancien ordre laissait un match CM avec juste
  // possession/tirs au scoreboard ESPN doubler les stats FIFA, plus riches). ──
  const mergeSide = (...sides) => {
    const out = {}
    for (const side of sides) {
      if (!side) continue
      for (const k of Object.keys(side)) {
        if (out[k] == null && side[k] != null) out[k] = side[k]
      }
    }
    return out
  }
  // ── Priorité 2 : ESPN summary (19 champs) FUSIONNÉ avec le scoreboard
  // (6 champs) — question utilisateur : plutôt que "le premier qui a des
  // données gagne et on jette le reste", on combine champ par champ (le
  // summary est préféré à champ égal, le scoreboard ne comble que les trous).
  // Aucun risque de casse : les deux sources retournent déjà le même format
  // normalisé { home:{poss,shots,...}, away:{...} } avec des valeurs
  // `null`-safe (voir useEspnSummaryStats/useEspnMatchDetail), ESPNStats
  // filtre déjà les champs null à l'affichage — la fusion ne fait qu'élargir
  // l'ensemble de champs non-null disponibles, jamais planter dessus. Seule
  // nuance honnête : summary et scoreboard sont interrogés à des instants
  // différents (staleTime différents), donc 2 champs fusionnés depuis 2
  // sources peuvent techniquement dater de quelques secondes d'écart l'un de
  // l'autre en live — invisible en pratique (déjà le cas de base pour
  // n'importe quelle stat live qui a plusieurs secondes de retard). ──
  const mergedStats =
    summaryStats || hasEspn
      ? {
          home: mergeSide(summaryStats?.home, espnScore?.stats?.home),
          away: mergeSide(summaryStats?.away, espnScore?.stats?.away),
        }
      : null

  // Corps de l'onglet (stats détaillées) — 4 priorités, une seule return à
  // la fin de LiveStatsTab désormais (voir plus bas) pour pouvoir afficher
  // le pronostic live au-dessus quel que soit le chemin emprunté ici.
  const statsBody = (() => {
    if (isFifaMatch) {
      if (fifaStatsLoading) return <StatsSkeleton />
      if (fifaStats) {
        return (
          <div>
            <ESPNStats stats={fifaStats} />
            {!hideScorers && espnScore?.scorers?.length > 0 && <ESPNScorers scorers={espnScore.scorers} />}
          </div>
        )
      }
      // BUG CORRIGÉ (constat utilisateur : match CM, aucune stat affichée
      // 25min après le coup d'envoi alors que score/minute étaient bons) :
      // quand l'API FIFA officielle échoue à résoudre le match (matching par
      // nom raté côté api/fifa-lineups.js — diagnostic confirmé "Match FIFA
      // introuvable" sur un vrai match live), il n'y avait AUCUN repli vers
      // ESPN pour les matchs CM — "Stats non disponibles" s'affichait direct
      // alors qu'ESPN peut très bien avoir ses propres stats pour le même
      // match (couverture indépendante de FIFA). On tente maintenant
      // mergedStats (scoreboard/summary ESPN) avant d'abandonner.
      if (mergedStats) {
        return (
          <div>
            <ESPNStats stats={mergedStats} />
            {!hideScorers && espnScore?.scorers?.length > 0 && <ESPNScorers scorers={espnScore.scorers} />}
          </div>
        )
      }
      return (
        <div>
          <p className="modal__noEvents">Stats non disponibles</p>
          {!hideScorers && espnScore?.scorers?.length > 0 && <ESPNScorers scorers={espnScore.scorers} />}
        </div>
      )
    }

    if (mergedStats) {
      return (
        <div>
          <ESPNStats stats={mergedStats} />
          {!hideScorers && espnScore?.scorers?.length > 0 && <ESPNScorers scorers={espnScore.scorers} />}
        </div>
      )
    }

    // Chargement du summary en cours (et aucune stat scoreboard à afficher
    // tout de suite en attendant) : on patiente plutôt que d'afficher un état
    // vide qui se remplirait un instant après — évite un saut visuel.
    if (summaryLoading && hasEspnId) return <StatsSkeleton />

    // ── Priorité 4 : Fallback api-football ──
    const allPeriod = statsData?.statistics?.find(s => s.period === 'ALL')
    const items = allPeriod?.groups?.flatMap(g => g.statisticsItems ?? []) ?? []
    const rows = STAT_KEYS.map(k => items.find(item => item.name === k)).filter(Boolean)

    if (aflLoading && rows.length === 0) return <StatsSkeleton />

    return (
      <div>
        {rows.length > 0 ? (
          <div className="modal__espnStats">
            {rows.map(item => (
              <StatBar
                key={item.name}
                label={STAT_FR[item.name] ?? item.name}
                homeVal={item.home ?? '0'}
                awayVal={item.away ?? '0'}
              />
            ))}
          </div>
        ) : (
          <p className="modal__noEvents">Stats non disponibles</p>
        )}
      </div>
    )
  })()

  return <div>{statsBody}</div>
}

// Cotes du direct (22/11, demande utilisateur) : sorties des stats live pour être affichées AU-DESSUS
// des sous-onglets « Stats live / Stats saison / Historique » de LiveMatchPage.
// 18/11 : cotes via le hook PARTAGÉ useMatchOdds — EXACTEMENT les mêmes chiffres que les cartes.
export function LiveOddsBlock({ match }) {
  const matchOdds = useMatchOdds(match)
  const liveProno = matchOdds && !matchOdds.isFinished ? matchOdds.displayPct : null
  // Prolongations/tirs au but (period ESPN 3/4/5) : un match à élimination directe ne peut pas se
  // terminer sur un nul — LiveProno bascule alors en affichage « Qualification » 2 issues.
  const espnPeriod = getMatchState(match?.id)?.espnPeriod
  const isExtraTimeOrTab = espnPeriod === 3 || espnPeriod === 4 || espnPeriod === 5
  if (!liveProno) return null
  return <LiveProno prono={liveProno} odds={matchOdds?.odds} match={match} isQualification={isExtraTimeOrTab} />
}

// ── Pronostic live façon "côtes bookmaker" ────────────────────────────────
// Barre 1/N/2 recalculée en direct (score, minute, cartons rouges,
// possession, tirs cadrés — voir calcLiveProno) affichée au-dessus des
// stats live pour un aperçu immédiat de "qui est favori maintenant", sans
// attendre le chargement des stats détaillées.
// Pilules "côtes bookmaker" (fond clair, chiffre bordeaux) — retour
// utilisateur après plusieurs itérations de design : fond blanc pour
// trancher sur le thème sombre de l'app (effet "carte de côtes" qui attire
// l'œil), cote décimale plutôt que % (plus proche d'un vrai bookmaker). Le
// liseré/glow bordeaux (pronoIntensity/pronoGlowShadow) n'est appliqué qu'à
// la pilule FAVORITE (pronoFavoriteKey, % le plus haut) — retour
// utilisateur : "la bordure rouge mais que sur la côte la plus basse" — les
// 2 autres restent neutres. Pas d'animation sur les pilules elles-mêmes : le
// point qui pulse (kicker ci-dessus) suffit déjà à signaler "en direct".
function LiveProno({ prono, odds = null, match, isQualification = false }) {
  // `odds` : cotes déjà calculées par useMatchOdds (mêmes chiffres que les cartes, ajustement de marge
  // compris) — sinon conversion directe des % comme avant.
  const oddOf = k => odds?.[k] ?? pronoToOdds(prono[k])
  const homeName = translateTeam(match.homeTeam?.shortName || match.homeTeam?.name || '?')
  const awayName = translateTeam(match.awayTeam?.shortName || match.awayTeam?.name || '?')
  const homeCode = (match.homeTeam?.tla || homeName).slice(0, 3).toUpperCase()
  const awayCode = (match.awayTeam?.tla || awayName).slice(0, 3).toUpperCase()

  // Prolongations/tirs au but : le nul n'est pas une issue possible (voir
  // qualificationOdds, calcProno.js) — 2 pilules "qui se qualifie" au lieu
  // de 3, sa masse redistribuée aux 2 équipes.
  if (isQualification) {
    const qualif = qualificationOdds(prono)
    const favorite = qualif.home >= qualif.away ? 'home' : 'away'
    return (
      <div className="modal__liveProno">
        <div className="modal__liveProno__title">
          <span className="modal__liveProno__dot" />
          Qualification
        </div>
        <div className="modal__liveProno__row">
          <LivePronoPill
            label={homeCode}
            longLabel={homeName}
            value={pronoToOdds(qualif.home)}
            pct={qualif.home}
            isFavorite={favorite === 'home'}
          />
          <LivePronoPill
            label={awayCode}
            longLabel={awayName}
            value={pronoToOdds(qualif.away)}
            pct={qualif.away}
            isFavorite={favorite === 'away'}
          />
        </div>
      </div>
    )
  }

  const favorite = pronoFavoriteKey(prono)
  return (
    <div className="modal__liveProno">
      <div className="modal__liveProno__title">
        <span className="modal__liveProno__dot" />
        Pronostic en direct
      </div>
      <div className="modal__liveProno__row">
        <LivePronoPill
          label={homeCode}
          longLabel={homeName}
          value={oddOf('home')}
          pct={prono.home}
          isFavorite={favorite === 'home'}
        />
        <LivePronoPill label="Nul" value={oddOf('draw')} pct={prono.draw} isFavorite={favorite === 'draw'} />
        <LivePronoPill
          label={awayCode}
          longLabel={awayName}
          value={oddOf('away')}
          pct={prono.away}
          isFavorite={favorite === 'away'}
        />
      </div>
    </div>
  )
}

// ── Cotes d'avant-match (page d'un match à venir) ───────────────────────────
// Mêmes cotes que celles qu'affichaient les cards de l'Accueil avant leur retrait
// (05/11, demande utilisateur : "les cotes ne sont plus que dans la page live,
// remets-les dans la page du match") : vraie cote de marché ESPN quand elle est
// disponible, sinon le modèle interne (calcPronoAdvanced) — exactement la logique
// de MatchPoster.jsx. `fullH2H` = historique COURT (pas l'étendu de l'onglet
// Historique), comme sur les cards : même entrée → même cote.
export function PreMatchProno({ match }) {
  // 18/11 : hook PARTAGÉ useMatchOdds — mêmes cotes que la carte du match (Accueil / page Match).
  const matchOdds = useMatchOdds(match)
  if (!matchOdds || matchOdds.isFinished) return null
  const homeName = translateTeam(match.homeTeam?.shortName || match.homeTeam?.name || '?')
  const awayName = translateTeam(match.awayTeam?.shortName || match.awayTeam?.name || '?')
  const homeCode = (match.homeTeam?.tla || homeName).slice(0, 3).toUpperCase()
  const awayCode = (match.awayTeam?.tla || awayName).slice(0, 3).toUpperCase()
  const pill = (key, label, longLabel) => (
    <LivePronoPill
      label={label}
      longLabel={longLabel}
      value={matchOdds.odds[key]}
      pct={matchOdds.displayPct[key]}
      isFavorite={matchOdds.favorite === key}
    />
  )
  return (
    <div className="modal__liveProno">
      <div className="modal__liveProno__row">
        {pill('home', homeCode, homeName)}
        {pill('draw', 'Nul')}
        {pill('away', awayCode, awayName)}
      </div>
    </div>
  )
}

// `longLabel` / `data-comma` (17/11) : nom en entier et virgule française, affichés seulement par
// le thème « Jaune » (voir theme-sobre.css, :root[data-odds="jaune"]) — les autres thèmes gardent le code.
function LivePronoPill({ label, longLabel, value, pct, isFavorite = false }) {
  const style = isFavorite
    ? {
        borderColor: `rgba(159,30,52,${pronoIntensity(pct)})`,
        boxShadow: pronoGlowShadow(pct),
        backgroundClip: 'border-box',
      }
    : { borderColor: 'transparent' }
  return (
    <div className="modal__liveProno__pill" style={style}>
      <span className="modal__liveProno__pillLabel" data-long={oddsLabel(longLabel || label)}>
        {label}
      </span>
      <span className="modal__liveProno__pillVal has-anim" data-comma={frOdd(value)}>
        <AnimatedOdd value={value} />
      </span>
    </div>
  )
}

// ── Stats saison — agrégées depuis les matchs terminés de la compétition ─────
// Partagé entre LiveMatchPage (sous-onglet "Stats saison") et MatchPage pour
// un match terminé (même sous-onglet). Logique identique à MpSeasonStats
// (MatchPage.jsx, utilisé pour les matchs à venir) mais exportée ici pour
// être réutilisable sans dupliquer le calcul dans LiveMatchPage.
// split: 'all' | 'home' | 'away' (retour utilisateur : comparatif dom/ext)
function calcSeasonTeamStats(teamId, compMatches, split = 'all') {
  const matches = (compMatches ?? []).filter(m => {
    if (m.status !== 'FINISHED') return false
    const isHome = m.homeTeam?.id === teamId
    const isAway = m.awayTeam?.id === teamId
    if (!isHome && !isAway) return false
    if (split === 'home') return isHome
    if (split === 'away') return isAway
    return true
  })
  if (!matches.length) return null
  let wins = 0,
    draws = 0,
    losses = 0,
    gf = 0,
    ga = 0,
    cs = 0,
    btts = 0,
    over25 = 0
  const results = []
  matches.forEach(m => {
    const myHome = m.homeTeam?.id === teamId
    const fs = finalScore(m.score)
    const f = myHome ? fs.home : fs.away
    const a = myHome ? fs.away : fs.home
    if (f == null || a == null) return
    gf += f
    ga += a
    if (a === 0) cs++
    if (f > 0 && a > 0) btts++
    if (f + a >= 3) over25++
    // Aux tirs au but, le score 120min (f/a) est TOUJOURS à égalité : le vrai
    // résultat vient de score.penalties (même convention que FormDiamonds).
    let outcome
    if (
      m.score?.duration === 'PENALTY_SHOOTOUT' &&
      m.score?.penalties?.home != null &&
      m.score?.penalties?.away != null
    ) {
      const myPens = myHome ? m.score.penalties.home : m.score.penalties.away
      const oppPens = myHome ? m.score.penalties.away : m.score.penalties.home
      outcome = myPens > oppPens ? 'W' : 'L'
    } else {
      outcome = f > a ? 'W' : f === a ? 'D' : 'L'
    }
    if (outcome === 'W') {
      wins++
      results.push('W')
    } else if (outcome === 'D') {
      draws++
      results.push('D')
    } else {
      losses++
      results.push('L')
    }
  })
  // ⚠️ BUG CORRIGÉ (voir même correctif dans MatchPage.jsx/calcTeamStats,
  // constat utilisateur : match "Matchs joués" en retard d'1 pour l'Angleterre) :
  // "played" comptait wins+draws+losses, qui exclut un match FINISHED dont le
  // score n'est pas encore pleinement renseigné par FD.org juste après le
  // coup de sifflet. On compte maintenant tous les matchs FINISHED ; les
  // moyennes/% restent calculées sur scoredCount (score connu uniquement).
  const played = matches.length
  const scoredCount = wins + draws + losses
  if (!played) return null

  let streak = 0,
    streakType = null
  for (let i = results.length - 1; i >= 0; i--) {
    if (streakType === null) {
      streakType = results[i]
      streak = 1
    } else if (results[i] === streakType) streak++
    else break
  }

  return {
    played,
    avgFor: scoredCount ? (gf / scoredCount).toFixed(1) : '0.0',
    avgAgainst: scoredCount ? (ga / scoredCount).toFixed(1) : '0.0',
    winPct: scoredCount ? Math.round((wins / scoredCount) * 100) : 0,
    bttsPct: scoredCount ? Math.round((btts / scoredCount) * 100) : 0,
    over25Pct: scoredCount ? Math.round((over25 / scoredCount) * 100) : 0,
    cs,
    streak,
    streakType,
  }
}

export function SeasonStatsTab({ match, compMatches }) {
  const homeId = match?.homeTeam?.id
  const awayId = match?.awayTeam?.id
  // ⚠️ BUG CORRIGÉ (écran noir en ouvrant "Stats saison" sur LiveMatchPage) :
  // ces 2 variables avaient été supprimées par erreur en retirant le calcul
  // de couleurs d'équipe (getMatchTeamColors, plus utilisé pour les barres,
  // voir StatTrack) — mais elles servent aussi à afficher le nom des équipes
  // dans le bloc "Forme récente" plus bas, qui plantait avec un
  // ReferenceError (variable non définie) au lieu de simplement s'afficher.
  const homeName = translateTeam(match?.homeTeam?.shortName || match?.homeTeam?.name || '?')
  const awayName = translateTeam(match?.awayTeam?.shortName || match?.awayTeam?.name || '?')

  // Toggle Global/Domicile/Extérieur (retour utilisateur)
  const [split, setSplit] = useState('all')
  const h = calcSeasonTeamStats(homeId, compMatches, split)
  const a = calcSeasonTeamStats(awayId, compMatches, split)
  const hAll = calcSeasonTeamStats(homeId, compMatches, 'all')
  const aAll = calcSeasonTeamStats(awayId, compMatches, 'all')

  if (!hAll && !aAll) {
    return <p className="modal__noEvents">Stats saison non disponibles</p>
  }

  const streakColor = type => (type === 'W' ? '#4ade80' : type === 'D' ? '#facc15' : '#f87171')
  const streakLabel = s =>
    !s?.streak ? '–' : `${s.streak}${s.streakType === 'W' ? 'V' : s.streakType === 'D' ? 'N' : 'D'}`

  const rows = [
    { label: 'Matchs joués', hv: h?.played, av: a?.played, noCompare: true },
    { label: 'Buts marqués / match', hv: h?.avgFor, av: a?.avgFor },
    { label: 'Buts encaissés / match', hv: h?.avgAgainst, av: a?.avgAgainst },
    { label: '% Victoires', hv: h ? `${h.winPct}%` : null, av: a ? `${a.winPct}%` : null },
    { label: 'Clean sheets', hv: h?.cs, av: a?.cs },
    { label: 'Les 2 équipes marquent %', hv: h ? `${h.bttsPct}%` : null, av: a ? `${a.bttsPct}%` : null },
    { label: '+2.5 buts %', hv: h ? `${h.over25Pct}%` : null, av: a ? `${a.over25Pct}%` : null },
    {
      label: 'Série en cours',
      hv: streakLabel(h),
      av: streakLabel(a),
      noCompare: true,
      homeColor: h ? streakColor(h.streakType) : null,
      awayColor: a ? streakColor(a.streakType) : null,
    },
  ].filter(r => r.hv != null || r.av != null)

  return (
    <div className="modal__espnStats">
      <div className="homeAwayToggle">
        <button
          className={`homeAwayToggle__btn${split === 'all' ? ' homeAwayToggle__btn--active' : ''}`}
          onClick={() => setSplit('all')}
        >
          Global
        </button>
        <button
          className={`homeAwayToggle__btn${split === 'home' ? ' homeAwayToggle__btn--active' : ''}`}
          onClick={() => setSplit('home')}
        >
          Domicile
        </button>
        <button
          className={`homeAwayToggle__btn${split === 'away' ? ' homeAwayToggle__btn--active' : ''}`}
          onClick={() => setSplit('away')}
        >
          Extérieur
        </button>
      </div>

      {rows.map(r => (
        <StatBar
          key={r.label}
          label={r.label}
          homeVal={r.hv ?? '–'}
          awayVal={r.av ?? '–'}
          noCompare={r.noCompare}
          homeColor={r.homeColor}
          awayColor={r.awayColor}
        />
      ))}

      {/* Forme récente — même bloc que l'onglet "Avant-match" (TeamFormTable),
          manquant ici avant : dernier match joué de chaque équipe avec le score,
          W/D/L et la date. */}
      {compMatches?.length > 0 && (
        <div className="pm__section modal__seasonForm">
          <h3 className="pm__sectionTitle">Forme récente</h3>
          <div className="pm__formGrid">
            <div className="pm__formCol">
              <p className="pm__formTeamName">{homeName}</p>
              <TeamFormTable teamId={homeId} compMatches={compMatches} />
            </div>
            <div className="pm__formDivider" />
            <div className="pm__formCol">
              <p className="pm__formTeamName">{awayName}</p>
              <TeamFormTable teamId={awayId} compMatches={compMatches} />
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

// ── Sous-onglets "Stats live" / "Stats saison" — utilisé dans LiveMatchPage
// et MatchPage (match terminé) au sein de l'onglet principal "Statistiques".
// ⚠️ ÉVOLUTION (demande explicite : "met l'onglet historique... dans
// l'onglet statistique... à côté de stat saison") : Historique (confrontations
// passées) était un 4e onglet TOP-LEVEL séparé (Statistiques/Compos/Classement
// /Historique) dans MatchPage.jsx + LiveMatchPage.jsx. Replié ici comme 3e
// sous-onglet, à côté de Stats live/Stats saison — un seul endroit à
// maintenir pour les 3 pages qui l'utilisent (MatchPage avant + après match,
// LiveMatchPage). `showLive`/`showHistorique` permettent à chaque appelant de
// n'afficher que les sous-onglets pertinents (ex: pas de "Stats live" avant
// le coup d'envoi dans MatchPage.jsx, pas de "Historique" tant qu'aucune
// confrontation connue n'est confirmée).
export function StatsSubTabs({
  view,
  onChange,
  showLive = true,
  showSaison = true,
  showHistorique = false,
  showResume = false,
}) {
  return (
    <div className="statsSubTabs">
      {showLive && (
        <button
          className={`statsSubTabs__btn${view === 'live' ? ' statsSubTabs__btn--active' : ''}`}
          onClick={() => onChange('live')}
        >
          Stats live
        </button>
      )}
      {/* Résumé (27/12) : texte du match phrase par phrase (CommentaryTab). */}
      {showResume && (
        <button
          className={`statsSubTabs__btn${view === 'resume' ? ' statsSubTabs__btn--active' : ''}`}
          onClick={() => onChange('resume')}
        >
          Résumé
        </button>
      )}
      {showSaison && (
        <button
          className={`statsSubTabs__btn${view === 'saison' ? ' statsSubTabs__btn--active' : ''}`}
          onClick={() => onChange('saison')}
        >
          Stats saison
        </button>
      )}
      {showHistorique && (
        <button
          className={`statsSubTabs__btn${view === 'historique' ? ' statsSubTabs__btn--active' : ''}`}
          onClick={() => onChange('historique')}
        >
          Historique
        </button>
      )}
    </div>
  )
}

// ── Onglet Compos — api-football (primaire) → ESPN/FIFA (fallback) ────────────

// normName : normalise un nom de joueur pour faire correspondre le buteur
// (liste ESPN scorers) au joueur affiché dans la compo (liste ESPN roster) —
// mêmes deux champs `shortName` d'ESPN, censés être identiques, mais trim +
// lowercase par prudence (espace en trop déjà observé sur au moins un nom
// ESPN réel, ex: "Pedri " avec espace final).
function normName(n) {
  return (n ?? '').trim().toLowerCase()
}

// buildGoalCounts : { "nom normalisé" -> nombre de buts } à partir de la
// liste de buteurs (même provenance ESPN que la compo — voir normName —
// donc correspondance fiable, contrairement à un croisement entre deux
// sources différentes comme pour les remplacements).
function buildGoalCounts(scorers = []) {
  const counts = {}
  for (const s of scorers) {
    // 13/12 (demande utilisateur) : un but contre son camp ne donne pas de ballon au joueur qui
    // l'a marqué, et un tir au but réussi n'est pas un but du match.
    if (s?.ownGoal || s?.shootout) continue
    const key = normName(s?.name)
    if (!key) continue
    counts[key] = (counts[key] ?? 0) + 1
  }
  return counts
}

// liveEspn (16/12) : score ESPN du direct (pages de match en direct) → compo rafraîchie chaque minute
// (remplacements), voir useLiveLineups. À passer seulement là où le déroulement charge déjà ce résumé.
export function ComposTab({ match, dataMatch, compMatches, scorers = [], autoSwitchMs = 0, liveEspn = null }) {
  const isFinished = match?.status === 'FINISHED'
  const { data: liveLineups } = useLiveLineups(liveEspn, !!liveEspn)
  const liveHas = !!liveLineups?.home?.starters?.length && !!liveLineups?.away?.starters?.length
  const isUpcoming = !isFinished

  // dataMatch (optionnel, voir son calcul détaillé dans MatchPage.jsx) : même
  // match, mais avec le vrai id football-data.org résolu quand `match.id` est
  // un id synthétique ESPN (panneau Résultats de l'Accueil) — indispensable
  // pour useFdLineups (appel FD.org direct par id) et pour que le cache Redis
  // partagé (useLineups/useEspnMatchStats/useProbableLineups) soit le MÊME que
  // celui déjà construit ailleurs (Résultats/Programme/cf-worker) pour ce
  // match. Repli sur `match` si non fourni (appelants existants — MatchModal
  // inline sur les cards Accueil, LiveMatchPage.jsx — inchangés, zéro risque).
  const dm = dataMatch ?? match

  // WC 2026 : useLineups gère FIFA API en interne (redis fm:match:) puis ESPN fallback.
  // Pour WC on lance api-football EN PARALLÈLE d'ESPN (ESPN/FIFA souvent vides si hors cron).
  // Pour non-WC, api-football attend qu'ESPN échoue (économie de quota 100 req/jour).
  const isWC = isNationalTeamComp(match)

  // Source 1 : ESPN/FIFA (useLineups essaie FIFA Redis puis ESPN — gère WC en interne)
  // isFinished passé aux deux (voir leurs commentaires) : une fois le match
  // terminé, compo/stats ne changent plus jamais — plus de refetch réseau
  // inutile à chaque réouverture de la modale.
  const { data: espnLineups, isLoading: espnLoading } = useLineups(dm, isFinished)
  const { data: espnMatchData, isLoading: espnMatchLoading } = useEspnMatchStats(dm, isFinished)

  const espnDone = !espnLoading && !espnMatchLoading
  const espnHasData = espnLineups?.home?.starters?.length || espnMatchData?.lineups?.home?.starters?.length

  // Source 2 : football-data.org (via useMatchDetail déjà fetchée — zéro quota)
  // /v4/matches/{id} retourne homeTeam.lineup + awayTeam.lineup + formation
  // ⚠️ Avant, limité aux matchs TERMINÉS (isFinished ? match : null) — or
  // FD.org publie souvent la compo dès le coup d'envoi, pas seulement après.
  // Ce gate privait les matchs EN DIRECT de cette source gratuite (déjà
  // fetchée par useMatchDetail, zéro coût), alors que c'est justement en
  // direct que FIFA (cache lazy, pas toujours peuplé) et ESPN (rosters
  // incomplets pour la CM) peuvent être vides — probable cause du "pas de
  // compo même en direct" : on perdait un filet de sécurité gratuit.
  const { data: fdLineups, isLoading: fdLoading } = useFdLineups(dm)

  // Source 3 : api-football
  // WC : en parallèle (ESPN/FIFA souvent vides sans cron)
  // Non-WC : seulement après échec ESPN (économie quota)
  const espnOrFdHasData = espnHasData || fdLineups?.home?.starters?.length
  const { data: aflLineups, isLoading: aflLoading } = useAflLineups(
    isWC ? match : espnDone && !espnOrFdHasData ? match : null,
  )

  // Source 3a : probables via ESPN (dernier XI connu de chaque équipe).
  // Avant : limité aux matchs pas encore terminés (isUpcoming) — un match déjà
  // fini dont la vraie compo n'a jamais pu être récupérée (FIFA/ESPN/FD.org/
  // api-football tous vides) affichait "Compos non disponibles" au lieu du
  // dernier XI connu, alors que rien n'empêche de l'utiliser aussi après coup
  // (demande explicite : "éviter de rien afficher"). Ne s'affiche de toute
  // façon que si `lineups` (Source 1/2/3) est vide, voir plus bas.
  //
  // ⚠️ BUG CORRIGÉ (constat utilisateur, capture réseau à l'appui : rafale de
  // 429 sur /espn en consultant un seul match) : ce fallback partait AVANT
  // même de savoir si les Sources 1/2/3 avaient quelque chose — jusqu'à 8
  // requêtes ESPN gaspillées (fetchEspnLineup pour home ET away, chacune avec
  // sa propre recherche scoreboard+summary) à CHAQUE ouverture d'un match,
  // même quand la vraie compo était déjà trouvée juste au-dessus. Multiplié
  // par les 2 autres hooks qui font le même genre de résolution (useLineups/
  // useEspnMatchStats), un simple aller-retour sur un match pouvait à lui
  // seul flirter avec le plafond de 60 req/min par IP. On ne déclenche
  // maintenant ce filet de secours qu'une fois les vraies sources RÉELLEMENT
  // épuisées (chargement terminé ET rien trouvé) — résultat final affiché
  // strictement identique (le "probable" n'était de toute façon déjà utilisé
  // que dans ce cas précis), juste plus aucune requête inutile dans le cas
  // (largement majoritaire) où la vraie compo existe.
  const primaryLineupsDone = espnDone && !fdLoading && !aflLoading
  const primaryLineupsHasData = espnOrFdHasData || aflLineups?.home?.starters?.length
  const needsProbable = primaryLineupsDone && !primaryLineupsHasData

  const { data: probableData, isLoading: probableLoading } = useProbableLineups(needsProbable ? dm : null, compMatches)

  // Source 3b : probables via api-football (fallback si ESPN vide) — même
  // changement que Source 3a.
  const { data: aflProbableData, isLoading: aflProbableLoading } = useAflProbableLineups(
    needsProbable ? match : null,
    compMatches,
  )

  const isLoading =
    !liveHas &&
    (espnLoading ||
      espnMatchLoading ||
      (!espnHasData && fdLoading) ||
      (!espnHasData && !fdLineups?.home?.starters?.length && aflLoading) ||
      probableLoading ||
      (!probableData && aflProbableLoading))

  // api-football fournit un `grid` ("ligne:colonne") par titulaire — une
  // coordonnée exacte propre à CE match (jamais périmée), contrairement au
  // champ "poste" d'ESPN/FD.org qui reflète le profil général du joueur et
  // peut être faux (cause des inversions DC/DG constatées). Quand ce grid
  // est complet pour les deux équipes (WC uniquement, où api-football est
  // fetché en parallèle), on le préfère à ESPN pour un placement fiable.
  const gridRe = /^\d+:\d+$/
  const aflGridOk =
    isWC &&
    aflLineups?.home?.starters?.length &&
    aflLineups?.away?.starters?.length &&
    [...aflLineups.home.starters, ...aflLineups.away.starters].every(p => gridRe.test(p.grid ?? ''))

  const lineups = aflGridOk
    ? aflLineups
    : liveHas
      ? liveLineups
      : espnLineups?.home?.starters?.length
        ? espnLineups
        : espnMatchData?.lineups?.home?.starters?.length
          ? espnMatchData.lineups
          : fdLineups?.home?.starters?.length
            ? fdLineups
            : aflLineups?.home?.starters?.length
              ? aflLineups
              : null

  const probSource = probableData ?? aflProbableData ?? null
  // Il faut que LES DEUX équipes aient un XI probable résolu — sinon (ex: le
  // dernier match connu de l'équipe away n'a pas pu être retrouvé), l'ancien
  // fallback `probable.away ?? probable.home` affichait l'équipe home des
  // DEUX côtés (bug rapporté : "Suisse" ou "Maroc" affiché deux fois).
  // Mieux vaut ne rien afficher (→ état "Compos non disponibles" plus bas)
  // que d'afficher une compo fausse.
  const probable =
    !lineups && probSource?.home?.starters?.length && probSource?.away?.starters?.length ? probSource : null

  if (isLoading) {
    return <CompsSkeleton />
  }

  // Enrichit les objets lineup avec les crests du match (non inclus dans l'API ESPN roster)
  const homeCrest = match?.homeTeam?.crest ?? null
  const awayCrest = match?.awayTeam?.crest ?? null
  const withCrest = (obj, crest) => (obj ? { ...obj, crest } : obj)
  // isWC déjà calculé plus haut dans ce composant (voir usage useLineups ci-dessus)

  // Couleurs dynamiques des vraies équipes (même logique anti-collision que le
  // hero) — remplace le rouge fixe pour les deux équipes.
  const { home: pitchHome, away: pitchAway } = getMatchTeamColors(match?.homeTeam?.name, match?.awayTeam?.name)

  if (lineups) {
    // Buts par joueur — uniquement sur une VRAIE compo confirmée (pas sur les
    // "probables" ci-dessous, où on ne sait pas si ce joueur a réellement
    // joué ce match précis).
    const goalCounts = buildGoalCounts(scorers)
    return (
      <div style={{ padding: '8px 0 0' }}>
        <LineupPitch
          home={withCrest(lineups.home, homeCrest)}
          away={withCrest(lineups.away, awayCrest)}
          isCountry={isWC}
          hColor={pitchHome.main}
          aColor={pitchAway.main}
          goals={goalCounts}
          autoSwitchMs={autoSwitchMs}
        />
      </div>
    )
  }

  if (probable) {
    // Compo probable = le XI de DÉPART du dernier match (17/12, demande utilisateur) : aucune trace des
    // remplacements de ce match-là (pastille qui se retourne, flèches, minutes d'entrée/sortie).
    const noSubInfo = p => {
      const c = { ...p }
      delete c.replacedBy
      delete c.subOn
      delete c.subOff
      return c
    }
    const startersOnly = team =>
      team
        ? {
            ...team,
            changes: [],
            starters: (team.starters ?? []).map(noSubInfo),
            subs: (team.subs ?? []).map(noSubInfo),
          }
        : team
    const fmtDate = d => (d ? new Date(d).toLocaleDateString('fr-FR', { day: '2-digit', month: 'short' }) : '')
    const homeFrom = probable.home?.fromMatch
    return (
      <div>
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: '2px',
            padding: '0.45rem 1rem',
            margin: '8px 8px 0',
            background: 'rgba(251,191,36,0.07)',
            border: '1px solid rgba(251,191,36,0.18)',
            borderRadius: '0.6rem',
            fontSize: '0.72rem',
            color: 'rgba(251,191,36,0.85)',
          }}
        >
          <span>⚡ Compositions probables · dernier XI connu</span>
          {homeFrom && (
            <span style={{ fontSize: '0.62rem', opacity: 0.6 }}>Basé sur match du {fmtDate(homeFrom.date)}</span>
          )}
        </div>
        <div style={{ padding: '8px 0 0' }}>
          <LineupPitch
            home={withCrest(startersOnly(probable.home), homeCrest)}
            away={withCrest(startersOnly(probable.away), awayCrest)}
            isCountry={isWC}
            hColor={pitchHome.main}
            aColor={pitchAway.main}
            autoSwitchMs={autoSwitchMs}
          />
        </div>
      </div>
    )
  }

  return (
    <div className="modal__state" style={{ flexDirection: 'column', gap: '6px' }}>
      <span style={{ fontSize: '22px' }}>📋</span>
      <span>Compos non disponibles</span>
      <span style={{ fontSize: '12px', opacity: 0.55 }}>
        {isUpcoming ? "Disponibles ~1h avant le coup d'envoi" : 'Compos non publiées'}
      </span>
    </div>
  )
}

// ── Onglet Classement — classement du championnat en cours ────────────────────
// WC : affiche uniquement le(s) groupe(s) contenant les deux équipes
// Autres : affiche le classement complet

export function ClassementTab({ match, compId }) {
  // Données (classement recalé + forme) : useMatchStandingsData, extrait d'ici le 12/12 et partagé
  // avec la version ordinateur. Voir ce hook pour l'historique (06/12 withServerResults, etc.).
  const { standings, rows: reconciledRows, groups, loading, formMap, formCompMatches } = useMatchStandingsData(compId)

  if (loading) {
    return (
      <div style={{ padding: '4px 0' }}>
        <ClassementSkeleton />
      </div>
    )
  }

  const homeId = match?.homeTeam?.id
  const awayId = match?.awayTeam?.id
  const homeName = match?.homeTeam?.name ?? match?.homeTeam?.shortName ?? ''
  const awayName = match?.awayTeam?.name ?? match?.awayTeam?.shortName ?? ''
  // 05/11 : les 2 équipes du match sont surlignées dans le tableau (fond rouge rosé).
  const highlightTeams = [match?.homeTeam, match?.awayTeam].filter(Boolean)

  // WC → filtrer les groupes contenant les deux équipes
  if (groups.length > 0) {
    // ⚠️ AJOUT (constat utilisateur, 24/07 : "ça affiche que le Groupe A à
    // chaque fois" — persistant même après un rechargement complet, donc pas
    // un simple souci de cache) : la comparaison par ID (homeId/awayId) peut
    // échouer pour une raison qu'un simple bump de cache n'a pas suffi à
    // corriger (ex: `match` sourcé d'un endpoint FD.org dont le `team.id` ne
    // correspond pas exactement à celui de l'endpoint /standings pour un cas
    // qui n'a pas encore été isolé avec certitude). Plutôt que de continuer à
    // deviner la cause exacte, repli sur le NOM d'équipe (fuzzyTeam — même
    // fonction déjà utilisée pour ce type de rapprochement inter-source
    // ailleurs dans l'app, éprouvée toute la Coupe du Monde) dès que la
    // comparaison par ID ne trouve rien — corrige le symptôme quelle que soit
    // la cause exacte de l'écart d'ID.
    const relevantGroups = groups.filter(g => g.table.some(r => r.team?.id === homeId || r.team?.id === awayId))
    const relevantGroupsByName =
      relevantGroups.length > 0
        ? relevantGroups
        : groups.filter(g =>
            g.table.some(r => fuzzyTeam(r.team?.name ?? '', homeName) || fuzzyTeam(r.team?.name ?? '', awayName)),
          )
    const toShow = relevantGroupsByName.length > 0 ? relevantGroupsByName : groups.slice(0, 1)
    return (
      <div style={{ padding: '4px 0' }}>
        {toShow.map(g => (
          <div key={g.name}>
            {toShow.length > 1 && (
              <p
                style={{
                  fontSize: '0.72rem',
                  color: 'rgba(255,255,255,0.45)',
                  marginBottom: '6px',
                  letterSpacing: '0.06em',
                  textTransform: 'uppercase',
                }}
              >
                {formatGroupName(g.name)}
              </p>
            )}
            <StandingsTable
              rows={g.table}
              compact={false}
              formMap={formMap}
              compMatches={formCompMatches}
              qualificationRules={getStandingsRules(compId, { teamCount: g.table.length, groupName: g.name })}
              isCountry={compId === 'WC'}
              highlightTeams={highlightTeams}
              linkComp={compId}
            />
          </div>
        ))}
      </div>
    )
  }

  // Autres championnats → classement complet
  if (standings.length === 0) {
    return <p className="modal__noEvents">Classement non disponible</p>
  }

  return (
    <div style={{ padding: '4px 0' }}>
      <StandingsTable
        rows={reconciledRows}
        formMap={formMap}
        compMatches={formCompMatches}
        qualificationRules={getStandingsRules(compId, { teamCount: standings.length })}
        isCountry={compId === 'WC'}
        highlightTeams={highlightTeams}
        linkComp={compId}
      />
    </div>
  )
}

// (FinishedDetails — ex-section "détails match terminé" combinant buts +
// cartons + remplacements + stats ESPN pour un match FT — et son helper
// EventsSkeleton ont été retirés (10/07 cleanup) : plus aucun call site,
// buts et cartons sont désormais affichés dans le hero (MatchPageHero, voir
// MatchPage.jsx), et les remplacements + stats ont leur propre affichage
// dédié ailleurs (MpMatchStats dans MatchPage.jsx).)

// ── Indicateur de pages (dots) sous les onglets swipables ────────────────────
// Signale visuellement que l'onglet actif fait partie d'un groupe swipable.
export function TabDots({ count, active }) {
  if (!count || count <= 1) return null
  return (
    <div className="tabDots">
      {Array.from({ length: count }).map((_, i) => (
        <span key={i} className={`tabDots__dot${i === active ? ' tabDots__dot--active' : ''}`} />
      ))}
    </div>
  )
}

// ── Section pré-match ────────────────────────────────────────────────────────
// Affichée pour les matchs à venir : prono + forme 5 derniers + H2H

function ResultBadge({ result }) {
  const cls = result === 'W' ? 'pm__badge--w' : result === 'D' ? 'pm__badge--d' : 'pm__badge--l'
  const label = result === 'W' ? 'V' : result === 'D' ? 'N' : 'D'
  return <span className={`pm__badge ${cls}`}>{label}</span>
}

export function TeamFormTable({ teamId, compMatches }) {
  // compMatches (FD.org) est trié du plus ancien au plus récent → slice(-5)
  // garde les 5 derniers, puis reverse() pour afficher le dernier match joué
  // tout en haut (même convention que l'onglet Historique, voir H2HRowsList).
  //
  // ⚠️ BUG CORRIGÉ (constat utilisateur répété pour l'Angleterre, toujours
  // présent après 2 correctifs faits ailleurs dans useTeamForm.js/
  // matchUtils.js) : CE composant est celui RÉELLEMENT affiché à l'écran
  // pour "Forme récente" — mais il avait sa PROPRE logique W/D/L
  // indépendante, jamais branchée sur outcomeForTeam() (matchUtils.js),
  // reconstruite ici directement depuis compMatches plutôt que d'utiliser le
  // formMap déjà corrigé dans useTeamForm.js. Les correctifs précédents
  // n'avaient donc jamais eu d'effet sur ce qui s'affiche réellement.
  // Remplacé par outcomeForTeam() (même fonction, même priorité partout) —
  // un match dont le résultat n'est pas encore déterminable (score pas
  // encore renseigné par FD.org) est maintenant exclu de la liste plutôt que
  // silencieusement affiché comme un match nul "-:-" trompeur.
  // ⚠️ BUG CORRIGÉ (constat utilisateur, 02/10 : Lettonie affichait un match
  // de mars au lieu de ses vrais derniers matchs de Ligue des Nations, fin
  // septembre) : le commentaire ci-dessus ("trié du plus ancien au plus
  // récent") n'est vrai que pour les compétitions sourcées FD.org — pour les
  // 8 compétitions ESPN-only (NL/CAN/COPA/UEL/UECL/TDC/CS/USC), compMatches
  // vient d'une fenêtre glissante jusqu'à 460j fusionnée par chunks triés par
  // PROXIMITÉ avec aujourd'hui (voir api/espn.js, MAX_FETCH_CHUNKS) et non par
  // date — l'ordre réel n'est pas garanti. Même fix que buildFormMap
  // (useTeamForm.js, même jour) : tri explicite par date avant de prendre les
  // 5 derniers, au lieu de faire confiance à l'ordre reçu.
  const matches = (compMatches ?? [])
    .filter(m => m.status === 'FINISHED' && (m.homeTeam?.id === teamId || m.awayTeam?.id === teamId))
    .filter(m => outcomeForTeam(m, teamId) != null)
    .sort((a, b) => Date.parse(a.utcDate) - Date.parse(b.utcDate))
    .slice(-5)
    .reverse()

  if (!matches.length) return <p className="pm__noData">Pas de données</p>

  return (
    <div className="pm__formTable">
      {matches.map((m, i) => {
        const myHome = m.homeTeam?.id === teamId
        const fsRow = finalScore(m.score)
        const hs = fsRow.home ?? '-'
        const as_ = fsRow.away ?? '-'
        const wentToPens = m.score?.duration === 'PENALTY_SHOOTOUT'
        const hp = m.score?.penalties?.home ?? null
        const ap = m.score?.penalties?.away ?? null
        const result = outcomeForTeam(m, teamId)
        const hName = translateTeam(m.homeTeam?.shortName || m.homeTeam?.name || '?')
        const aName = translateTeam(m.awayTeam?.shortName || m.awayTeam?.name || '?')
        const date = new Date(m.utcDate).toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' })
        return (
          <div key={i} className="pm__formRow">
            <ResultBadge result={result} />
            <span className="pm__formMatchup">
              <span className={`pm__formTeam${myHome ? ' pm__formTeam--me' : ''}`}>{hName}</span>
              <span className="pm__formScore">
                <span className="pm__formScoreMain">
                  {hs}:{as_}
                </span>
                {wentToPens && hp != null && ap != null && (
                  <span className="pm__formPens">
                    <span className="pm__formPensLabel">T.A.B</span>
                    <span className="pm__formPensScore">
                      ({hp}-{ap})
                    </span>
                  </span>
                )}
              </span>
              <span className={`pm__formTeam${!myHome ? ' pm__formTeam--me' : ''}`}>{aName}</span>
            </span>
            <span className="pm__formDate">{date}</span>
          </div>
        )
      })}
    </div>
  )
}

// ── Stats saison calculées depuis compMatches ─────────────────────────────
// split: 'all' | 'home' | 'away' (retour utilisateur : comparatif dom/ext)
function calcTeamStats(teamId, compMatches, split = 'all') {
  const matches = (compMatches ?? []).filter(m => {
    if (m.status !== 'FINISHED') return false
    const isHome = m.homeTeam?.id === teamId
    const isAway = m.awayTeam?.id === teamId
    if (!isHome && !isAway) return false
    if (split === 'home') return isHome
    if (split === 'away') return isAway
    return true
  })
  if (!matches.length) return null
  let wins = 0,
    draws = 0,
    losses = 0,
    gf = 0,
    ga = 0,
    cs = 0,
    btts = 0,
    over25 = 0
  const results = []
  matches.forEach(m => {
    const myHome = m.homeTeam?.id === teamId
    const fs = finalScore(m.score)
    const f = myHome ? fs.home : fs.away
    const a = myHome ? fs.away : fs.home
    if (f == null || a == null) return
    gf += f
    ga += a
    if (a === 0) cs++
    if (f > 0 && a > 0) btts++
    if (f + a >= 3) over25++
    // Score 120min (finalScore) : un match décidé aux tirs au but y est
    // TOUJOURS à égalité, le vrai W/D/L vient de score.penalties (sans ça, une
    // victoire aux tab comptait comme un nul dans les stats/série).
    let outcome
    if (m.score?.duration === 'PENALTY_SHOOTOUT') {
      const hp = m.score?.penalties?.home ?? null
      const ap = m.score?.penalties?.away ?? null
      const myPens = hp != null && ap != null ? (myHome ? hp : ap) : null
      const oppPens = hp != null && ap != null ? (myHome ? ap : hp) : null
      outcome =
        myPens != null && oppPens != null
          ? myPens > oppPens
            ? 'W'
            : myPens < oppPens
              ? 'L'
              : 'D'
          : f > a
            ? 'W'
            : f === a
              ? 'D'
              : 'L'
    } else {
      outcome = f > a ? 'W' : f === a ? 'D' : 'L'
    }
    if (outcome === 'W') {
      wins++
      results.push('W')
    } else if (outcome === 'D') {
      draws++
      results.push('D')
    } else {
      losses++
      results.push('L')
    }
  })
  // ⚠️ BUG CORRIGÉ (même correctif que calcTeamStats dans MatchPage.jsx et
  // calcSeasonTeamStats plus haut dans ce fichier — constat utilisateur :
  // "Matchs joués" en retard d'1 pour l'Angleterre) : "played" excluait tout
  // match FINISHED sans score encore pleinement renseigné par FD.org. On
  // compte maintenant tous les matchs FINISHED ; moyennes/% restent sur
  // scoredCount (score connu uniquement) pour ne pas fausser ces stats.
  const played = matches.length
  const scoredCount = wins + draws + losses
  if (!played) return null

  // Série en cours : compte les derniers résultats identiques consécutifs
  let streak = 0,
    streakType = null
  for (let i = results.length - 1; i >= 0; i--) {
    if (streakType === null) {
      streakType = results[i]
      streak = 1
    } else if (results[i] === streakType) streak++
    else break
  }
  const streakLabel = streakType === 'W' ? `${streak}V` : streakType === 'D' ? `${streak}N` : `${streak}D`

  return {
    played,
    wins,
    draws,
    losses,
    gf,
    ga,
    cs,
    avgFor: scoredCount ? (gf / scoredCount).toFixed(1) : '0.0',
    avgAgainst: scoredCount ? (ga / scoredCount).toFixed(1) : '0.0',
    winPct: scoredCount ? Math.round((wins / scoredCount) * 100) : 0,
    bttsPct: scoredCount ? Math.round((btts / scoredCount) * 100) : 0,
    over25Pct: scoredCount ? Math.round((over25 / scoredCount) * 100) : 0,
    streak: streakLabel,
    streakType,
  }
}

function SeasonStatsSection({ homeId, awayId, homeName, awayName, compMatches }) {
  // Toggle Global/Domicile/Extérieur (retour utilisateur)
  const [split, setSplit] = useState('all')
  const h = calcTeamStats(homeId, compMatches, split)
  const a = calcTeamStats(awayId, compMatches, split)
  const hAll = calcTeamStats(homeId, compMatches, 'all')
  const aAll = calcTeamStats(awayId, compMatches, 'all')
  if (!hAll && !aAll) return null

  // Série en cours : losanges colorés (◆ vert=V, jaune=N, rouge=D)
  const streakColor = type => (type === 'W' ? '#4ade80' : type === 'D' ? '#facc15' : '#f87171')
  const makeStreakEl = stats => {
    if (!stats?.streak) return '–'
    const count = parseInt(stats.streak, 10)
    const color = streakColor(stats.streakType)
    return (
      <span style={{ display: 'inline-flex', gap: '3px', alignItems: 'center' }}>
        {Array.from({ length: count }).map((_, i) => (
          <span key={i} style={{ color, fontSize: 'clamp(0.65rem, 3vw, 2.25rem)', lineHeight: 1 }}>
            ◆
          </span>
        ))}
      </span>
    )
  }
  const hStreakEl = makeStreakEl(h)
  const aStreakEl = makeStreakEl(a)

  const rows = [
    { label: 'Matchs joués', hv: h?.played, av: a?.played, higher: true },
    { label: 'Buts marqués / match', hv: h?.avgFor, av: a?.avgFor, higher: true },
    { label: 'Buts encaissés / match', hv: h?.avgAgainst, av: a?.avgAgainst, higher: false },
    {
      label: '% Victoires',
      hv: h ? `${h.winPct}%` : '–',
      av: a ? `${a.winPct}%` : '–',
      hRaw: h?.winPct,
      aRaw: a?.winPct,
      higher: true,
    },
    { label: 'Clean sheets', hv: h?.cs, av: a?.cs, higher: true },
    {
      label: 'Les deux marquent %',
      hv: h ? `${h.bttsPct}%` : '–',
      av: a ? `${a.bttsPct}%` : '–',
      hRaw: h?.bttsPct,
      aRaw: a?.bttsPct,
      higher: true,
    },
    {
      label: '+2.5 buts %',
      hv: h ? `${h.over25Pct}%` : '–',
      av: a ? `${a.over25Pct}%` : '–',
      hRaw: h?.over25Pct,
      aRaw: a?.over25Pct,
      higher: true,
    },
    { label: 'Série en cours', hv: hStreakEl, av: aStreakEl, noCompare: true },
  ]

  return (
    <div className="pm__section">
      <h3 className="pm__sectionTitle">Statistiques saison</h3>
      <div className="pm__statHeader">
        <span className="pm__statTeam">{homeName}</span>
        <span />
        <span className="pm__statTeam pm__statTeam--away">{awayName}</span>
      </div>
      <div className="homeAwayToggle">
        <button
          className={`homeAwayToggle__btn${split === 'all' ? ' homeAwayToggle__btn--active' : ''}`}
          onClick={() => setSplit('all')}
        >
          Global
        </button>
        <button
          className={`homeAwayToggle__btn${split === 'home' ? ' homeAwayToggle__btn--active' : ''}`}
          onClick={() => setSplit('home')}
        >
          Domicile
        </button>
        <button
          className={`homeAwayToggle__btn${split === 'away' ? ' homeAwayToggle__btn--active' : ''}`}
          onClick={() => setSplit('away')}
        >
          Extérieur
        </button>
      </div>
      <div className="pm__statTable">
        {rows.map(({ label, hv, av, hRaw, aRaw, higher, noCompare }) => {
          const hNum = hRaw !== undefined ? hRaw : parseFloat(hv)
          const aNum = hRaw !== undefined ? aRaw : parseFloat(av)
          const hBetter = !noCompare && (higher ? hNum > aNum : hNum < aNum)
          const aBetter = !noCompare && (higher ? aNum > hNum : aNum < hNum)
          return (
            <div key={label} className="pm__statRow">
              <span className={`pm__statVal${hBetter ? ' pm__statVal--better pm__statVal--better--home' : ''}`}>
                {hv ?? '–'}
              </span>
              <span className="pm__statName">{label}</span>
              <span
                className={`pm__statVal pm__statVal--right${aBetter ? ' pm__statVal--better pm__statVal--better--away' : ''}`}
              >
                {av ?? '–'}
              </span>
            </div>
          )
        })}
      </div>
    </div>
  )
}

// H2HTrend ("Évolution du rapport de force", graphique SVG sur l'historique
// H2H) retiré (retour utilisateur : "on comprend rien, ça sert à rien") —
// H2HBilan (victoires/nuls/défaites + barre de domination) et H2HRowsList
// (liste des confrontations) restent, c'était surtout ce petit graphique
// abstrait qui n'était pas clair.

// ── Bilan des confrontations : victoires / nuls / victoires + barre de
//    domination aux couleurs réelles des deux équipes (teamPhotos) ──────────
function H2HBilan({ rows, match, isWC, homeId: homeIdProp }) {
  // ⚠️ `homeIdProp` (02/11, voir le commentaire détaillé sur useH2HRows) :
  // id déjà résolu de façon cohérente avec `rows` par l'appelant — préféré
  // à `match.homeTeam?.id` brut, qui peut vivre dans un espace d'id
  // différent (voir bug corrigé). Repli sur le brut uniquement si jamais
  // un appelant futur n'a pas encore été mis à jour.
  const homeId = homeIdProp ?? match.homeTeam?.id
  let homeWins = 0,
    awayWins = 0,
    draws = 0
  for (const m of rows) {
    const fs = finalScore(m.score)
    if (fs.home == null || fs.away == null) continue
    const pens = m.score?.duration === 'PENALTY_SHOOTOUT' ? m.score?.penalties : null
    let winnerId
    if (pens && pens.home != null && pens.away != null) {
      winnerId = pens.home > pens.away ? m.homeTeam?.id : pens.home < pens.away ? m.awayTeam?.id : null
    } else {
      winnerId = fs.home > fs.away ? m.homeTeam?.id : fs.home < fs.away ? m.awayTeam?.id : null
    }
    if (winnerId == null) draws++
    else if (winnerId === homeId) homeWins++
    else awayWins++
  }
  if (homeWins + awayWins + draws === 0) return null

  const crest = team =>
    team?.crest && (
      <span className="h2h__bilanCrestWrap" data-crest={isWC ? 'country' : 'club'}>
        <img
          src={team.crest}
          alt=""
          className="h2h__bilanCrest"
          data-team={team?.name}
          onError={e => {
            e.currentTarget.style.display = 'none'
          }}
        />
      </span>
    )

  return (
    <div className="h2h__bilan">
      <div className="h2h__bilanGrid">
        <div className="h2h__bilanSide">
          {crest(match.homeTeam)}
          <div className="h2h__bilanWins">{homeWins}</div>
          <div className="h2h__bilanLabel">Victoires</div>
        </div>
        {/* Nuls : label AU-DESSUS, chiffre en bas — le chiffre vient toucher
            la barre de domination (demande utilisateur : "trop haut" quand le
            label était dessous et repoussait le chiffre vers le haut) */}
        <div className="h2h__bilanMid">
          <div className="h2h__bilanLabel">Nuls</div>
          <div className="h2h__bilanDraws">{draws}</div>
        </div>
        <div className="h2h__bilanSide">
          {crest(match.awayTeam)}
          <div className="h2h__bilanWins">{awayWins}</div>
          <div className="h2h__bilanLabel">Victoires</div>
        </div>
      </div>
      {/* Paire de couleurs FIXES (pas la couleur d'équipe) — même logique que
          .statBar__home/.statBar__away (stats live/saison, voir plus bas dans
          ce fichier CSS) : cohérence visuelle entre tous les "qui domine"
          affichés dans l'app, demande utilisateur explicite. */}
      <div className="h2h__domBar">
        {homeWins > 0 && <span className="h2h__domBar--home" style={{ flexGrow: homeWins }} />}
        {draws > 0 && <span className="h2h__domBar--nul" style={{ flexGrow: draws }} />}
        {awayWins > 0 && <span className="h2h__domBar--away" style={{ flexGrow: awayWins }} />}
      </div>
    </div>
  )
}

// ── Hook partagé : calcule les confrontations passées (rows) + état de
// chargement. Appelé au niveau de la page (MatchPage/LiveMatchPage) pour
// piloter à la fois la visibilité du bouton d'onglet "Historique" et le
// contenu affiché (H2HTabContent) sans dupliquer la logique FD.org +
// fallback compMatches à deux endroits.
// delayMs : voir commentaire useH2H (useMatchDetail.js) — MatchPage.jsx et
// LiveMatchPage.jsx passent 6_000 (collision avec useMatchDetail/useMatchInfo
// au même montage), les autres appelants (Accueil) gardent le défaut 0.
// ⚠️ AJOUT `resolveFdMatchId` (26/07, constat utilisateur : "dans Accueil
// t'as que 2 h2h, dans Programme t'as le vrai historique, pour le MÊME
// match, c'est pas normal... si c'est pas la même source met la même que
// celle dans Programme") : match.id est un id ESPN (`espn-PL-...`) pour les
// matchs sourcés ESPN dans Accueil — voir commentaire useH2H
// (useMatchDetail.js). resolveFdMatchId retrouve le VRAI id FD.org du même
// match via compMatches (déjà chargé, aucun appel réseau en plus) et on le
// passe à useH2H, qui peut alors taper le vrai endpoint head2head — Accueil
// obtient exactement le même historique multi-saisons que Programme, au
// lieu du repli compH2H limité à une saison/compétition.
// `looseTeamMatch` (27/07) : voir le commentaire détaillé sur `loose` dans
// resolveFdMatchId (matchUtils.js). Faux par défaut — MatchPoster.jsx et
// MatchDuJourCard.jsx (cards Accueil) appellent ce hook sans ce paramètre,
// donc gardent un comportement strictement inchangé. Seul MatchPage.jsx/
// LiveMatchPage.jsx (page dédiée du match, où le H2H manquant a été
// signalé) le passe à `true`.
// ⚠️ `extendedH2H` (28/08, demande utilisateur : "on relie pas le h2h qu'on
// vient d'ajouter... on a beaucoup plus de match") — extension football-
// data.co.uk (api/h2h.js) réutilisée ici pour la fiche d'UN match précis,
// quand les 2 équipes sont du même championnat. Volontairement PAS activée pour toutes les cards
// (Accueil : MatchDuJourCard.jsx/MatchPoster.jsx, 10-20 en même temps) —
// opt-in, seuls MatchPage.jsx/LiveMatchPage.jsx (page dédiée, 1 seul match à
// la fois) le passent à `true`, même prudence que `looseTeamMatch` déjà en
// place ci-dessous.
export function useH2HRows(match, compMatches, delayMs = 0, { looseTeamMatch = false, extendedH2H = false } = {}) {
  const fdMatchId = resolveFdMatchId(match, compMatches, { loose: looseTeamMatch })
  const { data: h2hMatches, isLoading } = useH2H(match, delayMs, fdMatchId)
  // ⚠️ BUG CORRIGÉ (constat utilisateur, 20/08 : "Historique" absent sur
  // plusieurs matchs à venir de championnats différents — Bilbao-Sevilla,
  // Lens-Auxerre, Everton-Crystal Palace — sans rapport avec les mots
  // génériques déjà traités) : `match?.homeTeam?.id`/`awayTeam?.id` tels
  // quels supposaient l'id déjà dans le bon référentiel FD.org — vrai la
  // plupart du temps pour MatchPage.jsx/LiveMatchPage.jsx (match natif
  // FD.org), SAUF que ces 2 pages réassignent CES MÊMES champs en amont
  // (voir leur `match = useMemo(...)`) avec `resolveFdTeamId(...,
  // { strict: true })` — un choix VOULU là-bas pour la Forme récente/Stats
  // saison (mieux vaut aucune donnée qu'une donnée empruntée à un autre
  // club, voir le commentaire détaillé sur `strict` dans matchUtils.js),
  // mais qui renvoie `null` dès qu'un club n'apparaît PAS ENCORE dans
  // compMatches à cet instant précis — très fréquent tout début de saison,
  // où compMatches est encore peu fourni pour beaucoup de clubs. Un homeId/
  // awayId `null` ici annule TOUT le repli compH2H plus bas, même quand la
  // dédiée FD.org (fdRecent) échoue aussi (429/circuit breaker, voir
  // CLAUDE.md) — double échec silencieux. Recalculé ici séparément, en NON
  // strict (repli sur l'id brut plutôt que null, comportement adapté à UN
  // filtre de fixture par id, pas à une clé de dictionnaire affichée) —
  // découplé de ce que les appelants ont pu faire de leur côté pour un
  // usage différent.
  const homeId = resolveFdTeamId(match?.homeTeam, compMatches, { loose: looseTeamMatch })
  const awayId = resolveFdTeamId(match?.awayTeam, compMatches, { loose: looseTeamMatch })

  // Données FD.org, du plus récent au plus vieux. ⚠️ CORRIGÉ (constat
  // utilisateur : "met en premier les plus récent" — ce n'était pas le cas)
  // : avant, un simple .reverse() supposait que l'API renvoyait déjà les
  // confrontations du plus vieux au plus récent, ce qui n'est pas garanti
  // (non documenté côté football-data.org, et dans les faits pas vérifié
  // dans ce sens). Tri explicite par date décroissante — correct quel que
  // soit l'ordre renvoyé par l'API, plus robuste qu'un .reverse() à l'aveugle.
  // Pas de troncature arbitraire ici : on affiche tout ce que l'API renvoie
  // réellement pour ce duo d'équipes plutôt que de promettre un nombre fixe
  // — football-data.org ne documente pas de garantie sur la profondeur de
  // son historique H2H (parfois 2 confrontations, parfois une dizaine selon
  // les équipes).
  const fdRecent = (h2hMatches ?? [])
    .filter(m => m.status === 'FINISHED')
    .slice()
    .sort((a, b) => new Date(b.utcDate) - new Date(a.utcDate))

  // Fallback : confrontations dans la compétition en cours (si FD.org vide)
  // ⚠️ REVERT (25/07, même jour, constat utilisateur avec capture à l'appui :
  // "Paris-Rennes" affichait des rencontres Brest/Saint-Étienne/Reims sans
  // aucun rapport) : la comparaison par NOM (fuzzyTeam) ajoutée plus tôt
  // aujourd'hui pour contourner le mismatch id ESPN/FD.org (voir useH2H
  // ci-dessus) génère de VRAIS faux positifs — fuzzyTeam matche sur un simple
  // préfixe/mot partagé, beaucoup trop permissif pour des noms de club
  // français qui partagent souvent un mot générique ("Stade Rennais" /
  // "Stade Brestois" → même préfixe "Stade", vérifié en direct). Fiable pour
  // son usage d'origine (noms de PAYS pour le raccord CM/Euro plus haut dans
  // ce fichier, où ce risque de collision n'existe quasiment pas) mais pas
  // pour des noms de club. Un Historique manquant est un moindre mal qu'un
  // Historique FAUX (même principe déjà appliqué dans ce projet — voir
  // CLAUDE.md, retrait de TheSportsDB : "un classement à 5 lignes est
  // trompeur, pire qu'aucun classement"). Retour à la comparaison par id
  // stricte uniquement — les matchs ESPN (Accueil, grands championnats)
  // n'auront simplement pas de repli H2H disponible, comme avant ce jour.
  const compH2H =
    !fdRecent.length && compMatches?.length
      ? compMatches
          .filter(
            m =>
              m.status === 'FINISHED' &&
              ((m.homeTeam?.id === homeId && m.awayTeam?.id === awayId) ||
                (m.homeTeam?.id === awayId && m.awayTeam?.id === homeId)),
          )
          .slice()
          .sort((a, b) => new Date(b.utcDate) - new Date(a.utcDate))
      : []

  // Extension football-data.co.uk (voir commentaire extendedH2H ci-dessus) —
  // même championnat uniquement (fichiers par championnat national, aucune
  // confrontation européenne dedans). Query séparée (queryKey propre),
  // n'affecte jamais useH2H/fdRecent ci-dessus.
  const compCode = match?.competition?.code
  const fdcoukLeague = extendedH2H ? FDCOUK_LEAGUE_FILE[compCode] : null
  const homeShortName = match?.homeTeam?.shortName
  const awayShortName = match?.awayTeam?.shortName
  const homeFdcouk = fdcoukLeague ? toFdcoukName(homeShortName) : null
  const awayFdcouk = fdcoukLeague ? toFdcoukName(awayShortName) : null
  const fdcoukEnabled = !!(fdcoukLeague && homeFdcouk && awayFdcouk)

  const { data: fdcoukMeetings } = useQuery({
    queryKey: ['fdcoukH2H', compCode, homeShortName, awayShortName],
    queryFn: async () => {
      const params = new URLSearchParams({ comp: compCode, home: homeShortName, away: awayShortName })
      const res = await fetch(`/api/h2h?${params.toString()}`)
      if (!res.ok) return []
      const json = await res.json()
      return json.meetings ?? []
    },
    enabled: fdcoukEnabled,
    staleTime: 1000 * 60 * 60 * 24, // 24h — historique de saisons terminées, immuable
    retry: false,
  })

  const usedBase = fdRecent.length ? fdRecent : compH2H
  // `m.home`/`m.away` (noms football-data.co.uk) remis en correspondance
  // avec les VRAIS objets équipe déjà chargés (match.homeTeam/awayTeam,
  // crest+shortName inclus) — H2HRowsList/H2HBilan en ont besoin telles
  // quelles, aucune logique d'affichage à dupliquer pour ces lignes.
  const fdcoukRows = (fdcoukMeetings ?? [])
    .map(m => {
      const literalHomeIsCurrentHome = m.home === homeFdcouk
      const [d, mo, y] = (m.date ?? '').split('/')
      const utcDate = d && mo && y ? `${y}-${mo}-${d}` : null
      if (!utcDate) return null
      return {
        status: 'FINISHED',
        utcDate,
        competition: match?.competition ?? null,
        homeTeam: literalHomeIsCurrentHome ? match.homeTeam : match.awayTeam,
        awayTeam: literalHomeIsCurrentHome ? match.awayTeam : match.homeTeam,
        score: { fullTime: { home: m.homeGoals, away: m.awayGoals } },
      }
    })
    .filter(Boolean)

  // Dédoublonnage : le head2head FD.org (fdRecent) remonte déjà 5-6 saisons
  // pour beaucoup de paires — évite de compter 2x le même match si les 2
  // sources le connaissent (comparaison par jour, jamais 2 confrontations
  // entre les mêmes 2 équipes le même jour).
  const existingDays = new Set(usedBase.map(m => (m.utcDate ? new Date(m.utcDate).toDateString() : null)))
  const dedupedFdcouk = fdcoukRows.filter(m => !existingDays.has(new Date(m.utcDate).toDateString()))

  const baseRows = dedupedFdcouk.length
    ? [...usedBase, ...dedupedFdcouk].sort((a, b) => new Date(b.utcDate) - new Date(a.utcDate))
    : usedBase

  // ⚠️ AJOUT (18/08, demande explicite utilisateur : "l'app devrait le faire
  // automatiquement grâce à l'app et au résultat final... même si personne
  // n'a regardé le match") : plutôt que de dépendre d'un NOUVEL appel
  // football-data.org (rate-limité, voir CLAUDE.md — plusieurs incidents de
  // suspension du compte déjà documentés) pour faire apparaître le match qui
  // vient de se terminer dans l'Historique, on utilise directement le
  // résultat déjà présent dans `match` — déjà chargé pour afficher CETTE
  // page/CETTE card (score final, date, équipes, tout ce dont H2HRowsList a
  // besoin, même forme que fdRecent/compH2H) : ZÉRO requête réseau
  // supplémentaire, fonctionne dès le tout premier visiteur après la fin du
  // match, peu importe si quelqu'un a suivi ce match en direct ou non.
  // Complète les vraies données FD.org/ESPN plutôt que de les remplacer —
  // n'ajoute ce match que s'il n'y figure pas déjà (comparaison par date +
  // paire d'équipes, dans le MÊME espace d'id que homeId/awayId ci-dessus —
  // cohérent quel que soit l'appelant : id FD.org résolu pour MatchPage.jsx,
  // id ESPN brut pour MatchPoster.jsx, jamais de mélange des deux ici).
  const isMatchFinished = match?.status === 'FINISHED' || getMatchState(match?.id)?.ft === true
  const alreadyIncluded = !!(
    homeId != null &&
    awayId != null &&
    match?.utcDate &&
    baseRows.some(
      m =>
        new Date(m.utcDate).toDateString() === new Date(match.utcDate).toDateString() &&
        ((m.homeTeam?.id === homeId && m.awayTeam?.id === awayId) ||
          (m.homeTeam?.id === awayId && m.awayTeam?.id === homeId)),
    )
  )
  const rows = isMatchFinished && homeId != null && awayId != null && !alreadyIncluded ? [match, ...baseRows] : baseRows

  // ⚠️ AJOUT (02/11, bug trouvé via capture d'écran utilisateur : bilan H2H
  // affichant "0 VICTOIRES" pour l'équipe à domicile alors que la liste des
  // confrontations juste en dessous en montre clairement plusieurs) — root
  // cause : H2HBilan/H2HTabContent recalculaient leur PROPRE `homeId` via
  // `match.homeTeam?.id` brut, un id DIFFÉRENT de celui utilisé ci-dessus
  // pour attribuer les équipes aux lignes de `rows` (`homeId`/`awayId`,
  // résolus via `resolveFdTeamId` avec le même `looseTeamMatch` que
  // l'appelant). Les 2 calculs d'id étaient indépendants et pouvaient
  // diverger — `winnerId === homeId` (H2HBilan) comparait alors 2 espaces
  // d'id différents, créant un faux 0-0-tout-pour-l'adversaire silencieux
  // sans qu'aucune ligne individuelle ne soit elle-même fausse (d'où la
  // liste de confrontations correcte juste en dessous du bilan incohérent).
  // On expose ici le `homeId` DÉJÀ résolu et déjà garanti cohérent avec
  // `rows` (même calcul, pas une 2e résolution indépendante) pour que
  // H2HTabContent/H2HBilan l'utilisent au lieu de recalculer le leur.
  return { rows, isLoading, homeId }
}

// Nombre de confrontations affichées avant repli derrière "Voir plus" —
// au-delà, une liste (PSG-OM, Real-Barça...) peut compter des dizaines de
// lignes et devenir interminable à parcourir (demande utilisateur).
const H2H_ROWS_VISIBLE = 5

// ── Liste des confrontations (championnat/date + équipes-score alignés) —
// utilisée par H2HTabContent.
function H2HRowsList({ rows, homeId, isWC }) {
  const [expanded, setExpanded] = useState(false)
  const visibleRows = expanded ? rows : rows.slice(0, H2H_ROWS_VISIBLE)
  const hiddenCount = rows.length - H2H_ROWS_VISIBLE

  const crest = team =>
    team?.crest && (
      <span className="h2h__rowCrestWrap" data-crest={isWC ? 'country' : 'club'}>
        <img
          src={team.crest}
          alt=""
          className="h2h__rowCrest"
          data-team={team?.name}
          onError={e => {
            e.currentTarget.style.display = 'none'
          }}
        />
      </span>
    )

  return (
    <>
      <div className="h2h__list">
        {visibleRows.map((m, i) => {
          const isHomeTeam = m.homeTeam?.id === homeId
          const fsH2H = finalScore(m.score)
          const hs = fsH2H.home ?? '-'
          const as_ = fsH2H.away ?? '-'
          const date = new Date(m.utcDate).toLocaleDateString('fr-FR', {
            day: '2-digit',
            month: '2-digit',
            year: '2-digit',
          })
          const myGoals = isHomeTeam ? hs : as_
          const oppGoals = isHomeTeam ? as_ : hs
          // Score 120min (finalScore) : à égalité par définition si le match est allé aux tab.
          const wentToPens = m.score?.duration === 'PENALTY_SHOOTOUT'
          const hp = m.score?.penalties?.home ?? null
          const ap = m.score?.penalties?.away ?? null
          let result
          if (wentToPens && hp != null && ap != null) {
            const myPens = isHomeTeam ? hp : ap
            const oppPens = isHomeTeam ? ap : hp
            result = myPens > oppPens ? 'W' : myPens < oppPens ? 'L' : 'D'
          } else {
            result = myGoals > oppGoals ? 'W' : myGoals < oppGoals ? 'L' : 'D'
          }
          // Vainqueur de CETTE ligne (surbrillance nom + buts en or)
          const homeWon = result !== 'D' && (result === 'W') === isHomeTeam
          const awayWon = result !== 'D' && !homeWon
          const compLabel = m.competition?.name ?? ''
          // Liseré or à gauche : repère visuel immédiat pour un match allé aux
          // tirs au but, sans avoir à lire le petit texte "tab X-Y" sous le score
          // (demande utilisateur : affichage jugé "brouillon", historique dense
          // à parcourir rapidement — ce repère aide à repérer d'un coup d'œil les
          // confrontations les plus disputées).
          const pensRow = wentToPens && hp != null && ap != null
          return (
            <div key={i} className={`h2h__row${pensRow ? ' h2h__row--pens' : ''}`}>
              {/* Championnat + date — en haut à gauche de la card */}
              <div className="h2h__meta">{compLabel ? `${compLabel} · ${date}` : date}</div>
              {/* Équipes + score alignés sur une seule ligne, score centré */}
              <div className="h2h__lineup">
                <span className="h2h__teamSide">
                  <span className={`h2h__team${homeWon ? ' h2h__team--win' : ''}`}>
                    {translateTeam(m.homeTeam?.shortName || m.homeTeam?.name || '?')}
                  </span>
                  {crest(m.homeTeam)}
                </span>
                <span className="h2h__scoreWrap">
                  <span className="h2h__score">
                    <span className={homeWon ? 'h2h__goal--w' : ''}>{hs}</span>
                    {' – '}
                    <span className={awayWon ? 'h2h__goal--w' : ''}>{as_}</span>
                  </span>
                  {wentToPens && hp != null && ap != null && (
                    <span className="h2h__pens">
                      tab {hp}-{ap}
                    </span>
                  )}
                </span>
                <span className="h2h__teamSide h2h__teamSide--right">
                  {crest(m.awayTeam)}
                  <span className={`h2h__team h2h__team--right${awayWon ? ' h2h__team--win' : ''}`}>
                    {translateTeam(m.awayTeam?.shortName || m.awayTeam?.name || '?')}
                  </span>
                </span>
              </div>
            </div>
          )
        })}
      </div>
      {hiddenCount > 0 && (
        <button type="button" className="h2h__showMore" onClick={() => setExpanded(e => !e)} aria-expanded={expanded}>
          <span>{expanded ? 'Réduire' : `Voir les ${hiddenCount} confrontations précédentes`}</span>
          <span className={`h2h__showMoreIcon${expanded ? ' h2h__showMoreIcon--open' : ''}`}>▾</span>
        </button>
      )}
    </>
  )
}

// ── Contenu de l'onglet "Historique" dédié (MatchPage/LiveMatchPage) — la
// section H2H vivait auparavant dans "Statistiques"/"Avant-match", elle a
// désormais son propre onglet (le libellé de l'onglet fait déjà office de
// titre, pas besoin de le répéter). rows/isLoading viennent de
// useH2HRows(), appelé une seule fois au niveau de la page pour piloter à la
// fois ce contenu ET la visibilité du bouton d'onglet lui-même (masqué tant
// qu'aucune confrontation connue — demande explicite : "si y'en a pas on le
// hide, on affiche pas le bouton").
// ⚠️ AJOUT affichage instantané (27/07, demande explicite utilisateur : "h2h
// arrive direct la première fois sans que ça mette plusieurs secondes") :
// avant, un skeleton plein écran s'affichait pendant TOUTE la durée du
// chargement FD.org (isLoading), même quand `rows` avait déjà des données
// utilisables — useH2HRows (ci-dessus) retombe déjà, SANS aucune requête
// supplémentaire, sur les confrontations de la saison en cours (compH2H,
// dérivé de données déjà chargées pour la forme/le calendrier) dès que le
// vrai historique FD.org n'est pas encore arrivé. Le skeleton masquait donc
// inutilement une donnée déjà disponible et correcte, juste potentiellement
// moins complète que la version finale (qui la remplace dès qu'elle arrive,
// voir useH2HRows : fdRecent prend le dessus sur compH2H une fois chargé).
// Le skeleton ne s'affiche plus que si on n'a VRAIMENT rien à montrer pour
// l'instant (1re visite, aucune donnée en cache) — pas de nouvelle requête,
// juste un meilleur usage de ce qui est déjà en main.
export function H2HTabContent({ match, rows, isLoading, homeId: homeIdProp }) {
  const isWC = isNationalTeamComp(match)
  // ⚠️ `homeIdProp` (02/11, voir le commentaire détaillé sur useH2HRows) :
  // id déjà résolu par useH2HRows, cohérent par construction avec `rows` —
  // préféré à `match.homeTeam?.id` brut (bug corrigé : espace d'id parfois
  // différent). Repli brut gardé pour un appelant qui ne le passerait pas.
  const homeId = homeIdProp ?? match.homeTeam?.id

  if (isLoading && !rows.length) return <H2HSkeleton />
  if (!rows.length) return <p className="modal__noEvents">Aucune confrontation connue entre ces deux équipes</p>

  return (
    <>
      <H2HBilan rows={rows} match={match} isWC={isWC} homeId={homeId} />
      <H2HRowsList rows={rows} homeId={homeId} isWC={isWC} />
      {isLoading && (
        <p className="pm__noData" style={{ marginTop: '8px' }}>
          Historique complet en cours de chargement…
        </p>
      )}
    </>
  )
}

// ── Stats d'un match terminé (api-football) ──────────────────────────────────
const MATCH_STAT_KEYS = [
  { key: 'Ball possession', label: 'Possession', higher: true },
  { key: 'Total shots', label: 'Tirs', higher: true },
  { key: 'Shots on target', label: 'Tirs cadrés', higher: true },
  { key: 'Corner kicks', label: 'Corners', higher: true },
  { key: 'Fouls', label: 'Fautes', higher: false },
  { key: 'Offsides', label: 'Hors-jeux', higher: false },
  { key: 'Yellow Cards', label: 'Cartons jaunes', higher: false },
]

// ── Helpers stats match terminé ───────────────────────────────────────────────

function makeStatRow(label, hv, av, higher) {
  if (hv == null && av == null) return null
  const hvStr = hv != null ? String(hv) : '–'
  const avStr = av != null ? String(av) : '–'
  const hNum = parseFloat(hvStr.replace('%', ''))
  const aNum = parseFloat(avStr.replace('%', ''))
  const hBetter = !isNaN(hNum) && !isNaN(aNum) && (higher ? hNum > aNum : hNum < aNum)
  const aBetter = !isNaN(hNum) && !isNaN(aNum) && (higher ? aNum > hNum : aNum < hNum)
  return { label, hv: hvStr, av: avStr, hBetter, aBetter }
}

// ⚠️ EXPORTÉ (constat utilisateur : "dans résultat y'a pas toutes les stats
// live qu'il y a sur livematchpage") : MatchPage.jsx avait sa PROPRE copie de
// cette fonction (commentaire "mêmes que MatchModal, dupliqués"), mais figée
// à seulement 6 lignes (Possession/Tirs/Tirs cadrés/Corners/Fautes/Hors-jeux)
// pendant que celle-ci était enrichie à 19 lignes (Passes, Tacles,
// Interceptions, Centres, Longs ballons, Dégagements, Tirs contrés, Arrêts,
// Cartons rouges...) — exactement le même jeu de stats que ESPNStats/
// STAT_KEYS ci-dessus, utilisé en LIVE (LiveMatchPage). Résultat : une fois
// le match terminé, ces 13 stats supplémentaires disparaissaient purement à
// l'affichage (la donnée FIFA les avait bien) — pas un vrai manque de
// donnée, juste deux fonctions dupliquées qui avaient divergé dans le temps.
// Exportée ici et IMPORTÉE par MatchPage.jsx (sa copie locale supprimée) :
// une seule source de vérité désormais, plus de risque de re-divergence.
// Convertit les stats FIFA (useFifaStats) en lignes d'affichage
export function fifaStatsToRows(data) {
  if (!data?.home && !data?.away) return []
  const h = data.home ?? {}
  const a = data.away ?? {}
  return [
    makeStatRow('Possession', h.poss != null ? `${h.poss}%` : null, a.poss != null ? `${a.poss}%` : null, true),
    makeStatRow('Tirs', h.shots, a.shots, true),
    makeStatRow('Tirs cadrés', h.shotsOnTarget, a.shotsOnTarget, true),
    makeStatRow('Corners', h.corners, a.corners, true),
    makeStatRow('Passes', h.passes, a.passes, true),
    makeStatRow(
      'Précision passes',
      h.passPct != null ? `${h.passPct}%` : null,
      a.passPct != null ? `${a.passPct}%` : null,
      true,
    ),
    makeStatRow('Tacles', h.tackles, a.tackles, true),
    makeStatRow(
      '% Tacles réussis',
      h.tacklePct != null ? `${h.tacklePct}%` : null,
      a.tacklePct != null ? `${a.tacklePct}%` : null,
      true,
    ),
    makeStatRow('Interceptions', h.interceptions, a.interceptions, true),
    makeStatRow('Centres', h.crosses, a.crosses, true),
    makeStatRow(
      '% Centres réussis',
      h.crossPct != null ? `${h.crossPct}%` : null,
      a.crossPct != null ? `${a.crossPct}%` : null,
      true,
    ),
    makeStatRow('Longs ballons', h.longBalls, a.longBalls, true),
    makeStatRow(
      '% Longs ballons réussis',
      h.longBallPct != null ? `${h.longBallPct}%` : null,
      a.longBallPct != null ? `${a.longBallPct}%` : null,
      true,
    ),
    makeStatRow('Dégagements', h.clearances, a.clearances, true),
    makeStatRow('Tirs contrés', h.blockedShots, a.blockedShots, true),
    makeStatRow('Arrêts', h.saves, a.saves, true),
    makeStatRow('Fautes', h.fouls, a.fouls, false),
    makeStatRow('Hors-jeux', h.offsides, a.offsides, false),
    makeStatRow('Cartons rouges', h.redCards, a.redCards, false),
  ].filter(Boolean)
}

// Convertit les stats api-football (useAflMatchStats) en lignes d'affichage
export function aflStatsToRows(statsData) {
  if (!statsData) return []
  const allPeriod = statsData.statistics?.find(s => s.period === 'ALL')
  const items = allPeriod?.groups?.flatMap(g => g.statisticsItems ?? []) ?? []
  return MATCH_STAT_KEYS.map(({ key, label, higher }) => {
    const item = items.find(i => i.name === key)
    if (!item) return null
    return makeStatRow(label, item.home ?? null, item.away ?? null, higher)
  }).filter(Boolean)
}

export function MatchStatsSection({ match }) {
  const isWC = isNationalTeamComp(match)
  const isFinished = match?.status === 'FINISHED'

  // Source 1 — FIFA (Redis, WC uniquement, one-shot)
  const { data: fifaData, isLoading: fifaLoading } = useFifaStats(isWC ? match : null, isWC, false)

  // Source 2 — ESPN scoreboard → summary (tous les matchs COMP_ESPN, sans Redis)
  const { data: espnData, isLoading: espnLoading } = useEspnMatchStats(match, isFinished)

  // Source 3 — api-football (fallback universel)
  const { data: aflStats, isLoading: aflLoading } = useAflMatchStats(match)

  // ── Buteurs : match.goals (FD.org) ou fetch full match si absent ─────────────
  const needGoalsFetch = !!match?.id && !(match?.goals?.length > 0)
  const { data: fullMatch } = useQuery({
    queryKey: ['matchFull', match?.id],
    queryFn: async () => {
      // ⚠️ fdFetch et NON fetch() brut (04/09) : cet appel était le seul de la
      // page à contourner le wrapper — il n'avait donc ni le timeout de 15s
      // (une requête partie mais jamais revenue laissait la page en
      // chargement indéfini), ni la substitution des écussons basse
      // résolution (voir crestOverrides.js). Découvert en constatant que
      // l'écusson de Monaco restait flou ICI alors qu'il était corrigé dans
      // le classement, qui passe bien par fdFetch.
      const res = await fdFetch(fdUrl(`/api/v4/matches/${match.id}`))
      if (!res.ok) return null
      return res.json()
    },
    enabled: needGoalsFetch,
    staleTime: q => (isFinishedFdSnapshot(q) ? Infinity : 60 * 60_000), // 16/12 : match fini → figé
  })
  const goals = match?.goals?.length ? match.goals : (fullMatch?.goals ?? [])

  const homeName = translateTeam(match.homeTeam?.shortName || match.homeTeam?.name || '?')
  const awayName = translateTeam(match.awayTeam?.shortName || match.awayTeam?.name || '?')

  const fifaRows = fifaStatsToRows(fifaData)
  const espnRows = fifaStatsToRows(espnData?.stats) // même format { poss, shots, … }
  const aflRows = aflStatsToRows(aflStats)
  // Priorité : FIFA → ESPN → api-football
  const rows = fifaRows.length ? fifaRows : espnRows.length ? espnRows : aflRows

  const isLoading = !rows.length && ((isWC && fifaLoading) || espnLoading || aflLoading)

  const { home: hs, away: as_ } = finalScore(match.score)

  return (
    <div className="pm__section">
      <h3 className="pm__sectionTitle">Statistiques du match</h3>
      <div className="pm__statHeader">
        <span className="pm__statTeam">
          {homeName}
          {hs != null ? ` ${hs}` : ''}
        </span>
        <span />
        <span className="pm__statTeam pm__statTeam--away">
          {as_ != null ? `${as_} ` : ''}
          {awayName}
        </span>
      </div>

      {/* Buteurs */}
      {goals.length > 0 && <GoalTimeline goals={goals} homeId={match.homeTeam?.id} />}

      {/* Stats du match */}
      {isLoading ? (
        <PmStatsSkeleton />
      ) : rows.length > 0 ? (
        <div className="pm__statTable">
          {rows.map(({ label, hv, av, hBetter, aBetter }) => (
            <div key={label} className="pm__statRow">
              <span className={`pm__statVal${hBetter ? ' pm__statVal--better pm__statVal--better--home' : ''}`}>
                {hv}
              </span>
              <span className="pm__statName">{label}</span>
              <span
                className={`pm__statVal pm__statVal--right${aBetter ? ' pm__statVal--better pm__statVal--better--away' : ''}`}
              >
                {av}
              </span>
            </div>
          ))}
        </div>
      ) : (
        <p className="pm__noData">Stats non disponibles</p>
      )}
    </div>
  )
}

export function PreMatchSection({ match, compMatches, hideStats = false }) {
  const homeId = match.homeTeam?.id
  const awayId = match.awayTeam?.id
  const homeName = translateTeam(match.homeTeam?.shortName || match.homeTeam?.name || '?')
  const awayName = translateTeam(match.awayTeam?.shortName || match.awayTeam?.name || '?')

  return (
    <div className="pm__wrap">
      {/* Pronostic des fans — masqué si déjà affiché ailleurs (ex: MatchPage
          l'affiche en haut de page, au-dessus de "Stats saison") */}
      {/* Historique des confrontations : déplacé dans son propre onglet
          "Historique" (MatchPage/LiveMatchPage) — voir H2HTabContent. */}

      {/* Stats saison */}
      {!hideStats && compMatches?.length > 0 && (
        <SeasonStatsSection
          homeId={homeId}
          awayId={awayId}
          homeName={homeName}
          awayName={awayName}
          compMatches={compMatches}
        />
      )}

      {/* Forme récente */}
      {compMatches?.length > 0 && (
        <div className="pm__section">
          <h3 className="pm__sectionTitle">Forme récente</h3>
          <div className="pm__formGrid">
            <div className="pm__formCol">
              <p className="pm__formTeamName">{homeName}</p>
              <TeamFormTable teamId={homeId} compMatches={compMatches} isHome={true} />
            </div>
            <div className="pm__formDivider" />
            <div className="pm__formCol">
              <p className="pm__formTeamName">{awayName}</p>
              <TeamFormTable teamId={awayId} compMatches={compMatches} isHome={false} />
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
