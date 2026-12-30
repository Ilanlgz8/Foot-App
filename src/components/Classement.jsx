import { useState, useEffect, useRef, useLayoutEffect, useMemo, useCallback } from 'react'
import { reconcileStandings, catchUpStandings, withServerResults, buildLiveTable } from '../utils/standingsLive'
import { deductionFor } from '../utils/pointCorrections'
import { useTodayMatches } from '../hooks/useTodayMatches'
import { createPortal } from 'react-dom'
import { useLocation } from 'react-router-dom'
import './../classement.css'
import './../compHeader.css'
import {
  TOP_COMPETITIONS as allCompetitions,
  NO_STANDINGS_COMPS,
  NO_SCORERS_COMPS,
  resolveCompFamily,
} from '../data/competitions'
import CompFamilyMenu from './CompFamilyMenu'
import { buildLigue3FormMap } from '../utils/ligue3'
import { lockBodyScroll } from '../utils/scrollLock'

// ⚠️ RÉDUIT (26/09, voir le commentaire détaillé sur NO_STANDINGS_COMPS dans
// competitions.js) : NL/CAN/COPA/UEL/UECL ont un vrai classement ESPN,
// vérifié en direct — ne restent exclues du sélecteur que USC/TDC/CS (un seul
// match par an, pas de classement possible par nature).
const competitions = allCompetitions.filter(c => !NO_STANDINGS_COMPS.has(c.id))
import { translateTeam } from '../data/teamNames.js'
import { useStandings } from '../hooks/useStandings'
import { RATE_LIMITED_MESSAGE } from '../utils/fetchErrors'
import { useTeamForm } from '../hooks/useTeamForm'
import { useScorers, scorersUpdateDue } from '../hooks/useScorers'
import { useMatches } from '../hooks/useMatchs'
import { resolveFdTeamId } from '../utils/matchUtils'
import { formatGroupName } from '../utils/groupName'
import { StandingsTable } from './StandingsTable'
import { getStandingsRules, mergeRulesForLegend } from '../data/standingsRules'
import { computeStandingsMovement, keepMovementUntilNextRound } from '../utils/standingsMovement'
import { usePersistedState } from '../hooks/usePersistedState'
import { useIsDesktop } from '../desktop/useIsDesktop'
import { DkListShell, DkSeg } from '../desktop/DkListShell'
import '../desktop/desktop.css'
// Étoile de favori RETIRÉE de cette page (retour utilisateur : pas concluant
// ici) — ne reste que dans FavoritesPage.jsx (page /favoris, ouverte depuis
// la cloche). StandingsTable garde le prop favoritable pour cet usage-là.
// TendancesView mis de côté (voir commentaire plus bas) — import retiré,
// fichier conservé pour être retravaillé plus tard.

