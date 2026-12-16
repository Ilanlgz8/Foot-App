/**
 * LineupPitch — HTML/CSS version
 * Terrain en div CSS propre, joueurs en divs absolus avec glow dynamique.
 * Couleur d'équipe tirée du champ `color` de l'API.
 */
import { borrowForwardsForMidLines } from '../utils/lineupLines'
import { useState, useEffect, useLayoutEffect, useRef } from 'react'

// ── Dimensions logiques pour calcul des positions ─────────────────────────────
const PW = 300,
  PH = 400
const L = 10,
  R = 290,
  T = 10,
  B = 390
const IW = R - L,
  IH = B - T

const LINE_Y = {
  4: [0.91, 0.66, 0.43, 0.19],
  5: [0.91, 0.73, 0.54, 0.34, 0.15],
  6: [0.91, 0.76, 0.6, 0.44, 0.28, 0.12],
}

// ── Helpers ───────────────────────────────────────────────────────────────────
// (safeColor, qui préfixait un `#` à une couleur brute venant de l'API, a été
// retiré : les couleurs viennent désormais toujours de getMatchTeamColors()
// (src/data/teamPhotos.js), une palette curée déjà au format `#rrggbb` — plus
// aucune couleur brute d'API n'atteint ce composant.)
function alpha(hex, a) {
  if (!hex || !hex.startsWith('#')) return `rgba(239,68,68,${a})`
  const full = hex.length === 4 ? '#' + hex[1] + hex[1] + hex[2] + hex[2] + hex[3] + hex[3] : hex
  const r = parseInt(full.slice(1, 3), 16)
  const g = parseInt(full.slice(3, 5), 16)
  const b = parseInt(full.slice(5, 7), 16)
  if (isNaN(r) || isNaN(g) || isNaN(b)) return `rgba(239,68,68,${a})`
  return `rgba(${r},${g},${b},${a})`
}

// normName : même normalisation que dans MatchModal.jsx (buildGoalCounts) —
// dupliqué ici plutôt qu'importé pour éviter un import circulaire
// (MatchModal.jsx importe déjà LineupPitch).
function normName(n) {
  return (n ?? '').trim().toLowerCase()
}

function formatName(name, sname) {
  const n = (name || sname || '?').trim()
  const parts = n.split(/\s+/)
  if (parts.length === 1) return parts[0]
  return parts[0][0].toUpperCase() + '. ' + parts.slice(1).join(' ')
}

// Ligne à 5 joueurs ou plus (16/12, demande utilisateur : « serré, on n'arrive pas à faire la
// distinction ») : nom de famille seul sur le terrain, sans l'initiale ; le nom complet reste dans la
// liste sous le terrain.
function pitchName(name, sname, compact) {
  if (!compact) return formatName(name, sname)
  const parts = (name || sname || '?').trim().split(/\s+/)
  return parts.length === 1 ? parts[0] : parts.slice(1).join(' ')
}

// Certaines sources renvoient des codes suffixés par le couloir plutôt qu'un
// code simple — ex: "CD-L" / "CD-R" (défenseur central gauche/droit, observé
// en pratique). On isole le suffixe -L/-R/-C AVANT toute recherche : sans ça,
// "CD-L" ne correspond à aucune entrée connue (ni CB, ni DEF...) et retombait
// sur le défaut MID par erreur — un défenseur pouvait s'afficher au milieu.
function stripSide(pos) {
  return (pos ?? '').toUpperCase().replace(/-[LRC]$/, '')
}

function posCat(pos) {
  const p = stripSide(pos)
  if (['GK', 'G', 'GB'].includes(p)) return 0
  if (['CB', 'CD', 'LB', 'RB', 'LWB', 'RWB', 'LCB', 'RCB', 'D', 'SW', 'DC', 'DL', 'DR', 'DD', 'DG', 'DEF'].includes(p))
    return 1
  if (
    [
      'CM',
      'CDM',
      'CAM',
      'DM',
      'AM',
      'LM',
      'RM',
      'LDM',
      'RDM',
      'LAM',
      'RAM',
      'LWM',
      'RWM',
      'M',
      'MF',
      'MIL',
      'MDC',
      'MOF',
      'MG',
      'MD',
      'MC',
    ].includes(p)
  )
    return 2
  if (['ST', 'CF', 'LW', 'RW', 'LF', 'RF', 'F', 'FW', 'ATT', 'FWD', 'SS', 'AC', 'AG', 'AD', 'BU'].includes(p)) return 3
  return 2
}

// Couloir gauche/centre/droite déduit du code de poste, quand l'info est
// disponible (suffixe -L/-R, ou sigle explicite). Sert à ORDONNER les
// joueurs correctement au sein de leur ligne au lieu de faire confiance à
// l'ordre brut renvoyé par l'API — c'est ce qui causait l'inversion gauche/
// droite constatée (ex: DC gauche affiché à droite).
// Tri STABLE : quand aucune info de latéralité n'existe (cas normal pour la
// plupart des sources, qui ne donnent que GK/DEF/MID/FWD génériques), tous
// les joueurs ont le même poids → l'ordre d'origine est conservé, donc aucun
// changement de comportement pour les formations sans détail gauche/droite.
//
// ⚠️ 2e BUG CORRIGÉ (confirmé sur une vraie compo, capture d'écran à l'appui) :
// un poids UNIQUE pour "gauche" ne suffit pas — il existe DEUX niveaux de
// gauche différents chez certaines sources : un code NOMMÉ explicitement
// couloir/touche ("LB" = latéral gauche, la position la PLUS extérieure) et
// un code générique SUFFIXÉ ("CD-L" = le défenseur central "de gauche" du
// duo, qui reste plus proche du centre qu'un vrai latéral). Exemple réel
// observé : Cucurella ("LB") affiché plus près du centre que Laporte
// ("CD-L"), alors que le latéral doit être le PLUS extérieur des deux.
// L'ancien code donnait le MÊME poids aux deux (0 pour "gauche" tout court)
// → égalité → le tri stable gardait l'ordre brut de l'API, qui pouvait très
// bien lister le défenseur central avant le latéral et donc l'afficher plus
// à l'extérieur que lui. Échelle à 5 niveaux ci-dessous : latéral/couloir
// nommé (le plus extrême) > suffixe -L/-R générique (gauche/droite "de
// centre") > aucune info (centre).
// ⚠️ 3e BUG CORRIGÉ (confirmé sur une vraie compo 4-3-3, capture d'écran à
// l'appui) : "LF"/"RF" (Left Forward/Right Forward — utilisés par au moins
// une source pour les ailiers d'un front 3, ex: Mané="LF", Ndiaye="RF")
// n'étaient reconnus NULLE PART : ni ici, ni dans posCat (où ils tombaient
// par défaut en catégorie MID au lieu de FWD), ni dans POS_LABEL (d'où le
// code brut "LF"/"RF" affiché tel quel dans la liste au lieu de "AG"/"AD").
// Conséquence concrète : les 2 ailiers, mal catégorisés en MID, se
// retrouvaient en surplus (non tranchés dans la ligne milieu) puis rajoutés
// en bout de tableau par le repli "reliquat" SANS AUCUN tri gauche/droite —
// exactement le swap BU/AG signalé (le seul attaquant correctement reconnu,
// "F", atterrissait par défaut à gauche, les deux ailiers non reconnus
// suivant dans un ordre non trié).
const LEFT_WIDE = new Set(['LB', 'LWB', 'LW', 'LF', 'LM', 'LWM', 'MG', 'AG', 'DL', 'DG'])
const RIGHT_WIDE = new Set(['RB', 'RWB', 'RW', 'RF', 'RM', 'RWM', 'MD', 'AD', 'DR', 'DD'])

