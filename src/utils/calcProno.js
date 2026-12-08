import { finalScore, outcomeForTeam } from './matchUtils'
import { blendWithElo } from './elo'

// Force d'une équipe sur sa forme récente (0-3, comme des points/match).
function strength(form) {
  if (!form?.length) return 1.5 // neutre (sur 3 pts max/match)
  const pts = form.reduce((s, r) => s + (r === 'W' ? 3 : r === 'D' ? 1 : 0), 0)
  return pts / form.length
}

// ── Affichage façon "côtes bookmaker" (LiveProno/MatchModal.jsx, poster
// footer/MatchPoster.jsx) — partagé pour ne pas dupliquer la conversion
// dans les deux composants qui l'affichent. ──────────────────────────────

// Marge bookmaker (overround) — retour utilisateur : la somme des 3 cotes
// "justes" (sans marge) semblait toujours tomber près de 10, ce qui ne
// ressemble à aucun vrai bookmaker (ils prennent tous une marge : la somme
// des probabilités implicites 1/cote dépasse 100%, jamais l'inverse). 1.06 =
// overround modéré (marché bas : Pinnacle ~102-104% ; grand public plutôt
// 106-110%) — volontairement discret plutôt que punitif. Appliqué en
// multipliant chaque % par ce facteur avant de convertir en cote : ça
// resserre les 3 cotes uniformément vers le bas, comme un vrai bookmaker.
const BOOKMAKER_MARGIN = 1.06

// % → cote décimale, avec la marge bookmaker ci-dessus. Arrondie à 2
// décimales, jamais sous 1.01 (cote minimale plausible, évite une division
// par une probabilité proche de 0 qui donnerait une cote absurde genre
// 500.00).
export function pronoToOdds(pct) {
  if (!pct || pct <= 0) return 99
  return Math.max(1.01, Math.round((100 / (pct * BOOKMAKER_MARGIN)) * 100) / 100)
}

// Intensité visuelle (0-1) pour le liseré coloré de chaque issue — le
// favori ressort nettement sans qu'aucune issue ne soit totalement
// "éteinte". Plancher relevé à 0.35 (retour utilisateur : "la bordure est
// trop faible") — même l'outsider garde un liseré bien visible, pas un
// filet à peine perceptible. Volontairement plus qu'une simple
// proportionnalité pct/100 : sépare mieux le favori net du reste sur les
// distributions courantes (ex. 52/26/22 → 1/0.47/0.38 plutôt que
// 0.52/0.26/0.22, à peine différenciable).
export function pronoIntensity(pct) {
  return Math.max(0.35, Math.min(1, (pct - 5) / 45))
}

// Glow PERMANENT (pas d'animation clignotante, retour utilisateur : "faut
// que ça trace le contour de la forme, pas que ça clignote") — 3 halos
// superposés (serré/saturé → large/diffus) dont l'opacité suit
// pronoIntensity. Ton "rouge bordeaux" (159,30,52 = #9f1e34), identique à la
// couleur des chiffres de cote — entre le bordeaux trop sombre d'origine
// (#7a1e2e) et le rouge trop clair du tour précédent (#c41e3a), retour
// utilisateur : "un peu trop clair, faut redescendre un peu".
export function pronoGlowShadow(pct) {
  const i = pronoIntensity(pct)
  return (
    `0 0 3px rgba(159,30,52,${(i * 0.7).toFixed(2)}), ` +
    `0 0 ${Math.round(6 + i * 12)}px rgba(159,30,52,${(i * 0.65).toFixed(2)}), ` +
    `0 0 ${Math.round(14 + i * 20)}px rgba(159,30,52,${(i * 0.35).toFixed(2)})`
  )
}

// Détermine l'issue favorite (% le plus haut = cote la plus basse) parmi
// les 3 — utilisé pour n'appliquer le liseré/glow qu'à CETTE pilule
// (retour utilisateur : "la bordure rouge mais que sur la côte la plus
// basse"), les 2 autres pilules restent neutres (pas de liseré coloré).
export function pronoFavoriteKey(prono) {
  if (prono.home >= prono.draw && prono.home >= prono.away) return 'home'
  if (prono.away >= prono.draw) return 'away'
  return 'draw'
}

// ── Qualification (prolongations/tirs au but) ───────────────────────────
// Retour utilisateur : en prolongation, la pilule "Nul" n'a pas de sens — un
// match à élimination directe ne peut PAS se terminer sur un nul (tirs au
// but obligatoires si toujours à égalité après les 120min), donc afficher
// une "cote du nul" pendant cette phase est trompeur. Convertit le 1/N/2 en
// 2 issues "qui se qualifie" : chaque équipe garde sa proba de victoire dans
// le temps réglementaire+prolongations, et la masse du nul (= la partie qui
// partirait aux tirs au but) est redistribuée aux 2 équipes.
// ⚠️ Répartition 50/50 du nul, PAS pondérée par la force des équipes : aucune
// donnée exploitable sur la "compétence aux tirs au but" de chaque équipe
// (série d'anciens tirs au but non trackée par l'app) — la seule hypothèse
// qu'on peut honnêtement défendre sans donnée est un tirage à 50/50, pas une
// estimation inventée. Reste cohérent avec le consensus habituel (les tirs
// au but sont réputés proches d'un coin-flip, même entre équipes de niveaux
// très différents).
export function qualificationOdds(prono) {
  const half = prono.draw / 2
  return { home: prono.home + half, away: prono.away + half }
}

// Convertit 3 poids bruts (home, away, draw) en pourcentages entiers qui
// somment à 100, avec un plancher (5% par défaut) par issue (jamais 0%
// affiché). `floor` réglable — voir BLOWOUT_GOAL_MARGIN plus bas
// (calcLiveProno) pour la raison d'être de ce paramètre.
//
// ⚠️ BUG CORRIGÉ (repéré en implémentant la projection Poisson en direct,
// calcLiveProno : celle-ci peut légitimement produire DEUX issues quasi
// nulles en même temps — ex. équipe menée de 3 buts à 15min de la fin, home
// ET draw proches de 0%, away proche de 100%) : l'ancien "cascade" séquentiel
// (chaque `if` relève l'issue sous le plancher SANS jamais redescendre celle
// qui était déjà au-dessus) ne gérait qu'UNE seule issue sous le plancher à
// la fois. Avec deux issues sous 5% simultanément, le dernier `if` (nul<5)
// forçait nul à 5 et recalculait home = 100 - 5 - away SANS que `away` (resté
// à ~99, jamais réajusté) n'ait cédé de terrain aux deux autres → home
// ressortait NÉGATIF (constaté : -4). Remplacé par une redistribution
// proportionnelle : les issues sous le plancher sont remontées à 5%, le
// déficit total est repris PROPORTIONNELLEMENT sur celle(s) au-dessus (au
// lieu d'une seule variable arbitrairement désignée par l'ordre des `if`) —
// avec 3 issues seulement, au plus 2 peuvent être sous le plancher en même
// temps (sinon leur somme+la 3e ne pourrait pas faire 100), donc une seule
// passe de redistribution suffit toujours mathématiquement.
function distribute(h, a, draw, floor = 5) {
  const total = h + a + draw || 1
  const vals = { home: (h / total) * 100, away: (a / total) * 100, nul: (draw / total) * 100 }
  const FLOOR = floor
  const keys = Object.keys(vals)
  const below = keys.filter(k => vals[k] < FLOOR)
  if (below.length > 0) {
    const above = keys.filter(k => !below.includes(k))
    const deficit = below.reduce((s, k) => s + (FLOOR - vals[k]), 0)
    below.forEach(k => {
      vals[k] = FLOOR
    })
    const aboveSum = above.reduce((s, k) => s + vals[k], 0)
    above.forEach(k => {
      vals[k] = aboveSum > 0 ? vals[k] - deficit * (vals[k] / aboveSum) : vals[k] - deficit / above.length
    })
  }

  let home = Math.round(vals.home)
  let away = Math.round(vals.away)
  let nul = 100 - home - away // absorbe l'arrondi, comme avant

  return { home, draw: nul, away }
}

// ── Correction de surconfiance (backtest utilisateur, PL saison 2024-25,
// 380 matchs) ────────────────────────────────────────────────────────────
// Table de calibration observée (% prédit vs % réel de victoire domicile,
// modèle calcPronoAdvanced) : bien calibré dans la zone médiane (20-50%,
// écarts de 1 à 5 points sur des échantillons de 50-65 matchs — du bruit
// normal), mais biais SYSTÉMATIQUE et cohérent sur plusieurs tranches à
// effectif correct aux extrêmes :
//   10-20% prédit (n=37) → 24.3% réel  (sous-estimé de 10 points)
//   60-70% prédit (n=37) → 51.4% réel  (surestimé de 13 points)
//   70-80% prédit (n=34) → 67.6% réel  (surestimé de 6 points)
// → le modèle pousse ses pronostics trop loin vers les extrêmes (pas assez
// d'incertitude gardée). Correctif standard pour ce type de biais :
// "shrinkage" — ramener chaque pronostic PRÉ-MATCH un peu vers une
// répartition neutre représentative du foot en général, sans supprimer le
// signal, juste moins extrémiste. Appliqué à calcProno/calcPronoAdvanced
// (le prior pré-match) mais PAS à calcLiveProno (son ajustement en direct
// reflète de vraies infos du match en cours — score, cartons... — qui
// justifient légitimement plus de confiance en fin de match, contrairement
// à un pronostic pré-match).
// BASE_RATE = répartition moyenne approximative dom/nul/ext toutes ligues
// confondues, avantage domicile inclus (ordre de grandeur connu, pas une
// valeur mesurée sur CE backtest précis).
// ⚠️ SHRINK choisi par raisonnement à partir de l'ampleur des écarts
// observés ci-dessus, PAS re-testé empiriquement après coup — à vérifier en
// relançant scripts/backtest-prono.mjs après ce changement.
const BASE_RATE = { home: 45, draw: 27, away: 28 }
const SHRINK = 0.18

// ⚠️ BUG CORRIGÉ (repéré en corrigeant le bonus avantage domicile ci-dessous
// dans rawFormProno — un premier test avec neutralVenue montrait encore
// home > away malgré la désactivation du bonus d'entrée) : BASE_RATE
// lui-même encode un avantage domicile général (45% dom. vs 28% ext., moyenne
// tous championnats confondus) — le shrink final tirait donc TOUJOURS vers un
// résultat favorable au domicile, même à input parfaitement symétrique, pour
// TOUTE compétition (y compris WC/EC/CAN/COPA à terrain neutre). NEUTRAL_
// BASE_RATE retire cet avantage en répartissant également la masse domicile/
// extérieur (45+28)/2, en gardant le nul identique — utilisé à la place pour
// les compétitions à terrain neutre (voir isNeutralVenueComp, matchUtils.js).
const NEUTRAL_BASE_RATE = {
  home: (BASE_RATE.home + BASE_RATE.away) / 2,
  draw: BASE_RATE.draw,
  away: (BASE_RATE.home + BASE_RATE.away) / 2,
}

