import { useState, useMemo, useCallback, useEffect, useRef, useLayoutEffect } from 'react'
import MatchsSwitch from './MatchsSwitch'
import { createPortal } from 'react-dom'
import './../resultats.css'
import './../compHeader.css'
// La vue "Par poule" réutilise les classes matchs__wc* définies dans match.css
// (celui de la page Programme). Comme Programme est chargée en lazy et que
// Resultat.jsx ne l'importait pas lui-même, ces classes restaient sans style
// tant qu'on n'avait pas visité Programme au moins une fois dans la session.
import './../match.css'
import {
  COMPETITIONS,
  TOP_COMPETITIONS,
  SINGLE_MATCH_COMPS,
  DOMESTIC_CUPS,
  resolveCompFamily,
} from '../data/competitions'
import CompFamilyMenu from './CompFamilyMenu'
import { formatGroupName } from '../utils/groupName'
import { lockBodyScroll } from '../utils/scrollLock'

// ⚠️ AJOUT (16/08, demande explicite utilisateur) : le sélecteur de
// championnat (mobile + desktop) n'affiche pas les compétitions à 1 seul
// match par an (USC/TDC/CS, voir SINGLE_MATCH_COMPS) — rien d'utile à y
// naviguer la quasi-totalité de l'année. Le match reste normalement
// accessible via la card Accueil le jour J et sa page dédiée au clic.
const SWITCHER_COMPETITIONS = TOP_COMPETITIONS.filter(c => !SINGLE_MATCH_COMPS.has(c.id))
import { translateTeam } from '../data/teamNames.js'
import { useMatches, groupRounds, TTL } from '../hooks/useMatchs'
import { useRecentDaysMatches, useTodayMatches } from '../hooks/useTodayMatches'
// ⚠️ MatchCard extrait dans ResultCard.jsx (demande utilisateur : même style
// de card réutilisé aussi par le panneau Résultats récents de l'Accueil,
// voir accueil/ResultPanel.jsx) — alias conservé ici pour ne pas renommer
// tous les points d'appel de ce fichier (journée/poule/GroupModal/Tous).
import { ResultCard as MatchCard } from './ResultCard'
import { GroupModal } from './GroupModal'
import { useLiveData } from '../context/LiveProvider'
import { getMatchState, getRecentlyFinishedMatches, clearRecentlyFinished } from '../utils/matchStateTracker'
import { mergeLive } from '../utils/matchUtils'
import { usePersistedState, NAV_POSITION_TTL } from '../hooks/usePersistedState'
import { fuzzyTeam } from '../utils/espnSummaryParse'
import { useIsDesktop } from '../desktop/useIsDesktop'
import { ResultatsDesktop } from '../desktop/ResultatsDesktop'

// ⚠️ BUG CORRIGÉ (02/11, captures d'écran utilisateur : Sassuolo-Fiorentina
// affiché EN DOUBLE dans "Journée 10" Serie A, avec 2 scores différents —
// 2-4 et 1-2 — pour le MÊME match réel) : le pont ESPN (bridgeSource, voir
// `matches` plus bas) ne dédupliquait `extra` contre `fdMatches` QUE par
// `m.id` (known.has(m.id)) — mais un match suivi en direct via liveTracker
// (markLive, appelé depuis Accueil/Live.jsx qui sourcent ESPN pour l'onglet
// "Aujourd'hui") porte l'id ESPN-natif de ce match, jamais l'id numérique
// football-data.org utilisé par `fdMatches` ici. Pour les 6 grands
// championnats (double-sourcés ESPN+FD.org), ces 2 ids ne coïncident
// JAMAIS pour un même vrai match — `known.has(m.id)` était donc TOUJOURS
// faux pour ce cas, et le match ESPN (avec un score potentiellement figé/
// périmé au moment de la dernière écriture locale) rejoignait `extra` en
// PLUS de l'entrée FD.org déjà correcte et à jour dans `fdMatches` : un
// vrai doublon par IDENTITÉ RÉELLE (mêmes équipes, même date), pas par id.
// Exactement la même classe de bug déjà résolue dans Accueil.jsx via
// `isDuplicateMatch`/`fuzzyTeam` (comparaison par NOM d'équipe + fenêtre de
// 24h, jamais adoptée ici). Corrigé avec le même mécanisme : `isSameRealMatch`
// ci-dessous, utilisé pour exclure de `extra` tout match du pont qui
// correspond déjà à une entrée de `fdMatches` par équipes+date plutôt que
// par id seul.
function isSameRealMatch(m, existingMatches) {
  if (existingMatches.some(e => e.id === m.id)) return true
  const mDate = m.utcDate ? new Date(m.utcDate).getTime() : null
  const mHome = m.homeTeam?.name ?? m.homeTeam?.shortName ?? ''
  const mAway = m.awayTeam?.name ?? m.awayTeam?.shortName ?? ''
  if (!mDate || !mHome || !mAway) return false
  return existingMatches.some(e => {
    if (!e.utcDate) return false
    if (Math.abs(new Date(e.utcDate).getTime() - mDate) > 24 * 60 * 60 * 1000) return false
    const eHome = e.homeTeam?.name ?? e.homeTeam?.shortName ?? ''
    const eAway = e.awayTeam?.name ?? e.awayTeam?.shortName ?? ''
    return fuzzyTeam(mHome, eHome) && fuzzyTeam(mAway, eAway)
  })
}

const fmtDate = d => {
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const date = new Date(d)
  date.setHours(0, 0, 0, 0)
  if (date.getTime() === today.getTime()) return `Aujourd'hui`
  return new Date(d).toLocaleDateString('fr-FR', { weekday: 'short', day: '2-digit', month: 'short' })
}

// MatchCard = alias vers ResultCard (voir import en tête de fichier) —
// extrait dans ResultCard.jsx pour être réutilisable par accueil/ResultPanel.jsx.