// ⚠️ GÉNÉRALISATION (au lieu de corriger variante par variante à chaque
// nouveau bug rapporté — 3 en une semaine, LB/DL, CD-L/CD-R, LF/RF...) :
// filet de sécurité basé sur le PRÉFIXE du code, en plus des listes
// explicites ci-dessus. Convention quasi universelle dans les données foot
// (anglais) : un code non reconnu qui COMMENCE par "L" est un poste gauche,
// par "R" un poste droit (ex: hypothétique "LCB"/"RCB", "LDM"/"RDM",
// "LAM"/"RAM" jamais rencontrés mais plausibles chez une autre source/
// compétition). Poids intermédiaire (1/3, comme le suffixe -L/-R) plutôt
// qu'extrême (0/4) par prudence : on ne sait pas si ce nouveau code désigne
// un vrai couloir ou un poste "de centre" comme CD-L — voir listes ci-dessus
// pour les cas déjà confirmés méritant l'extrême. Aucun risque pour les
// catégories génériques (GK/DEF/MID/FWD/G/D/M/F/MF/FW/MID/DEF...) : aucune
// ne commence par L/R.
function prefixLane(raw) {
  if (raw.length < 2) return null
  if (raw[0] === 'L') return 1
  if (raw[0] === 'R') return 3
  return null
}

function laneWeight(pos) {
  const raw = stripSide(pos)
  const original = (pos ?? '').toUpperCase()
  if (LEFT_WIDE.has(raw)) return 0 // latéral/couloir gauche (le plus extérieur)
  if (original.endsWith('-L')) return 1 // "-de-gauche" générique (ex: CD-L), plus proche du centre
  if (RIGHT_WIDE.has(raw)) return 4 // latéral/couloir droit (le plus extérieur)
  if (original.endsWith('-R')) return 3 // "-de-droite" générique (ex: CD-R), plus proche du centre
  const fallback = prefixLane(raw)
  if (fallback != null) return fallback // code inconnu mais préfixe L/R explicite
  return 2 // aucune info de latéralité → centre
}

// Profondeur (ligne reculée / avancée) déduite du code de poste, pour
// scinder correctement un bloc milieu en 2 lignes (ex: double pivot MDC +
// bloc offensif MOC dans un 4-2-3-1). BUG CORRIGÉ (confirmé sur compo réelle) :
// avant, on tranchait le bloc milieu dans l'ordre BRUT de l'API en supposant
// qu'il groupe déjà les joueurs par ligne — faux ici : Rodri ("RM", vrai
// double pivot) et Pedri ("LM") étaient mélangés dans l'ordre API avec Baena/
// Yamal ("AM-L"/"AM-R", vrai bloc offensif), et le tranchage aveugle par index
// a fait atterrir les joueurs du double pivot dans la ligne offensive et
// inversement. On utilise maintenant les codes DM/CDM/MDC (reculé) et AM/CAM/
// MOC/MOF (avancé) comme signal fiable quand il existe, LM/RM/MG/MD étant
// traités comme "reculé" par défaut car observés en pratique pour un pivot
// (jamais vus utilisés pour le bloc offensif, qui a ses propres codes AM-L/
// AM-R). Les codes sans aucune info de profondeur restent neutres (poids 1)
// → tri stable → aucun changement pour les formations à 1 seule ligne de milieu.
function depthWeight(pos) {
  const raw = stripSide(pos)
  if (['DM', 'CDM', 'MDC', 'LM', 'RM', 'MG', 'MD'].includes(raw)) return 0 // ligne reculée
  if (['AM', 'CAM', 'MOC', 'MOF'].includes(raw)) return 2 // ligne avancée
  // Filet générique (même logique que prefixLane ci-dessus) : tout code
  // contenant "DM" (LDM/RDM, jamais rencontrés mais plausibles) = reculé,
  // tout code contenant "AM" (LAM/RAM) = avancé — sans avoir à lister
  // chaque variante gauche/droite au fil des sources rencontrées.
  if (raw.includes('DM')) return 0
  if (raw.includes('AM')) return 2
  return 1 // pas d'info → neutre
}