function shrinkTowardBase(p, neutralVenue = false) {
  const base = neutralVenue ? NEUTRAL_BASE_RATE : BASE_RATE
  const home = p.home * (1 - SHRINK) + base.home * SHRINK
  const draw = p.draw * (1 - SHRINK) + base.draw * SHRINK
  const away = p.away * (1 - SHRINK) + base.away * SHRINK
  return distribute(home, away, draw)
}

// Version NON shrunk (avant rapprochement vers BASE_RATE) du modèle "forme
// récente" — extraite de calcProno() pour être réutilisable telle quelle
// dans le repli H2H complet ci-dessous (calcPronoAdvanced), qui a besoin de
// mélanger ce prior AVANT le shrink final (le shrink ne doit s'appliquer
// qu'UNE FOIS, sur le résultat déjà mélangé — sinon la base rate serait
// appliquée deux fois et le pronostic s'aplatirait trop vers le neutre).
// Comportement de calcProno() lui-même strictement inchangé pour tout
// appelant qui ne passe pas neutralVenue.
//
// ⚠️ BUG CORRIGÉ (constat utilisateur : "es-tu sûr que c'est la bonne logique
// pour vraiment TOUS les matchs ?") : le bonus "avantage domicile" (+0.4)
// s'appliquait aveuglément, y compris pour Coupe du Monde/Euro/CAN/Copa
// America — des compétitions à hôte UNIQUE où l'immense majorité des matchs
// se jouent sur terrain neutre pour LES DEUX équipes (aucun vrai avantage
// domicile entre, par ex., l'Argentine et la France à un quart de finale au
// Mexique — seul le·s pays hôte·s bénéficie·nt d'un vrai avantage sur SES
// propres matchs, cas non géré ici faute de donnée fiable de lieu de match
// dans l'app). La Ligue des Nations (NL) n'est PAS concernée : sa phase de
// groupes se joue en vrai domicile/extérieur classique, seule la finale à 4
// est à hôte neutre — voir isNeutralVenueComp() dans matchUtils.js.
function rawFormProno(homeForm, awayForm, opts = {}) {
  const { neutralVenue = false } = opts
  const h = strength(homeForm) + (neutralVenue ? 0 : 0.4) // avantage domicile ~+0.4 pt, nul sur terrain neutre
  const a = strength(awayForm)

  // Poids du nul — retour utilisateur (match en direct 1-0, l'équipe qui perd
  // avait une cote de victoire PLUS BASSE que le nul, jugé pas logique) :
  // avec une constante fixe (1.5), le nul s'écrasait mécaniquement dès que les
  // DEUX équipes étaient en bonne forme (h et a élevés), alors que rien dans
  // la réalité du foot ne justifie ça — deux équipes fortes et globalement
  // proches en niveau (cas Argentine/Angleterre, toutes deux en grande forme)
  // font AU MOINS aussi souvent match nul que deux équipes moyennes, sinon
  // plus (stat foot connue : plus deux équipes sont proches, plus le nul est
  // probable, indépendamment de leur niveau absolu). Le nul doit donc suivre
  // le niveau moyen des deux équipes (avg), pas rester figé, et rester
  // pénalisé seulement quand l'écart entre elles (gap) se creuse.
  // Calibré pour retomber quasiment sur l'ancienne constante (1.5) dans le cas
  // neutre (h=1.9, a=1.5, aucune forme connue) — seul le comportement aux
  // extrêmes (deux équipes fortes et proches) change réellement.
  // ⚠️ Coefficients choisis par raisonnement, PAS backtestés empiriquement —
  // voir scripts/backtest-prono.mjs pour vérifier/affiner sur de vrais résultats.
  const avg = (h + a) / 2
  const gap = Math.abs(h - a)
  const drawWeight = Math.max(0.6, 1.5 * (avg / 1.7) - gap * 0.4)

  return distribute(h, a, drawWeight)
}

/**
 * calcProno — modèle DE BASE (forme récente V/N/D uniquement), gardé tel
 * quel comme filet de sécurité : utilisé quand on n'a pas assez de données
 * saison pour le modèle avancé (calcPronoAdvanced, plus bas) — ex. tout
 * début de phase de groupes d'un Mondial, championnat qui débute.
 *
 * @param {string[]} homeForm  ex: ['W','D','L','W','W']
 * @param {string[]} awayForm  ex: ['L','W','W','D','L']
 * @param {{ neutralVenue?: boolean }} [opts]
 *   neutralVenue : désactive le bonus avantage domicile (+0.4, ET le biais
 *   domicile de BASE_RATE au shrink final) — à passer pour WC/EC/CAN/COPA
 *   (voir isNeutralVenueComp, matchUtils.js).
 * @returns {{ home: number, draw: number, away: number }}  entiers %, somme = 100
 */
export function calcProno(homeForm, awayForm, opts = {}) {
  return shrinkTowardBase(rawFormProno(homeForm, awayForm, opts), opts.neutralVenue)
}

// ── Modèle avancé : buts marqués/encaissés (Poisson) + confrontations
// directes ────────────────────────────────────────────────────────────────
// Retour utilisateur : le modèle "forme récente (V/N/D)" seul n'était pas
// assez précis. Deux améliorations, SANS aucun appel réseau supplémentaire
// (budget API déjà serré, voir CLAUDE.md) — tout est calculé à partir de
// compMatches, déjà chargé pour l'onglet "Forme récente" (useTeamForm) :
//
// 1. Force d'attaque/défense de chaque équipe (buts marqués/encaissés sur
//    toute la saison dispo, domicile/extérieur séparés) comparée à la
//    moyenne du championnat, puis distribution de Poisson sur les buts
//    probables de chaque équipe — modèle standard en analyse football,
//    nettement plus fiable qu'un simple comptage V/N/D des 5 derniers matchs
//    (qui ignore l'écart de buts ET la force de l'adversaire affronté).
// 2. Confrontations directes déjà présentes dans compMatches (même
//    compétition/saison) : léger bonus à l'équipe qui les a gagnées.
//    L'historique H2H complet (toutes saisons confondues) existe déjà pour
//    la fiche d'un match précis (useH2H, endpoint FD.org dédié) mais n'est
//    PAS rappelé ici : un appel API par card affichée sur l'Accueil (10-20
//    en même temps) dépasserait vite le budget global (7 req/min, voir
//    api/football.js) — seules les données déjà en mémoire sont utilisées.
//
// Retombe automatiquement sur calcProno() (forme récente) si l'une des deux
// équipes n'a pas assez de matchs joués cette saison pour un calcul fiable.

const MIN_TEAM_SPLITS = 2 // matchs mini par équipe à domicile ET à l'extérieur
// Exporté : réutilisé par useTeamForm.js pour déclencher le repli saison
// précédente (source unique du seuil, pas de duplication du chiffre 10).
export const MIN_LEAGUE_GAMES = 10 // matchs mini dispo pour une moyenne de championnat fiable
const MAX_GOALS_GRID = 8 // buts max simulés par équipe (au-delà, probabilité négligeable)
const H2H_WEIGHT_PER_MATCH = 0.08 // poids d'une confrontation directe dans le mix final
// ⚠️ RELEVÉ de 0.3 à 0.4 (demande utilisateur explicite, conscient du compromis :
// le backtest avec l'ancien plafond montrait déjà que le H2H bouge peu la
// prédiction — voir commentaire RATIO_SHRINK_K plus bas, "67.7%→68.5%"). Choix
// assumé : avec le plafond précédent, une paire d'équipes avec BEAUCOUP de
// confrontations passées (10+, ex. gros clubs qui se recroisent chaque saison
// en championnat + coupes) n'était pas mieux traitée qu'une paire avec 4
// confrontations seulement — les deux tombaient sur le même plafond de 30%. À
// 0.4, l'échantillon continue de peser un peu plus jusqu'à 5 confrontations
// (0.08 × 5 = 0.4) au lieu de plafonner dès 4 (0.08 × 4 = 0.32 > 0.3) — reste
// un correctif, jamais le facteur dominant (le modèle buts marqués/encaissés
// garde toujours au moins 60% du poids final). À revalider avec
// scripts/backtest-prono.mjs si la calibration se dégrade en pratique.
const H2H_WEIGHT_MAX = 0.4

function poissonPmf(lambda, k) {
  let fact = 1
  for (let i = 2; i <= k; i++) fact *= i
  return (Math.exp(-lambda) * Math.pow(lambda, k)) / fact
}

// Grille de Poisson (buts dom. × buts ext., indépendants) → fractions 1/N/2.
function poissonOutcomes(lambdaHome, lambdaAway) {
  let home = 0,
    draw = 0,
    away = 0
  for (let i = 0; i <= MAX_GOALS_GRID; i++) {
    const pi = poissonPmf(lambdaHome, i)
    for (let j = 0; j <= MAX_GOALS_GRID; j++) {
      const p = pi * poissonPmf(lambdaAway, j)
      if (i > j) home += p
      else if (i < j) away += p
      else draw += p
    }
  }
  const total = home + draw + away || 1 // normalise la queue tronquée au-delà de MAX_GOALS_GRID
  return { home: home / total, draw: draw / total, away: away / total }
}

// Buts marqués/encaissés par équipe (domicile/extérieur séparés) + moyennes
// du championnat, à partir des matchs FINISHED de compMatches.
function buildGoalModel(compMatches) {
  const per = {}
  let leagueHomeGoals = 0,
    leagueAwayGoals = 0,
    counted = 0

  ;(compMatches ?? []).forEach(m => {
    if (m.status !== 'FINISHED') return
    const fs = finalScore(m.score)
    if (fs.home == null || fs.away == null) return
    const hid = m.homeTeam?.id,
      aid = m.awayTeam?.id
    if (hid == null || aid == null) return

    per[hid] ??= { hFor: 0, hAgainst: 0, hCount: 0, aFor: 0, aAgainst: 0, aCount: 0 }
    per[aid] ??= { hFor: 0, hAgainst: 0, hCount: 0, aFor: 0, aAgainst: 0, aCount: 0 }

    per[hid].hFor += fs.home
    per[hid].hAgainst += fs.away
    per[hid].hCount++
    per[aid].aFor += fs.away
    per[aid].aAgainst += fs.home
    per[aid].aCount++

    leagueHomeGoals += fs.home
    leagueAwayGoals += fs.away
    counted++
  })

  if (counted < MIN_LEAGUE_GAMES) return null
  return { per, leagueAvgHome: leagueHomeGoals / counted, leagueAvgAway: leagueAwayGoals / counted }
}