// ── Onglet "Tous" (Resultat.jsx) : historique des révisions successives ──
// N'utilise plus <ResultPanel>/ResultHeroCard (accueil.css) — après plusieurs
// retours utilisateur, la version actuelle : navigation jour par jour (comme
// le reste de cette page, voir TousResultsView plus bas) + MatchCard (même
// card que la navigation par championnat plus bas dans ce fichier, avec un
// badge championnat en plus en haut à gauche, seule vraie différence — voir
// son commentaire dédié). groupByDayAll/groupByCompAll : regroupent TOUS les
// jours chargés (RESULTS_DAYS_BACK) — utilisés uniquement pour construire la
// navigation jour par jour et le sous-groupement par compétition DANS le
// jour affiché, pas pour un rendu "tout mélangé" (abandonné, voir retour
// utilisateur "sinon on s'y perd").
function groupByDayAll(matches) {
  const groups = {}
  matches.forEach(m => {
    const day = m.utcDate.slice(0, 10)
    if (!groups[day]) groups[day] = []
    groups[day].push(m)
  })
  return Object.entries(groups)
    .sort(([a], [b]) => b.localeCompare(a))
    .map(([day, ms]) => [day, ms.sort((a, b) => new Date(b.utcDate) - new Date(a.utcDate))])
}
function groupByCompAll(matches) {
  const groups = {}
  matches.forEach(m => {
    const key = m.competition?.id ?? 'other'
    const name = m.competition?.name ?? 'Autre'
    if (!groups[key]) groups[key] = { name, matches: [] }
    groups[key].matches.push(m)
  })
  return Object.values(groups).sort((a, b) => a.name.localeCompare(b.name))
}
function formatAllDayLabel(dateStr) {
  const today = new Date().toISOString().slice(0, 10)
  const yesterday = new Date(Date.now() - 864e5).toISOString().slice(0, 10)
  if (dateStr === today) return "Aujourd'hui"
  if (dateStr === yesterday) return 'Hier'
  return new Date(dateStr).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' })
}

// Composant à PART (pas un simple `if` dans Resultats()) : useRecentDaysMatches
// ne doit tourner QUE quand cet onglet est réellement affiché — un appel
// conditionnel direct dans Resultats() violerait les Rules of Hooks (nombre de
// hooks qui varierait d'un render à l'autre) ; un composant séparé, monté
// seulement quand mainView==='tous', a le même effet sans les violer.
function TousResultsView() {
  const RESULTS_DAYS_BACK = 7
  const { matches, loading } = useRecentDaysMatches(RESULTS_DAYS_BACK)
  const [view, setView] = useState('chrono') // 'chrono' | 'comp'
  const results = useMemo(() => matches.filter(m => m.status === 'FINISHED'), [matches])
  const dayGroups = useMemo(() => groupByDayAll(results), [results])

  // ⚠️ AJOUT (retour utilisateur : "sinon on s'y perd" — tous les jours
  // mélangés d'un coup en scroll continu redevenait confus une fois
  // plusieurs compétitions affichées ensemble) : navigation jour par jour,
  // même principe que le reste de cette page (voir currentRoundKey plus bas
  // dans Resultats()) et que l'ancien ResultPanel de l'Accueil — un jour à
  // la fois, flèche ← vers le passé (jusqu'à RESULTS_DAYS_BACK jours en
  // arrière), flèche → vers aujourd'hui (dayGroups est trié du plus récent
  // au plus vieux, donc index 0 = aujourd'hui/le plus récent avec un
  // résultat). Persisté (même raison que currentRoundKey) pour ne pas
  // repartir d'aujourd'hui à chaque réouverture de l'onglet "Tous".
  // TTL : un JOUR mémorisé vieillit encore plus mal qu'une journée de
  // championnat — au bout de 24h il désigne forcément une date passée.
  const [currentDayStr, setCurrentDayStr] = usePersistedState('resultats_allDay', null, NAV_POSITION_TTL)
  const foundIdx = currentDayStr != null ? dayGroups.findIndex(([day]) => day === currentDayStr) : -1
  const dayIndex = foundIdx >= 0 ? foundIdx : 0
  const dayGroup = dayGroups[dayIndex]
  const dayLabel = dayGroup ? formatAllDayLabel(dayGroup[0]) : null
  const dayMatches = useMemo(() => (dayGroup ? dayGroup[1] : []), [dayGroup])
  const canGoOlder = dayIndex < dayGroups.length - 1
  const canGoNewer = dayIndex > 0
  const goToDayIndex = i => {
    const g = dayGroups[i]
    if (g) setCurrentDayStr(g[0])
  }
  const compGroupsForDay = useMemo(() => groupByCompAll(dayMatches), [dayMatches])

  return (
    <div className="resultats__allPanel">
      <div className="resultats__nav">
        <button
          className="resultats__navBtn"
          onClick={() => goToDayIndex(dayIndex + 1)}
          disabled={!canGoOlder}
          aria-label="Jour précédent"
        >
          ←
        </button>
        <span className="resultats__navLabel">{dayLabel ?? '—'}</span>
        <button
          className="resultats__navBtn"
          onClick={() => goToDayIndex(dayIndex - 1)}
          disabled={!canGoNewer}
          aria-label="Jour suivant"
        >
          →
        </button>
      </div>

      <div className="resultats__titleRow">
        <div className="resultats__viewTabs">
          <button
            className={'resultats__viewTab' + (view === 'chrono' ? ' resultats__viewTab--active' : '')}
            onClick={() => setView('chrono')}
          >
            Tous
          </button>
          <button
            className={'resultats__viewTab' + (view === 'comp' ? ' resultats__viewTab--active' : '')}
            onClick={() => setView('comp')}
          >
            Par compétition
          </button>
        </div>
      </div>

      {loading && <p className="resultats__state">Chargement…</p>}
      {!loading && dayMatches.length === 0 && <p className="resultats__state">Aucun résultat ce jour-là.</p>}

      {/* ⚠️ REVU (retour utilisateur : mêmes cards que le reste de la page
          Résultats, MatchCard — pas ResultHeroCard/accueil.css) : MatchCard
          affiche désormais le badge championnat en haut à gauche (ajouté
          pour cet onglet précisément, voir son commentaire dédié), donc
          plus besoin d'un composant différent ici pour distinguer les
          compétitions mélangées — .resultats__list, même classe/liste
          simple qu'utilise déjà la vue "par journée" plus bas dans ce
          fichier. */}
      {!loading && view === 'chrono' && dayMatches.length > 0 && (
        <div className="resultats__list">
          {dayMatches.map(m => (
            <MatchCard key={m.id} match={m} showComp />
          ))}
        </div>
      )}

      {!loading &&
        view === 'comp' &&
        compGroupsForDay.map(({ name, matches: ms }) => (
          <div key={name} className="resultats__allGroup">
            <p className="resultats__allGroupLabel">{name}</p>
            <div className="resultats__list">
              {ms.map(m => (
                <MatchCard key={m.id} match={m} showComp />
              ))}
            </div>
          </div>
        ))}
    </div>
  )
}