// ⚠️ La plupart du temps, ESPN/FIFA/api-football/football-data.org ne renvoient
// que des catégories génériques : GK/DEF/MID/FWD (jamais de détail gauche/
// droite/central). MAIS certaines sources renvoient parfois des codes plus
// détaillés suffixés par le couloir (ex: "CD-L"/"CD-R" observés en pratique
// pour un défenseur central gauche/droit) — stripSide() retire ce suffixe
// avant la recherche ici, donc "CD-L"/"CD-R" retombent bien sur l'entrée 'CD'
// ci-dessous plutôt que d'afficher le code brut non traduit.
// Labels en FRANÇAIS, façon FIFA/FC26 en version française (G, DC, DG, DD, MDC,
// MC, MOC, MG, MD, BU, AC, AG, AD... — ce sont exactement les abréviations du
// jeu quand la langue est réglée sur français).
// ⚠️ IMPORTANT : les codes/textes "défensif" vs "offensif" pour un milieu
// (CDM/"Defensive Midfield" vs CAM/"Attacking Midfield") viennent d'un champ
// "poste enregistré" en base chez la source (ESPN/FD.org/api-football) — une
// classification GÉNÉRALE du profil du joueur, pas une info tactique propre
// à CE match. Ce champ peut être obsolète/faux (constaté en pratique : un
// joueur connu comme milieu défensif affiché "MOC", un autre affiché "MDC"
// au lieu de son vrai poste). Contrairement à DEF/MID/FWD (toujours fiable)
// ou à gauche/droite (LB/RB — fait géométrique, pas un jugement), le duel
// défensif/offensif est un jugement de rôle trop incertain pour l'afficher
// avec confiance → on l'aplati sur "MIL" générique plutôt que d'afficher un
// rôle précis potentiellement faux.
const POS_LABEL = {
  // ── Catégories génériques (le plus souvent fournies par les APIs) ──
  GK: 'G',
  G: 'G',
  GB: 'G',
  DEF: 'DÉF',
  D: 'DÉF',
  MID: 'MIL',
  M: 'MIL',
  MF: 'MIL',
  FWD: 'ATT',
  F: 'ATT',
  FW: 'ATT',
  // ── Codes détaillés FIFA/FC26 FR (utilisés quand une source les fournit) ──
  CB: 'DC',
  CD: 'DC',
  DC: 'DC',
  DL: 'DG',
  DR: 'DD',
  LB: 'DG',
  RB: 'DD',
  LWB: 'DLG',
  RWB: 'DLD',
  LCB: 'DC',
  RCB: 'DC',
  SW: 'LIB',
  // Milieu central : générique fiable → 'MC'. Défensif/offensif : voir note
  // ci-dessus, aplati sur 'MIL' générique (pas assez fiable pour un label précis).
  CM: 'MC',
  CDM: 'MIL',
  CAM: 'MIL',
  DM: 'MIL',
  AM: 'MIL',
  MDC: 'MIL',
  MOC: 'MIL',
  MOF: 'MIL',
  MG: 'MG',
  MD: 'MD',
  MC: 'MC',
  LM: 'MG',
  RM: 'MD',
  LDM: 'MIL',
  RDM: 'MIL',
  LAM: 'MIL',
  RAM: 'MIL',
  LWM: 'MG',
  RWM: 'MD',
  ST: 'BU',
  CF: 'AC',
  LW: 'AG',
  RW: 'AD',
  LF: 'AG',
  RF: 'AD',
  SS: 'BU',
  BU: 'BU',
  AC: 'AC',
  AG: 'AG',
  AD: 'AD',
}

const CAT_COLOR = { 0: '#f59e0b', 1: '#60a5fa', 2: '#34d399', 3: '#ef4444' }

// ── Positionnement ────────────────────────────────────────────────────────────
function fallbackLines(starters) {
  const g = [0, 0, 0, 0]
  for (const p of starters) g[posCat(p.position)]++
  return g.filter(n => n > 0)
}

// Regroupe les titulaires par ligne RÉELLE (gardien / défense / milieu / attaque),
// via posCat() qui lit le poste renvoyé par l'API (fiable : GK/DEF/MID/FWD).
// Fix historique : avant, les joueurs étaient simplement tranchés dans l'ordre du
// tableau starters[] pour remplir les lignes de la formation, en supposant que
// l'API renvoie déjà les joueurs triés dans cet ordre tactique — pas garanti.
//
// BUG CORRIGÉ (2e passe) : la version précédente exigeait que le nombre de
// lignes de la formation corresponde EXACTEMENT au nombre de catégories
// dispo (GK/DEF/MID/FWD, 4 max) — sinon elle abandonnait et retombait sur
// l'ordre brut de l'API (donc un joueur pouvait atterrir n'importe où). Or
// une formation à 4 lignes de champ (ex: 4-2-3-1 = DEF/MDéf/MOff/ATT, ou
// 3-4-2-1, 4-1-2-1-2…) est extrêmement courante — et comme les 4 sources de
// données (ESPN/FIFA/api-football/football-data.org) ne distinguent JAMAIS
// milieu défensif de milieu offensif (tout est "MID" générique), cette
// condition d'égalité échouait très souvent → écran cassé sur ces formations,
// probablement la cause principale du "pas toujours bien placé" observé.
//
// Nouvelle règle, basée sur la convention football standard des notations de
// formation (X-Y-Z…) : la 1ère ligne de champ = défenseurs, la DERNIÈRE =
// attaquants, TOUTES les lignes intermédiaires (il peut y en avoir 1, 2 ou 3)
// = milieux, répartis dans l'ordre où l'API les renvoie. On ne peut toujours
// pas savoir PRÉCISÉMENT qui est sentinelle vs meneur de jeu (donnée absente
// des 4 sources), mais chaque joueur atterrit désormais toujours dans la
// bonne zone du terrain (jamais un défenseur en ligne d'attaque ou l'inverse),
// au lieu de dépendre d'un ordre d'API non garanti.
function byLane(a, b) {
  return laneWeight(a.position) - laneWeight(b.position)
}

function groupByRealLine(starters, lines) {
  const byCat = [[], [], [], []] // 0=GK, 1=DEF, 2=MID, 3=FWD
  for (const p of starters) byCat[posCat(p.position)].push(p)

  const nOutfield = lines.length - 1 // hors ligne gardien (lines[0])
  const ordered = []

  // GK / DEF / FWD : toujours UNE seule ligne chacun (jamais scindée par la
  // notation de formation X-Y-Z) → trier par couloir directement ne pose pas
  // de risque de mélanger deux lignes différentes.
  byCat[0].sort(byLane)
  byCat[1].sort(byLane)
  byCat[3].sort(byLane)

  if (nOutfield <= 1) {
    // Formation dégénérée (une seule ligne de champ) : tout regrouper.
    byCat[2].sort(byLane)
    ordered.push(...byCat[0], ...byCat[1], ...byCat[2], ...byCat[3])
  } else {
    // ⚠️ BUG CORRIGÉ (3e passe, confirmé sur compo réelle) : le milieu (byCat[2])
    // est la SEULE catégorie qui peut se scinder en plusieurs lignes réelles
    // (ex: 4-2-3-1 → ligne MDC à 2 + ligne MOC à 3). Trancher dans l'ordre BRUT
    // de l'API (tentative précédente) supposait que l'API groupe déjà les
    // joueurs par ligne de profondeur — faux dans les faits : un vrai double
    // pivot ("RM"/"LM" utilisés par la source pour ce rôle) pouvait être
    // mélangé, dans l'ordre API, avec le bloc offensif ("AM-L"/"AM-R"), et le
    // tranchage par index faisait alors atterrir le double pivot dans la ligne
    // offensive et inversement.
    // Fix : trier D'ABORD tout le bloc milieu par PROFONDEUR (depthWeight —
    // DM/CDM/MDC/LM/RM/MG/MD = reculé, AM/CAM/MOC/MOF = avancé, tri stable
    // pour les codes sans info de profondeur), PUIS trancher en lignes dans cet
    // ordre (la 1ère ligne du milieu, la plus proche de la défense, reçoit les
    // profondeurs les plus reculées), et ENFIN trier chaque ligne résultante
    // par couloir gauche→droite pour l'ordre à l'intérieur de CETTE ligne.
    // 13/12 : attaquants latéralisés (CF-L/CF-R) descendus dans le « 2 » d'un 3-4-2-1 quand
    // il manque des milieux — voir utils/lineupLines.js.
    const midSlots = lines.slice(2, -1).reduce((a, b) => a + b, 0)
    const fwdSlots = lines[lines.length - 1]
    const borrowed = borrowForwardsForMidLines(
      byCat[2],
      byCat[3],
      midSlots,
      fwdSlots,
      x => laneWeight(x.position) !== 2,
    )
    byCat[3] = borrowed.fwds
    const midSorted = [
      ...[...byCat[2]].sort((a, b) => depthWeight(a.position) - depthWeight(b.position)),
      ...borrowed.mids.slice(byCat[2].length),
    ]
    let midIdx = 0
    for (let li = 0; li < lines.length; li++) {
      if (li === 0) {
        ordered.push(...byCat[0])
        continue
      } // GK
      if (li === 1) {
        ordered.push(...byCat[1])
        continue
      } // 1ère ligne = DEF
      if (li === lines.length - 1) {
        ordered.push(...byCat[3])
        continue
      } // dernière ligne = FWD
      // ligne(s) intermédiaire(s) = MID, réparti par profondeur puis trié par couloir
      const n = lines[li]
      const slice = midSorted.slice(midIdx, midIdx + n)
      slice.sort(byLane)
      ordered.push(...slice)
      midIdx += n
    }
  }

  // Reliquat (mismatch de comptage entre la formation déclarée et les
  // catégories réellement reçues) : rattaché à la fin plutôt que perdu.
  const placed = new Set(ordered)
  for (const p of starters) if (!placed.has(p)) ordered.push(p)

  return ordered
}