// ⚠️ CACHE AJOUTÉ (02/11, constat utilisateur Pronos.jsx : "j'arrive même
// plus à revenir dans Accueil [...] gros problème d'optimisation [...] avec
// tous les matchs") — root cause confirmée par lecture du code : Pronos.jsx
// (et Accueil/MatchPoster) appellent calcPronoAdvanced UNE FOIS PAR MATCH
// AFFICHÉ, qui appelle buildGoalModel(compMatches) — un balayage COMPLET de
// toute la saison de la compétition (souvent 300-400+ matchs). Pour une
// compétition qui affiche N matchs dans la liste (jusqu'à plusieurs dizaines
// sur une fenêtre de 7 jours × 16 compétitions), le MÊME balayage de saison
// était refait N FOIS pour un résultat strictement IDENTIQUE à chaque fois
// (buildGoalModel ne dépend que de `compMatches`, jamais du match précis) —
// un gaspillage pur, proportionnel au nombre de lignes affichées, recalculé
// en plus à CHAQUE poll (toutes les 15-30s pour les compétitions ESPN
// sporadiques, voir useTeamForm.js) même quand l'utilisateur ne fait que
// regarder la page sans rien cliquer.
// Mise en cache par RÉFÉRENCE du tableau `compMatches` (WeakMap) : le même
// tableau (même référence) donne désormais le même résultat SANS refaire le
// balayage — et comme ce tableau garde la MÊME référence tant que les
// données de CETTE compétition précise n'ont pas réellement été refetchées
// (voir useTeamFormMulti/useLowerDivisionStatsMulti : `byComp[code] =
// results[i]?.data`, assigné depuis react-query, stable hors refetch —
// même principe déjà exploité par le comparateur React.memo de
// MatchPredictRow), le cache s'invalide tout seul, naturellement, dès qu'un
// vrai nouveau résultat arrive — jamais de donnée périmée servie par erreur.
// Transparent pour TOUS les appelants existants (Accueil, MatchPoster,
// Pronos) : aucune signature changée, juste le point d'entrée interne
// `buildGoalModel` remplacé par cette version cachée dans calcPronoAdvanced/
// getGoalExpectancy ci-dessous.
const goalModelCache = new WeakMap()
function buildGoalModelCached(compMatches) {
  if (!compMatches) return null
  if (goalModelCache.has(compMatches)) return goalModelCache.get(compMatches)
  const model = buildGoalModel(compMatches)
  goalModelCache.set(compMatches, model)
  return model
}

// Même principe pour directMeetings (confrontations directes) : au lieu de
// rebalayer TOUTE la saison à CHAQUE match pour n'en extraire que les
// quelques confrontations entre 2 équipes précises, un INDEX (paire
// d'équipes → liste de leurs matchs) est construit UNE SEULE FOIS par
// tableau `compMatches` (même cache par référence, WeakMap), puis chaque
// appel ne fait plus qu'une lecture O(1) dans cet index suivie d'un petit
// comptage sur une poignée de matchs (jamais toute la saison).
const h2hIndexCache = new WeakMap()
function pairKey(idA, idB) {
  const a = String(idA),
    b = String(idB)
  return a < b ? `${a}_${b}` : `${b}_${a}`
}
function buildH2HIndex(compMatches) {
  const index = new Map()
  ;(compMatches ?? []).forEach(m => {
    if (m.status !== 'FINISHED') return
    const hid = m.homeTeam?.id,
      aid = m.awayTeam?.id
    if (hid == null || aid == null) return
    const key = pairKey(hid, aid)
    if (!index.has(key)) index.set(key, [])
    index.get(key).push(m)
  })
  return index
}
function getH2HIndex(compMatches) {
  if (!compMatches) return new Map()
  if (h2hIndexCache.has(compMatches)) return h2hIndexCache.get(compMatches)
  const index = buildH2HIndex(compMatches)
  h2hIndexCache.set(compMatches, index)
  return index
}

function clampLambda(l) {
  if (!Number.isFinite(l) || l <= 0) return 1
  return Math.min(5, Math.max(0.15, l)) // évite les extrêmes irréalistes sur petit échantillon
}

// ⚠️ Shrinkage des ratios attaque/défense vers 1.0 (équipe moyenne du
// championnat), proportionnel à l'échantillon dispo — DIAGNOSTIQUÉ via
// scripts/backtest-prono.mjs (mode debug) sur PL/PD/FL1 saison 2025/26
// (constat utilisateur : cote "extérieur gagne" 50%+ trop confiante) :
//   - le biais est DÉJÀ présent dans le Poisson brut, avant tout mélange H2H
//     (H2H ne bouge quasi rien : 67.7%→68.5% sur PL) → pas la cause.
//   - l'échantillon moyen (~9 matchs dom./ext. par équipe à ce stade de
//     saison) n'est PAS anormalement petit (bien au-dessus du plancher
//     MIN_TEAM_SPLITS=2) → un simple relèvement de ce plancher n'aurait rien
//     corrigé, vérifié avant d'y toucher plutôt que deviné.
// Cause réelle : attackHome/defenseHome/attackAway/defenseAway sont des
// ratios "buts observés / moyenne ligue" pris tels quels, puis MULTIPLIÉS
// entre eux dans lambda — sur un échantillon de quelques matchs, le bruit
// d'échantillonnage sur chaque ratio (les buts sont des événements Poisson
// rares, la variance reste élevée même à 9 matchs) se compose au lieu de se
// moyenner, ce qui produit un lambda final bien plus extrême que ce que les
// vraies forces des équipes justifient. Le shrink de sortie existant
// (SHRINK=0.18, voir shrinkTowardBase) intervient trop tard dans le pipeline
// pour corriger ça : il aplatit UNIFORMÉMENT la distribution finale, sans
// rapport avec la fiabilité de CHAQUE ratio individuel qui a produit lambda.
// Correctif : ramener chaque ratio vers 1.0 (équipe moyenne) à hauteur de
// n/(n+RATIO_SHRINK_K) — avec n matchs réels, seul n/(n+K) du signal brut est
// gardé, le reste retombe sur le neutre. K=8 : ~53% de confiance à 9 matchs
// (notre échantillon moyen observé), ~65% à 15, quasi 100% à 40+ (fin de
// saison, l'estimation redevient fiable). Appliqué symétriquement aux 4
// ratios (pas seulement "extérieur") : le biais n'a aucune raison structurelle
// de se limiter à l'issue extérieure, juste plus visible sur cette tranche
// dans notre échantillon de diagnostic.
// ⚠️ K=8 choisi par raisonnement (même ordre de grandeur que
// MIN_LEAGUE_GAMES=10), PAS encore re-testé empiriquement après ce
// changement — à vérifier en relançant scripts/backtest-prono.mjs.
const RATIO_SHRINK_K = 8
// ⚠️ AJOUT param `k` optionnel (02/08, voir computeLambdasWithPromotion plus
// bas) : K par défaut inchangé (RATIO_SHRINK_K) pour tout appelant existant —
// permet à un futur appelant de fournir un K différent (plus prudent) sans
// dupliquer cette fonction.
function shrinkRatio(ratio, n, k = RATIO_SHRINK_K) {
  const w = n / (n + k)
  return 1 + (ratio - 1) * w
}

// Buts attendus (λ) pour chaque équipe à partir de sa force d'attaque/
// défense relative à la moyenne du championnat (modèle attaque×défense
// classique, ex. Dixon-Coles simplifié).
function computeLambdas(goalModel, homeId, awayId) {
  const home = goalModel.per[homeId]
  const away = goalModel.per[awayId]
  if (!home || !away || home.hCount < MIN_TEAM_SPLITS || away.aCount < MIN_TEAM_SPLITS) return null

  const { leagueAvgHome, leagueAvgAway } = goalModel
  const attackHome = shrinkRatio(home.hFor / home.hCount / leagueAvgHome, home.hCount)
  const defenseHome = shrinkRatio(home.hAgainst / home.hCount / leagueAvgAway, home.hCount)
  const attackAway = shrinkRatio(away.aFor / away.aCount / leagueAvgAway, away.aCount)
  const defenseAway = shrinkRatio(away.aAgainst / away.aCount / leagueAvgHome, away.aCount)

  return {
    lambdaHome: clampLambda(attackHome * defenseAway * leagueAvgHome),
    lambdaAway: clampLambda(attackAway * defenseHome * leagueAvgAway),
  }
}

// ── Repli "club promu" : stats de SA division d'origine ─────────────────
// Demande utilisateur (02/08, cas concret Hull City — promu en Premier
// League, aucun match PL la saison passée) : "calculer les côtes par
// rapport à la saison dernière... même pour les équipes promues, sans
// l'afficher dans l'app, et dès que la saison en cours a commencé on
// s'appuie plus sur elle". Le repli "saison précédente" déjà existant
// (isLastSeason, useTeamForm.js) ne peut PAS aider ici par construction :
// il cherche la saison passée de LA MÊME compétition (PL), et un promu n'y
// a simplement jamais joué — peu importe à quel point ce repli est fiabilisé
// par ailleurs. Ce repli-ci va chercher les stats de SA vraie division
// d'origine (LOWER_DIVISION_FD_CODE, competitions.js — ex. Championship pour
// un promu PL) — fourni par l'appelant via `lowerDivMatches` (déjà chargé,
// voir useLowerDivisionStats, useMatchs.js, un seul fetch par compétition,
// jamais par carte).
// ⚠️ Shrink BEAUCOUP plus fort (LOWER_DIV_SHRINK_K=20 vs RATIO_SHRINK_K=8) :
// le niveau d'une division inférieure ne se transpose pas tel quel à la
// division du dessus — un promu qui a survolé sa D2 finit statistiquement
// très souvent dans le bas de tableau la saison suivante (vérité
// footballistique connue, pas une donnée mesurée sur ce projet). Le ratio
// D2 brut du club pèse donc de moins en moins vite (vs les vraies stats D1
// d'un club déjà établi) à mesure que l'échantillon grandit — mais reste
// strictement mieux qu'un neutre plat identique pour tous les promus, qui
// ignorerait même l'écart RELATIF entre un promu qui a dominé sa D2 et un
// promu qui s'est maintenu de justesse.
// ⚠️ N'entre en jeu QUE pour l'équipe (home et/ou away) qui manque
// spécifiquement du modèle principal (goalModel) — si les DEUX équipes ont
// déjà assez de matchs dans compMatches, computeLambdas() (ci-dessus) réussit
// déjà tout seul et cette fonction n'est jamais appelée (voir
// calcPronoAdvanced). Fonction séparée et NON appelée par computeLambdas
// lui-même : zéro risque de régression sur son comportement existant (50
// tests déjà en place) ni sur les appelants qui ne fournissent pas
// `lowerDivMatches` (Pronos.jsx, calcLiveProno sans ce param).
const LOWER_DIV_SHRINK_K = 20