function Classement() {
  const location = useLocation()
  // Navigation explicite (ex: depuis MatchModal "voir le classement du groupe")
  // — prioritaire sur l'état persisté, appliquée une seule fois via l'effet
  // ci-dessous. Sinon (arrivée directe sur /classement), on reprend la
  // compétition/le groupe déjà consultés (usePersistedState, voir Match.jsx/
  // Resultat.jsx pour le même pattern).
  const navCompId = location.state?.compId ?? null
  const initGroup = location.state?.group ?? null // ex: "GROUP_A"

  // Persistés dans sessionStorage : App.jsx remonte cette page à chaque
  // retour depuis /match/:id (voir usePersistedState) — sans ça, revenir
  // d'un match rebasculait toujours sur la compétition/l'onglet/la recherche
  // par défaut au lieu de ceux consultés.
  // Clé 'shared_selectedComp' PARTAGÉE avec Match.jsx (Programme) et
  // Resultat.jsx (Résultats) — changer de championnat ici met aussi à jour
  // Programme/Résultats (et inversement). Sûr car une seule de ces 3 pages
  // est montée à la fois (App.jsx remonte tout le contenu par route, voir
  // usePersistedState.js).
  // ⚠️ Défaut changé de 'WC' à 'FL1' (Ligue 1) — demande utilisateur : la CM
  // 2026 est terminée (finale le 19/07), plus de raison de l'avoir par
  // défaut jusqu'à la reprise des championnats de club fin août. navCompId
  // (venant d'une navigation explicite, ex. clic sur une équipe) garde la
  // priorité comme avant.
  const [pickedComp, setPickedComp] = usePersistedState('shared_selectedComp', navCompId ?? 'FL1')
  // Menu déroulant du nom (12/11) : `pickedComp` = compétition du sélecteur, `selectedComp` =
  // celle dont on affiche le classement (Ligue 2/Ligue 3 choisies dans le menu). Pas de coupe ici.
  const [subComp, setSubComp] = usePersistedState('shared_subComp', null)
  const {
    family,
    active: famActive,
    dataComp: selectedComp,
  } = resolveCompFamily(pickedComp, subComp, { withCup: false, exclude: NO_STANDINGS_COMPS })
  const setSelectedComp = useCallback(
    id => {
      setSubComp(null)
      setPickedComp(id)
    },
    [setSubComp, setPickedComp],
  )
  // Migration : Ligue 3/Ligue 2 n'ont été des choix du sélecteur que quelques minutes le 12/11.
  useEffect(() => {
    if (pickedComp === 'L3' || pickedComp === 'FL2') {
      setSubComp(pickedComp)
      setPickedComp('FL1')
    }
  }, [pickedComp, setPickedComp, setSubComp])
  const [view, setView] = usePersistedState('classement_view', 'classement') // 'classement' | 'buteurs'
  const [search, setSearch] = usePersistedState('classement_search', '')
  const searchNorm = search.trim().toLowerCase()
  const isDesktop = useIsDesktop()
  const SCORERS_PER_PAGE = 20
  const [scorerPage, setScorerPage] = useState(0)
  const [compOpen, setCompOpen] = useState(false)
  const didAutoOpen = useRef(false)
  const didApplyNavComp = useRef(false)

  // Navigation explicite depuis une autre page (compId dans location.state)
  // écrase la compétition persistée — une seule fois par arrivée sur la page.
  useEffect(() => {
    if (didApplyNavComp.current || !navCompId) return
    setSelectedComp(navCompId)
    didApplyNavComp.current = true
  }, [navCompId, setSelectedComp])

  // ── Dropdown "Changer" — même technique que le panneau de la cloche notifs :
  // rendu via portail dans <body> (échappe à l'overflow:hidden de .compHeader)
  // et positionné en `fixed` à partir des coordonnées réelles du bouton.
  const compHeroRef = useRef(null)
  const [compAnchor, setCompAnchor] = useState(null)
  useLayoutEffect(() => {
    if (!compOpen || !compHeroRef.current) return
    const r = compHeroRef.current.getBoundingClientRect()
    setCompAnchor({ top: r.bottom + 6, left: r.left, width: Math.max(r.width, 220) })
  }, [compOpen])

  useEffect(() => {
    if (!compOpen) return
    const onClick = e => {
      if (compHeroRef.current?.contains(e.target)) return
      if (e.target.closest?.('.compHeader__pickerWrap')) return
      setCompOpen(false)
    }
    document.addEventListener('mousedown', onClick)
    return () => document.removeEventListener('mousedown', onClick)
  }, [compOpen])

  // Verrou de scroll partagé (11/09, voir scrollLock.js — remplace le pattern
  // position:fixed direct sur body, qui décalait .sfTabbar depuis son passage
  // en portail direct dans body).
  useEffect(() => {
    if (!compOpen) return
    return lockBodyScroll()
  }, [compOpen])

  // Pré-chargé ici (avant useStandings) pour calculer hasMatchToday — voir
  // juste en dessous. Même hook déjà utilisé plus bas pour la modal groupe,
  // simplement remonté : aucun appel réseau supplémentaire, juste réutilisé
  // plus tôt dans la fonction (ordre des hooks sans incidence sur le résultat).
  const { matches: wcSched, loading: wcSchedLoading } = useMatches(selectedComp, 'SCHEDULED')
  const { matches: wcFin, loading: wcFinLoading } = useMatches(selectedComp, 'FINISHED')

  // ⚠️ RETIRÉ hasLiveMatch (calculé ici via useLiveData/liveMatches, passé à
  // useStandings pour son refetchInterval de 5min) — devenu inutile, voir le
  // commentaire détaillé dans useStandings.js : la mise à jour pendant un
  // match live vient maintenant de l'invalidation événementielle (but/FT,
  // useLiveMinute.js), plus précise et instantanée qu'un sondage périodique.

  // ⚠️ AJOUT (idée utilisateur, même jour) : "si toute la journée y'a
  // pas de match, autant garder le cache toute la journée plutôt que 2min".
  // hasMatchToday réutilise wcSched/wcFin (déjà chargés ci-dessus, zéro coût
  // réseau en plus) — vrai si un match SCHEDULED ou FINISHED de CE
  // championnat tombe aujourd'hui (date locale). staleTime passe alors de
  // 2min à 24h dans useStandings — sur un jour sans aucun match pour la
  // compétition affichée, revisiter la page ne retape plus jamais FD.org/ESPN
  // inutilement (le classement ne PEUT physiquement pas avoir changé).
  const todayStr = new Date().toLocaleDateString('sv-SE') // 'YYYY-MM-DD' en heure locale
  const hasMatchToday =
    !wcSchedLoading &&
    !wcFinLoading &&
    [...wcSched, ...wcFin].some(m => m.utcDate && new Date(m.utcDate).toLocaleDateString('sv-SE') === todayStr)

  // ⚠️ AJOUT `scorersLiveWindow` (02/11, idée utilisateur : "si on détecte
  // qu'un match du championnat est en cours, et qu'après sa fin on fait UN
  // nouvel appel pour mettre à jour, c'est bon ?") — affine `hasMatchToday`
  // UNIQUEMENT pour les buteurs : `hasMatchToday` dit "il y a un match
  // aujourd'hui", vrai dès potentiellement minuit jusqu'à 23h59 pour ce
  // championnat — avec le fix précédent (`live=0`/TTL 24h), ça gardait déjà
  // un TTL de 2min pendant TOUTE cette journée, y compris les heures avant
  // le coup d'envoi et après le coup de sifflet final, où rien ne peut
  // bouger. Ici on ne regarde que la fenêtre RÉELLE où un but peut encore
  // être marqué : du coup d'envoi jusqu'à ~200min après (90min + mi-temps +
  // arrêts de jeu + marge large pour prolongations/tirs au but d'une coupe,
  // + une marge de grâce pour laisser le temps à une correction tardive
  // post-sifflet de remonter) — avant cette fenêtre (match pas commencé) ou
  // après (match fini depuis longtemps), le classement buteurs ne PEUT pas
  // avoir changé, donc aucune raison de retaper FD.org toutes les 2min.
  // Résultat concret demandé : pendant la fenêtre → TTL court comme avant
  // (but détecté en quasi temps réel) ; à la fin de la fenêtre → le tout
  // prochain appel (dans les ~2min qui suivent, TTL encore court) retape
  // FD.org une dernière fois pour capter le score final, PUIS retombe sur le
  // cache 24h pour le reste de la journée — exactement "un nouvel appel
  // après la fin, puis plus rien jusqu'au prochain match".
  // ⚠️ Calcul extrait dans isScorersLiveWindow (useScorers.js, 02/11) —
  // réutilisé aussi par useTeamScorersMulti (TeamSearchPage), même règle
  // partout plutôt que dupliquée.
  // 04/11 : un seul appel quand TOUS les matchs du dernier jour de cette compétition sont finis, puis
  // cache 6h (voir scorersUpdateDue, useScorers.js) — plus de fenêtre « live » à 5min.
  const scorersLiveWindow = !wcSchedLoading && !wcFinLoading && scorersUpdateDue(wcFin, selectedComp, wcSched)

  // ⚠️ delayMs CORRIGÉ (26/07, audit "élimine tous les 429" demandé par
  // l'utilisateur) : le stagger précédent (2s/4s) supposait qu'espacer les 3
  // hooks entre eux suffisait — faux : le verrou global FD.org (spaceKey
  // unique côté serveur, voir SPACING_MS/api/football.js) dure 6s à partir du
  // 1er appel réel (useStandings, t=0), pas une file d'attente. 2s et 4s sont
  // TOUS LES DEUX < 6s : sur un championnat jamais consulté cette session
  // (pas de repli stale possible), useTeamForm (t=2s) ET useScorers (t=4s)
  // tombaient encore DANS la fenêtre de verrouillage posée par useStandings
  // et se faisaient bloquer (429) — le stagger ne protégeait donc de rien de
  // concret, exactement la même classe de bug que le portillon WC/EC corrigé
  // juste avant. `6_000`/`12_000` sont maintenant des PLAFONDS passés à
  // waitForFdSpacing() (voir fdSpacingTracker.js) — attente ADAPTATIVE, pas
  // fixe : 0ms si useStandings n'a en fait rien tapé de réel (cache serveur
  // déjà chaud, jour sans match...), sinon juste le temps qui reste avant
  // l'expiration réelle du verrou. Retour utilisateur (26/07, "on devra
  // attendre 6 secondes pour chaque truc c'est chiant") : un délai fixe à
  // chaque visite, même quand inutile, était effectivement une mauvaise
  // expérience — corrigé ici sans réintroduire la collision.
  // 09/11 (demande utilisateur) : un match de CETTE compétition est en cours (coup d'envoi il y a
  // moins de 2 h 30) → classement mis à jour toutes les 5 min, buteurs toutes les 10 min, tant que
  // la page est ouverte. Les autres compétitions ne font aucune requête périodique. Recalculé
  // chaque minute (`nowTs`) pour démarrer/arrêter tout seul au coup d'envoi et après le match.
  const [nowTs, setNowTs] = useState(() => Date.now())
  useEffect(() => {
    const id = setInterval(() => setNowTs(Date.now()), 60_000)
    return () => clearInterval(id)
  }, [])
  const liveWindow =
    !wcSchedLoading &&
    !wcFinLoading &&
    [...wcSched, ...wcFin].some(m => {
      const ko = Date.parse(m.utcDate)
      return Number.isFinite(ko) && nowTs >= ko - 60_000 && nowTs <= ko + 150 * 60_000
    })

  const { standings, groups, loading, error } = useStandings(selectedComp, hasMatchToday, { live: liveWindow })
  // Ligue 3 : pas de source football-data.org → forme calculée sur ses propres matchs (API FFF).
  // Ligue 2 (12/11, constat utilisateur : « que les 4 derniers matchs en forme récente ») : la
  // forme par défaut ne voit que la fenêtre ESPN de 30 jours ; ses matchs de championnat
  // (saison complète grâce à la FFF, voir ligue2Rounds.js) donnent les 5 vrais derniers.
  const ownForm = selectedComp === 'L3' || selectedComp === 'FL2'
  const { formMap: fdFormMap, compMatches: fdFormCompMatches } = useTeamForm(selectedComp, 6_000, !ownForm)
  const ownFormMap = useMemo(() => (ownForm ? buildLigue3FormMap(wcFin) : null), [ownForm, wcFin])
  const formMap = ownForm ? ownFormMap : fdFormMap
  // 06/12 : résultats terminés connus du serveur ajoutés aux matchs football-data.org (voir
  // withServerResults) — forme, rattrapage du classement et flèches bougent dès la fin du match.
  const { matches: serverToday } = useTodayMatches()
  const formCompMatches = useMemo(
    () =>
      ownForm
        ? []
        : withServerResults(fdFormCompMatches, serverToday, selectedComp, (team, ms) =>
            resolveFdTeamId(team, ms, { loose: true, strict: true }),
          ),
    [ownForm, fdFormCompMatches, serverToday, selectedComp],
  )
  // ⚠️ NL/CAN/COPA/UEL/UECL rejoignent le sélecteur (26/09) : useScorers sait
  // désormais aller chercher ces 5 via ESPN plutôt que FD.org, qui ne les
  // couvre pas (voir ESPN_SOURCED_SCORERS_COMPS, competitions.js, et le
  // commentaire détaillé dans useScorers.js) — aucun garde-fou nécessaire ici,
  // même mécanisme que pour Classement/Forme.
  const {
    scorers,
    loading: scorersLoading,
    error: scorersError,
  } = useScorers(selectedComp, scorersLiveWindow, 12_000, { live: liveWindow })
  // Sélections nationales (crest rond, pas d'écusson club) — WC/EC déjà là,
  // NL/CAN/COPA ajoutées le 26/09 en même temps que leur classement.
  const isCountryComp =
    selectedComp === 'WC' ||
    selectedComp === 'EC' ||
    selectedComp === 'NL' ||
    selectedComp === 'CAN' ||
    selectedComp === 'CANQ' ||
    selectedComp === 'ECQ' ||
    selectedComp === 'COPA'
  // ⚠️ AJOUT (26/09, filet pour NO_SCORERS_COMPS ci-dessus) : le bouton
  // "Buteurs" est caché pour ces comps, mais `view` est persisté
  // (usePersistedState) — un utilisateur déjà sur la vue "buteurs" avant de
  // changer de championnat vers NL/CAN/COPA/UEL/UECL resterait sinon bloqué
  // sur un panneau vide sans bouton pour en sortir. Repli automatique.
  useEffect(() => {
    if (view === 'buteurs' && NO_SCORERS_COMPS.has(selectedComp)) setView('classement')
  }, [selectedComp, view, setView])

  // Classement des passes décisives retiré : aucune source fiable trouvée
  // (api-football → plan gratuit ne couvre pas la saison en cours ; scraping
  // ESPN tenté ensuite → ne fonctionnait pas non plus). On garde uniquement
  // Buteurs, avec le nombre de passes décisives affiché en info secondaire
  // quand disponible via football-data.org.

  // Recherche — filtre côté client, ne nécessite aucune donnée supplémentaire.
  function matchesTeamSearch(team) {
    if (!searchNorm) return true
    const translated = translateTeam(team?.shortName || team?.name || '').toLowerCase()
    const raw = (team?.name ?? '').toLowerCase()
    return translated.includes(searchNorm) || raw.includes(searchNorm)
  }
  function matchesScorerSearch(s) {
    if (!searchNorm) return true
    const player = (s.player?.name ?? '').toLowerCase()
    return player.includes(searchNorm) || matchesTeamSearch(s.team)
  }
  // ⚠️ AJOUT (04/09, constat utilisateur : "même si l'équipe gagne ça comptait
  // comme un nul dans le compteur de matchs nuls, alors que les points sont
  // comptabilisés quand l'équipe est en train de gagner").
  // football-data.org intègre bien le match en cours au classement, mais ne
  // rafraîchit pas points et compteurs au même instant : il existe des
  // fenêtres où les points ont bougé et pas encore les V/N/D. reconcileStandings
  // remet les compteurs d'accord avec les points, uniquement pour les équipes
  // qui jouent et uniquement si la ligne est réellement incohérente — voir
  // standingsLive.js pour la déduction, elle ne devine rien.
  // `wcSched` (useMatches(comp,'SCHEDULED')) contient tout ce qui n'est pas
  // terminé, matchs EN COURS compris, avec les identifiants football-data et
  // le score du moment : aucune requête supplémentaire.
  const liveNow = (wcSched ?? []).filter(m => m?.status === 'IN_PLAY' || m?.status === 'PAUSED')
  // 09/11 : classement football-data.org en retard sur les matchs terminés → rattrapé
  // (voir catchUpStandings, standingsLive.js).
  const caughtUp = catchUpStandings(standings, formCompMatches, (team, ms) =>
    resolveFdTeamId(team, ms, { loose: true, strict: true }),
  )
  const standingsLive = reconcileStandings(caughtUp, liveNow)

  const scorerBase = scorers

  // _rank = position dans la liste des buteurs NON filtrée, pour que
  // le badge affiché reste le vrai rang même quand la recherche réduit la liste
  // (sinon un joueur classé 15e chercherait à s'afficher "#1" une fois seul
  // dans la liste filtrée).
  const filteredScorers = scorerBase.map((s, i) => ({ ...s, _rank: i })).filter(matchesScorerSearch)

  // Par défaut (pas de recherche) : top 25 uniquement. En recherche : on
  // cherche dans la liste complète déjà récupérée par useScorers (limit=500,
  // voir useScorers.js) — pas de second appel réseau, pas de reconstruction
  // match par match (tenté puis abandonné : trop d'incertitude sur l'accès
  // aux données détaillées de but via l'API gratuite, deux endpoints
  // différents testés sans succès). Cette liste plus large couvre déjà la
  // quasi-totalité des cas réels de recherche par équipe.
  const displayScorers = searchNorm ? filteredScorers : filteredScorers.slice(0, 25)
  const scorersBusy = scorersLoading
  const scorersErrorMsg = scorersError

  // Pagination (20 par page) — UNIQUEMENT en recherche (liste potentiellement
  // longue, ex: tous les buteurs d'une équipe). Le top 25 par défaut s'affiche
  // toujours en une seule fois, sans pagination.
  // Reset à la page 1 si la recherche ou la compétition change, sinon on peut
  // se retrouver sur une page vide/hors limites après un filtrage qui réduit
  // le nombre total de pages.
  useEffect(() => {
    setScorerPage(0)
  }, [searchNorm, selectedComp, view])
  const paginationEnabled = !!searchNorm
  const scorerPageCount = Math.max(1, Math.ceil(displayScorers.length / SCORERS_PER_PAGE))
  const pagedScorers = paginationEnabled
    ? displayScorers.slice(scorerPage * SCORERS_PER_PAGE, scorerPage * SCORERS_PER_PAGE + SCORERS_PER_PAGE)
    : displayScorers

  // wcSched/wcFin : remontés plus haut dans la fonction (voir hasMatchToday) —
  // hooks pré-chargés au niveau Classement pour éviter le problème de hooks
  // dans composant imbriqué (hooks ne peuvent pas être dans des
  // sous-composants définis dans le même scope). Paramétré par selectedComp
  // (avant : hardcodé 'WC') — sinon le modal groupe affichait toujours les
  // matchs du Mondial même en consultant un groupe Euro.
  // Fetch dédié à l'onglet Tendances retiré avec l'onglet lui-même (mis de
  // côté, voir TendancesView.jsx) — évite un appel réseau pour rien.

  const selectedCompetition = competitions.find(c => c.id === pickedComp)

  // Arrivée depuis un match (ex. GROUP_A, CdM) : on fait défiler jusqu'au groupe — il n'y a plus
  // de fenêtre de groupe à ouvrir (12/11, voir MultiGroupView).
  useEffect(() => {
    if (didAutoOpen.current || !initGroup || groups.length === 0) return
    const normG = g => (g ?? '').toUpperCase().replace(/\s+/g, '_')
    const found = groups.find(g => normG(g.name) === initGroup)
    if (found) {
      didAutoOpen.current = true
      setTimeout(
        () =>
          document
            .getElementById(`classement-group-${normG(found.name)}`)
            ?.scrollIntoView({ block: 'start', behavior: 'smooth' }),
        300,
      )
    }
  }, [groups, initGroup])

  const isMultiGroup = groups.length > 1
  // Zones (19/11) : source unique, règles 2026-27 vérifiées — voir src/data/standingsRules.js.
  const qualificationRules = isMultiGroup
    ? mergeRulesForLegend(
        groups.map(g => getStandingsRules(selectedComp, { teamCount: g.table?.length ?? 0, groupName: g.name })),
      )
    : getStandingsRules(selectedComp, { teamCount: standings.length })

  // Flèches ▲▼ (19/11) : évolution depuis AVANT la dernière journée, recalculée à partir des matchs
  // (src/utils/standingsMovement.js) — et non plus depuis la dernière visite de ce téléphone.
  // Calcul léger (quelques centaines de matchs au plus), refait à chaque rendu : liveNow et
  // standingsLive sont recréés à chaque rendu de toute façon.
  const movementMatches = []
  {
    const seen = new Set()
    // Une seule source à la fois : matchs football-data.org (mêmes ids que le classement) si on les a,
    // sinon ceux de la compétition (ESPN / FFF). Mélanger les deux faussait le recomptage : ids ESPN
    // et football-data.org différents, parfois identiques pour deux clubs différents (19/11, Bundesliga).
    const base = !ownForm && formCompMatches?.length ? formCompMatches : (wcFin ?? [])
    for (const m of [...base, ...liveNow]) {
      if (m?.id == null || seen.has(m.id)) continue
      seen.add(m.id)
      movementMatches.push(m)
    }
  }
  // Résultat gardé le temps du rendu : appelé pour chaque ligne par plusieurs calculs (flèches, direct).
  const resolvedIds = new Map()
  const resolveMovementId = team => {
    if (ownForm) return team?.id
    if (!resolvedIds.has(team))
      resolvedIds.set(team, resolveFdTeamId(team, movementMatches, { loose: true, strict: true }))
    return resolvedIds.get(team)
  }
  const movement = isMultiGroup
    ? null
    : keepMovementUntilNextRound(
        selectedComp,
        computeStandingsMovement(standingsLive, movementMatches, resolveMovementId),
        standingsLive.map(r => r.team?.id),
      )
  // Classement EN DIRECT (28/12, demande utilisateur, version B) : pendant les matchs de championnat,
  // tableau recalculé avec le score du moment, flèches depuis le coup d'envoi, lignes des équipes qui
  // jouent teintées (voir buildLiveTable, standingsLive.js). Matchs de coupe ignorés. Données
  // incohérentes → classement officiel avec les flèches habituelles, seulement la teinte.
  const liveLeague = liveNow.filter(m => !m.isCup)
  const liveTable =
    !isMultiGroup && liveLeague.length
      ? buildLiveTable(caughtUp, liveLeague, movementMatches, resolveMovementId, row => deductionFor(selectedComp, row))
      : null
  let liveTeamIds = liveTable?.liveIds ?? null
  if (!liveTeamIds) {
    const playing = new Set(liveLeague.flatMap(m => [m.homeTeam?.id, m.awayTeam?.id]).filter(v => v != null))
    liveTeamIds = new Set(
      playing.size ? standingsLive.filter(r => playing.has(resolveMovementId(r.team))).map(r => r.team.id) : [],
    )
  }
  const isLiveTable = !isMultiGroup && liveTeamIds.size > 0
  const tableRows = liveTable?.rows ?? standingsLive
  const filteredStandings = tableRows.filter(row => matchesTeamSearch(row.team))
  const shownMovement = liveTable ? liveTable.movement : movement
  const liveMatchCount = liveTable?.liveCount ?? liveLeague.length

  const groupMovement = isMultiGroup
    ? Object.fromEntries(
        groups.map(g => [g.name, computeStandingsMovement(g.table, movementMatches, resolveMovementId)]),
      )
    : null

  /* Affichage multi-groupes (CdM, etc.) */
  function MultiGroupView() {
    // Recherche : ne garder que les groupes contenant une équipe correspondante,
    // et filtrer leurs lignes — sinon chercher "Brésil" affiche quand même les
    // 7 autres groupes vides de sens pour cette recherche.
    const visibleGroups = groups
      .map(group => ({ ...group, table: group.table.filter(row => matchesTeamSearch(row.team)) }))
      .filter(group => !searchNorm || group.table.length > 0)

    return (
      <>
        {searchNorm && visibleGroups.length === 0 && (
          <p className="classement__state">Aucune équipe ne correspond à « {search} ».</p>
        )}
        <div className="classement__groups">
          {visibleGroups.map(group => (
            // 12/11 (demande utilisateur) : plus de fenêtre au clic — chaque groupe montre son
            // classement COMPLET (toutes les colonnes) et défile de gauche à droite sous le doigt,
            // seul (la page, elle, ne bouge que verticalement). Voir .classement__groupBlock dans
            // classement.css.
            <div
              key={group.name}
              id={`classement-group-${(group.name ?? '').toUpperCase().replace(/\s+/g, '_')}`}
              className="classement__groupBlock"
            >
              <div className="classement__groupHeader">
                <h3 className="classement__groupTitle">{formatGroupName(group.name)}</h3>
              </div>
              <StandingsTable
                rows={group.table}
                compact={false}
                formMap={formMap}
                compMatches={formCompMatches}
                qualificationRules={getStandingsRules(selectedComp, {
                  teamCount: groups.find(g => g.name === group.name)?.table?.length ?? group.table.length,
                  groupName: group.name,
                })}
                movement={groupMovement?.[group.name] ?? null}
                isCountry={isCountryComp}
                linkComp={selectedComp}
              />
            </div>
          ))}
        </div>
      </>
    )
  }

  const body = (
    <>
      {/* Légende zones — masquée si vide (NL/CAN/COPA/UEL/UECL/EC, voir
            competitionRules plus haut : pas de zone plutôt qu'une zone fausse). */}
      {view === 'classement' && qualificationRules.length > 0 && (
        <div className="classement__zoneStrip">
          {qualificationRules.map(rule => (
            <div key={rule.label} className={`classement__zoneCard ${rule.cardClassName}`}>
              <span className={rule.dotClassName} />
              <strong>{rule.label}</strong>
            </div>
          ))}
        </div>
      )}

      {/* ── Vue Buteurs ── */}
      {view === 'buteurs' && (
        <>
          {scorersBusy && (
            <div className="classement__scorersList">
              {Array.from({ length: 8 }).map((_, i) => (
                <div key={i} className="classement__scorerRow" style={{ pointerEvents: 'none' }}>
                  <div className="sk" style={{ width: '1.1rem', height: '1.1rem', margin: '0 auto' }} />
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem', flex: 1 }}>
                    <div className="sk" style={{ width: `${6 + (i % 3)}rem`, height: '0.85rem' }} />
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
                      <div className="sk" style={{ width: '1.1rem', height: '1.1rem', borderRadius: '50%' }} />
                      <div className="sk" style={{ width: '4rem', height: '0.65rem' }} />
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: '0.5rem' }}>
                    <div className="sk" style={{ width: '2.5rem', height: '2.5rem', borderRadius: '0.5rem' }} />
                    <div className="sk" style={{ width: '2.5rem', height: '2.5rem', borderRadius: '0.5rem' }} />
                  </div>
                </div>
              ))}
            </div>
          )}
          {!scorersBusy && scorersErrorMsg && (
            <p className="classement__state">
              {scorersErrorMsg === RATE_LIMITED_MESSAGE ? scorersErrorMsg : 'Données non disponibles.'}
            </p>
          )}
          {!scorersBusy && !scorersErrorMsg && scorerBase.length === 0 && (
            <p className="classement__state">Aucun buteur disponible.</p>
          )}
          {!scorersBusy && !scorersErrorMsg && scorerBase.length > 0 && displayScorers.length === 0 && (
            <p className="classement__state">Aucun buteur ne correspond à « {search} ».</p>
          )}
          {!scorersBusy && displayScorers.length > 0 && (
            <div className="classement__scorersList">
              {pagedScorers.map(s => {
                const i = s._rank
                const playerName = s.player?.name ?? '?'
                const initials = playerName
                  .split(' ')
                  .map(w => w[0])
                  .slice(0, 2)
                  .join('')
                  .toUpperCase()
                const hue = (playerName.charCodeAt(0) * 37 + (playerName.charCodeAt(1) || 0) * 13) % 360
                const isTop3 = i < 3

                return (
                  <div
                    key={s.player?.id ?? i}
                    className={`classement__scorerRow ${isTop3 ? `classement__scorerRow--top${i + 1}` : ''}`}
                  >
                    {/* Rang */}
                    <div className="classement__scorerRankWrap">
                      <span className="classement__scorerRank">{i + 1}</span>
                    </div>

                    {/* Avatar initiales */}
                    <div className="classement__scorerAvatar" style={{ '--av-hue': hue }}>
                      {initials}
                    </div>

                    {/* Nom + équipe */}
                    <div className="classement__scorerInfo">
                      <span className="classement__scorerName">{playerName}</span>
                      <div className="classement__scorerTeamRow">
                        {s.team?.crest && (
                          <div className="classement__scorerCrestWrap" data-crest={isCountryComp ? 'country' : 'club'}>
                            <img
                              src={s.team.crest}
                              alt=""
                              className="classement__scorerCrest"
                              data-team={s.team?.name}
                              onError={e => (e.currentTarget.style.display = 'none')}
                            />
                          </div>
                        )}
                        <span className="classement__scorerTeam">
                          {translateTeam(s.team?.shortName || s.team?.name || '')}
                        </span>
                      </div>
                    </div>

                    {/* Stats */}
                    <div className="classement__scorerStats">
                      <div className="classement__scorerStatItem classement__scorerStatItem--goals">
                        <span className="classement__scorerGoals">{s.goals ?? 0}</span>
                        <span className="classement__scorerStatLabel">G</span>
                      </div>
                      <div className="classement__scorerStatItem classement__scorerStatItem--assists">
                        <span className="classement__scorerAssists">{s.assists ?? '—'}</span>
                        <span className="classement__scorerStatLabel">A</span>
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
          {!scorersBusy && paginationEnabled && displayScorers.length > SCORERS_PER_PAGE && (
            <div className="classement__scorersPageNav">
              <button
                className="classement__scorersPageBtn"
                onClick={() => setScorerPage(p => Math.max(0, p - 1))}
                disabled={scorerPage <= 0}
              >
                ‹
              </button>
              <span className="classement__scorersPageLabel">
                Page {scorerPage + 1} / {scorerPageCount}
              </span>
              <button
                className="classement__scorersPageBtn"
                onClick={() => setScorerPage(p => Math.min(scorerPageCount - 1, p + 1))}
                disabled={scorerPage >= scorerPageCount - 1}
              >
                ›
              </button>
            </div>
          )}
        </>
      )}

      {/* Skeleton classement */}
      {view === 'classement' && loading && (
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
              {Array.from({ length: 10 }).map((_, i) => (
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
      )}
      {view === 'classement' && error && (
        <p className="classement__state">
          {error === RATE_LIMITED_MESSAGE ? error : 'Classement non disponible pour cette compétition.'}
        </p>
      )}

      {/* Tableau(x) */}
      {view === 'classement' &&
        !loading &&
        !error &&
        standings.length > 0 &&
        (isMultiGroup ? (
          // Appelée comme fonction JS normale, pas comme composant JSX (<MultiGroupView />) :
          // sinon React voit une "nouvelle" identité de composant à chaque render de
          // Classement (fonction redéclarée à chaque fois) et démonte/remonte tout le
          // sous-arbre (tableaux de chaque groupe) au lieu de le mettre à jour. En
          // l'appelant directement, le JSX retourné devient part du render de Classement
          // lui-même — même sortie visuelle, sans le remount inutile.
          MultiGroupView()
        ) : filteredStandings.length > 0 ? (
          <>
            {isLiveTable && (
              <div className="classement__liveBanner">
                <span className="classement__liveTag">
                  <i aria-hidden="true" />
                  EN DIRECT
                </span>
                <span className="classement__liveNote">
                  Classement provisoire · {liveMatchCount} match{liveMatchCount > 1 ? 's' : ''} en cours
                </span>
              </div>
            )}
            <StandingsTable
              rows={filteredStandings}
              formMap={formMap}
              compMatches={formCompMatches}
              qualificationRules={qualificationRules}
              movement={shownMovement}
              isCountry={isCountryComp}
              liveTeamIds={isLiveTable ? liveTeamIds : null}
              linkComp={selectedComp}
            />
          </>
        ) : (
          <p className="classement__state">Aucune équipe ne correspond à « {search} ».</p>
        ))}

      {view === 'classement' && !loading && !error && standings.length === 0 && (
        <p className="classement__state">Aucune donnée disponible.</p>
      )}
    </>
  )

  // Ordinateur (12/12) : même cadre que Résultats et Programme (colonne des championnats,
  // en-tête titre + Classement / Buteurs + recherche) ; tableau et buteurs inchangés.
  if (isDesktop) {
    return (
      <DkListShell
        title="Classement"
        subtitle={famActive?.name ?? selectedCompetition?.name}
        comps={competitions}
        pickedComp={pickedComp}
        onPick={setSelectedComp}
        search={search}
        onSearch={setSearch}
        searchPlaceholder={view === 'buteurs' ? 'Buteur ou équipe…' : 'Rechercher une équipe…'}
        controls={
          <>
            {family.length > 0 && (
              <CompFamilyMenu
                family={family}
                active={famActive}
                onPick={setSubComp}
                fallbackName={selectedCompetition?.name}
                variant="desktop"
              />
            )}
            <DkSeg
              value={view}
              options={[
                { value: 'classement', label: 'Classement' },
                ...(!NO_SCORERS_COMPS.has(selectedComp) ? [{ value: 'buteurs', label: 'Buteurs' }] : []),
              ]}
              onChange={setView}
              label="Affichage"
            />
          </>
        }
      >
        <section className="dk-panel dk-standings">{body}</section>
      </DkListShell>
    )
  }

  return (
    <section className="classement">
      <div className="classement__backdrop classement__backdrop--one" />
      <div className="classement__backdrop classement__backdrop--two" />

      <div className="classement__layout">
        {/* ── Mobile : header compétition vedette (Option B) ── */}
        <div className={`compHeader${compOpen ? ' compHeader--open' : ''}`}>
          <div className="compHeader__hero" ref={compHeroRef} onClick={() => setCompOpen(o => !o)}>
            {(famActive?.emblem ?? selectedCompetition?.emblem) && (
              <img
                src={famActive?.emblem ?? selectedCompetition.emblem}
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
                  onPick={setSubComp}
                  fallbackName={selectedCompetition?.name}
                />
              ) : (
                <span className="compHeader__name">{selectedCompetition?.name}</span>
              )}
            </div>
            <button
              className="compHeader__btn"
              aria-label={compOpen ? 'Fermer la liste des compétitions' : 'Changer de compétition'}
            >
              {compOpen ? 'Fermer' : 'Changer'}
              <svg
                className={`compHeader__btnChevron${compOpen ? ' compHeader__btnChevron--open' : ''}`}
                width="10"
                height="10"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="3"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <polyline points="9 18 15 12 9 6" />
              </svg>
            </button>
          </div>
          <div className="compHeader__dots">
            {competitions.map(c => (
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
                  {competitions.map(comp => (
                    <button
                      key={comp.id}
                      className={`compHeader__item${comp.id === pickedComp ? ' compHeader__item--active' : ''}`}
                      onClick={() => {
                        setSelectedComp(comp.id)
                        setCompOpen(false)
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
        <aside className="classement__sidebar">
          <p className="classement__sidebarLabel">Championnats</p>
          <nav className="classement__sidebarNav">
            {competitions.map(comp => (
              <button
                key={comp.id}
                onClick={() => setSelectedComp(comp.id)}
                className={`classement__sidebarItem ${pickedComp === comp.id ? 'classement__sidebarItem--active' : ''}`}
              >
                <img
                  src={comp.emblem}
                  alt=""
                  className="classement__sidebarLogo"
                  onError={e => (e.currentTarget.style.display = 'none')}
                />
                <span className="classement__sidebarName classement__sidebarName--full">{comp.name}</span>
                <span className="classement__sidebarName classement__sidebarName--short">
                  {comp.shortName ?? comp.name}
                </span>
                {pickedComp === comp.id && <span className="classement__sidebarDot" />}
              </button>
            ))}
          </nav>
        </aside>

        {/* Contenu principal */}
        <main className="classement__main">
          <div className="classement__panel">
            {/* Header */}
            <div className="classement__panelHeader">
              <div>
                <h1 className="classement__panelTitle">Classement</h1>
              </div>

              {/* Grand écran : menu du nom (le header mobile est masqué) */}
              {family.length > 0 && (
                <div className="compFamily__desktopOnly">
                  <CompFamilyMenu
                    family={family}
                    active={famActive}
                    onPick={setSubComp}
                    fallbackName={selectedCompetition?.name}
                    variant="desktop"
                  />
                </div>
              )}

              {/* Toggle classement / buteurs */}
              <div className="classement__viewToggle">
                <button
                  className={`classement__viewBtn ${view === 'classement' ? 'classement__viewBtn--active' : ''}`}
                  onClick={() => setView('classement')}
                >
                  Classement
                </button>
                {/* ⚠️ Caché pour NO_SCORERS_COMPS (voir competitions.js) — aucune
                source fiable pour ces comps (dernier essai ESPN /statistics
                retiré le 26/09, données prouvées fausses par recoupement avec
                les standings). Mieux vaut ne rien afficher qu'un classement
                trompeur. */}
                {!NO_SCORERS_COMPS.has(selectedComp) && (
                  <button
                    className={`classement__viewBtn ${view === 'buteurs' ? 'classement__viewBtn--active' : ''}`}
                    onClick={() => setView('buteurs')}
                  >
                    Buteurs
                  </button>
                )}
                {/* Onglet "Tendances" mis de côté pour être retravaillé plus tard —
                voir TendancesView.jsx / tendances.css (conservés, pas supprimés). */}
              </div>
            </div>

            {/* Recherche équipe/buteur — filtre côté client */}
            <div className="classement__searchWrap">
              <input
                type="text"
                className="classement__searchInput"
                placeholder={view === 'buteurs' ? 'Rechercher un buteur ou une équipe…' : 'Rechercher une équipe…'}
                value={search}
                onChange={e => setSearch(e.target.value)}
              />
              {search && (
                <button
                  className="classement__searchClear"
                  onClick={() => setSearch('')}
                  aria-label="Effacer la recherche"
                >
                  ✕
                </button>
              )}
            </div>

            {body}

            {/* Vue Tendances mise de côté — voir TendancesView.jsx (conservé, pas branché) */}
          </div>
        </main>
      </div>
    </section>
  )
}

export default Classement