// Coordonnée "ligne:colonne" fournie par api-football (ex: "2:3"), propre à
// CE match — voir commentaire dans useApiFootball.js. Contrairement au champ
// "poste" (registre général du joueur, parfois périmé — cause des DC/DG
// inversés constatés), le grid ne peut pas être faux : il décrit où le
// joueur a réellement été placé sur le schéma tactique publié pour ce match.
function parseGrid(g) {
  if (typeof g !== 'string') return null
  const m = g.match(/^(\d+):(\d+)$/)
  if (!m) return null
  return { row: Number(m[1]), col: Number(m[2]) }
}

// Placement par grid : fiable à 100% quand disponible (tous les titulaires
// doivent l'avoir, sinon on abandonne et on retombe sur l'heuristique
// posCat/formation ci-dessous — pas de mélange partiel, trop risqué).
function getPositionsFromGrid(starters) {
  const byRow = new Map()
  for (const p of starters) {
    const g = parseGrid(p.grid)
    if (!g) return null
    if (!byRow.has(g.row)) byRow.set(g.row, [])
    byRow.get(g.row).push({ p, col: g.col })
  }
  const rows = [...byRow.keys()].sort((a, b) => a - b)
  const yPcts = LINE_Y[rows.length] ?? LINE_Y[4]
  const out = []
  rows.forEach((r, li) => {
    const arr = byRow.get(r).sort((a, b) => a.col - b.col)
    const y = T + (yPcts[li] ?? yPcts[yPcts.length - 1]) * IH
    const n = arr.length
    arr.forEach((entry, j) => {
      const x = L + ((j + 0.5) * IW) / n
      out.push({ leftPct: (x / PW) * 100, topPct: (y / PH) * 100, slotPct: (IW / PW / n) * 100, player: entry.p })
    })
  })
  return out
}

function getPositions(starters, formation) {
  const fromGrid = getPositionsFromGrid(starters)
  if (fromGrid) return fromGrid

  const parts = (formation ?? '')
    .split('-')
    .map(Number)
    .filter(n => n > 0)
  const valid = parts.length > 0 && parts.reduce((a, b) => a + b, 0) === starters.length - 1
  const lines = valid ? [1, ...parts] : fallbackLines(starters)
  const yPcts = LINE_Y[lines.length] ?? LINE_Y[4]
  const ordered = groupByRealLine(starters, lines)
  const out = []
  let idx = 0
  for (let li = 0; li < lines.length; li++) {
    const n = lines[li]
    const y = T + yPcts[li] * IH
    for (let j = 0; j < n; j++) {
      const x = L + ((j + 0.5) * IW) / n
      out.push({
        leftPct: (x / PW) * 100,
        topPct: (y / PH) * 100,
        slotPct: (IW / PW / n) * 100,
        player: ordered[idx] ?? null,
      })
      idx++
    }
  }
  return out
}