function computeLambdasWithPromotion(goalModel, homeId, awayId, lowerDivMatches) {
  const mainHome = goalModel.per[homeId]
  const mainAway = goalModel.per[awayId]
  const homeOk = mainHome && mainHome.hCount >= MIN_TEAM_SPLITS
  const awayOk = mainAway && mainAway.aCount >= MIN_TEAM_SPLITS
  if (homeOk && awayOk) return null // computeLambdas() aurait déjà réussi seul

  if (!lowerDivMatches?.length) return null
  const lowerModel = buildGoalModel(lowerDivMatches)
  if (!lowerModel) return null

  const { leagueAvgHome, leagueAvgAway } = goalModel

  let attackHome, defenseHome
  if (homeOk) {
    attackHome = shrinkRatio(mainHome.hFor / mainHome.hCount / leagueAvgHome, mainHome.hCount)
    defenseHome = shrinkRatio(mainHome.hAgainst / mainHome.hCount / leagueAvgAway, mainHome.hCount)
  } else {
    const lower = lowerModel.per[homeId]
    if (!lower || lower.hCount < MIN_TEAM_SPLITS) return null
    attackHome = shrinkRatio(lower.hFor / lower.hCount / lowerModel.leagueAvgHome, lower.hCount, LOWER_DIV_SHRINK_K)
    defenseHome = shrinkRatio(
      lower.hAgainst / lower.hCount / lowerModel.leagueAvgAway,
      lower.hCount,
      LOWER_DIV_SHRINK_K,
    )
  }

  let attackAway, defenseAway
  if (awayOk) {
    attackAway = shrinkRatio(mainAway.aFor / mainAway.aCount / leagueAvgAway, mainAway.aCount)
    defenseAway = shrinkRatio(mainAway.aAgainst / mainAway.aCount / leagueAvgHome, mainAway.aCount)
  } else {
    const lower = lowerModel.per[awayId]
    if (!lower || lower.aCount < MIN_TEAM_SPLITS) return null
    attackAway = shrinkRatio(lower.aFor / lower.aCount / lowerModel.leagueAvgAway, lower.aCount, LOWER_DIV_SHRINK_K)
    defenseAway = shrinkRatio(
      lower.aAgainst / lower.aCount / lowerModel.leagueAvgHome,
      lower.aCount,
      LOWER_DIV_SHRINK_K,
    )
  }

  return {
    lambdaHome: clampLambda(attackHome * defenseAway * leagueAvgHome),
    lambdaAway: clampLambda(attackAway * defenseHome * leagueAvgAway),
  }
}

// ── Marchés dérivés — PLUS AUCUN APPELANT DANS L'APP depuis le 02/09 ─────
// Ces 6 fonctions (getGoalExpectancy, bttsProbability, scoreExactProbabilities,
// goalMarginProbabilities, teamGoalsOverProbability, scorerOddsPct) avaient
// été écrites POUR la page "Mes Paris", supprimée le 02/09 (décision produit :
// simulation de paris hors du périmètre stats/live/notifs de l'app). Elles ne
// sont plus appelées que par calcProno.test.js.
// Volontairement CONSERVÉES plutôt que supprimées avec le reste : ce sont des
// calculs de probabilité purs (Poisson), entièrement couverts par les tests,
// sans aucun lien avec l'habillage "paris" — directement réutilisables si les
// groupes Pronos gagnent un jour des pronostics à points (score exact, BTTS,
// écart de buts). Aucun coût sur le bundle livré : exports ESM non appelés,
// donc éliminés au tree-shaking par Rollup/Vite.
// ── Contexte d'origine (conservé) ────────────────────────────────────────
// Retour utilisateur (Mes Paris, comparaison avec Betclic/Winamax) : demande
// de marchés supplémentaires que ceux déjà affichés (1N2 seul). Deux ajoutés,
// tous deux calculés à partir de données/modèle RÉELS déjà en place ici —
// aucun chiffre inventé (voir CLAUDE.md) :
//  - Double chance (1X/12/X2) : simple recombinaison de home/draw/away déjà
//    calculés (réel ESPN ou repli calcPronoAdvanced).
//  - BTTS (les 2 équipes marquent) : a besoin des λ (buts espérés) du modèle
//    Poisson, jusqu'ici gardés internes à calcPronoAdvanced — exposés ici
//    séparément pour être réutilisables (mêmes buildGoalModel/computeLambdas
//    que calcPronoAdvanced, aucune duplication de logique).
//
// getGoalExpectancy : renvoie null si les données saison sont insuffisantes
// (même seuils que calcPronoAdvanced, MIN_LEAGUE_GAMES/MIN_TEAM_SPLITS) — dans
// ce cas, aucun marché BTTS n'est affiché plutôt qu'une valeur devinée
// (même logique que "Total buts" côté ESPN, voir useMatchDetail.js).
export function getGoalExpectancy(homeId, awayId, compMatches, opts = {}) {
  if (homeId == null || awayId == null) return null
  const goalModel = buildGoalModelCached(compMatches)
  if (!goalModel) return null
  return (
    computeLambdas(goalModel, homeId, awayId) ??
    computeLambdasWithPromotion(goalModel, homeId, awayId, opts.lowerDivMatches)
  )
}

// P(BTTS=Oui) à partir des λ — buts des 2 équipes toujours modélisés comme
// des variables de Poisson indépendantes dans tout ce fichier (même
// hypothèse que poissonOutcomes ci-dessus, pas une nouvelle approximation) :
// P(BTTS=Non) = P(dom.=0) + P(ext.=0) - P(dom.=0)×P(ext.=0) (union de 2
// événements, dont l'intersection "aucune équipe ne marque" est retirée une
// fois pour ne pas être comptée deux fois). Retourne un %, même échelle que
// calcPronoAdvanced (0-100) pour être réutilisable telle quelle avec
// pronoToOdds().
export function bttsProbability(lambdaHome, lambdaAway) {
  if (!Number.isFinite(lambdaHome) || !Number.isFinite(lambdaAway)) return null
  const pNoHome = Math.exp(-lambdaHome)
  const pNoAway = Math.exp(-lambdaAway)
  const pBttsNo = pNoHome + pNoAway - pNoHome * pNoAway
  return Math.max(0, Math.min(100, (1 - pBttsNo) * 100))
}

// Score exact — probabilité de 9 scores usuels (mêmes 9 que Betclic : la
// grille complète (0-8 buts × 0-8 buts) existe déjà en interne (poissonPmf)
// mais l'afficher EN ENTIER (81 cases) serait illisible sur mobile ; ces 9
// scores couvrent déjà la quasi-totalité de la masse de probabilité pour un
// match "normal" (0 à 2 buts par équipe). Retourne un % par score (0-100),
// même échelle que pronoToOdds().
const SCORE_EXACT_GRID = [
  [1, 0],
  [0, 0],
  [0, 1],
  [2, 0],
  [1, 1],
  [0, 2],
  [2, 1],
  [2, 2],
  [1, 2],
]
export function scoreExactProbabilities(lambdaHome, lambdaAway) {
  if (!Number.isFinite(lambdaHome) || !Number.isFinite(lambdaAway)) return null
  return SCORE_EXACT_GRID.map(([h, a]) => ({
    home: h,
    away: a,
    pct: poissonPmf(lambdaHome, h) * poissonPmf(lambdaAway, a) * 100,
  }))
}

// Écart de buts — 3 tranches (au lieu des 6-8 lignes fines d'un vrai
// bookmaker, volontairement simplifié pour rester lisible sur une page de
// paris fictifs) : match serré (écart de 0 ou 1 but, n'importe quelle
// équipe), ou l'une des 2 équipes qui l'emporte avec 2 buts d'écart ou plus.
// Même grille Poisson (dom. × ext.) que poissonOutcomes ci-dessus, juste
// regroupée différemment (par écart plutôt que par issue 1N2).
export function goalMarginProbabilities(lambdaHome, lambdaAway, maxGoals = MAX_GOALS_GRID) {
  if (!Number.isFinite(lambdaHome) || !Number.isFinite(lambdaAway)) return null
  let close = 0,
    homeBig = 0,
    awayBig = 0
  for (let i = 0; i <= maxGoals; i++) {
    const pi = poissonPmf(lambdaHome, i)
    for (let j = 0; j <= maxGoals; j++) {
      const p = pi * poissonPmf(lambdaAway, j)
      const diff = i - j
      if (Math.abs(diff) <= 1) close += p
      else if (diff >= 2) homeBig += p
      else awayBig += p
    }
  }
  const total = close + homeBig + awayBig || 1 // normalise la queue tronquée au-delà de maxGoals
  return { close: (close / total) * 100, homeBig: (homeBig / total) * 100, awayBig: (awayBig / total) * 100 }
}

// Total buts d'UNE équipe (marginal, indépendant de l'adversaire) — P(buts
// équipe > ligne), ligne demi-entière (0.5/1.5/2.5...) puisque les buts sont
// des entiers. P(X > k+0.5) = 1 - Σ_{i=0}^{k} pmf(λ,i) — complémentaire de la
// fonction de répartition Poisson jusqu'à la ligne.
export function teamGoalsOverProbability(lambda, line) {
  if (!Number.isFinite(lambda)) return null
  const k = Math.floor(line)
  let cumulative = 0
  for (let i = 0; i <= k; i++) cumulative += poissonPmf(lambda, i)
  return Math.max(0, Math.min(100, (1 - cumulative) * 100))
}

// ── Buteur (Mes Paris) — cote "marque à un moment du match", à partir du
// vrai taux buts/matchs joués de la saison en cours (football-data.org, voir
// useScorers.js — confirmé en pratique : goals/playedMatches/team.id bien
// présents dans la réponse réelle de l'API). PAS la forme récente (série de
// matchs sans marquer) : confirmée non disponible nulle part dans l'app
// (aucune agrégation but-par-match par joueur, une tentative a déjà échoué —
// voir Classement.jsx) — volontairement absente ici plutôt que devinée.
//
// Même principe de shrinkage que shrinkRatio plus haut (petit échantillon
// ramené vers une moyenne) — mais ici la moyenne de référence (leagueAvgRate)
// est calculée directement à partir de la VRAIE liste de buteurs déjà
// récupérée pour cette compétition, jamais une constante choisie à
// l'avance : un joueur avec 1 seul match joué (ex. tout début de saison)
// n'obtient donc pas une cote absurde juste parce qu'il a marqué son seul
// but disputé. K réutilisé identique à RATIO_SHRINK_K (buts d'équipe) par
// cohérence — pas recalibré spécifiquement pour la variance but/joueur
// (plus rare, probablement plus bruitée qu'un score d'équipe), à vérifier
// à l'usage comme le reste des K de ce fichier.
export function scorerOddsPct(scorer, allScorers) {
  if (!scorer || !(scorer.goals >= 0) || !(scorer.playedMatches > 0)) return null
  const valid = (allScorers ?? []).filter(s => s.playedMatches > 0 && s.goals != null)
  if (!valid.length) return null
  const totalGoals = valid.reduce((s, x) => s + x.goals, 0)
  const totalMatches = valid.reduce((s, x) => s + x.playedMatches, 0)
  if (totalMatches <= 0) return null
  const leagueAvgRate = totalGoals / totalMatches
  if (leagueAvgRate <= 0) return null
  const rawRate = scorer.goals / scorer.playedMatches
  const w = scorer.playedMatches / (scorer.playedMatches + RATIO_SHRINK_K)
  const shrunkRate = Math.max(0.01, (1 + (rawRate / leagueAvgRate - 1) * w) * leagueAvgRate)
  return Math.max(0, Math.min(100, (1 - Math.exp(-shrunkRate)) * 100))
}

