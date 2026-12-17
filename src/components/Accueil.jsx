import { useState, useEffect, useMemo, useRef, useCallback } from 'react'
import { useNavigate } from 'react-router-dom'
import { useNews } from '../hooks/useNews'
import { useTodayMatches, useRecentDaysMatches } from '../hooks/useTodayMatches'
import { useUpcomingMatchesAllComps, useUpcomingCupMatches } from '../hooks/useMatchs'
import { useWcKnockout, getKnockoutTeamOverrides, applyKnockoutTeamOverrides } from '../hooks/useWcKnockout'
import { useTeamFormMulti } from '../hooks/useTeamForm'
import { useLiveData } from '../context/LiveProvider'
import { isRecentlyFinished, shouldShowLiveWidget, visibleUntilEnd } from '../utils/matchStateTracker'
import { useMatchEndedRefresh } from '../hooks/useMatchEndedRefresh'
import { isCardLive, isUnfollowedCupMatch } from '../utils/matchUtils'
import { COMPETITIONS, SINGLE_MATCH_COMPS, DOMESTIC_CUPS } from '../data/competitions'
import { MatchDuJourCard } from '../accueil/MatchDuJourCard'
import { MyTeamBanner } from '../accueil/MyTeamBanner'
import { useFavoriteClubs } from '../hooks/useFavoriteClubs'
import { pickMatchDuJour, MDJ_STATUSES } from '../utils/matchDuJour'
import { Highlights } from '../hub/Highlights'
import '../hub/hub.css'
import { ResultPanel } from '../accueil/ResultPanel'
import { buildRecentResults } from '../utils/recentResults'
import { NewsCarousel } from '../accueil/NewsCarousel'
import { LiveCard } from './LiveCardWidget'
import { getTargetDate, getDayLabel, isDuplicateMatch } from '../utils/dayUtils'
import '../accueil.css'
import '../live.css'
import { AccueilDesktop } from '../desktop/AccueilDesktop'

// Même logique de priorité que pickMatchDuJour (Mondial > Ligue des Champions
// > les 5 grands championnats à égalité) — réutilisée ici pour choisir quelle
// compétition montrer dans le mini widget classement de l'Accueil.

// ⚠️ RETIRÉ (chips de filtre par compétition, redondantes avec le toggle
// "Tous"/"Par compétition" du panneau Résultats — voir compFilterResult) :
// CompFilter n'a plus aucun appelant depuis ce retrait, supprimée pour
// éviter le code mort.

// (getTargetDate / getDayLabel / isDuplicateMatch : déplacés dans utils/dayUtils.js,
// partagés avec la page Match — l'historique du filet anti-doublon ESPN/FD.org y est resté.)

const ACCUEIL_COMP_IDS = COMPETITIONS.map(c => c.id)

// Titre du jour sur ordinateur : « Demain », sinon « Samedi 20 décembre » (comme Programme).
function longDayLabel(offset) {
  if (offset === 1) return 'Demain'
  const d = new Date()
  d.setDate(d.getDate() + offset)
  const s = d.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' })
  return s.charAt(0).toUpperCase() + s.slice(1)
}

// Persisté au niveau module pour survivre aux navigations (remounts)
// On sauvegarde aussi la date du jour pour détecter le passage de minuit
let _savedDayOffset = 0
let _savedDate = getTargetDate(0) // date locale au moment de la dernière sauvegarde