// ── Dot joueur ────────────────────────────────────────────────────────────────
// goalCount : nombre de buts marqués par CE joueur dans ce match (0 = rien
// affiché) — demande explicite : petit badge ballon façon appli/site foot,
// avec "x2"/"x3" si doublé/triplé plutôt que d'empiler plusieurs ballons.
// ── Remplacements (20/11) ─────────────────────────────────────────────────────
// Icône double flèche (verte ↑ entrant, rouge ↓ sortant) — même dessin que SubIcon (MatchModal.jsx),
// recopiée ici pour éviter un import circulaire (MatchModal importe ce fichier).
function SwapIcon({ size = 10 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" aria-hidden="true" style={{ display: 'block', flexShrink: 0 }}>
      <path
        d="M6 16V5M6 5 2.8 8.2M6 5l3.2 3.2"
        fill="none"
        stroke="#22c55e"
        strokeWidth="2.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M14 4v11m0 0-3.2-3.2M14 15l3.2-3.2"
        fill="none"
        stroke="#ef4444"
        strokeWidth="2.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

// Boucle des pastilles remplacées (20/11, choix utilisateur) : remplaçant 8 s, titulaire 5 s.
const SHOW_SUB_MS = 8000
const SHOW_STARTER_MS = 5000

const reduceMotion = () =>
  typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches

const minuteLabel = m => {
  const t = String(m ?? '').trim()
  return !t ? '' : t.endsWith("'") ? t : `${t}'`
}

// Pastille ronde du joueur.

function GoalBadge({ count }) {
  if (!(count > 0)) return null
  return (
    <div
      style={{
        position: 'absolute',
        top: '-6px',
        right: count > 1 ? '-14px' : '-6px',
        height: '17px',
        minWidth: '17px',
        padding: count > 1 ? '0 5px 0 3px' : '0',
        borderRadius: '9px',
        background: '#0a0c14',
        border: '1.5px solid rgba(255,255,255,0.25)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: '2px',
        fontSize: '10px',
        lineHeight: 1,
        zIndex: 3,
      }}
      aria-label={`${count} but${count > 1 ? 's' : ''}`}
    >
      <span aria-hidden="true" style={{ fontSize: '10px' }}>
        ⚽
      </span>
      {count > 1 && (
        <span
          style={{ fontSize: '9px', fontWeight: 700, color: 'rgba(255,255,255,0.75)', fontFamily: 'var(--sf-font-ui)' }}
        >
          x{count}
        </span>
      )}
    </div>
  )
}

// Titulaire remplacé (20/11, demande utilisateur) : sa pastille se retourne et montre le numéro et le
// nom du joueur qui a fini le match à sa place. Retournements dans l'ordre des changements
// (flipDelay), puis en boucle (remplaçant 8 s, titulaire 5 s) ; toucher une pastille la retourne.
// L'étiquette « double flèche + minute » reste affichée en permanence (on voit toujours qui a été
// remplacé). Retournement en 2D (aplatissement horizontal, échange du contenu au milieu) et plus en
// 3D : sur iPhone, la 3D faisait disparaître les ballons des buteurs derrière la pastille.
const FLIP_MS = 600
// Maillots (13/12, demande utilisateur) : à la place des ronds, une silhouette de maillot. Couleurs
// FIXES et non celles du club — ESPN ne dit pas quel maillot l'équipe porte ce jour-là : rouge pour
// l'équipe à domicile, noir pour l'équipe à l'extérieur, orange pour les gardiens. Dessin générique
// (pas de bande ni de rayures : on ne reproduit pas les vrais maillots des clubs).
const KITS = {
  home: { body: '#dc2626', trim: '#ffffff', num: '#ffffff', edge: 'rgba(0,0,0,0.45)' },
  away: { body: '#111318', trim: '#e5e7eb', num: '#ffffff', edge: 'rgba(255,255,255,0.55)' },
  gk: { body: '#f59e0b', trim: '#1a1a1a', num: '#1a1a1a', edge: 'rgba(0,0,0,0.45)' },
}
function JerseyFace({ kit, num }) {
  const k = KITS[kit] ?? KITS.home
  return (
    <div style={{ position: 'absolute', inset: 0, filter: 'drop-shadow(0 2px 4px rgba(0,0,0,0.55))' }}>
      <svg viewBox="-30 -2 60 50" width="100%" height="100%" aria-hidden="true">
        <path
          d="M-9 0 L-23 7 L-29 21 L-19 26 L-15 19 L-15 46 L15 46 L15 19 L19 26 L29 21 L23 7 L9 0 Q0 8 -9 0 Z"
          fill={k.body}
          stroke={k.edge}
          strokeWidth="1.2"
          strokeLinejoin="round"
        />
        <path d="M-29 21 L-19 26 L-18 23.8 L-27.9 18.8 Z M29 21 L19 26 L18 23.8 L27.9 18.8 Z" fill={k.trim} />
        <path d="M-9 0 Q0 8 9 0 L6.5 0 Q0 4.5 -6.5 0 Z" fill={k.trim} />
      </svg>
      <span
        style={{
          position: 'absolute',
          left: 0,
          right: 0,
          top: '34%',
          textAlign: 'center',
          fontSize: 'clamp(11px, 3.1vw, 14px)',
          fontWeight: 800,
          fontFamily: 'var(--sf-font-ui)',
          color: k.num,
          lineHeight: 1,
        }}
      >
        {num}
      </span>
    </div>
  )
}
// Nom complet (16/12, demande utilisateur : « des noms coupés avec un point, mieux d'avoir le nom
// complet, et s'il est vraiment trop long le faire défiler pas trop vite ») : le texte entier est
// affiché ; s'il dépasse la place, il défile doucement (~14 px/s, pause à chaque bout) puis revient.
// Mouvement réduit demandé par le système : pas de défilement, points de suspension comme avant.
function MarqueeText({ children, align = 'center' }) {
  const boxRef = useRef(null)
  const txtRef = useRef(null)
  const [dist, setDist] = useState(0)
  useLayoutEffect(() => {
    const box = boxRef.current
    const txt = txtRef.current
    if (!box || !txt) return
    let raf = 0
    const measure = () => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => {
        const d = Math.ceil(txt.scrollWidth - box.clientWidth)
        setDist(d > 2 ? d : 0)
      })
    }
    measure()
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null
    ro?.observe(box)
    document.fonts?.ready?.then(measure).catch(() => {})
    return () => {
      cancelAnimationFrame(raf)
      ro?.disconnect()
    }
  }, [children])
  const moving = dist > 0 && !reduceMotion()
  const dur = Math.max(5, dist / 14 + 3)
  return (
    <span
      ref={boxRef}
      style={{
        display: 'block',
        overflow: 'hidden',
        whiteSpace: 'nowrap',
        textOverflow: moving ? 'clip' : 'ellipsis',
        textAlign: moving ? 'left' : align,
      }}
    >
      <span
        ref={txtRef}
        style={{
          display: 'inline-block',
          ...(moving
            ? { '--sf-mq': `-${dist}px`, animation: `sfMarquee ${dur}s ease-in-out infinite alternate` }
            : null),
        }}
      >
        {children}
      </span>
    </span>
  )
}