// Confrontations directes déjà présentes dans compMatches (gratuit, aucun
// appel réseau) — utilisées comme léger correctif, pas comme source
// principale (échantillon quasi toujours petit : 0 à quelques matchs).
function directMeetings(compMatches, homeId, awayId) {
  // ⚠️ OPTIMISÉ (voir getH2HIndex ci-dessus) : au lieu de rebalayer TOUTE la
  // saison à chaque appel, une seule lecture O(1) dans l'index déjà construit
  // (et caché) pour ce tableau `compMatches`, suivie d'un comptage sur
  // seulement les quelques matchs de CETTE paire précise — résultat
  // strictement identique à l'ancien balayage complet, juste beaucoup moins
  // de travail répété pour l'obtenir.
  const relevant = getH2HIndex(compMatches).get(pairKey(homeId, awayId)) ?? []
  let hWins = 0,
    aWins = 0,
    draws = 0,
    count = 0
  relevant.forEach(m => {
    const outcome = outcomeForTeam(m, homeId)
    if (!outcome) return
    count++
    if (outcome === 'W') hWins++
    else if (outcome === 'L') aWins++
    else draws++
  })
  return { count, hWins, aWins, draws }
}

/**
 * calcPronoAdvanced — buts marqués/encaissés saison (Poisson) + léger
 * correctif confrontations directes. Retombe sur calcProno() (forme
 * récente) si les données saison sont insuffisantes pour être fiables.
 *
 * @param {string|number} homeId
 * @param {string|number} awayId
 * @param {object[]} compMatches   matchs de la compétition (useTeamForm)
 * @param {string[]} homeForm      fallback si pas assez de données saison
 * @param {string[]} awayForm      fallback si pas assez de données saison
 * @param {{ fullH2H?: object[], debug?: boolean }} [opts]
 *   fullH2H : confrontations directes TOUTES compétitions/saisons confondues
 *   (voir useH2H/useH2HRows, déjà chargées sur la fiche d'un match précis
 *   pour l'onglet Historique — aucun appel réseau en plus ici). Plus riche
 *   que le H2H "gratuit" tiré de compMatches (limité à la saison en cours de
 *   CETTE compétition) : utilisée à la place quand fournie et non vide, y
 *   compris comme repli en tout début de saison quand compMatches n'a pas
 *   encore assez de matchs pour le modèle buts marqués/encaissés (voir plus
 *   bas). Volontairement PAS utilisée dans les listes de plusieurs matchs à
 *   la fois (Pronos.jsx, cards Accueil) : useH2H appelle un endpoint FD.org
 *   PAR match — un appel par carte affichée dépasserait vite le budget
 *   partagé (7 req/min, voir api/football.js).
 *   debug : si true, ajoute une clé _debug au résultat avec le détail
 *   couche par couche (Poisson brut → après H2H → après shrink) — UNIQUEMENT
 *   pour scripts/backtest-prono.mjs (diagnostiquer LAQUELLE des 3 couches
 *   cause un biais de calibration observé, plutôt que deviner). Aucun
 *   appelant de l'app ne passe ce flag → comportement de production
 *   strictement inchangé (la clé _debug est juste ignorée par les
 *   appelants qui ne la lisent pas).
 *   neutralVenue : désactive le bonus avantage domicile dans le REPLI forme
 *   récente (voir rawFormProno) — pour WC/EC/CAN/COPA (isNeutralVenueComp,
 *   matchUtils.js). Le modèle buts marqués/encaissés (Poisson, ci-dessous)
 *   n'a volontairement PAS besoin du même traitement : il calcule déjà
 *   leagueAvgHome/leagueAvgAway à partir des VRAIS matchs de CETTE
 *   compétition (compMatches) — sur un tournoi à hôte neutre, ces deux
 *   moyennes se rejoignent naturellement d'elles-mêmes (aucun avantage
 *   domicile réel dans les données), rien à corriger artificiellement là.
 *   Seul le repli (utilisé tôt dans un tournoi, avant assez de matchs pour
 *   le modèle buts) applique un bonus FIXE non dérivé des données — c'est
 *   uniquement CE bonus-là qu'il faut neutraliser.
 */
// opts.elo (19/11) : probabilités Elo du match (src/utils/elo.js, matchEloProbs) — mélangées au
// résultat (ELO_WEIGHT, validé par scripts/backtest-elo.mjs). Absent → comportement inchangé.
export function calcPronoAdvanced(homeId, awayId, compMatches, homeForm, awayForm, opts = {}) {
  const res = calcPronoAdvancedBase(homeId, awayId, compMatches, homeForm, awayForm, opts)
  if (!opts.elo) return res
  const out = blendWithElo(res, opts.elo)
  if (res._debug) out._debug = res._debug
  return out
}

function calcPronoAdvancedBase(homeId, awayId, compMatches, homeForm, awayForm, opts = {}) {
  const { fullH2H, debug, neutralVenue, lowerDivMatches } = opts

  // Repli enrichi : pas (encore) assez de données saison pour le modèle buts
  // marqués/encaissés (ex. tout début de saison, compMatches quasi vide) —
  // si un historique de confrontations complet est fourni, mieux vaut s'en
  // servir qu'un neutre plat identique pour tous les matchs. Même barème de
  // poids que le correctif H2H du modèle avancé plus bas (H2H_WEIGHT_*),
  // mélangé au prior "forme récente" (rawFormProno, PAS encore shrunk — le
  // shrink final s'applique une seule fois, sur le résultat déjà mélangé).
  const fallback = () => {
    if (homeId != null && awayId != null && fullH2H?.length) {
      const h2h = directMeetings(fullH2H, homeId, awayId)
      if (h2h.count > 0) {
        const raw = rawFormProno(homeForm, awayForm, { neutralVenue })
        const w = Math.min(H2H_WEIGHT_MAX, h2h.count * H2H_WEIGHT_PER_MATCH)
        const home = raw.home * (1 - w) + (h2h.hWins / h2h.count) * 100 * w
        const draw = raw.draw * (1 - w) + (h2h.draws / h2h.count) * 100 * w
        const away = raw.away * (1 - w) + (h2h.aWins / h2h.count) * 100 * w
        const result = shrinkTowardBase(distribute(home, away, draw), neutralVenue)
        if (debug) result._debug = { path: 'fallback-h2h', h2hCount: h2h.count }
        return result
      }
    }
    const result = calcProno(homeForm, awayForm, { neutralVenue })
    if (debug) result._debug = { path: 'fallback-base' }
    return result
  }
  if (homeId == null || awayId == null) return fallback()

  const goalModel = buildGoalModelCached(compMatches)
  if (!goalModel) return fallback()

  // opts.lowerDivMatches absent pour tout appelant existant (Pronos.jsx,
  // etc.) → computeLambdasWithPromotion renvoie toujours null (pas de
  // lowerDivMatches) et ce chemin ne change RIEN à leur comportement.
  const lambdas =
    computeLambdas(goalModel, homeId, awayId) ?? computeLambdasWithPromotion(goalModel, homeId, awayId, lowerDivMatches)
  if (!lambdas) return fallback()

  const poisson = poissonOutcomes(lambdas.lambdaHome, lambdas.lambdaAway)
  // H2H complet (fullH2H) préféré s'il est fourni et non vide — sinon repli
  // sur compMatches (comportement identique à avant pour tout appelant qui
  // ne passe pas fullH2H, ex. Pronos.jsx/Accueil).
  const h2h = directMeetings(fullH2H?.length ? fullH2H : compMatches, homeId, awayId)

  let home = poisson.home,
    draw = poisson.draw,
    away = poisson.away
  if (h2h.count > 0) {
    const w = Math.min(H2H_WEIGHT_MAX, h2h.count * H2H_WEIGHT_PER_MATCH)
    const h2hHome = h2h.hWins / h2h.count
    const h2hDraw = h2h.draws / h2h.count
    const h2hAway = h2h.aWins / h2h.count
    home = home * (1 - w) + h2hHome * w
    draw = draw * (1 - w) + h2hDraw * w
    away = away * (1 - w) + h2hAway * w
  }

  const result = shrinkTowardBase(distribute(home * 100, away * 100, draw * 100), neutralVenue)
  if (debug) {
    result._debug = {
      path: 'poisson',
      poisson: { home: poisson.home * 100, draw: poisson.draw * 100, away: poisson.away * 100 },
      afterH2H: { home: home * 100, draw: draw * 100, away: away * 100 },
      h2hCount: h2h.count,
      homeAwaySplits: { hCount: goalModel.per[homeId]?.hCount, aCount: goalModel.per[awayId]?.aCount },
    }
  }
  return result
}

// calcMinute() (matchUtils.js) ne renvoie jamais un nombre brut — toujours
// une string formatée ("45+2'") ou un des labels spéciaux documentés ici.
// On en extrait une minute approximative utilisable pour calcLiveProno.
function parseMinuteValue(minute) {
  if (minute == null) return 0
  if (typeof minute === 'number') return minute
  if (minute === 'Débute') return 0
  if (minute === 'Retardé') return 0 // coup d'envoi retardé (06/12) : pas commencé
  if (minute === 'MT') return 45
  if (minute === 'Pause') return 90 // pause avant prolongations
  if (minute === 'Prolongation') return 105
  if (minute === 'TAB') return 120
  const m = /^(\d+)/.exec(minute)
  return m ? parseInt(m[1], 10) : 45 // fallback neutre si format inconnu
}