function Resultats() {
  // Persistés dans sessionStorage : App.jsx remonte cette page à chaque
  // retour depuis /match/:id (voir usePersistedState) — sans ça, revenir
  // d'un match rebasculait toujours sur la 1ère journée au lieu de celle
  // consultée (ex: 8e journée → 6e).
  // Clé 'shared_selectedComp' PARTAGÉE avec Classement.jsx et Match.jsx
  // (Programme) — changer de championnat ici met aussi à jour les deux
  // autres pages (et inversement). Sûr car une seule des 3 pages est montée
  // à la fois (voir usePersistedState.js).
  // ⚠️ Défaut changé de 'WC' à 'FL1' (Ligue 1) — demande utilisateur : la CM
  // 2026 est terminée (finale le 19/07), plus de raison de l'avoir par
  // défaut jusqu'à la reprise des championnats de club fin août.
  const [pickedComp, setPickedComp] = usePersistedState('shared_selectedComp', 'FL1')
  // Migration : la Ligue 3 a été un choix du sélecteur pendant quelques minutes le 12/11 → Ligue 1.
  useEffect(() => {
    if (pickedComp === 'L3' || pickedComp === 'FL2') setPickedComp('FL1')
  }, [pickedComp, setPickedComp])
  // Menu déroulant du nom (12/11) : `pickedComp` = compétition du sélecteur, `selectedComp` =
  // celle dont on affiche les résultats (Ligue 2/Ligue 3 choisies dans le menu, sinon la même).
  const [subComp, setSubComp] = usePersistedState('shared_subComp', null)
  const { family, active: famActive, dataComp: selectedComp, showingCup } = resolveCompFamily(pickedComp, subComp)
  const setSelectedComp = useCallback(
    id => {
      setSubComp(null)
      setPickedComp(id)
    },
    [setSubComp, setPickedComp],
  )
  // ⚠️ BUG CORRIGÉ (constat utilisateur : après avoir navigué sur une journée
  // passée puis cliqué sur un match puis "retour", on retombait sur la
  // journée la plus récente au lieu de celle consultée) : l'ancien
  // `resultats_currentIndex` persistait un simple INDEX numérique dans le
  // tableau `grouped` (ordre desc, le plus récent d'abord). Problème :
  // `groupRounds` reconstruit ce tableau à chaque fois que `matches` change,
  // et un nouveau round/journée qui vient de se terminer s'insère TOUJOURS en
  // position 0 (le plus récent) — donc tous les index qui suivent se
  // décalent de 1. Un index numérique brut persisté ne "suit" pas ce
  // décalage : il se retrouve à pointer sur une journée différente (souvent
  // plus récente) de celle réellement consultée avant de partir. On persiste
  // désormais la CLÉ STABLE de la journée (ex: 'QUARTER_FINALS', 'md-3') au
  // lieu de sa position, et on recalcule l'index à chaque render en la
  // recherchant dans `grouped` — la position peut changer, la journée
  // affichée reste la bonne.
  // TTL : voir usePersistedState.js (même raison que Match.jsx).
  const [currentRoundKey, setCurrentRoundKey] = usePersistedState('resultats_currentRoundKey', null, NAV_POSITION_TTL)
  const [viewMode, setViewMode] = usePersistedState('resultats_viewMode', 'journee') // 'journee' | 'poule'
  // ⚠️ AJOUT (demande utilisateur : onglet "Tous" — tous les résultats,
  // toutes compétitions confondues, voir TousResultsView plus haut) : 'comp'
  // = comportement actuel inchangé (parcourt UNE compétition à la fois,
  // journée par journée) ; 'tous' = TousResultsView. Persisté (même raison
  // que viewMode/currentRoundKey juste au-dessus : cette page est remontée à
  // chaque retour depuis /match/:id) pour ne pas retomber sur 'comp' à
  // chaque clic sur un résultat depuis l'onglet "Tous".
  const [mainView, setMainView] = usePersistedState('resultats_mainView', 'comp') // 'comp' | 'tous'
  // Ordinateur (12/12) : vue propre (ResultatsDesktop), affichage « Par jour » / « Par journée »
  // (/ « Par poule » pour la CdM et l'Euro).
  const isDesktop = useIsDesktop()
  const [dkMode, setDkMode] = usePersistedState('resultats_dkMode', 'jour')
  const [openedGroup, setOpenedGroup] = useState(null)
  const [compOpen, setCompOpen] = useState(false)
  const [search, setSearch] = useState('')
  const searchNorm = search.trim().toLowerCase()
  // Dropdown façon cloche notifs : rendu via portail dans <body> pour échapper
  // à l'overflow:hidden de .compHeader (voir NotificationBell.jsx / Match.jsx).
  const compHeroRef = useRef(null)
  const [compAnchor, setCompAnchor] = useState(null)
  useLayoutEffect(() => {
    if (compOpen && compHeroRef.current) {
      const r = compHeroRef.current.getBoundingClientRect()
      setCompAnchor({ top: r.bottom + 6, left: r.left, width: r.width })
    } else {
      setCompAnchor(null)
    }
  }, [compOpen])
  useEffect(() => {
    if (!compOpen) return
    const onDown = e => {
      if (compHeroRef.current?.contains(e.target)) return
      if (e.target.closest?.('.compHeader__pickerWrap')) return
      setCompOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [compOpen])

  // Verrou de scroll partagé (11/09, voir scrollLock.js — remplace le pattern
  // position:fixed direct sur body, qui décalait .sfTabbar depuis son passage
  // en portail direct dans body).
  useEffect(() => {
    if (!compOpen) return
    return lockBodyScroll()
  }, [compOpen])

  // ⚠️ AJOUT (constat utilisateur : "y'a pas de cache pour la page resultat,
  // fait la même logique que Programme") : cette requête FD.org gardait le
  // staleTime par défaut de useMatches pour le statut FINISHED (2min,
  // TTL.FINISHED — pensé à l'origine pour rafraîchir classement/buteurs
  // ailleurs dans l'app, voir useMatchs.js) au lieu du cache stable 1h de
  // Programme (TTL.SCHEDULED) — donc un appel FD.org bien plus fréquent que
  // Programme à chaque remount de cette page, sans qu'il y ait besoin de ça :
  // la fraîcheur "en direct" ne vient pas de ce staleTime mais du pont ESPN
  // ci-dessous (liveMatches/getRecentlyFinishedMatches + ticker 5s), qui
  // reste actif quel que soit le staleTime FD.org. On peut donc aligner le
  // cache FD.org sur celui de Programme sans rien perdre en réactivité.
  // Ligue 3 : onglet dans la Ligue 1 (12/11), voir Match.jsx.
  const {
    matches: fdMatches,
    loading,
    error,
  } = useMatches(selectedComp, 'FINISHED', 'desc', {
    staleTime: TTL.SCHEDULED,
  })

  // ESPN détecte souvent la fin d'un match plusieurs minutes avant que
  // football-data.org ne mette à jour son statut à FINISHED (retard connu,
  // voir CLAUDE.md). Sans ça, un match terminé peut mettre du temps à
  // apparaître ici alors qu'il est déjà fini pour de vrai. On complète donc
  // la liste FD.org avec les matchs de CETTE compétition qu'ESPN (via
  // liveMatches/matchStateTracker, alimentés globalement par LiveProvider)
  // considère déjà terminés ("ft"), même si liveTracker les garde encore
  // quelques minutes dans liveMatches et que FD.org n'a pas encore basculé.
  // C'est CE pont (pas le staleTime FD.org ci-dessus) qui fait apparaître un
  // match "Terminé" ici immédiatement, et qui garde la page attentive tant
  // qu'un match de cette compétition est en direct (ticker 5s plus bas).
  const { liveMatches, espnScores } = useLiveData()
  // 12/12 (constat utilisateur : Ligue 1 du soir → 1 seul résultat, alors que « Tous » les avait
  // tous) : football-data.org passe les matchs en « terminé » avec du retard. Les résultats
  // terminés du jour/de la veille publiés par le serveur (même flux que Programme et l'Accueil,
  // aucune requête en plus) complètent la liste en attendant.
  const { matches: serverToday } = useTodayMatches()

  // ⚠️ BUG CORRIGÉ (constat utilisateur : un match apparaît tout de suite
  // dans le panneau résultats de l'Accueil, mais met "longtemps" à apparaître
  // ici) : cette page n'avait aucun ticker interne, contrairement à
  // Accueil.jsx. Le pont ft→FINISHED ci-dessous dépend de `liveMatches`/
  // `espnScores`, mais une fois qu'ESPN a confirmé la fin du match, ce match
  // n'est plus activement re-pollé (économie de budget API) → plus aucun
  // re-render n'était déclenché ici pour faire réapparaître le flag `ft`
  // fraîchement posé, tant qu'aucun AUTRE match live ne faisait bouger
  // `espnScores`/`liveMatches` entre-temps. Ticker dédié (5s), tant qu'un
  // match de la compétition affichée vient de passer `ft` mais n'est pas
  // encore repris par football-data.org (donc pas encore dans fdMatches).
  //
  // ⚠️ 2e BUG CORRIGÉ (constat utilisateur : un match vraiment terminé
  // s'affiche 1s ici puis disparaît, et reste invisible même 1h+ après) :
  // `liveMatches` (liveTracker) ET le flag `ft` sont tous deux effacés/évincés
  // 5min après confirmFt (grace period, voir useLiveMinute.js) — trop court
  // quand FD.org met plus longtemps que ça à confirmer FINISHED (constaté sur
  // un match à prolongations). Passé ces 5min, plus aucune trace du match
  // nulle part (ni fdMatches, ni liveMatches) → invisible jusqu'au retour de
  // FD.org. `getRecentlyFinishedMatches` (matchStateTracker.js) est un pont
  // dédié à durée de vie bien plus longue (45min), alimenté par confirmFt,
  // qui prend le relais une fois `liveMatches` évincé. Ticker élargi en
  // conséquence (couvre aussi ce pont, pas seulement `liveMatches`).
  const [, forceTick] = useState(0)
  useEffect(() => {
    const pending = () =>
      liveMatches.some(m => m.competition?.code === selectedComp && getMatchState(m.id).ft === true) ||
      getRecentlyFinishedMatches(selectedComp).length > 0
    if (!pending()) return
    const id = setInterval(() => {
      forceTick(n => n + 1)
      if (!pending()) clearInterval(id)
    }, 5_000)
    return () => clearInterval(id)
  }, [liveMatches, selectedComp])

  const matches = useMemo(() => {
    const known = new Set(fdMatches.map(m => m.id))
    // Pont normal (liveMatches, 5min) + pont longue durée (45min, voir
    // commentaire ci-dessus) — dédupliqués par id, le 1er a priorité (données
    // plus fraîches, liveMatches est activement mis à jour par LiveProvider).
    // ⚠️ Le flag `ft` (foot_ms_{id}) est effacé après 5min (clearMatchState
    // preserveEnded, voir confirmFt) MÊME si le match reste légitimement en
    // attente de FD.org — un match sourcé du pont longue durée est donc
    // accepté sans re-vérifier `ft` (sa seule présence dans ce pont suffit,
    // il n'y est écrit QUE depuis confirmFt, et en est retiré dès que FD.org
    // le reprend OU si ESPN se corrige, voir clearFtFlags).
    const recentlyFinished = getRecentlyFinishedMatches(selectedComp)
    const recentIds = new Set(recentlyFinished.map(m => m.id))
    const bridgeSeen = new Set()
    const bridgeSource = [...liveMatches.filter(m => m.competition?.code === selectedComp), ...recentlyFinished].filter(
      m => {
        if (bridgeSeen.has(m.id)) return false
        bridgeSeen.add(m.id)
        return true
      },
    )
    // Le match est bien repris par FD.org : plus besoin du pont longue durée.
    for (const m of fdMatches) clearRecentlyFinished(m.id)
    // ⚠️ AJOUT (constat utilisateur, 16/08 : "faut que dans résultat tu mette
    // tout les matchs de la 1ère journée ensemble même si c'est pas le même
    // jour") : les matchs de ce pont (`bridgeSource`) viennent d'ESPN
    // (liveMatches/recentlyFinished, source primaire live — voir CLAUDE.md),
    // qui n'expose jamais de numéro de journée (`matchday: null`, voir
    // normalizeEvent() dans espnAdapter.js — champ non fourni proprement par
    // ESPN, vérifié en direct sur un vrai scoreboard, aucune alternative
    // trouvée : pas de "week"/"round" dans la réponse). groupRounds
    // (useMatchs.js) sépare donc tout match sans matchday dans un groupe "par
    // jour" à part, même quand il appartient en réalité à la même journée que
    // le reste de `fdMatches` — un match tout juste terminé (encore dans ce
    // pont, football-data.org pas encore à jour) se retrouvait ainsi détaché
    // du reste de sa propre journée. On lui rattache le matchday de l'entrée
    // FD.org la plus proche en date (même compétition, déjà filtrée en amont)
    // — fenêtre de 5 jours, large mais raisonnable pour couvrir une journée
    // qui s'étale du vendredi au lundi avec un peu de marge, sans risquer de
    // capturer la journée précédente ou suivante par erreur.
    const inferMatchday = m => {
      if (m.matchday != null) return m.matchday
      if (!m.utcDate) return null
      const mTime = new Date(m.utcDate).getTime()
      let best = null,
        bestDiff = Infinity
      for (const f of fdMatches) {
        if (f.matchday == null || !f.utcDate) continue
        const diff = Math.abs(new Date(f.utcDate).getTime() - mTime)
        if (diff < bestDiff) {
          bestDiff = diff
          best = f.matchday
        }
      }
      return bestDiff <= 5 * 24 * 60 * 60 * 1000 ? best : null
    }
    const extra = bridgeSource
      .filter(m => !known.has(m.id))
      // ⚠️ Voir isSameRealMatch plus haut : filtre en PLUS de known.has(m.id)
      // ci-dessus (qui ne peut jamais matcher un id ESPN contre un id FD.org)
      // — compare par équipes+date pour ne jamais dupliquer un match déjà
      // présent dans fdMatches sous un id différent.
      .filter(m => !isSameRealMatch(m, fdMatches))
      .filter(m => recentIds.has(m.id) || getMatchState(m.id).ft === true)
      .map(m => {
        let lsHome = null,
          lsAway = null
        try {
          const ls = JSON.parse(localStorage.getItem(`foot_espn_${m.id}`) ?? 'null')
          if (ls && ls.home != null) {
            lsHome = ls.home
            lsAway = ls.away
          }
        } catch {}
        const es = espnScores[m.id]
        // Tirs au but : pour un match qu'ESPN détecte terminé AVANT que
        // football-data.org ne le confirme officiellement, FD.org n'a pas
        // encore rempli score.penalties (il ne le fait qu'à leur propre statut
        // FINISHED). La seule source dispo est alors le suivi ESPN
        // (homeShootout/awayShootout, alimenté par useLiveMinute). Sans ça, le
        // score.fullTime reconstruit ci-dessous écrasait score.duration/
        // penalties → le badge "(x-y tab)" restait vide pour ces matchs-là.
        const wentToPens = es?.homeShootout != null && es?.awayShootout != null
        // ⚠️ (09/11) Match déjà donné TERMINÉ par ESPN avec son score : ce score (120 min,
        // tab exclus) fait foi. `mergeScore` garde le plus grand des deux, or le suivi en
        // direct pendant la séance de tirs au but pouvait avoir compté les tab dans le
        // score → « score 120 min + tab » cumulés (constat utilisateur, FA Cup).
        const listFinal = m.status === 'FINISHED' && m.score?.fullTime?.home != null && m.score?.fullTime?.away != null
        const listPens = m.score?.duration === 'PENALTY_SHOOTOUT' && m.score?.penalties?.home != null
        return {
          ...m,
          matchday: inferMatchday(m),
          score: {
            ...m.score,
            fullTime: listFinal
              ? m.score.fullTime
              : {
                  home: mergeLive(es, 'home', lsHome ?? m.score?.fullTime?.home),
                  away: mergeLive(es, 'away', lsAway ?? m.score?.fullTime?.away),
                },
            ...(wentToPens && !listPens
              ? {
                  duration: 'PENALTY_SHOOTOUT',
                  penalties: { home: es.homeShootout, away: es.awayShootout },
                }
              : {}),
          },
          status: 'FINISHED',
        }
      })
    const serverDone = (serverToday ?? [])
      .filter(m => m.competition?.code === selectedComp && m.status === 'FINISHED')
      .filter(m => !known.has(m.id) && !isSameRealMatch(m, fdMatches) && !isSameRealMatch(m, extra))
      .map(m => ({ ...m, matchday: inferMatchday(m) }))
    const all = [...extra, ...serverDone]
    return all.length > 0 ? [...all, ...fdMatches] : fdMatches
  }, [fdMatches, liveMatches, espnScores, selectedComp, serverToday])

  // ⚠️ AJOUT (même logique que Programme/Match.jsx, demande explicite
  // utilisateur : "fais la même là où il faut" — séparer la coupe nationale
  // du championnat ici aussi) — voir DOMESTIC_CUPS (competitions.js) et
  // fetchClubMatchesRaw (useMatchs.js), qui fusionnent déjà les matchs de
  // coupe (isCup:true) dans ce même tableau `matches`. On les sépare ici
  // avant tout regroupement par journée : "Par journée" ne montre plus que
  // le championnat, et un nouvel onglet dédié (viewMode==='cup') montre la
  // coupe avec la même présentation (liste par journée/tour).
  const hasCup = !!DOMESTIC_CUPS[selectedComp]
  const leagueOnlyMatches = useMemo(() => (hasCup ? matches.filter(m => !m.isCup) : matches), [matches, hasCup])
  const cupOnlyMatches = useMemo(() => (hasCup ? matches.filter(m => m.isCup) : []), [matches, hasCup])
  const showingCupList = hasCup && showingCup
  // 'poule' reste exclusif à isWC (WC/EC n'ont jamais de coupe nationale,
  // voir DOMESTIC_CUPS) — 'journee' et 'cup' partagent le même rendu liste
  // plus bas (nav par round + resultats__list), juste sur 2 jeux de
  // matchs différents.
  // Liste par journée partout, sauf la vue « Par poule » de la CdM/Euro (les anciens choix
  // 'cup'/'l3' mémorisés avant le menu du nom ne doivent plus rien masquer).
  const inListView = !((selectedComp === 'WC' || selectedComp === 'EC') && viewMode === 'poule')
  const activeMatches = showingCupList ? cupOnlyMatches : leagueOnlyMatches

  const grouped = useMemo(() => groupRounds(activeMatches, 'desc'), [activeMatches])

  const currentComp = COMPETITIONS.find(c => c.id === pickedComp)
  // WC ET Euro : même vue "poules" par groupes (voir même commentaire dans Match.jsx)
  const isWC = selectedComp === 'WC' || selectedComp === 'EC'

  // Groupes WC détectés
  const wcGroups = useMemo(() => {
    if (!isWC) return []
    const seen = new Set()
    const groups = []
    for (const m of matches) {
      const g = m.group ?? null
      if (g && g.startsWith('GROUP_') && !seen.has(g)) {
        seen.add(g)
        groups.push(g)
      }
    }
    return groups.sort()
  }, [matches, isWC])

  // Map groupe → matchs
  const matchesByGroup = useMemo(() => {
    const map = new Map()
    for (const g of wcGroups) map.set(g, [])
    for (const m of matches) {
      const g = m.group ?? null
      if (g && map.has(g)) map.get(g).push(m)
    }
    return map
  }, [matches, wcGroups])

  // Équipes d'un groupe
  const groupTeams = gMatches => {
    const seen = new Set()
    const teams = []
    for (const m of gMatches) {
      if (!seen.has(m.homeTeam.id)) {
        seen.add(m.homeTeam.id)
        teams.push(m.homeTeam)
      }
      if (!seen.has(m.awayTeam.id)) {
        seen.add(m.awayTeam.id)
        teams.push(m.awayTeam)
      }
    }
    return teams
  }

  const total = grouped.length
  // currentIndex dérivé de la clé persistée (voir commentaire plus haut) :
  // recherché à chaque render dans `grouped`, jamais stocké tel quel — donc
  // toujours correct même si de nouveaux rounds ont été ajoutés en tête de
  // liste entre-temps. Pas de clé (1re visite) ou clé introuvable (round
  // disparu, changement de compétition) → 0, la journée la plus récente.
  const foundIndex = currentRoundKey != null ? grouped.findIndex(g => g.key === currentRoundKey) : -1
  const currentIndex = foundIndex >= 0 ? foundIndex : 0
  const currentGroup = grouped[currentIndex]
  const currentRoundLabel = currentGroup?.label ?? ''
  const currentMatches = currentGroup?.matches ?? []
  // ⚠️ AJOUT (demande utilisateur : la date par match a été retirée des
  // cards — "Terminé" prend sa place, voir MatchCard plus bas — donc plus
  // aucune date visible nulle part). Affichée à côté du libellé du round à
  // la place ("Journée 34 · dim. 17 mai"). Un round couvre souvent
  // plusieurs jours (vendredi→lundi) : on montre la date du match le PLUS
  // TÔT du round, pas une plage — plus simple et non ambigu. Ignoré pour
  // les groupes "par jour" (NL/CAN/COPA, matchs sans matchday/stage — voir
  // groupRounds, useMatchs.js) dont le libellé EST déjà une date, pour ne
  // pas afficher deux fois la même info.
  const currentRoundDate = useMemo(() => {
    if (!currentGroup || currentGroup.key?.startsWith('day-')) return null
    const times = currentGroup.matches.map(m => new Date(m.utcDate).getTime()).filter(t => !Number.isNaN(t))
    if (times.length === 0) return null
    return fmtDate(Math.min(...times))
  }, [currentGroup])
  // Navigue vers un index donné en persistant la CLÉ du round visé (pas
  // l'index lui-même — voir commentaire plus haut).
  const goToRoundIndex = i => {
    const g = grouped[i]
    if (g) setCurrentRoundKey(g.key)
  }

  // Recherche — filtre côté client par nom d'équipe (traduit ou brut).
  // useCallback avec [searchNorm] : référence stable tant que la recherche ne
  // change pas (la fonction ne dépend réellement que de ça), utilisable sans
  // risque dans les deux useMemo ci-dessous (pas d'invalidation à chaque render).
  const matchesTeamSearch = useCallback(
    team => {
      if (!searchNorm) return true
      const translated = translateTeam(team?.shortName || team?.name || '').toLowerCase()
      const raw = (team?.name ?? '').toLowerCase()
      return translated.includes(searchNorm) || raw.includes(searchNorm)
    },
    [searchNorm],
  )
  // En recherche, on ignore le découpage par journée : on cherche sur
  // TOUS les résultats de la compétition (sinon une équipe absente de la
  // journée affichée semblerait n'avoir aucun résultat).
  const filteredMatches = useMemo(
    () => activeMatches.filter(m => matchesTeamSearch(m.homeTeam) || matchesTeamSearch(m.awayTeam)),
    [activeMatches, matchesTeamSearch],
  )
  const filteredWcGroups = useMemo(() => {
    if (!searchNorm) return wcGroups
    return wcGroups.filter(g => groupTeams(matchesByGroup.get(g) ?? []).some(matchesTeamSearch))
  }, [wcGroups, searchNorm, matchesByGroup, matchesTeamSearch])

  const groupModal = openedGroup && (
    <GroupModal
      title={formatGroupName(openedGroup)}
      matches={(matchesByGroup.get(openedGroup) ?? []).sort((a, b) => new Date(b.utcDate) - new Date(a.utcDate))}
      renderMatch={m => <MatchCard key={m.id} match={m} />}
      emptyMessage="Aucun résultat."
      onClose={() => setOpenedGroup(null)}
    />
  )
  const pouleBoard = (
    <div className="matchs__wcBoard">
      {filteredWcGroups.map(g => {
        const gMatches = matchesByGroup.get(g) ?? []
        const teams = groupTeams(gMatches)
        const letter = g.replace('GROUP_', '')
        return (
          <button key={g} className="matchs__wcGroupCard" onClick={() => setOpenedGroup(g)}>
            <div className="matchs__wcGroupCard__top">
              <span className="matchs__wcGroupCard__label">Groupe</span>
              <span className="matchs__wcGroupCard__name">{letter}</span>
            </div>
            <ul className="matchs__wcGroupCard__teams">
              {teams.map(t => (
                <li key={t.id} className="matchs__wcGroupCard__team">
                  {t.crest ? (
                    <div className="matchs__wcGroupCard__crestWrap" data-crest="country">
                      <img
                        src={t.crest}
                        alt=""
                        className="matchs__wcGroupCard__crest"
                        data-team={t.name}
                        onError={e => (e.currentTarget.style.display = 'none')}
                      />
                    </div>
                  ) : (
                    <span className="matchs__wcGroupCard__crestFallback">{(t.shortName || t.name)?.[0]}</span>
                  )}
                  <span className="matchs__wcGroupCard__teamName">{translateTeam(t.shortName || t.name)}</span>
                </li>
              ))}
            </ul>
            <div className="matchs__wcGroupCard__footer">
              <span>
                {gMatches.length} résultat{gMatches.length !== 1 ? 's' : ''}
              </span>
              <span className="matchs__wcGroupCard__cta">Voir →</span>
            </div>
          </button>
        )
      })}
    </div>
  )
  const emptyMessage = (
    <>
      {famActive && famActive.kind === 'comp' && famActive.id !== pickedComp
        ? `Aucun résultat de ${famActive.name} pour le moment.`
        : showingCupList
          ? `Aucun résultat de ${DOMESTIC_CUPS[selectedComp]?.name} pour le moment.`
          : 'Aucun résultat disponible.'}
      {/* 12/11 (constat utilisateur : aucun résultat de Coupe de France alors que des matchs
                  ont eu lieu) : vérifié, ESPN publie le calendrier des tours régionaux (7e tour) mais
                  JAMAIS leurs scores (matchs restés « à venir ») ; les scores n'arrivent qu'à partir
                  des 32es de finale (décembre), comme la saison dernière. */}
      {showingCupList && selectedComp === 'FL1' && (
        <span style={{ display: 'block', marginTop: 6 }} className="resultats__stateNote">
          {' '}
          Les scores des premiers tours ne sont pas publiés par notre source : ils apparaîtront à partir des 32es de
          finale.
        </span>
      )}
    </>
  )
  const matchesSearchAll = useCallback(
    m => matchesTeamSearch(m.homeTeam) || matchesTeamSearch(m.awayTeam),
    [matchesTeamSearch],
  )

  if (isDesktop) {
    const dkView = dkMode === 'poule' && !(isWC && wcGroups.length > 0) ? 'jour' : dkMode
    return (
      <>
        <ResultatsDesktop
          comps={SWITCHER_COMPETITIONS}
          pickedComp={pickedComp}
          allMode={mainView === 'tous'}
          onAll={() => setMainView('tous')}
          onPick={id => {
            setSelectedComp(id)
            setCurrentRoundKey(null)
            setViewMode('journee')
            setOpenedGroup(null)
            setMainView('comp')
            if (dkMode === 'poule') setDkMode('jour')
          }}
          family={family}
          famActive={famActive}
          onPickFamily={k => {
            setSubComp(k)
            setCurrentRoundKey(null)
          }}
          compName={showingCupList ? DOMESTIC_CUPS[selectedComp]?.name : (famActive?.name ?? currentComp?.name)}
          mode={dkView}
          setMode={v => {
            setDkMode(v)
            setViewMode(v === 'poule' ? 'poule' : 'journee')
          }}
          isWC={isWC && wcGroups.length > 0}
          search={search}
          onSearch={setSearch}
          matchesSearch={matchesSearchAll}
          loading={loading}
          error={error}
          matches={filteredMatches}
          round={{
            label: currentRoundLabel,
            date: currentRoundDate,
            matches: currentMatches,
            canOlder: currentIndex < total - 1,
            canNewer: currentIndex > 0,
            older: () => goToRoundIndex(currentIndex + 1),
            newer: () => goToRoundIndex(currentIndex - 1),
          }}
          pouleBoard={
            searchNorm && filteredWcGroups.length === 0 ? (
              <p className="dk-list__state">Aucune équipe ne correspond à « {search} ».</p>
            ) : (
              pouleBoard
            )
          }
          listKey={`${selectedComp}|${showingCupList ? 'cup' : 'league'}|${dkView}`}
          emptyMessage={emptyMessage}
        />
        {groupModal}
      </>
    )
  }

  return (
    <section className="resultats">
      <div className="resultats__backdrop resultats__backdrop--one" />
      <div className="resultats__backdrop resultats__backdrop--two" />

      <div className="resultats__layout">
        {/* ── Mobile : header compétition vedette (Option B) ── */}
        <div className={`compHeader${compOpen ? ' compHeader--open' : ''}`}>
          <div className="compHeader__hero" ref={compHeroRef} onClick={() => setCompOpen(o => !o)}>
            {(famActive?.emblem ?? currentComp?.emblem) && (
              <img
                src={famActive?.emblem ?? currentComp.emblem}
                alt=""
                className="compHeader__logo"
                onError={e => (e.currentTarget.style.display = 'none')}
              />
            )}
            <div className="compHeader__info">
              {family.length > 0 ? (
                <CompFamilyMenu
                  family={family}
                  active={famActive}
                  onPick={k => {
                    setSubComp(k)
                    setCurrentRoundKey(null)
                  }}
                  fallbackName={currentComp?.name}
                />
              ) : (
                <span className="compHeader__name">{currentComp?.name}</span>
              )}
            </div>
            <div className="compHeader__btnGroup">
              {/* ⚠️ AJOUT (demande utilisateur : bouton "Tous" collé au
                  bouton "Changer", 4px d'écart, même style) : stopPropagation
                  indispensable — .compHeader__hero (parent) a son propre
                  onClick qui ouvre/ferme le picker de compétition, sans ça ce
                  clic ouvrirait AUSSI le picker en plus de basculer la vue. */}
              <button
                className={'compHeader__btn' + (mainView === 'tous' ? ' compHeader__btn--active' : '')}
                onClick={e => {
                  e.stopPropagation()
                  setMainView(v => (v === 'tous' ? 'comp' : 'tous'))
                }}
              >
                Tous
              </button>
              <button className="compHeader__btn" aria-label="Changer de compétition">
                {compOpen ? 'Fermer ✕' : 'Changer ›'}
              </button>
            </div>
          </div>
          <div className="compHeader__dots">
            {SWITCHER_COMPETITIONS.map(c => (
              <span key={c.id} className={`compHeader__dot${c.id === pickedComp ? ' compHeader__dot--active' : ''}`} />
            ))}
          </div>
          {compAnchor &&
            createPortal(
              <div
                className={`compHeader__pickerWrap${compOpen ? ' compHeader__pickerWrap--open' : ''}`}
                style={{ top: compAnchor.top, left: compAnchor.left, width: compAnchor.width }}
              >
                <div className="compHeader__picker">
                  {SWITCHER_COMPETITIONS.map(comp => (
                    <button
                      key={comp.id}
                      className={`compHeader__item${comp.id === pickedComp ? ' compHeader__item--active' : ''}`}
                      onClick={() => {
                        setSelectedComp(comp.id)
                        setCurrentRoundKey(null)
                        setViewMode('journee')
                        setOpenedGroup(null)
                        setCompOpen(false)
                        setMainView('comp')
                      }}
                    >
                      <img
                        src={comp.emblem}
                        alt=""
                        className="compHeader__itemLogo"
                        onError={e => (e.currentTarget.style.display = 'none')}
                      />
                      <span className="compHeader__itemName">{comp.name}</span>
                    </button>
                  ))}
                </div>
              </div>,
              document.body,
            )}
        </div>

        {/* ── Desktop : sidebar liste ── */}
        <aside className="resultats__sidebar">
          <div className="resultats__sidebarLabelRow">
            <p className="resultats__sidebarLabel">Championnats</p>
            {/* ⚠️ AJOUT (demande utilisateur) : onglet "Tous" — seul endroit
                équivalent au bouton "Changer" côté desktop (qui n'existe qu'en
                mobile, voir compHeader__btnGroup plus bas). Bascule vers
                TousResultsView (tous les résultats, toutes compétitions, du
                plus récent au plus vieux) ; re-cliquer ou choisir un
                championnat revient à la navigation habituelle. */}
            <button
              className={'resultats__allBtn' + (mainView === 'tous' ? ' resultats__allBtn--active' : '')}
              onClick={() => setMainView(v => (v === 'tous' ? 'comp' : 'tous'))}
            >
              Tous
            </button>
          </div>
          <nav className="resultats__sidebarNav">
            {SWITCHER_COMPETITIONS.map(comp => (
              <button
                key={comp.id}
                onClick={() => {
                  setSelectedComp(comp.id)
                  setCurrentRoundKey(null)
                  setViewMode('journee')
                  setOpenedGroup(null)
                  setMainView('comp')
                }}
                className={`resultats__sidebarItem ${pickedComp === comp.id ? 'resultats__sidebarItem--active' : ''}`}
              >
                <img
                  src={comp.emblem}
                  alt=""
                  className="resultats__competitionLogo resultats__competitionLogo--sidebar"
                  onError={e => (e.currentTarget.style.display = 'none')}
                />
                <span className="resultats__sidebarName resultats__sidebarName--full">{comp.name}</span>
                <span className="resultats__sidebarName resultats__sidebarName--short">
                  {comp.shortName ?? comp.name}
                </span>
                {pickedComp === comp.id && <span className="resultats__sidebarDot" />}
              </button>
            ))}
          </nav>
        </aside>

        {/* Contenu */}
        <main className="resultats__main">
          <div className="resultats__header">
            {family.length > 0 && mainView === 'comp' && (
              <div className="compFamily__desktopOnly">
                <CompFamilyMenu
                  family={family}
                  active={famActive}
                  onPick={k => {
                    setSubComp(k)
                    setCurrentRoundKey(null)
                  }}
                  fallbackName={currentComp?.name}
                  variant="desktop"
                />
              </div>
            )}
            <h1 className="resultats__kicker">{showingCupList ? DOMESTIC_CUPS[selectedComp]?.name : 'Résultats'}</h1>
            {mainView === 'comp' && (
              <div className="resultats__titleRow">
                {isWC && wcGroups.length > 0 && (
                  <div className="resultats__viewTabs">
                    <button
                      className={'resultats__viewTab' + (viewMode === 'journee' ? ' resultats__viewTab--active' : '')}
                      onClick={() => setViewMode('journee')}
                    >
                      Par journée
                    </button>
                    <button
                      className={'resultats__viewTab' + (viewMode === 'poule' ? ' resultats__viewTab--active' : '')}
                      onClick={() => setViewMode('poule')}
                    >
                      Par poule
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Programme | Résultats (04/12) : juste au-dessus de la recherche, demande utilisateur */}
          <MatchsSwitch />

          {mainView === 'tous' && <TousResultsView />}

          {mainView === 'comp' && (
            <>
              {/* Recherche équipe — filtre côté client */}
              <div className="resultats__searchWrap">
                <input
                  type="text"
                  className="resultats__searchInput"
                  placeholder="Rechercher une équipe…"
                  value={search}
                  onChange={e => setSearch(e.target.value)}
                />
                {search && (
                  <button
                    className="resultats__searchClear"
                    onClick={() => setSearch('')}
                    aria-label="Effacer la recherche"
                  >
                    ✕
                  </button>
                )}
              </div>

              {loading && (
                <div className="resultats__list">
                  {Array.from({ length: 6 }).map((_, i) => (
                    <div key={i} className="resultats__card" style={{ pointerEvents: 'none' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.7rem', justifyContent: 'flex-end' }}>
                        <div className="sk" style={{ width: '5rem', height: '0.85rem' }} />
                        <div className="sk" style={{ width: '2.6rem', height: '2.6rem', borderRadius: '50%' }} />
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.35rem' }}>
                        <div className="sk" style={{ width: '1rem', height: '0.6rem' }} />
                        <div className="sk" style={{ width: '3.5rem', height: '1.4rem' }} />
                        <div className="sk" style={{ width: '1.2rem', height: '0.5rem' }} />
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.7rem' }}>
                        <div className="sk" style={{ width: '2.6rem', height: '2.6rem', borderRadius: '50%' }} />
                        <div className="sk" style={{ width: '5rem', height: '0.85rem' }} />
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* ⚠️ AJOUT `matches.length === 0` (25/07, même bug que Programme —
              Match.jsx — voir son commentaire détaillé) : une revalidation en
              arrière-plan peut échouer (429 transitoire, budget global) alors
              qu'on a déjà des résultats valides à l'écran — ne plus jamais
              remplacer un affichage valide par une erreur. */}
              {error && matches.length === 0 && <p className="resultats__state resultats__state--error">{error}</p>}

              {/* Vue par journée (championnat OU coupe nationale, voir inListView) */}
              {!loading &&
                inListView &&
                grouped.length > 0 &&
                (searchNorm ? (
                  filteredMatches.length === 0 ? (
                    <p className="resultats__state">Aucun résultat ne correspond à « {search} ».</p>
                  ) : (
                    <div className="resultats__list">
                      {filteredMatches.map(match => (
                        <MatchCard key={match.id} match={match} />
                      ))}
                    </div>
                  )
                ) : (
                  <>
                    <div className="resultats__nav">
                      <button
                        className="resultats__navBtn"
                        onClick={() => goToRoundIndex(currentIndex + 1)}
                        disabled={currentIndex >= total - 1}
                      >
                        ←
                      </button>
                      <span className="resultats__navLabel">
                        {currentRoundLabel}
                        {currentRoundDate && <span className="resultats__navLabelDate"> · {currentRoundDate}</span>}
                      </span>
                      <button
                        className="resultats__navBtn"
                        onClick={() => goToRoundIndex(currentIndex - 1)}
                        disabled={currentIndex <= 0}
                      >
                        →
                      </button>
                    </div>
                    <div className="resultats__list">
                      {currentMatches.map(match => (
                        <MatchCard key={match.id} match={match} />
                      ))}
                    </div>
                  </>
                ))}

              {/* Vue par poule — board de cartes comme dans Programme */}
              {!loading &&
                !error &&
                viewMode === 'poule' &&
                wcGroups.length > 0 &&
                searchNorm &&
                filteredWcGroups.length === 0 && (
                  <p className="resultats__state">Aucune équipe ne correspond à « {search} ».</p>
                )}
              {!loading && viewMode === 'poule' && wcGroups.length > 0 && pouleBoard}

              {!loading && !error && activeMatches.length === 0 && <p className="resultats__state">{emptyMessage}</p>}
            </>
          )}
        </main>
      </div>

      {groupModal}
    </section>
  )
}

export default Resultats