function PlayerDot({
  leftPct,
  topPct,
  player,
  kit = 'home',
  goalCount = 0,
  subGoalCount = 0,
  flipDelay = 0,
  nameWidth = null,
  compact = false,
}) {
  const sub = player?.replacedBy ?? null
  const [shown, setShown] = useState(false) // true = remplaçant affiché
  const [spin, setSpin] = useState(0) // relance l'animation à chaque retournement
  const swapRef = useRef(null)
  const flipTo = v => {
    if (reduceMotion()) {
      setShown(v)
      return
    }
    setSpin(k => k + 1)
    clearTimeout(swapRef.current)
    swapRef.current = setTimeout(() => setShown(v), FLIP_MS / 2)
  }
  useEffect(() => {
    if (!sub) return
    if (reduceMotion()) {
      const t0 = setTimeout(() => setShown(true), 0)
      return () => clearTimeout(t0)
    }
    // Remplaçant affiché SHOW_SUB_MS, puis titulaire SHOW_STARTER_MS, et ainsi de suite.
    let t = null
    const showSub = () => {
      flipTo(true)
      t = setTimeout(showStarter, SHOW_SUB_MS)
    }
    const showStarter = () => {
      flipTo(false)
      t = setTimeout(showSub, SHOW_STARTER_MS)
    }
    t = setTimeout(showSub, flipDelay)
    return () => {
      clearTimeout(t)
      clearTimeout(swapRef.current)
    }
  }, [sub, flipDelay])

  if (!player) return null
  const isGK = ['GK', 'G', 'GB'].includes(stripSide(player.position))
  const label = pitchName(player.name, player.shortName, compact)
  const subLabel = sub ? pitchName(sub.name, sub.shortName, compact) : ''
  const showSub = !!sub && shown
  const anim = reduceMotion() ? 'none' : undefined
  const nameStyle = {
    position: 'absolute',
    inset: 0,
    textAlign: 'center',
    fontSize: 'clamp(8.5px, 2.6vw, 11px)',
    lineHeight: 1.35,
    fontWeight: 600,
    whiteSpace: 'nowrap',
    fontFamily: 'var(--sf-font-ui)',
    textShadow: '0 1px 5px rgba(0,0,0,0.95)',
    letterSpacing: '0.01em',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    transition: anim ?? 'opacity .25s ease',
  }

  return (
    <div
      onClick={sub ? () => flipTo(!shown) : undefined}
      style={{
        position: 'absolute',
        left: `${leftPct}%`,
        top: `${topPct}%`,
        transform: 'translate(-50%, -50%)',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: 'clamp(3px, 1vw, 5px)',
        zIndex: 2,
        cursor: sub ? 'pointer' : undefined,
        WebkitTapHighlightColor: 'transparent',
      }}
    >
      <div
        style={{
          position: 'relative',
          width: 'clamp(32px, 9.5vw, 42px)',
          height: 'clamp(32px, 9.5vw, 42px)',
          flexShrink: 0,
        }}
      >
        <div
          key={spin}
          style={{
            position: 'absolute',
            inset: 0,
            animation: spin > 0 && !anim ? `sfDotFlip ${FLIP_MS}ms ease-in-out` : 'none',
          }}
        >
          <JerseyFace kit={isGK ? 'gk' : kit} num={showSub ? (sub.number ?? '') : (player.number ?? '')} />
        </div>
        <GoalBadge count={showSub ? subGoalCount : goalCount} />
        {sub && (
          <div
            style={{
              position: 'absolute',
              top: '-7px',
              left: '-16px',
              height: '16px',
              padding: '0 4px 0 3px',
              borderRadius: '8px',
              background: '#0a0c14',
              border: '1.5px solid rgba(255,255,255,0.22)',
              display: 'flex',
              alignItems: 'center',
              gap: '2px',
              fontSize: '9px',
              fontWeight: 700,
              color: 'rgba(255,255,255,0.8)',
              fontFamily: 'var(--sf-font-ui)',
              lineHeight: 1,
              zIndex: 3,
            }}
            aria-label={`Remplacé à la ${minuteLabel(sub.minute)}`}
          >
            <SwapIcon />
            {minuteLabel(sub.minute)}
          </div>
        )}
      </div>
      {/* Hauteur = 1,35 × la taille du texte (20/11) : avant, les lettres qui descendent (g, y, p) étaient coupées. */}
      <div
        style={{
          position: 'relative',
          height: 'calc(clamp(8.5px, 2.6vw, 11px) * 1.35)',
          // Largeur = place réelle du joueur sur sa ligne, moins un espace (16/12) : avant, 76 px fixes
          // sur ordinateur, les noms d'une ligne à 5 se touchaient. Plus long → défilement (MarqueeText).
          width: nameWidth != null ? `${nameWidth}px` : 'clamp(54px, 17.5vw, 76px)',
        }}
      >
        <span
          style={{
            ...nameStyle,
            // 13/12 (demande utilisateur) : noms en blanc, gardien compris.
            color: '#fff',
            overflow: 'visible',
            opacity: showSub ? 0 : 1,
          }}
        >
          {/* Petite étiquette sombre derrière chaque nom (16/12) : on voit où un nom s'arrête et où
              le suivant commence, même sur une ligne à 5. */}
          <span
            style={{
              display: 'inline-block',
              maxWidth: '100%',
              padding: '0 4px',
              borderRadius: '4px',
              background: 'rgba(6, 9, 12, 0.6)',
              overflow: 'hidden',
              verticalAlign: 'top',
            }}
          >
            <MarqueeText>{label}</MarqueeText>
          </span>
        </span>
        {/* Remplaçant entré : nom dans un rectangle vert (13/12, demande utilisateur) pour le
            distinguer du titulaire au premier coup d'œil. */}
        {sub && (
          <span style={{ ...nameStyle, overflow: 'visible', opacity: showSub ? 1 : 0 }}>
            <span
              style={{
                display: 'inline-block',
                maxWidth: '100%',
                padding: '0 5px',
                borderRadius: '4px',
                background: '#16a34a',
                color: '#fff',
                textShadow: 'none',
                overflow: 'hidden',
                verticalAlign: 'top',
              }}
            >
              <MarqueeText>{subLabel}</MarqueeText>
            </span>
          </span>
        )}
      </div>
    </div>
  )
}