// ── Temps additionnel en fin de match ("90+X'"/"120+X'") ───────────────────
// Retour utilisateur (10/09, "à partir de la 90..." — sous-entend que la 90e
// minute ne devrait pas déjà être un point d'arrêt) : parseMinuteValue()
// ci-dessus ne retient QUE la base ("90") de "90+3'" (regex générique) — le
// "+X" est ignoré. Résultat mesuré (voir calcLiveProno, `remaining`) :
// `remaining` tombe à 0 (traité comme la fin du match) dès que l'affichage
// passe à "90'", et reste FIGÉ tout le reste du vrai temps additionnel (3 à
// 8min en pratique) jusqu'au coup de sifflet — un saut brutal plutôt qu'une
// continuité. Cas symétrique en fin de prolongations ("120+X'"). Volontairement
// PAS "105+X'" (fin de la 1ère mi-temps de prolongation, simple pause avant la
// 2e — pas une fin de match, `min > 90` bascule déjà correctement sur
// totalDuration=120 dans ce cas, remaining reste légitimement non nul).
// STOPPAGE_BUFFER : le vrai total de temps additionnel n'est jamais connu à
// l'avance côté données dispo ici — valeur choisie par raisonnement (moyenne
// courante observée ces dernières saisons, hors cas extrêmes rallongés par
// VAR/blessures), pas mesurée : sert uniquement à étaler la fin de la
// projection sur une fenêtre réaliste au lieu de la figer instantanément.
// ⚠️ "90'" pile (sans "+X" encore affiché, un tout petit instant de
// transition) est traité comme "90+0" — pas seulement "90+X'" — sinon la
// bascule producsait un aller-retour absurde (remaining tombe à 0 pile à
// "90'", PUIS remonte franchement à "90+1'" dès que le buffer s'applique de
// nouveau juste après) au lieu d'une vraie continuité.
const STOPPAGE_BUFFER = 8
function endOfMatchStoppage(minute) {
  const m = typeof minute === 'string' ? /^(90|120)(?:\+(\d+))?(?:'|$)/.exec(minute) : null
  return m ? { base: parseInt(m[1], 10), extra: m[2] ? parseInt(m[2], 10) : 0 } : null
}

// ── Projection Poisson en direct ────────────────────────────────────────
// Retour utilisateur (bug réel : France favorite pré-match, menée 0-3 par
// l'Angleterre — cote nul 6,74 MAIS cote victoire France 3,37, la victoire
// ressortait plus probable que le nul, ce qui est structurellement
// impossible) : l'ancien "now" de calcLiveProno (formule de verrouillage
// ad-hoc, +3pts par but d'écart au-delà du 1er) mélangée linéairement avec
// le pronostic pré-match ne respectait aucune contrainte réelle. Remplacé
// par une vraie projection Poisson : mêmes buts espérés (λ) que le modèle
// pré-match, mis à l'échelle du temps restant, combinés au score actuel —
// un calcul de probabilité, pas une formule inventée. Une projection Poisson
// ne peut par nature pas produire une victoire plus probable qu'un nul pour
// l'équipe menée sur des λ réalistes (gagner demande de combler l'écart ET
// de le dépasser d'un but, toujours au moins aussi rare) — le bug signalé
// disparaît par construction, pas par un correctif appliqué après coup.

// P(victoire dom./nul/victoire ext.) à partir d'un écart de buts déjà
// acquis (diff = buts dom. - buts ext. au moment T) et des buts encore
// espérés de chaque équipe jusqu'à la fin (lambdaHome/lambdaAway, DÉJÀ mis à
// l'échelle du temps restant par l'appelant) — même grille Poisson que
// poissonOutcomes(), décalée de `diff` plutôt que comparée à 0.
function poissonOutcomesFromDiff(lambdaHome, lambdaAway, diff) {
  let home = 0,
    draw = 0,
    away = 0
  for (let i = 0; i <= MAX_GOALS_GRID; i++) {
    const pi = poissonPmf(lambdaHome, i)
    for (let j = 0; j <= MAX_GOALS_GRID; j++) {
      const p = pi * poissonPmf(lambdaAway, j)
      const finalDiff = diff + i - j
      if (finalDiff > 0) home += p
      else if (finalDiff < 0) away += p
      else draw += p
    }
  }
  const total = home + draw + away || 1
  return { home: home / total, draw: draw / total, away: away / total }
}

// Buts totaux/match plausibles (plage large, pas une valeur unique
// "correcte") — bornes de recherche pour fitLambdasToPreMatch ci-dessous,
// pas une moyenne appliquée aveuglément à tous les matchs.
const FIT_TOTAL_GOALS_MIN = 1.2
const FIT_TOTAL_GOALS_MAX = 4.5

// Retrouve une paire (λh, λa) de Poisson qui reproduit fidèlement un
// pronostic pré-match déjà calculé (`pre`, home/draw/away en %) — PAS une
// nouvelle prédiction : la même, juste reformulée en taux de buts espérés
// pour pouvoir être projetée dans le temps restant (poissonOutcomesFromDiff
// ci-dessus a besoin de λ, pas de %). Utilisée uniquement quand on n'a pas
// de VRAIES stats buts marqués/encaissés saison (goalModel indisponible,
// voir calcLiveProno) — sinon on utilise directement les λ mesurés.
// Recherche à 2 paramètres par bissections imbriquées :
//  - le total de buts (λh+λa) pilote surtout la proba de nul (plus de buts
//    espérés = plus de variance = statistiquement moins de nuls) ;
//  - pour un total donné, la répartition λh/λa pilote le rapport dom/ext.
// ~350 évaluations de poissonOutcomes (grille 9×9) au total — largement
// négligeable en coût (pas d'appel réseau, calcul pur), même appelé à
// chaque re-render live.
export function fitLambdasToPreMatch(pre) {
  const targetHome = pre.home / 100
  const targetDraw = pre.draw / 100

  function splitForTotal(total) {
    let lo = 0.05,
      hi = total - 0.05
    for (let i = 0; i < 22; i++) {
      const mid = (lo + hi) / 2
      const out = poissonOutcomes(mid, total - mid)
      // Plus de λ domicile (à total fixé, donc moins de λ extérieur) → plus
      // de victoires domicile — relation monotone, la bissection converge.
      if (out.home < targetHome) lo = mid
      else hi = mid
    }
    const lambdaHome = (lo + hi) / 2
    return { lambdaHome, lambdaAway: total - lambdaHome }
  }

  let loT = FIT_TOTAL_GOALS_MIN,
    hiT = FIT_TOTAL_GOALS_MAX
  let best = splitForTotal((loT + hiT) / 2)
  for (let i = 0; i < 16; i++) {
    const midT = (loT + hiT) / 2
    best = splitForTotal(midT)
    const out = poissonOutcomes(best.lambdaHome, best.lambdaAway)
    // Nul obtenu trop élevé → il faut PLUS de buts totaux (plus de variance,
    // moins de nuls), et inversement.
    if (out.draw > targetDraw) loT = midT
    else hiT = midT
  }
  return best
}

// ── Plancher d'affichage CONTINU pour le direct ─────────────────────────
// Retour utilisateur en 2 temps :
//  1. "à 4-0 la France marque, ça devient 4-1, et les cotes bougent pas" —
//     un 1er correctif (plancher fixe 5%→2% déclenché à partir de 4 buts
//     d'écart) réglait ce cas précis.
//  2. "ça prend bien en compte aussi quand ça s'approche de la fin du
//     match... l'outsider mené 3-0 ou 2-0 à la fin, ou 3-0 en milieu de
//     jeu" — en vérifiant NUMÉRIQUEMENT (voir historique de session), un
//     déficit de seulement 3 buts fait DÉJÀ chuter la vraie proba Poisson de
//     l'outsider sous 5% dès la 15-30e minute, et un déficit de 2 buts
//     plafonne dès la 45e — alors que la proba RÉELLE continue de baisser
//     tout du long jusqu'à la fin du match (vérifié : déficit de 2 buts,
//     proba du favori passant de 89.0% à la 5e à 99.98% à la 88e, en hausse
//     continue — seul l'AFFICHAGE plafonnait trop tôt). Le seuil fixe "4
//     buts d'écart" du 1er correctif, testé à nouveau sur ce cas, ne faisait
//     que déplacer le plafond un cran plus loin (nouveau plateau plat dès
//     que la proba brute dépassait 90%) : ENCORE un plancher fixe, donc
//     ENCORE un plafond artificiel quelque part.
// Un plancher fixe, quel qu'il soit, plafonne TOUJOURS le favori à
// (100 - 2×plancher) : le seul moyen d'éviter un plateau plat est de faire
// DÉCROÎTRE le plancher lui-même à mesure que la proba brute grimpe, au lieu
// d'un simple interrupteur à 2 valeurs. Décroissance linéaire de 5% à 2%
// entre 80% et 100% de proba brute du favori. En dessous de 80%,
// comportement strictement inchangé (plancher standard à 5%, celui calibré
// par le backtest pour le pré-match).
// ⚠️ Plancher dur à 2%, PAS 1% (bug réel repéré en testant ce changement) :
// l'enforcement anti-égalité nul/victoire de l'équipe menée (plus bas dans
// calcLiveProno, "target = Math.max(1, result.draw - 1)") a lui-même besoin
// qu'il reste au moins 1 point EN DESSOUS du nul pour repousser la victoire
// — si le nul lui-même tombe déjà à 1% (plancher à 1%), il n'y a plus de
// place pour descendre la victoire en dessous sans afficher 0% (interdit) :
// les deux se retrouvaient identiques à 1%, ré-introduisant exactement le
// bug d'égalité déjà corrigé. Avec un plancher dur à 2%, le nul ne descend
// jamais sous 2%, laissant toujours au moins 1% de marge pour l'enforcement.
function liveFloorFor(rawFavoritePct) {
  if (rawFavoritePct <= 80) return 5
  const t = Math.min(1, (rawFavoritePct - 80) / 20) // 0 à 80%, 1 à 100%
  return Math.max(2, 5 - t * 3)
}

/**
 * calcLiveProno — même proba 1/X/2 que calcProno/calcPronoAdvanced, mais
 * réévaluée en direct selon le score réel et le temps restant. Ce n'est PAS
 * un modèle xG (aucune donnée de tir dispo côté free tier) : c'est une
 * pondération qui fait glisser le curseur du pronostic pré-match (le plus
 * précis dispo — avancé si assez de données saison, sinon forme récente)
 * vers "le résultat actuel tel quel" à mesure que le temps restant diminue.
 *
 * @param {string[]} homeForm
 * @param {string[]} awayForm
 * @param {number|null} homeGoals  score domicile en direct
 * @param {number|null} awayGoals  score extérieur en direct
 * @param {string|number|null} minute  retour brut de calcMinute(match)
 * @param {{homeId?: string|number, awayId?: string|number, compMatches?: object[], fullH2H?: object[], neutralVenue?: boolean}} [opts]
 *   si homeId/awayId fournis, utilise calcPronoAdvanced() pour le prior
 *   pré-match au lieu de la simple forme récente — fullH2H (optionnel,
 *   confrontations toutes compétitions, voir calcPronoAdvanced) transite
 *   telle quelle, y compris quand compMatches est vide/insuffisant.
 *   neutralVenue transite aussi telle quelle (voir calcPronoAdvanced).
 */
export function calcLiveProno(homeForm, awayForm, homeGoals, awayGoals, minute, opts = {}) {
  const {
    homeId,
    awayId,
    compMatches,
    fullH2H,
    neutralVenue,
    lowerDivMatches,
    homeRedCards = 0,
    awayRedCards = 0,
    homePoss = null,
    awayPoss = null,
    homeShotsOnTarget = null,
    awayShotsOnTarget = null,
    homeCorners = null,
    awayCorners = null,
    marketPre = null,
    elo = null,
  } = opts
  // ⚠️ AJOUT (constat utilisateur : Lens-PSG, PSG favori à la vraie cote
  // bookmaker pré-match, mais dès le coup d'envoi le direct affichait Lens
  // favori) : marketPre permet à l'appelant de fournir la VRAIE cote
  // bookmaker pré-match (déjà en % home/draw/away, même échelle que
  // calcPronoAdvanced) quand elle est disponible (useEspnPregameOdds) —
  // remplace alors le prior interne (calcPronoAdvanced, qui peut diverger
  // du marché réel sur la base "forme récente") comme point de départ du
  // direct. Le direct continue ensuite de bouger normalement selon le score/
  // la minute/les stats (logique Poisson ci-dessous, inchangée) — seul le
  // POINT DE DÉPART change, pas le mécanisme de projection. Repli
  // strictement inchangé (calcPronoAdvanced/calcProno) quand marketPre est
  // absent — comportement identique pour tout appelant existant qui ne le
  // passe pas (Pronos.jsx notamment, volontairement exclu : jeu entre amis,
  // doit rester sur un modèle interne cohérent, pas une donnée externe qui
  // peut manquer).
  //
  // Condition élargie (avant : exigeait compMatches?.length) — calcPronoAdvanced
  // gère déjà tout seul le cas compMatches vide (repli sur fullH2H puis sur
  // calcProno), donc plus besoin de filtrer ici : ça permet à fullH2H de
  // servir de repli même quand compMatches est vide (tout début de saison).
  // Comportement strictement inchangé pour tout appelant qui ne passe pas
  // fullH2H (retombe exactement sur calcProno comme avant).
  const pre =
    marketPre ??
    (homeId != null && awayId != null
      ? calcPronoAdvanced(homeId, awayId, compMatches, homeForm, awayForm, {
          fullH2H,
          neutralVenue,
          lowerDivMatches,
          elo,
        })
      : calcProno(homeForm, awayForm, { neutralVenue }))
  const diff = (homeGoals ?? 0) - (awayGoals ?? 0)

  // STOPPAGE_BUFFER ajouté à totalDuration EN PERMANENCE (pas seulement une
  // fois en "90+X'") : remaining reste une fonction continue de la minute,
  // sans palier au moment précis où l'affichage bascule sur le temps
  // additionnel (un palier réintroduirait exactement le type de saut brutal
  // que ce correctif vise à éliminer — voir endOfMatchStoppage()).
  const stoppage = endOfMatchStoppage(minute)
  const min = stoppage ? stoppage.base + Math.min(stoppage.extra, STOPPAGE_BUFFER) : parseMinuteValue(minute)
  const isExtraTime = stoppage ? stoppage.base === 120 : min > 90
  const totalDuration = (isExtraTime ? 120 : 90) + STOPPAGE_BUFFER
  const remaining = Math.min(1, Math.max(0, (totalDuration - min) / totalDuration))

  // Coup d'envoi exact (0-0, minute 0) : rien à projeter, le direct EST le
  // pré-match — évite aussi toute imprécision numérique de la projection
  // Poisson ci-dessous (bissections, voir fitLambdasToPreMatch) à cet
  // instant précis.
  if (diff === 0 && remaining === 1) return pre

  // ── Projection Poisson : buts espérés (λ) mis à l'échelle du temps
  // restant, combinés au score actuel — voir le commentaire détaillé au-
  // dessus de poissonOutcomesFromDiff/fitLambdasToPreMatch. λ RÉELS (mesurés
  // sur la saison) quand dispo, sinon la MÊME info que `pre` juste
  // reformulée en taux de buts.
  const goalModel = homeId != null && awayId != null ? buildGoalModel(compMatches) : null
  const measuredLambdas = goalModel
    ? (computeLambdas(goalModel, homeId, awayId) ??
      computeLambdasWithPromotion(goalModel, homeId, awayId, lowerDivMatches))
    : null
  // 19/11 (constat utilisateur : « au coup d'envoi, la cote saute d'un coup au lieu de partir de
  // celle d'avant-match ») : quand on connaît la cote AFFICHÉE avant le match (`marketPre`), les
  // intensités de buts sont calées SUR ELLE (fitLambdasToPreMatch reproduit exactement ses %) —
  // sinon les intensités « mesurées » du championnat donnaient, dès la 1re minute, un autre point
  // de départ que la cote vue juste avant. Ensuite seuls le score, la minute et les faits du match
  // la font bouger, en continu.
  const { lambdaHome: rawLambdaHome, lambdaAway: rawLambdaAway } =
    (marketPre ? null : measuredLambdas) ?? fitLambdasToPreMatch(pre)

  // ── Correctif surconfiance EN DIRECT (retour utilisateur : "pour l'équipe
  // favorite à la base... je trouve qu'on est un peu trop sévère sur les
  // côtes quand elle perd, même si le match se rapproche de la fin") ──
  // Le backtest PL 2024-25 (voir BASE_RATE/SHRINK plus haut) a mesuré que le
  // moteur buts marqués/encaissés (calcPronoAdvanced, celui qui calcule
  // lambdaHome/lambdaAway ci-dessus) surestime sa confiance aux extrêmes
  // (un pronostic annoncé 60-70% ne se vérifiait en réalité qu'à 51,4%).
  // Cette correction (shrinkTowardBase/SHRINK) n'est appliquée QU'au
  // pré-match — jamais ici en direct, sous prétexte que le score réel
  // justifie plus de confiance. C'est vrai POUR LE SCORE lui-même (une
  // vraie donnée, pas une prédiction), mais le moteur qui projette le TEMPS
  // RESTANT reste exactement le même moteur dont le biais a été mesuré — le
  // direct hérite donc probablement du même biais, sans jamais le corriger.
  // Fix ciblé : on resserre l'ÉCART entre lambdaHome et lambdaAway (pas leur
  // somme — le total de buts attendus, qui pilote la vraisemblance d'un nul
  // en fin de match avec peu de temps restant, reste intact et légitime,
  // voir poissonOutcomesFromDiff) vers leur moyenne. Ne touche donc QUE la
  // partie du calcul liée à l'écart de force entre équipes (exactement ce
  // que le backtest a trouvé trop confiant), sans affaiblir la certitude
  // légitime d'un nul quand il ne reste presque plus de temps.
  // ⚠️ LIVE_LAMBDA_SHRINK choisi par raisonnement (un peu plus léger que le
  // SHRINK=0.18 du pré-match : une partie du signal a déjà été atténuée en
  // amont — RATIO_SHRINK_K pour les λ mesurés sur la saison, le shrink du
  // pré-match lui-même pour les λ reconstruits via fitLambdasToPreMatch),
  // PAS re-testé sur un vrai backtest en direct (aucun n'existe à ce jour
  // pour calcLiveProno) — à vérifier si un backtest live devient possible.
  const LIVE_LAMBDA_SHRINK = 0.15
  const lambdaAvg = (rawLambdaHome + rawLambdaAway) / 2
  // Audit calcLiveProno (retour utilisateur : "à 0-0 on est trop excessif sur
  // les côtes") — vérifié numériquement : à 0-0, ce lissage (qui rapproche
  // lambdaHome/lambdaAway de leur moyenne) COMPOSE avec l'effet Poisson
  // naturel du temps restant (moins de temps = plus de masse de proba sur le
  // nul), les deux poussant dans le MÊME sens contre le favori — un favori à
  // 75% pré-match tombait à 44% dès la 60e minute, TOUJOURS 0-0, alors qu'il
  // ne s'est objectivement rien passé qui justifie une telle chute. Le
  // backtest qui justifie ce lissage (voir commentaire au-dessus) visait
  // spécifiquement la surconfiance quand le favori DÉFEND/COMBLE un écart de
  // buts déjà acquis (diff != 0) — pas le cas où rien n'a encore bougé.
  // Désactivé à 0-0 : l'effet Poisson du temps restant suffit déjà, seul, à
  // faire naturellement remonter le nul au fil du match.
  const shrinkFactor = diff === 0 ? 0 : LIVE_LAMBDA_SHRINK
  const baseLambdaHome = rawLambdaHome * (1 - shrinkFactor) + lambdaAvg * shrinkFactor
  const baseLambdaAway = rawLambdaAway * (1 - shrinkFactor) + lambdaAvg * shrinkFactor

  // Rythme RÉEL de CE match (retour utilisateur : "4-3 à la 70e, la cote de
  // l'équipe menée d'1 seul but est à 18, pas cohérent, l'équipe est
  // favorite" — vérifié : le modèle donnait EXACTEMENT la même cote pour
  // 4-3 que pour 1-0 à la même minute, parce que seul l'écart de buts (1
  // dans les 2 cas) comptait, jamais le nombre total de buts déjà marqués.
  // Un 4-3 est pourtant la preuve que CE match précis est très ouvert
  // (défenses qui craquent) — bien plus propice à encore marquer dans les
  // 20 dernières minutes qu'un match resté 1-0, alors que les λ pré-match/
  // saison (mêmes dans les 2 cas) ne peuvent PAS le savoir à l'avance.
  // Corrigé : le rythme de buts déjà observé DANS ce match (buts marqués /
  // minutes jouées, projeté sur un match complet) est mélangé au rythme
  // attendu pré-match — avec un poids qui grandit avec le nombre de minutes
  // déjà jouées (plus de buts observés = plus fiable, même logique de
  // shrinkage que shrinkRatio/RATIO_SHRINK_K plus haut, échantillon encore
  // trop petit à la 5e pour en tirer grand-chose). Le ratio obtenu (rythme
  // réel / rythme attendu) remet à l'échelle λh ET λa ENSEMBLE (préserve
  // leur répartition dom/ext, seul le total de buts espérés change).
  // ⚠️ Échantillon minimum avant d'en tirer une conclusion (même logique que
  // MIN_LEAGUE_GAMES/MIN_TEAM_SPLITS plus haut) : sur les 20 premières
  // minutes, l'extrapolation "buts marqués / minutes jouées" est bien trop
  // bruitée pour être exploitable (1-2 buts précoces → un rythme extrapolé
  // délirant, ex. 2 buts en 5min → "36 buts sur le match" avant même la
  // moindre pondération) — testé : même fortement amorti par le shrinkage,
  // ce bruit initial faisait parfois ressortir des inversions absurdes
  // (4-1 affiché plus favori que 4-0 à la 5e minute). Ce n'est de toute
  // façon pas le cas d'usage visé (le retour utilisateur portait sur la
  // 70e minute) — en dessous de 20min, comportement inchangé (paceFactor=1).
  // Au-delà, le poids donné au rythme observé grandit en continu (même
  // logique de shrinkage que shrinkRatio/RATIO_SHRINK_K plus haut).
  // 23/11 (constat utilisateur : 1-1 à la 20e donnait le favori PLUS favori qu'avant le match) :
  // rythme observé pris en compte à partir de 30 min seulement, et borné à ×1,6.
  const MIN_PACE_MINUTES = 30
  const PACE_SHRINK_K = 45 // minutes pour arriver à 50% de confiance dans le rythme observé
  const MAX_PACE_FACTOR = 1.6 // borné : un coup de chaud dans le match ne doit pas non plus devenir délirant
  const totalGoalsSoFar = (homeGoals ?? 0) + (awayGoals ?? 0)
  const baselinePace = baseLambdaHome + baseLambdaAway
  let paceFactor = 1
  if (min >= MIN_PACE_MINUTES && totalGoalsSoFar > 0 && baselinePace > 0) {
    const observedFullMatchPace = (totalGoalsSoFar / min) * totalDuration
    const w = min / (min + PACE_SHRINK_K)
    const blendedPace = baselinePace * (1 - w) + observedFullMatchPace * w
    paceFactor = Math.max(1 / MAX_PACE_FACTOR, Math.min(MAX_PACE_FACTOR, blendedPace / baselinePace))
  }
  let lambdaHome = baseLambdaHome * paceFactor
  let lambdaAway = baseLambdaAway * paceFactor

  // ── Effet « équipe qui court après le score » (23/11, constat utilisateur : « une grosse équipe
  // menée 0-1 en début de match à 5, c'est trop ») : une équipe menée attaque davantage, et d'autant
  // plus qu'elle est plus forte que l'adversaire (une grosse équipe a les moyens de revenir, une petite
  // beaucoup moins). Son rythme de buts est augmenté jusqu'à +28 % selon l'écart de niveau
  // d'avant-match ; l'adversaire, qui recule, marque un peu plus en contre (+5 %).
  const CHASE_MAX = 0.2 // 23/11 : 0,30 → 0,20 (grosse équipe menée tôt : ~2,1 au lieu de 1,92, plus proche des bookmakers)
  if (diff !== 0) {
    const trailingIsHome = diff < 0
    const lt = trailingIsHome ? baseLambdaHome : baseLambdaAway
    const ll = trailingIsHome ? baseLambdaAway : baseLambdaHome
    const gap = ll > 0 ? Math.max(0, Math.min(1, (lt / ll - 1) / 2)) : 0 // 0 = niveau égal, 1 = 3× plus fort
    const boost = 1 + 0.08 + CHASE_MAX * gap
    if (trailingIsHome) {
      lambdaHome *= boost
      lambdaAway *= 1.05
    } else {
      lambdaAway *= boost
      lambdaHome *= 1.05
    }
  }

  // ── Lissage de la bascule en fin de match (retour utilisateur, 10/09 :
  // "on est souvent trop méchant quand ça approche de la fin du match, à
  // égalité... les côtes montent trop vite" — exemple donné, pas une valeur
  // à appliquer littéralement : "0,20/min à partir de la 75e, 2 à 5/min à
  // partir de la 90e") ── Vérifié numériquement (match fictif 0-0, favori
  // pré-match à 57%) : SANS ce correctif, le favori tombait de 57% à 24% dès
  // la 75e puis à 2% dès la 89e — l'essentiel de la chute concentré dans le
  // dernier quart d'heure. Cause racine : `remaining` décroît LINÉAIREMENT
  // avec la minute, mais son effet sur la probabilité Poisson "plus aucun but
  // d'ici la fin" (~e^-λ·remaining, voir poissonOutcomesFromDiff) est
  // EXPONENTIEL — la vitesse de variation du pronostic est donc
  // structurellement bien plus forte en fin de match qu'en début, même à
  // rythme de jeu constant (mathématiquement fondé dans l'absolu : moins de
  // temps restant = plus de certitude légitime, mais le RYTHME de cette
  // hausse est ce qui choquait, pas sa direction). Racine carrée-like
  // (exposant < 1) : ralentit la décroissance de `remaining` sur la majeure
  // partie du match tout en préservant sa convergence exacte vers 0 en toute
  // fin (remaining=0 reste eased=0), donc aucun changement au résultat final
  // — seulement au CHEMIN pour y arriver. Combiné à STOPPAGE_BUFFER
  // ci-dessus (qui repousse aussi le moment où `remaining` atteint
  // effectivement 0, du 90e pile jusqu'au vrai temps additionnel), la chute
  // se répartit désormais sur toute la 2e mi-temps au lieu de se concentrer
  // sur le dernier quart d'heure : re-vérifié, favori à 41% (75e), 29% (90e),
  // puis 2% seulement une fois le temps additionnel écoulé (90+7/8) — la
  // bascule brutale existe toujours (statistiquement fondée à l'approche du
  // coup de sifflet), mais elle est désormais repoussée à la toute fin du
  // temps additionnel plutôt qu'anticipée dès la 75e.
  // ⚠️ LIVE_REMAINING_EASE_EXP choisi par raisonnement (assez proche de 0.5
  // — une racine carrée classique pour amortir une courbe trop convexe —
  // sans non plus aplatir complètement la 2e mi-temps), PAS backtesté sur de
  // vrais matchs en direct (aucun backtest live n'existe à ce jour pour
  // calcLiveProno, voir LIVE_LAMBDA_SHRINK plus haut) — à ajuster si le
  // retour utilisateur indique encore trop/pas assez de mouvement.
  const LIVE_REMAINING_EASE_EXP = 0.6
  const remainingEased = Math.pow(remaining, LIVE_REMAINING_EASE_EXP)
  const proj = poissonOutcomesFromDiff(lambdaHome * remainingEased, lambdaAway * remainingEased, diff)
  let home = proj.home * 100
  let draw = proj.draw * 100
  let away = proj.away * 100

  // ── Ajustements "pression" (retour utilisateur : prendre en compte les
  // cartons rouges/la possession/les tirs cadrés, pas juste le score brut)
  // — un carton rouge est un facteur de jeu majeur (supériorité numérique),
  // pondéré nettement plus fort que possession/tirs cadrés (simples
  // indicateurs de "qui domine" à l'instant T, pas de finalité). Toujours
  // borné pour ne jamais, à eux seuls, écraser complètement une issue —
  // distribute() (plus bas) garde de toute façon un plancher de 5% par
  // issue. Ces signaux (cartons/possession/tirs/corners) n'ont pas
  // d'équivalent dans le modèle Poisson buts marqués/encaissés pré-match —
  // appliqués ici en ajustement direct sur le résultat de la projection,
  // logique de pondération inchangée (déjà éprouvée, testée ci-dessous).
  let swing = 0
  const redDiff = (awayRedCards ?? 0) - (homeRedCards ?? 0) // >0 = domicile en supériorité numérique
  swing += Math.max(-2, Math.min(2, redDiff)) * 14 // jusqu'à ±28 pts pour 2 cartons d'écart
  // Possession / tirs cadrés / corners : poids qui monte PROGRESSIVEMENT sur les 30 premières
  // minutes (19/11) — à la 2e minute, « 70 % de possession » ne veut rien dire et faisait sauter la
  // cote dès le coup d'envoi. Les cartons rouges (ci-dessus) comptent tout de suite.
  let statsSwing = 0
  if (homePoss != null && awayPoss != null) {
    statsSwing += Math.max(-8, Math.min(8, (homePoss - awayPoss) * 0.15))
  }
  if (homeShotsOnTarget != null && awayShotsOnTarget != null) {
    // 23/11 : tirs cadrés renforcés (1,5 → 2,5 pts par tir d'écart, plafond 10 → 15) : meilleur signal
    // de domination réelle — une équipe menée qui cadre beaucoup garde de vraies chances.
    statsSwing += Math.max(-15, Math.min(15, (homeShotsOnTarget - awayShotsOnTarget) * 2.5))
  }
  // Corners : indicateur de pression territoriale plus faible/bruyant que
  // les tirs cadrés (beaucoup de corners ne débouchent sur rien) — poids et
  // plafond volontairement plus bas. Donnée déjà récupérée sans coût
  // supplémentaire (extractBoxscoreStats, api/fifa-live.js), juste jamais
  // exploitée jusqu'ici.
  if (homeCorners != null && awayCorners != null) {
    statsSwing += Math.max(-6, Math.min(6, (homeCorners - awayCorners) * 0.8))
  }
  swing += statsSwing * Math.min(1, Math.max(0, min) / 30)
  if (swing !== 0) {
    home = Math.max(1, home + swing)
    away = Math.max(1, away - swing)
  }
  // Carton rouge (audit calcLiveProno) : contrairement à possession/tirs/
  // corners (simples indicateurs de domination du moment, sans lien direct
  // avec le nul), une infériorité numérique rend le résultat structurellement
  // plus décisif — un nul devient statistiquement moins probable, pas
  // seulement une bascule de victoire dom./ext. Sans ce correctif, 2 équipes
  // à 0-0 avec un carton rouge de chaque côté ressortaient avec EXACTEMENT
  // le même nul (40%) qu'à 11 contre 11, ce qui n'a pas de sens. On retire
  // une petite part du nul vers l'équipe en supériorité, proportionnelle à
  // l'écart de cartons — jamais plus de la moitié du nul disponible.
  if (redDiff !== 0) {
    const drawSteal = Math.min(draw * 0.5, Math.abs(redDiff) * 4)
    draw -= drawSteal
    if (redDiff > 0) home += drawSteal
    else away += drawSteal
  }

  // Garde-fou mathématique (belt and suspenders) : une projection Poisson
  // sur des λ réalistes ne peut normalement pas produire une victoire plus
  // probable qu'un nul pour l'équipe menée (voir commentaire au-dessus de
  // poissonOutcomesFromDiff) — gardé quand même en dernier recours après les
  // ajustements "pression" ci-dessus (eux ne sont PAS contraints par la
  // même logique Poisson, un gros swing pourrait en théorie repousser home
  // au-dessus de draw même en étant mené).
  // Mené de 2 buts ou plus : gagner reste moins probable qu'un nul. Mené d'UN seul but, plus de
  // plafond (23/11) — une grosse équipe menée tôt dans le match a réellement plus de chances de
  // gagner que de faire nul (le calcul Poisson le montre) ; plus tard, le calcul le fait de lui-même.
  if (diff <= -2 && home > draw) {
    away += home - draw
    home = draw
  } else if (diff >= 2 && away > draw) {
    home += away - draw
    away = draw
  }

  // ⚠️ Le plancher continu se base sur la proba de la SEULE projection
  // Poisson (`proj`, avant les ajustements "pression" ci-dessus), PAS sur
  // `home/draw/away` après swing — les cartons/possession/tirs/corners sont
  // des signaux bien plus faibles/circonstanciels qu'un écart de buts déjà
  // acquis (voir commentaire au-dessus de `swing`, "jamais, à eux seuls,
  // écraser complètement une issue") : un carton rouge à score vierge ne
  // doit PAS pouvoir, à lui seul, faire descendre le plancher sous 5% —
  // seule une vraie certitude Poisson (issue d'un écart de buts réel projeté
  // dans le temps restant) le justifie.
  const projFavoritePct = Math.max(proj.home, proj.draw, proj.away) * 100
  const result = distribute(home, away, draw, liveFloorFor(projFavoritePct))

  // Retour utilisateur (à raison) : "tu peux pas mettre la même cote pour
  // match nul et victoire de l'équipe qui perd, ça a aucun sens" — le
  // garde-fou ci-dessus égalise déjà home/draw (ou away/draw) sur les
  // valeurs BRUTES (float), mais le plancher d'affichage à 5% de
  // distribute() peut ensuite arrondir DEUX valeurs distinctes (ex. 0.6%
  // et 1.8%) au MÊME entier (5%), effaçant leur différence — victoire et
  // nul ressortent identiques à l'écran alors que gagner reste
  // structurellement plus dur que faire nul. Corrigé après coup, sur le
  // résultat déjà arrondi : si l'égalité survit, un point est repris sur la
  // victoire (jamais sous 1%) et rendu à l'équipe qui mène — la cote de
  // victoire de l'équipe menée reste ainsi TOUJOURS strictement plus haute
  // (moins probable) que celle du nul, jamais identique.
  if (diff <= -2 && result.home >= result.draw) {
    const target = Math.max(1, result.draw - 1)
    const shift = result.home - target
    result.home = target
    result.away += shift
  } else if (diff >= 2 && result.away >= result.draw) {
    const target = Math.max(1, result.draw - 1)
    const shift = result.away - target
    result.away = target
    result.home += shift
  }

  return result
}