function Accueil() {
  const todayDateStr = getTargetDate(0)

  // Si la date a changé depuis la dernière sauvegarde (passage de minuit),
  // on repart de 0 pour que l'offset corresponde à la nouvelle "aujourd'hui".
  // Dans l'initialiseur paresseux de useState (pas dans le corps du composant) :
  // ne s'exécute qu'une fois, au montage — exactement le seul moment où ça
  // compte, puisque c'est la seule fois où _savedDayOffset nourrit l'état
  // initial. Évite de muter des variables module-level pendant le render
  // (ce que React ne garantit pas rejouer/committer de façon fiable en
  // rendu concurrent), sans changer le comportement : la détection en
  // continu (composant déjà monté) reste gérée par l'effet à intervalle
  // plus bas.
  const [dayOffset, setDayOffset] = useState(() => {
    if (_savedDate !== todayDateStr) {
      _savedDayOffset = 0
      _savedDate = todayDateStr
    }
    return _savedDayOffset
  })
  const targetDate = getTargetDate(dayOffset)
  // 17/12 : jour choisi à la main avec les flèches (ordinateur) → plus aucun saut automatique
  // jusqu'à minuit (sinon revenir sur « aujourd'hui » renverrait aussitôt au jour suivant).
  const manualDay = useRef(false)

  // ── Filtres compétition ──
  const [compFilterMatch, setCompFilterMatch] = useState(null)
  // ⚠️ RETIRÉ (retour utilisateur : les chips de filtre par compétition sur
  // "Résultats récents" faisaient doublon avec le toggle "Tous"/"Par
  // compétition" juste à côté (resultView ci-dessous) — 2 façons différentes
  // de faire une chose proche, jugé redondant. compFilterResult reste à
  // `null` en dur (jamais réglable) plutôt que supprimé partout : tout le
  // reste du fichier (filteredResults, resultPanel/filteredResultIds plus
  // bas) traite déjà `null` comme le cas "aucun filtre" — chemin déjà
  // existant et éprouvé, zéro risque de casser cette logique en la touchant.
  const compFilterResult = null
  const [resultView, setResultView] = useState('chrono') // 'chrono' | 'comp'

  // ── Refonte layout desktop (demande utilisateur) ──────────────────────────
  // Détection desktop/mobile en JS (nécessaire ici : contrairement au
  // découpage poster/card existant dans MatchPanel — purement CSS, mêmes
  // données affichées différemment — cette refonte change quelles données
  // sont affichées où selon la largeur : ex. les matchs déjà en direct sont
  // exclus de la liste "à venir" seulement sur desktop, voir matchPanelMatches
  // plus bas). Même pattern déjà utilisé dans Match.jsx (isBracketDesktop).
  // Seuil 1025px (PAS le seuil mobile 640px existant) : la sidebar (220px) +
  // la colonne résultats/live (360px) ont besoin d'assez de place pour ne
  // pas écraser la colonne centrale — en dessous de ~1024px (tablette,
  // petite fenêtre desktop), la nouvelle disposition 3 zones dégraderait
  // visiblement (colonne centrale trop étroite). Cette tranche 641-1024px
  // garde donc le même comportement que le mobile pour cette refonte
  // (1 colonne, pas de sidebar, pas de grille live dédiée, résultats
  // toujours affichés — voir @media max-width:1024px dans accueil.css) tout
  // en gardant par ailleurs le style poster désormais commun à toutes les
  // largeurs (voir accueil__posterList).
  const [isDesktop, setIsDesktop] = useState(
    () => typeof window !== 'undefined' && window.matchMedia('(min-width: 1025px)').matches,
  )
  useEffect(() => {
    const mq = window.matchMedia('(min-width: 1025px)')
    const onChange = () => setIsDesktop(mq.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])

  // Sync les valeurs dans les variables module à chaque changement
  useEffect(() => {
    _savedDayOffset = dayOffset
    _savedDate = getTargetDate(0)
  }, [dayOffset])

  // Détecter le passage de minuit → réinitialiser dayOffset au nouveau "aujourd'hui"
  // (le module-level check ne suffit pas car useState ignore les changements de sa valeur initiale)
  useEffect(() => {
    let lastDate = getTargetDate(0)
    const checkDateChange = () => {
      const newDate = getTargetDate(0)
      if (newDate !== lastDate) {
        lastDate = newDate
        _savedDayOffset = 0
        _savedDate = newDate
        manualDay.current = false
        setDayOffset(0)
      }
    }
    const id = setInterval(checkDateChange, 30_000) // vérifie toutes les 30s — suffisant pour ne pas rater minuit

    // ⚠️ AJOUT (bug utilisateur : app fermée sur "21 août" (vue matchs à
    // venir), plusieurs jours plus tard elle rouvre TOUJOURS direct sur le
    // 21 août — masquant les jours entre-temps, ex. le 16 août, pourtant
    // avec des matchs). Cause : sur PWA mobile, "fermer" l'app suspend
    // souvent l'onglet en arrière-plan au lieu de le tuer réellement — le
    // composant n'est jamais démonté (l'initialiseur paresseux de dayOffset,
    // plus haut, ne se rejoue donc jamais) ET setInterval lui-même est gelé
    // pendant la suspension (aucun tick ne peut détecter le changement de
    // date tant que l'app n'est pas revenue au premier plan). dayOffset
    // restait donc bloqué indéfiniment. 'visibilitychange' est déclenché de
    // façon fiable par le navigateur au moment exact où l'app redevient
    // visible, suspendue ou pas — vérification immédiate au lieu d'attendre
    // jusqu'à 30s (ou de dépendre d'un remount qui n'arrive pas dans ce cas).
    const onVisible = () => {
      if (document.visibilityState === 'visible') checkDateChange()
    }
    document.addEventListener('visibilitychange', onVisible)

    return () => {
      clearInterval(id)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [])

  // ── Données ──
  const { news, loading: newsLoading, error: newsError } = useNews()
  const { matches: rawMatches, loading: matchesLoading } = useTodayMatches(targetDate)
  // Diagnostic (06/11, voir LiveDiag.jsx) : instant du 1er affichage des matchs depuis le lancement.
  useEffect(() => {
    if (rawMatches.length > 0 && window.__sfAccueilReadyAt == null)
      window.__sfAccueilReadyAt = Math.round(performance.now())
  }, [rawMatches.length])

  // Remonté ici (était plus bas, juste avant la nav cartes) pour être
  // disponible au moment de calculer `matches` — voir l'exception minuit
  // ci-dessous.
  const { liveMatches, espnScores } = useLiveData()

  // Matchs à venir toutes compétitions, fenêtre large (30j) — sert à savoir où
  // sauter quand le jour affiché est vide (voir effet plus bas) ET, depuis le
  // correctif ci-dessous, de filet de sécurité pour les cards elles-mêmes.
  // Remonté plus haut dans le fichier (était plus bas) pour être disponible
  // au moment de calculer `matches`.
  const { matches: upcomingAllComps } = useUpcomingMatchesAllComps(ACCUEIL_COMP_IDS, 30)
  // Coupes nationales (Coupe du Roi, Coupe de France…) : absentes de la liste ci-dessus, elles
  // comptent pour les flèches de jour de l'ordinateur (17/12). Même requête que Programme
  // (cache partagé, 30 min) ; rien sur mobile.
  const { matches: upcomingCups } = useUpcomingCupMatches(isDesktop)

  // Correctif fraîcheur "à déterminer" (même logique que Match.jsx — voir
  // commentaire détaillé dans useWcKnockout.js) : le tableau à élimination
  // directe CdM (10min de cache) confirme les qualifiés (ex: petite finale/
  // finale) plus vite que les cards "à venir" ci-dessous, qui s'appuient sur
  // useTodayMatches (cache 30min-6h côté jours futurs, volontairement long —
  // voir CLAUDE.md, budget CPU Vercel). Plutôt que de raccourcir ce cache
  // (risque de re-déclencher le dépassement CPU pendant la CdM, la période de
  // + forte charge), on réutilise ici les rounds du bracket — 1 seule requête
  // légère en plus (10min de cache, souvent déjà en cache si Programme a été
  // visité dans la session) — pour corriger l'affichage des mêmes matchs.
  const { rounds: wcRounds } = useWcKnockout('WC')
  const knockoutOverrides = useMemo(() => getKnockoutTeamOverrides(wcRounds), [wcRounds])

  // ⚠️ AJOUT (constat utilisateur : la flèche "jour suivant" sautait au 16
  // août — un vrai match LaLiga ce jour-là — mais aucune card ne s'affichait
  // une fois arrivé dessus). Cause probable : useTodayMatches interroge FD.org
  // via l'endpoint MULTI-compétitions `/v4/matches?dateFrom&dateTo&competitions=`
  // (aucun ?season= précisé), alors que la recherche du jour à sauter
  // (upcomingAllComps ci-dessus, useUpcomingMatchesAllComps → fetchMatchesForComp
  // → endpoint PAR compétition `/v4/competitions/{id}/matches?status=SCHEDULED`)
  // trouve bien ce même match — les 2 endpoints FD.org semblent résoudre
  // différemment la "saison en cours" pour une date qui vient de basculer sur
  // la saison suivante (même classe de bug déjà rencontrée et documentée pour
  // WC/EC, voir getClubSeason()/season= dans useMatchs.js). Plutôt que de
  // deviner le bon paramètre season à ajouter à l'endpoint multi-compétitions
  // (risqué sans pouvoir le vérifier), on complète simplement `matches` avec
  // les matchs du jour affiché déjà présents dans upcomingAllComps (donnée
  // déjà chargée pour la recherche de saut, aucun coût réseau en plus,
  // garantit par construction que tout jour trouvé par la flèche affiche bien
  // ses cards).
  const matches = useMemo(() => {
    const extra = upcomingAllComps.filter(m => {
      if (isDuplicateMatch(m, rawMatches)) return false
      if (!m.utcDate) return false
      const d = new Date(m.utcDate)
      const localStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
      return localStr === targetDate
    })
    let merged = [...rawMatches, ...extra]

    // ⚠️ EXCEPTION minuit (retour utilisateur : "il est 0h00 et le match en
    // live actuellement apparait plus dans accueil") : un match qui a démarré
    // avant minuit et qui est TOUJOURS en cours après minuit a un utcDate qui
    // correspond au jour PRÉCÉDENT — il disparaissait donc entièrement de la
    // card "Aujourd'hui" dès que targetDate basculait sur le nouveau jour,
    // alors qu'il est toujours en train de se jouer. liveMatches
    // (LiveProvider/liveTracker) est indépendant de la date affichée
    // (localStorage, pas un fetch par date) : on l'utilise comme filet de
    // sécurité, uniquement pour dayOffset===0 (seule vue concernée par un
    // passage de minuit en cours de match — un jour futur/passé ne peut pas
    // avoir de match "en live" par définition).
    // ⚠️ BUG CORRIGÉ (constat utilisateur, capture d'écran à l'appui : Racing/
    // Villarreal affiché en double, "Racing" sur une card et "Santander" sur
    // l'autre — même match réel, même score 2-2, minute à 1 près) : ce filet
    // comparait `!mergedIds.has(m.id)` — égalité STRICTE d'id. `liveMatches`
    // (liveTracker, localStorage) peut retracker le même match réel sous un id
    // légèrement différent de celui présent dans `merged` à cet instant précis
    // (ex. résolution ESPN/FD.org qui a divergé d'un poll à l'autre — même
    // classe de bug déjà documentée et corrigée pour `extra` juste au-dessus
    // via isDuplicateMatch/fuzzyTeam, voir son commentaire détaillé). Ce filet
    // -ci, ajouté plus tard pour l'exception minuit, n'avait jamais reçu la
    // même protection — corrigé en réutilisant isDuplicateMatch ici aussi
    // (comparaison par nom d'équipe + date proche, pas par id).
    if (dayOffset === 0 && liveMatches.length > 0) {
      const stillLive = liveMatches.filter(m => !isDuplicateMatch(m, merged))
      if (stillLive.length > 0) merged = [...merged, ...stillLive]
    }

    return applyKnockoutTeamOverrides(merged, knockoutOverrides)
  }, [rawMatches, upcomingAllComps, targetDate, knockoutOverrides, dayOffset, liveMatches])

  // Résultats récents : jusqu'à 7 jours en arrière (était limité à
  // aujourd'hui + hier — retour utilisateur : impossible de consulter plus
  // loin). Indépendant de dayOffset — le panneau résultats affiche toujours
  // les matchs terminés des derniers jours, même quand on consulte un jour
  // futur dans "Matchs". Coût réseau marginal grâce au cache (voir
  // useRecentDaysMatches) : chaque jour PASSÉ est mis en cache 6h dès son
  // premier fetch (un résultat FINISHED ne change plus), seul "aujourd'hui"
  // est vraiment rafraîchi souvent.
  const RESULTS_DAYS_BACK = 7
  const absoluteToday = todayDateStr
  // React Query déduplique : si dayOffset=0, absoluteToday === targetDate → pas de double fetch
  const { matches: rawTodayMatchesForResults } = useTodayMatches(absoluteToday)
  // Pas besoin d'override ici pour resultsSourceMatches/results (FINISHED
  // uniquement, un match déjà joué a forcément ses vraies équipes) — seul
  // todayMatchesForResults sert aussi à afficher un match PAS ENCORE joué
  // (matchDuJour, favMatch), donc lui en a besoin comme `matches` ci-dessus.
  // Même filet de sécurité upcomingAllComps que `matches`, pour le jour
  // "aujourd'hui absolu" spécifiquement (peut différer de targetDate).
  const todayMatchesForResults = useMemo(() => {
    const extra = upcomingAllComps.filter(m => {
      if (isDuplicateMatch(m, rawTodayMatchesForResults)) return false
      if (!m.utcDate) return false
      const d = new Date(m.utcDate)
      const localStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
      return localStr === absoluteToday
    })
    return applyKnockoutTeamOverrides([...rawTodayMatchesForResults, ...extra], knockoutOverrides)
  }, [rawTodayMatchesForResults, upcomingAllComps, absoluteToday, knockoutOverrides])
  const { matches: resultsSourceMatches, loading: recentDaysLoading } = useRecentDaysMatches(RESULTS_DAYS_BACK)

  // Match du jour : toujours basé sur aujourd'hui (absolu), indépendant de
  // dayOffset — comme le panneau résultats juste au-dessus, pour ne pas
  // changer quand l'utilisateur navigue vers un autre jour dans "Matchs".
  // Le garde-fou "un seul match = pas de carte" est dans pickMatchDuJour
  // lui-même (voir son commentaire) : ne s'applique qu'AVANT que le match élu
  // n'ait débuté — une fois en direct/terminé, il reste épinglé même s'il se
  // retrouve seul dans `todayMatchesForResults` (15/09, correctif dédié).
  const matchDuJour = useMemo(() => pickMatchDuJour(todayMatchesForResults), [todayMatchesForResults])

  const results = useMemo(() => resultsSourceMatches.filter(m => m.status === 'FINISHED'), [resultsSourceMatches])
  const resultsLoading = recentDaysLoading

  // Forme (5 derniers résultats) pour les losanges sous chaque nom d'équipe —
  // fusion de toutes les compétitions présentes dans les 2 panneaux (matchs
  // + résultats), puisqu'ils mélangent plusieurs championnats à la fois.
  const formCompCodes = useMemo(() => {
    const codes = new Set()
    for (const m of matches) if (m.competition?.code) codes.add(m.competition.code)
    for (const m of results) if (m.competition?.code) codes.add(m.competition.code)
    return [...codes]
  }, [matches, results])
  // ⚠️ AJOUT matchesByComp (24/07, trouvé via l'audit chronologique demandé
  // par l'utilisateur) : déjà retourné par useTeamFormMulti mais jamais
  // récupéré ici jusqu'à présent — MatchPoster.jsx (posters mobile, un par
  // match affiché) appelait donc SA PROPRE useTeamForm(compCode) en plus,
  // indépendamment, pour obtenir formMap ET compMatches. Comme les posters
  // sont rendus dans un .map() (potentiellement plusieurs compétitions
  // différentes affichées le même jour), c'était un vrai risque de rafale de
  // requêtes FD.org simultanées à chaque affichage de l'Accueil — le
  // stagger déjà mis en place dans useTeamFormMulti (voir useTeamForm.js)
  // ne protège QUE ses propres requêtes, pas ces appels indépendants qui le
  // contournaient complètement. Fix : formMap ET matchesByComp descendent
  // maintenant en props jusqu'à MatchPoster (voir MatchCard.jsx/
  // MatchPoster.jsx), qui n'a plus besoin de refetch pour rien.
  // ⚠️ `formMap` (fusionné toutes compétitions) remplacé par `formMapByComp`
  // dans les props transmises plus bas (constat utilisateur, 12/09 : Real
  // Madrid — Liga + Ligue des Champions le même jour sur l'Accueil — voyait
  // sa forme Liga écrasée par sa forme C1, voir le commentaire détaillé dans
  // useTeamForm.js/useTeamFormMulti) — chaque card pioche maintenant la
  // forme de SA PROPRE compétition, jamais celle d'une autre compétition du
  // même club affichée ailleurs sur la page.
  const { matchesByComp, formMapByComp } = useTeamFormMulti(formCompCodes)

  // ── Données live (depuis LiveProvider — polling continu même hors de cette page) ──
  // liveMatches/espnScores remontés plus haut (voir exception minuit dans `matches`)
  const navigate = useNavigate()

  // ⚠️ `useCallback` (27/10) : indispensable pour que la mémoïsation de
  // MatchPoster/MatchCard (voir MatchCard.jsx, `samePosterProps`/
  // `sameMatchCardProps`) serve à quelque chose — sans ça, ces 2 handlers
  // seraient reconstruits (nouvelle closure) à chaque render d'Accueil.jsx
  // et `useStableClickHandlers` (MatchCard.jsx) les verrait comme "changés"
  // à chaque fois, invalidant son propre cache. `navigate` (react-router)
  // est garanti stable entre renders, donc ce tableau de deps ne change
  // jamais en pratique — ces 2 callbacks sont donc, de fait, permanents.
  const handlePanelMatchClick = useCallback(m => navigate(`/match/${m.id}`, { state: { match: m } }), [navigate])
  const handlePanelLiveClick = useCallback(m => navigate(`/live/${m.id}`), [navigate])

  // ── Bandeau "Mon équipe" ──
  // Cherche un match d'une équipe favorite UNIQUEMENT parmi les données déjà
  // chargées par cette page (live en cours, matchs d'aujourd'hui, matchs du
  // jour actuellement affiché dans le panneau "à venir") — pas de fetch dédié,
  // pour rester cohérent avec le principe "aucun coût réseau supplémentaire".
  // Priorité : live maintenant > encore à jouer aujourd'hui > prochain jour
  // avec matchs déjà chargé. Si rien ne correspond, le bandeau ne s'affiche
  // simplement pas (pas de recherche plus large délibérément).
  const { favorites: favClubs } = useFavoriteClubs()
  const favMatch = useMemo(() => {
    if (favClubs.length === 0) return null
    const favIds = new Set(favClubs.map(t => t.id))
    const involvesFav = m => favIds.has(m.homeTeam?.id) || favIds.has(m.awayTeam?.id)

    const live = liveMatches.find(involvesFav)
    if (live) return { match: live, isLive: true }

    const todayUpcoming = todayMatchesForResults.find(m => involvesFav(m) && m.status !== 'FINISHED')
    if (todayUpcoming) return { match: todayUpcoming, isLive: false }

    const nextLoaded = matches.find(m => involvesFav(m) && (m.status === 'TIMED' || m.status === 'SCHEDULED'))
    if (nextLoaded) return { match: nextLoaded, isLive: false }

    return null
  }, [favClubs, liveMatches, todayMatchesForResults, matches])

  // ── Navigation cartes ──
  // live (card en mode live, voir MatchPanel/onLiveClick) → /live/:matchId
  // pré-match → /match/:matchId (pas de modal)

  // upcomingAllComps : voir déclaration plus haut (remontée pour servir aussi
  // de filet de sécurité à `matches`/`todayMatchesForResults`). Sert ici à
  // savoir où sauter quand le jour affiché est vide (voir effet ci-dessous).
  // Fenêtre distincte de celle de Pronos (7j, volontairement plus courte) :
  // paramètre windowDays dédié dans useUpcomingMatchesAllComps, cache séparé,
  // aucun impact sur Pronos.

  // ⚠️ AMÉLIORÉ (constat utilisateur : si aujourd'hui ET demain n'ont aucun
  // match, l'app restait bloquée sur "Demain" vide — l'ancien mécanisme ne
  // gérait qu'UN SEUL jour vide, et uniquement en partant d'aujourd'hui). Va
  // maintenant chercher, dans les matchs à venir des 30 prochains jours (tous
  // compétitions confondues), le PROCHAIN jour qui a réellement un match, et y
  // saute directement — peu importe qu'il soit demain, dans 3 jours ou dans 10.
  // S'applique à n'importe quel jour vide affiché (pas seulement "aujourd'hui").
  //
  // ⚠️ BUG CORRIGÉ (retour utilisateur : navigation manuelle vers un jour de
  // demi-finale avec des cards "équipe à déterminer" (pas encore de vainqueur
  // de quart) rendait le bouton "jour précédent" bloqué pour de bon) :
  // `setMinDayOffset(diffDays)` verrouillait le bouton "jour précédent" en
  // permanence dès qu'un saut avait eu lieu, même vers un jour éloigné —
  // impossible de revenir à un jour antérieur pourtant valide (aujourd'hui,
  // quarts de finale...). minDayOffset supprimé : le saut auto avance
  // seulement `dayOffset`, plus aucune restriction sur le retour manuel —
  // la logique de déclenchement elle-même (hasUpcoming, ci-dessous) est
  // INCHANGÉE : elle doit continuer à sauter dès que le jour affiché n'a plus
  // AUCUN match à venir (jour vide OU tous les matchs déjà terminés), y
  // compris au lancement de l'app à chaque fois.
  // Distingue un dayOffset atteint par un saut AUTOMATIQUE (peut être corrigé
  // plus tard) d'un dayOffset choisi MANUELLEMENT par l'utilisateur (jamais
  // recorrigé — voir l'effet de correction arrière juste en dessous).
  const wasAutoJumped = useRef(false)
  // 06/11 : nouveau rendu dès qu'un match se termine, puis à la fin de la fenêtre « Terminé ».
  const endedVersion = useMatchEndedRefresh()

  useEffect(() => {
    if (matchesLoading || manualDay.current) return
    // ⚠️ BUG CORRIGÉ (17/09, constat utilisateur : "des fois j'ai l'impression
    // que ça le fait qu'à partir de minuit" — le saut auto ci-dessous semblait
    // ne JAMAIS se déclencher certains jours, seul le reset de minuit
    // (checkDateChange plus haut) faisait finalement avancer la vue). Root
    // cause : `!== 'FINISHED'` traitait un match POSTPONED/CANCELLED/SUSPENDU
    // comme "encore à venir" pour toujours (son statut ne devient jamais
    // 'FINISHED') — un seul match reporté/annulé qui traîne dans les données
    // du jour bloquait donc le saut indéfiniment, jusqu'à ce que minuit
    // change la date "aujourd'hui" de force. Repris de MDJ_STATUSES.
    // DEAD_STATUSES (matchDuJour.js, déjà la référence pour "ce statut ne
    // compte pour rien") plutôt que dupliquer la liste ici.
    // 06/11 (demande utilisateur : « dès que tous les matchs du jour sont terminés, afficher ceux de
    // demain directement, sans attendre minuit ») : un match dont la fin est déjà confirmée (ft) compte
    // comme terminé même si la liste n'a pas encore reçu FINISHED — on attend juste la fin de sa fenêtre
    // « Terminé » (isRecentlyFinished) pour ne pas couper l'affichage du score final.
    const hasUpcoming = matches.some(
      m => m.status !== 'FINISHED' && !MDJ_STATUSES.DEAD_STATUSES.has(m.status) && visibleUntilEnd(m.id),
    )
    if (hasUpcoming) return

    const endOfTargetDay = new Date(`${targetDate}T23:59:59`).getTime()
    const next = upcomingAllComps.find(m => new Date(m.utcDate).getTime() > endOfTargetDay)
    if (!next) return // rien de connu dans les 30j — on reste où on est

    const today0 = new Date()
    today0.setHours(0, 0, 0, 0)
    const next0 = new Date(next.utcDate)
    next0.setHours(0, 0, 0, 0)
    const diffDays = Math.round((next0 - today0) / 86_400_000)
    if (diffDays <= dayOffset) return // ne recule jamais

    // Petit délai pour éviter un flash si les données arrivent en deux temps
    const id = setTimeout(() => {
      wasAutoJumped.current = true
      setDayOffset(diffDays)
    }, 800)
    return () => clearTimeout(id)
  }, [matches, matchesLoading, dayOffset, targetDate, upcomingAllComps, endedVersion])

  // ⚠️ AJOUT (retour utilisateur : "y'avait plus que les matchs à partir du
  // 22 août ... je peux pas aller avant" alors que des matchs existent bien
  // avant — ex. LaLiga le 15 août, Premier League le 21). Cause possible :
  // l'effet ci-dessus s'arrête net dès que le jour atteint a réellement des
  // matchs (hasUpcoming devient vrai) — si CE jour a été atteint alors que
  // upcomingAllComps ne connaissait pas encore un jour plus tôt (calendrier
  // d'un autre championnat publié après coup, ou cache pas encore rafraîchi
  // au moment du saut), rien ne revient jamais corriger le tir : le jour
  // "trop loin" devient permanent, même une fois des données plus fraîches
  // disponibles (voir aussi le commentaire sur ALL_COMPS_TTL plus haut —
  // même classe de bug déjà rencontrée une fois). Ce 2e effet corrige
  // seulement les sauts AUTOMATIQUES (wasAutoJumped, jamais un choix manuel
  // — cliquer "jour suivant"/"jour précédent" doit toujours rester définitif)
  // dès que des données plus fraîches révèlent un jour valide plus tôt.
  useEffect(() => {
    if (!wasAutoJumped.current || matchesLoading || dayOffset <= 0) return
    const endOfToday = new Date(`${todayDateStr}T23:59:59`).getTime()
    const earliest = upcomingAllComps.find(m => new Date(m.utcDate).getTime() > endOfToday)
    if (!earliest) return

    const today0 = new Date()
    today0.setHours(0, 0, 0, 0)
    const earliest0 = new Date(earliest.utcDate)
    earliest0.setHours(0, 0, 0, 0)
    const diffDays = Math.round((earliest0 - today0) / 86_400_000)
    if (diffDays <= 0 || diffDays >= dayOffset) return // rien de plus tôt à corriger

    const id = setTimeout(() => {
      setDayOffset(diffDays)
    }, 800)
    return () => clearTimeout(id)
  }, [upcomingAllComps, matchesLoading, dayOffset, todayDateStr])

  // (04/11) Plus de flèches de jour sur l'Accueil MOBILE : la navigation par jour est dans la page
  // Match (/live). 17/12 (demande utilisateur) : flèches de retour sur l'Accueil ORDINATEUR, comme
  // Programme et Direct — seulement vers des jours qui ont des matchs à venir (jamais un jour vide).
  const matchDayOffsets = useMemo(() => {
    if (!isDesktop) return []
    const today0 = new Date(`${todayDateStr}T00:00:00`)
    const offsets = new Set([dayOffset])
    if (liveMatches.length > 0) offsets.add(0)
    for (const m of [...upcomingAllComps, ...upcomingCups]) {
      if (!m.utcDate || m.status === 'FINISHED' || MDJ_STATUSES.DEAD_STATUSES.has(m.status)) continue
      const d = new Date(m.utcDate)
      d.setHours(0, 0, 0, 0)
      const off = Math.round((d - today0) / 86_400_000)
      // Aujourd'hui : un match commencé il y a plus de 3 h ne compte plus (statut FD en retard),
      // sinon « jour précédent » mènerait à un « Aujourd'hui » vide (relecture 17/12).
      if (off === 0 && new Date(m.utcDate).getTime() < Date.now() - 3 * 3_600_000) continue
      if (off >= 0 && off <= 30) offsets.add(off)
    }
    return [...offsets].sort((a, b) => a - b)
  }, [isDesktop, todayDateStr, dayOffset, liveMatches.length, upcomingAllComps, upcomingCups])
  const goToDay = off => {
    manualDay.current = true
    wasAutoJumped.current = false
    setDayOffset(off)
  }
  const dayIdx = matchDayOffsets.indexOf(dayOffset)
  const prevDay = dayIdx > 0 ? matchDayOffsets[dayIdx - 1] : null
  const nextDay = dayIdx >= 0 && dayIdx < matchDayOffsets.length - 1 ? matchDayOffsets[dayIdx + 1] : null

  // ── Ticker 10s pour faire avancer calcMinute() et détecter pending kickoffs ──
  const [tick, setTick] = useState(0)
  useEffect(() => {
    const id = setInterval(() => setTick(t => t + 1), 10_000)
    return () => clearInterval(id)
  }, [])

  // ── Ticker rapide (1s) tant qu'une card vient de passer "Terminé" ──
  // Sans lui, la card resterait affichée en mode live jusqu'au prochain
  // tick du ticker 10s ci-dessus (ou plus) une fois la fenêtre de grâce
  // passée — voir isRecentlyFinished (matchStateTracker.js) et le même
  // pattern dans Live.jsx/LiveSidebar.jsx. S'arrête tout seul.
  useEffect(() => {
    const justEnded = () =>
      matches.some(m => isRecentlyFinished(m.id)) || (matchDuJour != null && isRecentlyFinished(matchDuJour.id))
    if (!justEnded()) return
    const id = setInterval(() => {
      setTick(t => t + 1)
      if (!justEnded()) clearInterval(id)
    }, 1000)
    return () => clearInterval(id)
  }, [matches, matchDuJour])

  // ── Compétitions disponibles dans les données actuelles ──
  const matchCompetitions = useMemo(() => {
    const seen = new Set()
    const out = []
    for (const m of matches) {
      const id = m.competition?.id
      if (id && !seen.has(id) && !SINGLE_MATCH_COMPS.has(m.competition?.code)) {
        seen.add(id)
        const meta = COMPETITIONS.find(c => c.id === id)
        // Coupe nationale : son logo, pas celui du championnat parent (12/11).
        const cupEmblem = m.isCup ? DOMESTIC_CUPS[m.competition?.code]?.emblem : null
        out.push({
          id,
          shortName: meta?.shortName ?? m.competition?.name ?? id,
          emblem: cupEmblem ?? meta?.emblem ?? null,
        })
      }
    }
    return out
  }, [matches])

  // ── Compétitions "actives" pour la sidebar desktop (demande utilisateur) ──
  // Contrairement à matchCompetitions ci-dessus (scopé au SEUL jour affiché),
  // dérivée de upcomingAllComps (fenêtre 30j, toutes compétitions suivies,
  // déjà chargée) : une compétition apparaît ici dès qu'elle a AU MOINS UN
  // match à venir, peu importe le jour actuellement parcouru dans le panneau
  // central. upcomingAllComps ne contient que des matchs SCHEDULED à venir
  // (filterUpcomingWindow, voir useMatchs.js) — une compétition tout juste
  // terminée (ex: Coupe du Monde, plus aucun match programmé) en sort donc
  // naturellement, exactement l'exemple donné par l'utilisateur.
  const activeCompetitions = useMemo(() => {
    const seen = new Set()
    const out = []
    for (const m of upcomingAllComps) {
      const id = m.competition?.id
      if (id && !seen.has(id)) {
        seen.add(id)
        const meta = COMPETITIONS.find(c => c.id === id)
        // Coupe nationale : son logo, pas celui du championnat parent (12/11).
        const cupEmblem = m.isCup ? DOMESTIC_CUPS[m.competition?.code]?.emblem : null
        out.push({
          id,
          shortName: meta?.shortName ?? m.competition?.name ?? id,
          emblem: cupEmblem ?? meta?.emblem ?? null,
        })
      }
    }
    return out
  }, [upcomingAllComps])

  // Réinitialiser le filtre matchs si la compétition disparaît des données (changement de jour)
  // — sauf si elle reste sélectionnable via la sidebar desktop (activeCompetitions,
  // fenêtre plus large que matchCompetitions) : sinon un choix fait dans la
  // sidebar serait immédiatement effacé dès qu'il ne matche aucun match du
  // jour actuellement affiché dans le panneau central.
  useEffect(() => {
    if (
      compFilterMatch &&
      !matchCompetitions.some(c => c.id === compFilterMatch) &&
      !activeCompetitions.some(c => c.id === compFilterMatch)
    ) {
      setCompFilterMatch(null)
    }
  }, [matchCompetitions, activeCompetitions, compFilterMatch])

  // Matchs + résultats filtrés
  const filteredMatches = compFilterMatch ? matches.filter(m => m.competition?.id === compFilterMatch) : matches
  const filteredResults = compFilterResult ? results.filter(r => r.competition?.id === compFilterResult) : results

  // ── Live desktop : MÊME fonction que Live.jsx (page /live) — voir
  // shouldShowLiveWidget (matchStateTracker.js). Avant : deux expressions
  // dupliquées séparément ici et dans Live.jsx, qui pouvaient diverger entre
  // elles (constat utilisateur : un match disparu de cette grille pouvait
  // réapparaître sur /live après y être retourné). Une seule fonction
  // partagée désormais → les deux endroits ne peuvent plus jamais diverger.
  const desktopLiveMatches = liveMatches.filter(shouldShowLiveWidget)
  const desktopHasLive = isDesktop && desktopLiveMatches.length > 0

  // ⚠️ RETIRÉ (mini-classement desktop sous "Résultats récents", 23/07) :
  // useStandings(compFilterResult) tapait football-data.org en PLUS des
  // appels déjà communs mobile/desktop — uniquement quand isDesktop, donc
  // un appel FD.org que mobile ne fait jamais. Retiré suite à un constat
  // utilisateur ("dès que je lance l'app sur mon ordi ça suspend mon compte
  // FD.org, sur mon tel jamais") — piste la plus concrète trouvée pour
  // expliquer cet écart, pas une certitude absolue (FD.org ne documente pas
  // son vrai seuil de suspension), mais un vrai appel en moins qui ne
  // coûtait qu'un widget décoratif secondaire.

  // ── Liste "à venir" du panneau central ──
  // Desktop + matchs en direct : ces matchs sont déjà affichés dans la
  // grille de widgets live dédiée (à droite/au-dessus) — on les exclut d'ici
  // pour ne pas les montrer deux fois (demande utilisateur : la grille live
  // remplace l'affichage "en place" existant, uniquement sur desktop).
  // Mobile (desktopHasLive toujours faux ici, gardé par isDesktop) :
  // comportement 100% inchangé, un match qui démarre reste visible à sa
  // place dans cette même liste (isCardLive dans MatchCard.jsx).
  // ⚠️ AJOUT anti-doublon match du jour (décision utilisateur, 02/09 : le
  // match mis en avant par l'affiche apparaissait AUSSI dans cette liste,
  // juste en dessous — très visible les jours à 2-3 matchs, ex. Toulouse-Lille
  // affiché deux fois à l'écran). L'affiche montre déjà strictement plus que
  // la card de la liste (mêmes cotes + forme récente + blasons XL), donc la
  // card doublon n'apporte rien. Retiré UNIQUEMENT le jour courant
  // (dayOffset === 0) : l'affiche ne concerne qu'aujourd'hui, la liste des
  // autres jours reste complète.
  // ⚠️ EXTRAIT (02/09, constat utilisateur : "la card du match du jour ne
  // disparaît pas quand le match est fini, contrairement aux autres cards").
  // Cette règle vivait uniquement dans le filtre de la liste ci-dessous ; la
  // carte du match du jour, elle, n'en avait aucune et restait affichée
  // indéfiniment. Extraite ici pour que les DEUX s'appuient exactement sur la
  // même décision — sinon elles redivergeront au prochain ajustement.
  // ⚠️ REVIREMENT (15/09, constat utilisateur : "pourquoi la card match du
  // jour disparait quand il reste plus que lui et que les autres sont
  // terminé [...] faut qu'il reste") — demande explicitement L'INVERSE du
  // 02/09 ci-dessus : `stillVisibleToday` masque la card SEULEMENT
  // `TERMINE_GRACE_MS` (8s, voir matchStateTracker.js) après le coup de
  // sifflet, exactement comme prévu à l'époque. Mais l'objectif même de
  // "match du jour" (voir matchDuJour.js, épinglage du 02/09 : "le match du
  // jour reste affiché et bascule naturellement en mode live puis 'Terminé',
  // au lieu d'être remplacé") est de rester LA vitrine du match toute la
  // journée — la faire disparaître 8s après le coup de sifflet la ramène au
  // rang d'une card normale (déjà présente en parallèle dans "Résultats
  // récents", qui n'exclut jamais son id — seule matchPanelMatches, la liste
  // à venir/live juste ci-dessus, l'exclut). Ce filtre reste utilisé POUR
  // CETTE liste (stillVisibleToday(m) juste en dessous, comportement 02/09
  // inchangé) — seule la carte elle-même n'y est plus soumise.
  // `isRecentlyFinished` laisse une courte fenêtre après le coup de sifflet
  // final (TERMINE_GRACE_MS) pour qu'on ait le temps de voir le score final
  // avant que la card ne s'efface — comportement déjà en place pour la liste,
  // conservé tel quel.
  const stillVisibleToday = m =>
    m != null && m.status !== 'FINISHED' && !isUnfollowedCupMatch(m) && visibleUntilEnd(m.id)

  const matchPanelMatches = useMemo(() => {
    const base =
      dayOffset === 0 ? filteredMatches.filter(m => m.id !== matchDuJour?.id && stillVisibleToday(m)) : filteredMatches
    return desktopHasLive ? base.filter(m => !isCardLive(m)) : base
    // `tick`/`endedVersion` : sans eux, une card terminée restait affichée tant qu'aucune nouvelle
    // donnée n'arrivait (06/11, constat utilisateur) — stillVisibleToday dépend de l'heure.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dayOffset, filteredMatches, desktopHasLive, matchDuJour, tick, endedVersion])

  // Résultats récents partagés (panneau résultats + page « Tous les résultats ») — logique
  // déplacée telle quelle dans utils/recentResults.js (17/11). Recalculée à chaque render, comme avant.
  const resultPanel = buildRecentResults({ resultsSourceMatches, filteredResults, espnScores, liveMatches })

  // ── Version ORDINATEUR (≥ 1025 px, maquette validée le 12/12) : vue dédiée, mêmes données.
  // Sur ordinateur (décision utilisateur 12/12) : plusieurs matchs par championnat (en cours +
  // à venir) et Résultats récents toujours visibles, même pendant le direct — le mobile garde ses
  // règles (1 match par championnat, résultats masqués pendant le direct sur l'ancienne vue).
  if (isDesktop) {
    const dayMatches =
      dayOffset === 0 ? filteredMatches.filter(m => m.id !== matchDuJour?.id && stillVisibleToday(m)) : filteredMatches
    return (
      <section className="accueil accueil--dk">
        <AccueilDesktop
          favMatch={favMatch}
          onOpenFav={() =>
            favMatch &&
            (favMatch.isLive
              ? navigate(`/live/${favMatch.match.id}`)
              : navigate(`/match/${favMatch.match.id}`, { state: { match: favMatch.match } }))
          }
          matchDuJour={matchDuJour && stillVisibleToday(matchDuJour) ? matchDuJour : null}
          espnScores={espnScores}
          liveMatches={desktopLiveMatches.filter(m => m.id !== matchDuJour?.id)}
          dayMatches={dayMatches}
          dayLoading={matchesLoading}
          dayTitle={dayOffset === 0 ? 'Matchs du jour' : longDayLabel(dayOffset)}
          isToday={dayOffset === 0}
          onPrevDay={prevDay != null ? () => goToDay(prevDay) : undefined}
          onNextDay={nextDay != null ? () => goToDay(nextDay) : undefined}
          emptyText={dayOffset === 0 ? "Plus de match à suivre aujourd'hui." : 'Aucun match ce jour-là.'}
          results={resultPanel}
          resultsLoading={resultsLoading}
          news={news}
          newsLoading={newsLoading}
          newsError={newsError}
          onMatch={handlePanelMatchClick}
          onLive={handlePanelLiveClick}
          onOpenMatch={m =>
            isCardLive(m) ? navigate(`/live/${m.id}`) : navigate(`/match/${m.id}`, { state: { match: m } })
          }
          onSeeAllMatches={() => navigate('/live', { state: { tab: 'prog', dayOffset } })}
          onSeeAllResults={() => navigate('/tous-les-resultats')}
          onSeeAllLive={() => navigate('/live')}
          formMapByComp={formMapByComp}
          matchesByComp={matchesByComp}
        />
      </section>
    )
  }

  return (
    <section className="accueil">
      <div className="accueil__backdrop accueil__backdrop--one" />
      <div className="accueil__backdrop accueil__backdrop--two" />

      <div className="accueil__inner">
        {/* ── Mon équipe — au-dessus de tout, mise en avant personnelle ── */}
        {favMatch && (
          <MyTeamBanner
            match={favMatch.match}
            isLive={favMatch.isLive}
            espnScore={espnScores[favMatch.match.id]}
            onClick={() =>
              favMatch.isLive
                ? navigate(`/live/${favMatch.match.id}`)
                : navigate(`/match/${favMatch.match.id}`, { state: { match: favMatch.match } })
            }
          />
        )}

        {/* ── Match du jour — devant tout le reste, y compris le live ──
            espnScore transmis (design 4★ : la grosse card doit elle aussi
            passer en mode live — statut/minute/score — au lieu de rester
            figée sur l'heure du coup d'envoi). */}
        {/* ⚠️ BUG CORRIGÉ (constat utilisateur, 02/09 : "quand j'appuie sur
            la card du match du jour je n'ai pas accès aux compos ni aux
            stats live") : cette carte envoyait TOUJOURS vers /match/:id,
            même pendant le match. Or la page dédiée au direct (compos,
            stats live, minute par minute) est /live/:id — c'est justement
            pour ça que les cards de la liste juste en dessous utilisent
            DEUX gestionnaires distincts (onMatchClick / onLiveClick, voir
            MatchPanel plus bas). Le trou ne se voyait pas avant l'épinglage
            de la carte sur un match en cours (commit dc4c8cd) : jusque-là
            elle disparaissait au coup d'envoi, donc on ne pouvait jamais
            cliquer dessus pendant le direct.
            Même règle exactement que les cards normales (isCardLive, la
            fonction partagée de matchUtils.js) — pas une condition
            réinventée ici, sinon les deux comportements divergeraient au
            prochain ajustement. */}
        {/* 04/11 (demande utilisateur : "chaque match terminé ne doit plus être
            affiché que dans Résultats et le panneau résultats") : la carte
            suit EXACTEMENT la même règle que les cards de la liste
            (stillVisibleToday) — elle s'efface TERMINE_GRACE_MS après le coup
            de sifflet final détecté par le tracker, sans attendre que l'API
            (FD.org) passe le statut à FINISHED, ce qui pouvait prendre
            plusieurs minutes pendant lesquelles elle restait affichée
            "Terminé". Le résultat reste dans "Résultats récents" et la page
            Résultats (qui n'excluent jamais le match du jour). */}
        {matchDuJour && stillVisibleToday(matchDuJour) && (
          <MatchDuJourCard
            match={matchDuJour}
            espnScore={espnScores[matchDuJour.id]}
            onClick={() =>
              isCardLive(matchDuJour)
                ? navigate(`/live/${matchDuJour.id}`)
                : navigate(`/match/${matchDuJour.id}`, { state: { match: matchDuJour } })
            }
          />
        )}

        {/* ── Grille matchs / résultats ──
            Mobile ET tablette/petite fenêtre (<1025px, voir isDesktop) :
            inchangé — 1 colonne, panneau matchs puis résultats, barre de
            filtres et grille live ci-dessous simplement masquées en CSS
            (display:none, voir accueil.css @media max-width:1024px).
            Desktop ≥1025px (design 4★, validé par l'utilisateur après
            plusieurs itérations de maquette) :
              - pas de live      → [matchs à venir | résultats récents + classement]
              - 1+ match en live → [grille "En direct" pleine largeur] [matchs à venir | bandeau "résultats masqués"]
            Positionnement réel via CSS grid-area (accueil__mainGrid /
            accueil__mainGrid--live). accueil__mainGrid--noFilters toujours
            appliqué : plus de barre de filtres horizontale (retirée, demande
            utilisateur 23/07 — bug d'affichage sur mobile + jugée inutile),
            la grille ne réserve donc plus jamais de ligne "filtres". */}
        <div
          className={`accueil__mainGrid accueil__mainGrid--noFilters${desktopHasLive ? ' accueil__mainGrid--live' : ''}`}
        >
          {/* Grille "En direct" — desktop uniquement, uniquement s'il y a au
              moins un match en direct (demande utilisateur : "reprendre la
              logique des widget dans la page des widget live"). Réutilise
              EXACTEMENT LiveCard (Live.jsx), aucune réimplémentation. */}
          {desktopHasLive && (
            <div className="accueil__dashPanel accueil__liveWidgets">
              <div className="accueil__dashPanelHeader">
                <span className="accueil__liveWidgetsDot" aria-hidden="true" />
                <h2 className="accueil__dashPanelTitle">En direct</h2>
                <span className="accueil__liveWidgetsCount">{desktopLiveMatches.length}</span>
              </div>
              <div className="accueil__dashPanelDivider" />
              <div className="accueil__dashPanelBody accueil__liveWidgetsBody">
                <div className="accueil__liveWidgetsGrid">
                  {desktopLiveMatches.map(m => (
                    <LiveCard key={m.id} match={m} espn={espnScores[m.id]} onClick={() => navigate(`/live/${m.id}`)} />
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* Matchs à venir — une card qui démarre reste à sa place et passe
              en mode live (score/minute/statut) au lieu de disparaître, SAUF
              sur desktop quand la grille "En direct" ci-dessus est affichée
              (le match y est déjà représenté, voir matchPanelMatches plus
              haut — évite le doublon). Un match reste visible ici quelques
              secondes après son "Terminé" (isRecentlyFinished) le temps que
              la transition soit visible, avant de passer définitivement dans
              "Résultats récents". */}
          <div className="accueil__dashPanel accueil__dashPanel--matchPanel">
            {/* 04/11 (demande utilisateur : "au lieu de mettre tous les matchs, le
                match du jour + le plus intéressant de chaque championnat") : ce
                panneau n'affiche plus la liste complète du jour mais 1 match par
                compétition ; la liste complète (avec flèches de jour) est dans la
                page Match (/live, onglet "Tous les matchs"). */}
            {dayOffset !== 0 && (
              <>
                <div className="accueil__dashPanelHeader">
                  <h2 className="accueil__dashPanelTitle accueil__dashPanelTitle--center">{getDayLabel(dayOffset)}</h2>
                </div>
                <div className="accueil__dashPanelDivider" />
              </>
            )}
            <Highlights
              matches={matchPanelMatches}
              loading={matchesLoading}
              espnScores={espnScores}
              onMatchClick={handlePanelMatchClick}
              onLiveClick={handlePanelLiveClick}
              matchesByComp={matchesByComp}
              formMapByComp={formMapByComp}
              onSeeAll={() => navigate('/live', { state: { tab: 'prog', dayOffset } })}
              emptyText={dayOffset === 0 ? "Plus de match à suivre aujourd'hui." : 'Aucun match ce jour-là.'}
            />
          </div>

          {/* Résultats récents — masqué sur desktop tant qu'il y a du live
              (demande utilisateur : "quand y'a un match en live... on
              affiche le result panel que quand y'a aucun match en live").
              Mobile : desktopHasLive toujours faux ici (gardé par isDesktop)
              → toujours affiché, comportement 100% inchangé. */}
          {!desktopHasLive && (
            <div className="accueil__dashPanel accueil__dashPanel--result">
              <div className="accueil__dashPanelHeader accueil__dashPanelHeader--withFilter">
                <h2 className="accueil__dashPanelTitle">Résultats récents</h2>
                <div className="accueil__resultHeaderRight">
                  {/* Chips par compétition retirées (redondant avec le toggle
                      Tous/Par compétition juste en dessous) — voir compFilterResult. */}
                  <div className="accueil__resultTabs accueil__resultTabs--header">
                    <button
                      className={'accueil__resultTab' + (resultView === 'chrono' ? ' accueil__resultTab--active' : '')}
                      onClick={() => setResultView('chrono')}
                    >
                      Tous
                    </button>
                    <button
                      className={'accueil__resultTab' + (resultView === 'comp' ? ' accueil__resultTab--active' : '')}
                      onClick={() => setResultView('comp')}
                    >
                      Par compétition
                    </button>
                  </div>
                </div>
              </div>
              <div className="accueil__dashPanelDivider" />
              <ResultPanel
                results={resultPanel}
                loading={resultsLoading}
                view={resultView}
                limit={5}
                onSeeAll={() => navigate('/tous-les-resultats')}
              />
            </div>
          )}

          {/* Bandeau "résultats masqués" — desktop + live uniquement,
              remplace le panneau Résultats récents ci-dessus (design 4★). */}
          {desktopHasLive && (
            <div className="accueil__liveCaption">Résultats masqués pendant les matchs en direct.</div>
          )}
        </div>

        {/* ── Actualités — 3/ligne sur desktop (demande utilisateur), 1/page
            inchangé sur mobile ── */}
        <NewsCarousel news={news} loading={newsLoading} error={newsError} perPage={isDesktop ? 3 : 1} />
      </div>
    </section>
  )
}

export default Accueil