// ── Terrain HTML/CSS ──────────────────────────────────────────────────────────
const minuteNum = m => {
  const [a, b] = String(m ?? '')
    .replace(/'/g, '')
    .split('+')
  return (parseInt(a, 10) || 0) + (parseInt(b, 10) || 0) / 100
}

function Pitch({ formation, positions, goals, kit = 'home' }) {
  const subOrder = [
    ...new Set(
      positions
        .map(p => p.player?.replacedBy)
        .filter(Boolean)
        .map(r => minuteNum(r.minute)),
    ),
  ].sort((a, b) => a - b)
  // Largeur réelle du terrain, pour donner à chaque nom la place de son joueur sur la ligne.
  const pitchRef = useRef(null)
  const [pitchW, setPitchW] = useState(0)
  useLayoutEffect(() => {
    const el = pitchRef.current
    if (!el) return
    const measure = () => setPitchW(el.clientWidth)
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const nameWidthFor = slotPct =>
    pitchW > 0 && slotPct ? Math.max(40, Math.min(76, Math.floor((pitchW * slotPct) / 100) - 10)) : null
  return (
    <div
      ref={pitchRef}
      style={{
        position: 'relative',
        width: '100%',
        aspectRatio: '3 / 4',
        background: 'linear-gradient(180deg, #0f2214 0%, #0d1e11 50%, #0b1a0e 100%)',
        overflow: 'hidden',
      }}
    >
      {/* Bandes gazon alternées */}
      <div
        style={{
          position: 'absolute',
          inset: 0,
          pointerEvents: 'none',
          backgroundImage:
            'repeating-linear-gradient(to bottom,' +
            'rgba(255,255,255,0.022) 0px,' +
            'rgba(255,255,255,0.022) 46px,' +
            'transparent 46px,' +
            'transparent 92px)',
        }}
      />

      {/* Bordure terrain */}
      <div
        style={{
          position: 'absolute',
          top: 8,
          left: 8,
          right: 8,
          bottom: 8,
          border: '1px solid rgba(255,255,255,0.1)',
          borderRadius: 2,
          pointerEvents: 'none',
        }}
      />

      {/* Ligne médiane */}
      <div
        style={{
          position: 'absolute',
          left: 8,
          right: 8,
          top: '50%',
          height: 1,
          background: 'rgba(255,255,255,0.09)',
          pointerEvents: 'none',
        }}
      />

      {/* Cercle central */}
      <div
        style={{
          position: 'absolute',
          left: '50%',
          top: '50%',
          width: '25%',
          aspectRatio: '1',
          transform: 'translate(-50%, -50%)',
          border: '1px solid rgba(255,255,255,0.07)',
          borderRadius: '50%',
          pointerEvents: 'none',
        }}
      />

      {/* Point central */}
      <div
        style={{
          position: 'absolute',
          left: '50%',
          top: '50%',
          width: 5,
          height: 5,
          background: 'rgba(255,255,255,0.2)',
          borderRadius: '50%',
          transform: 'translate(-50%, -50%)',
          pointerEvents: 'none',
        }}
      />

      {/* Surface de réparation haute */}
      <div
        style={{
          position: 'absolute',
          left: '50%',
          top: 8,
          width: '49%',
          height: '14%',
          transform: 'translateX(-50%)',
          border: '1px solid rgba(255,255,255,0.07)',
          borderTop: 'none',
          pointerEvents: 'none',
        }}
      />

      {/* Surface de réparation basse */}
      <div
        style={{
          position: 'absolute',
          left: '50%',
          bottom: 8,
          width: '49%',
          height: '14%',
          transform: 'translateX(-50%)',
          border: '1px solid rgba(255,255,255,0.07)',
          borderBottom: 'none',
          pointerEvents: 'none',
        }}
      />

      {/* But haut */}
      <div
        style={{
          position: 'absolute',
          left: '50%',
          top: 8,
          width: '22%',
          height: '5%',
          transform: 'translateX(-50%)',
          border: '1px solid rgba(255,255,255,0.07)',
          borderTop: 'none',
          background: 'rgba(255,255,255,0.025)',
          pointerEvents: 'none',
        }}
      />

      {/* But bas */}
      <div
        style={{
          position: 'absolute',
          left: '50%',
          bottom: 8,
          width: '22%',
          height: '5%',
          transform: 'translateX(-50%)',
          border: '1px solid rgba(255,255,255,0.07)',
          borderBottom: 'none',
          background: 'rgba(255,255,255,0.025)',
          pointerEvents: 'none',
        }}
      />

      {/* Label formation */}
      {formation && (
        <div
          style={{
            position: 'absolute',
            top: 13,
            left: 14,
            fontSize: 9,
            fontWeight: 700,
            letterSpacing: '0.12em',
            color: 'rgba(255,255,255,0.15)',
            fontFamily: 'var(--sf-font-ui)',
            pointerEvents: 'none',
          }}
        >
          {formation}
        </div>
      )}

      {/* Joueurs — les remplacés se retournent dans l'ordre des minutes (0,7 s puis +0,65 s par minute de changement) */}
      {positions.map(({ leftPct, topPct, slotPct, player }, i) =>
        player ? (
          <PlayerDot
            key={i}
            leftPct={leftPct}
            topPct={topPct}
            player={player}
            kit={kit}
            nameWidth={nameWidthFor(slotPct)}
            compact={slotPct != null && slotPct < 20}
            goalCount={goals?.[normName(player.shortName || player.name)] ?? 0}
            subGoalCount={
              player.replacedBy ? (goals?.[normName(player.replacedBy.shortName || player.replacedBy.name)] ?? 0) : 0
            }
            flipDelay={player.replacedBy ? 700 + subOrder.indexOf(minuteNum(player.replacedBy.minute)) * 650 : 0}
          />
        ) : null,
      )}
    </div>
  )
}

// ── Cellule joueur (liste) ────────────────────────────────────────────────────
function PlayerCell({ player, isSub }) {
  const cat = posCat(player.position)
  const catC = CAT_COLOR[cat]
  // Si le code brut n'est pas reconnu, `player.position` peut être une chaîne
  // vide (ex: source qui renvoie une catégorie non mappée) — dans ce cas
  // `?? player.position` ne rattrape rien car '' n'est pas null/undefined,
  // et le poste s'affichait invisible plutôt qu'incompréhensible. On retombe
  // désormais sur positionName (texte brut de la source) puis sur '—'.
  const posLabel = POS_LABEL[stripSide(player.position)] || player.position || player.positionName || '—'
  const nm = formatName(player.name, player.shortName)

  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 6,
        padding: '5px 10px',
        borderTop: '1px solid rgba(255,255,255,0.035)',
        minWidth: 0,
      }}
    >
      <span
        style={{
          fontSize: 8,
          fontWeight: 700,
          flexShrink: 0,
          fontFamily: 'var(--sf-font-ui)',
          letterSpacing: '0.03em',
          color: isSub ? 'rgba(255,255,255,0.38)' : catC,
          background: isSub ? 'rgba(255,255,255,0.05)' : alpha(catC, 0.1),
          border: `1px solid ${isSub ? 'rgba(255,255,255,0.1)' : alpha(catC, 0.28)}`,
          borderRadius: 3,
          padding: '2px 5px',
          minWidth: 28,
          textAlign: 'center',
        }}
      >
        {posLabel}
      </span>
      <span
        style={{
          flex: 1,
          fontSize: 10.5,
          fontWeight: isSub && player.subOn == null ? 400 : 500,
          // Remplaçant entré : en clair comme un titulaire ; titulaire sorti : un peu atténué.
          color: isSub
            ? player.subOn != null
              ? 'rgba(255,255,255,0.85)'
              : 'rgba(255,255,255,0.38)'
            : player.subOff != null
              ? 'rgba(255,255,255,0.5)'
              : 'rgba(255,255,255,0.85)',
          minWidth: 0,
        }}
      >
        <MarqueeText align="left">{nm}</MarqueeText>
      </span>
      {/* Remplacements (20/11) : ↓ minute en rouge sur le titulaire sorti, ↑ minute en vert sur l'entrant */}
      {(isSub ? player.subOn : player.subOff) != null && (
        <span
          style={{
            fontSize: 9.5,
            fontWeight: 800,
            color: isSub ? '#22c55e' : '#ef4444',
            flexShrink: 0,
            whiteSpace: 'nowrap',
            fontFamily: 'var(--sf-font-ui)',
          }}
        >
          {isSub ? '↑' : '↓'} {minuteLabel(isSub ? player.subOn : player.subOff)}
        </span>
      )}
      <span
        style={{
          fontSize: 9,
          fontWeight: 700,
          color: 'rgba(255,255,255,0.2)',
          flexShrink: 0,
          fontFamily: 'var(--sf-font-ui)',
        }}
      >
        {player.number ?? ''}
      </span>
    </div>
  )
}

// ── Grille titulaires / remplaçants ──────────────────────────────────────────
function PlayerGrid({ starters, subs }) {
  const headerStyle = {
    padding: '5px 10px 4px',
    fontSize: 8,
    letterSpacing: '1.2px',
    textTransform: 'uppercase',
    color: 'rgba(255,255,255,0.22)',
    fontFamily: 'var(--sf-font-ui)',
  }
  return (
    // className « lineupGrid » : crochet de style pour la version ordinateur (liste agrandie), sans effet sur mobile
    <div className="lineupGrid" style={{ display: 'flex', borderTop: '1px solid rgba(255,255,255,0.06)' }}>
      <div style={{ flex: 1, minWidth: 0, borderRight: '1px solid rgba(255,255,255,0.06)' }}>
        <div style={headerStyle}>Titulaires</div>
        {starters.map((p, i) => (
          <PlayerCell key={i} player={p} isSub={false} />
        ))}
      </div>
      {subs?.length > 0 && (
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={headerStyle}>⇄ Remplaçants</div>
          {subs.map((p, i) => (
            <PlayerCell key={i} player={p} isSub={true} />
          ))}
        </div>
      )}
    </div>
  )
}

// ── Composant principal ───────────────────────────────────────────────────────
// ⚠️ AJOUT `singleTeam` (28/10, demande utilisateur : compo de l'équipe dans
// la fiche équipe, TeamSearchPage.jsx) : ce composant affichait TOUJOURS les
// 2 onglets home/away, même en ne passant qu'un seul côté (`away` vide) —
// pertinent dans un contexte "match" (les 2 côtés existent toujours), pas
// dans une fiche équipe où il n'y a qu'UNE compo à montrer, sans adversaire
// réel associé. `singleTeam=true` masque l'onglet et force `home` comme
// seule équipe affichée — opt-in, par défaut `false` : les 2 call sites
// existants (MatchModal.jsx, ComposTab) sont strictement inchangés.
export default function LineupPitch({
  home,
  away,
  isCountry = false,
  hColor = '#ef4444',
  aColor = '#eadfdfe4',
  goals = {},
  singleTeam = false,
  autoSwitchMs = 0,
}) {
  const [activeTeam, setActiveTeam] = useState('home')
  // Bascule automatique domicile ↔ extérieur (13/12, page d'un match sur ordinateur) : pour voir
  // les 2 compos sans cliquer. En pause tant que la souris BOUGE sur la compo (lecture) ; une
  // souris restée immobile autant de temps que l'intervalle ne bloque plus rien (choix
  // utilisateur : une souris oubliée dessus ne doit pas arrêter le défilement). Un clic sur un
  // onglet relance un cycle complet sur l'équipe choisie.
  const lastMoveRef = useRef(-Infinity)
  const lastSwitchRef = useRef(0)
  const canAuto = autoSwitchMs > 0 && !singleTeam && !!home?.starters?.length && !!away?.starters?.length
  useEffect(() => {
    if (!canAuto) return
    // Horloge des événements (performance.now / event.timeStamp), la même partout ici.
    lastSwitchRef.current = performance.now()
    const id = setInterval(() => {
      const now = performance.now()
      if (now - lastMoveRef.current < autoSwitchMs) return
      if (now - lastSwitchRef.current < autoSwitchMs) return
      lastSwitchRef.current = now
      setActiveTeam(t => (t === 'home' ? 'away' : 'home'))
    }, 1000)
    return () => clearInterval(id)
  }, [canAuto, autoSwitchMs])
  const noteMove = e => {
    lastMoveRef.current = e.timeStamp
  }
  const pickTeam = (key, e) => {
    setActiveTeam(key)
    lastSwitchRef.current = e.timeStamp
  }

  if (!home?.starters?.length && !away?.starters?.length) return null

  const team = singleTeam || activeTeam === 'home' ? home : away
  const positions = getPositions(team.starters ?? [], team.formation)

  return (
    <div
      onMouseMove={canAuto ? noteMove : undefined}
      onWheel={canAuto ? noteMove : undefined}
      style={{
        background: '#0a0c14',
        borderRadius: '1rem',
        overflow: 'hidden',
        border: '1px solid rgba(255,255,255,0.07)',
        maxWidth: '480px',
        margin: '0 auto',
      }}
    >
      {/* Onglets équipes (masqués en mode singleTeam) */}
      {!singleTeam && (
        <div style={{ display: 'flex', borderBottom: '1px solid rgba(255,255,255,0.07)' }}>
          {[
            { key: 'home', t: home, c: hColor },
            { key: 'away', t: away, c: aColor },
          ].map(({ key, t, c }) => {
            const act = activeTeam === key
            return (
              <button
                key={key}
                onClick={e => pickTeam(key, e)}
                style={{
                  flex: 1,
                  padding: '10px 8px',
                  cursor: 'pointer',
                  background: act ? alpha(c, 0.08) : 'transparent',
                  border: 'none',
                  borderBottom: `2px solid ${act ? c : 'transparent'}`,
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  gap: 3,
                  transition: 'all .15s',
                }}
              >
                {t?.crest && (
                  // data-crest="club"/"country" branché sur le système partagé
                  // de index.css (forme + object-fit + correctifs par équipe),
                  // au lieu de dupliquer la logique en inline comme avant.
                  <div data-crest={isCountry ? 'country' : 'club'} style={{ width: 24, height: 24, flexShrink: 0 }}>
                    <img src={t.crest} alt="" data-team={t?.name} style={{ width: '100%', height: '100%' }} />
                  </div>
                )}
                <span
                  style={{
                    fontSize: 10,
                    fontWeight: 700,
                    fontFamily: 'var(--sf-font-ui)',
                    textTransform: 'uppercase',
                    letterSpacing: '0.05em',
                    color: act ? c : 'rgba(255,255,255,0.35)',
                  }}
                >
                  {t?.name ?? key}
                </span>
                {t?.formation && (
                  <span
                    style={{
                      fontSize: 9.5,
                      fontFamily: 'var(--sf-font-ui)',
                      color: act ? c : 'rgba(255,255,255,0.2)',
                      background: act ? alpha(c, 0.1) : 'transparent',
                      border: `1px solid ${act ? alpha(c, 0.3) : 'transparent'}`,
                      borderRadius: 4,
                      padding: '1px 6px',
                    }}
                  >
                    {t.formation}
                  </span>
                )}
              </button>
            )
          })}
        </div>
      )}

      {/* Terrain */}
      <Pitch
        key={singleTeam ? 'home' : activeTeam}
        formation={team.formation}
        positions={positions}
        goals={goals}
        kit={singleTeam || activeTeam === 'home' ? 'home' : 'away'}
      />

      {/* Liste joueurs */}
      <PlayerGrid starters={team.starters ?? []} subs={team.subs ?? []} />
    </div>
  )
}
