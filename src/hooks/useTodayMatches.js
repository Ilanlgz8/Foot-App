import { useQuery, useQueries } from '@tanstack/react-query'
import { noteDayList } from '../utils/officialFinished'
import { readCacheStale, getCacheSavedAt, writeCache, readCache } from './localCache'
import { fdFetch, fdUrl } from '../utils/fdFetch'
import {
  fetchEspnCompMatches,
  fetchEspnCupMatches,
  normalizeEspnCompEvents,
  normalizeEspnCupEvents,
} from '../utils/espnAdapter'
import { COMPETITION_ESPN_SLUG, DOMESTIC_CUPS, MAJOR_LEAGUE_FD_ID } from '../data/competitions'
import { shouldQueryWcEcWithMeta } from '../utils/wcEcGate'
import { registerFdCallAttempt, waitForFdSpacing } from '../utils/fdSpacingTracker'

const VALID_STATUS = ['SCHEDULED', 'TIMED', 'IN_PLAY', 'PAUSED', 'FINISHED']

// ⚠️ AJOUT (04/11, constat utilisateur : "relancé l'app après la fin des
// matchs de Ligue des Champions hier soir, les résultats n'étaient pas dans
// Résultats récents" + symptôme voisin, jour affiché resté bloqué au
// lancement) : `refetchOnWindowFocus: false` est le défaut GLOBAL de
// l'app (voir main.jsx — volontaire, évite une rafale FD.org/ESPN à chaque
// changement d'onglet desktop) — mais sur PWA mobile, "fermer" l'app suspend
// souvent l'onglet en arrière-plan au lieu de le tuer (même constat déjà
// documenté et corrigé UNE FOIS pour dayOffset, voir Accueil.jsx,
// 'visibilitychange') : le composant n'est jamais démonté, donc ni
// `refetchOnMount` (pas de montage) ni `refetchOnWindowFocus` (désactivé
// globalement) ne se déclenchent au retour au premier plan — la query garde
// son tout dernier résultat, même déjà périmé selon son PROPRE staleTime,
// jusqu'au prochain démontage/remontage réel du composant. Réactivé
// seulement ICI (pas globalement, pour ne pas réintroduire le risque de
// rafale que le défaut global évite ailleurs) : le retour au premier plan
// déclenche la MÊME vérification de fraîcheur qu'un remontage normal — ne
// redéclenche un vrai fetch QUE si staleTime (60s pour "aujourd'hui", voir
// pastDayStaleTime pour les jours passés) est déjà dépassé, exactement le
// même garde-fou que d'habitude, juste un déclencheur de plus pour le
// vérifier.
const REFETCH_ON_FOCUS = { refetchOnWindowFocus: true }

// ⚠️ AJOUT (constat utilisateur : la flèche "jour suivant" de l'Accueil
// sautait jusqu'au 16 août — un vrai match ce jour-là — mais le panneau
// affichait "aucun match"). Cause : cette fonction (fetchTodayMatches,
// utilisée pour les CARDS affichées) ne couvrait à l'origine que EURO_COMPS
// (FD.org) + WC, alors que la recherche du "prochain jour avec un match"
// (useUpcomingMatchesAllComps, dans useMatchs.js) couvre TOUTES les
// compétitions suivies (voir ACCUEIL_COMP_IDS dans Accueil.jsx). La flèche
// pouvait donc sauter vers un jour dont le SEUL match provenait d'une
// compétition manquante ici → jour trouvé, mais rien à afficher une fois
// arrivé dessus. Complété pour couvrir les mêmes compétitions.
//
// ⚠️ AJOUT 2 (23/07, demande explicite utilisateur suite à des 429 constatés
// en direct sur football-data.org, screenshot Network à l'appui) : FL1/PL/
// PD/BL1/SA/CL étaient jusqu'ici récupérés via UN SEUL appel FD.org
// multi-compétitions (`EURO_COMPS`, désormais retiré) — mais c'était, avec
// les appels WC/EC, le plus gros contributeur de charge FD.org de toute
// l'app (relancé à chaque jour affiché dans Accueil). Basculés sur ESPN ici,
// même mécanisme que NL/CAN/COPA/UEL/UECL juste en dessous.
//
// Volontairement LIMITÉ à ce fichier (widget "jour" de l'Accueil, simple
// liste triée par date) : Programme.jsx (useMatches, useMatchs.js) reste sur
// FD.org pour ces 6 comps, car sa vue "Par journée" a besoin du champ
// `matchday`, qu'ESPN ne fournit jamais (toujours `null`, voir
// normalizeEvent dans espnAdapter.js) — y toucher aurait cassé le
// regroupement par journée. Ce widget-ci n'affiche qu'une liste
// chronologique d'un jour donné, aucun besoin de matchday.
//
// REAL_COMP_ID : contrairement à NL/CAN/COPA/UEL/UECL (100% ESPN, aucun id
// football-data.org n'existe pour elles), ces 6 comps ONT un vrai id
// numérique FD.org, utilisé ailleurs dans l'app (matching live précis dans
// api/fifa-live.js/COMP_ESPN, regroupement par compétition dans
// ResultPanel.jsx). Sans le transmettre, ces matchs récupéreraient un
// competition.id à `null` (voir SYNTHETIC_COMP_ID, espnAdapter.js — pensé
// pour des comps qui n'ont justement PAS de vrai id) : plusieurs vrais
// championnats différents se retrouveraient fusionnés dans un même groupe
// "Autre" partout où l'app groupe par id, et le matching live perdrait ces
// matchs (aucune correspondance possible avec un id null). Les valeurs
// viennent des mêmes id que ESPN_SLUG_BY_COMP_ID (espnSlugs.js).
// ⚠️ Déplacé dans src/data/competitions.js (MAJOR_LEAGUE_FD_ID) le 24/07 :
// réutilisé aussi par useUpcomingMatchesAllComps (useMatchs.js) pour corriger
// un bug lié (doublons/jours manquants dans Accueil, voir son commentaire).
const REAL_COMP_ID = MAJOR_LEAGUE_FD_ID
const ESPN_SOURCED_COMPS = [
  'CL',
  'PL',
  'FL1',
  'FL2',
  'PD',
  'BL1',
  'SA',
  'NL',
  'CAN',
  'CANQ',
  'COPA',
  'UEL',
  'UECL',
  'CLQ',
  'UELQ',
  'UECLQ',
  'ECQ',
  'BARL1',
  'BARBL',
  'SCE',
  'SCI',
  'DSC',
  'USC',
  'TDC',
  'CS',
]
const CUP_PARENT_COMPS = Object.keys(DOMESTIC_CUPS) // ['FL1', 'PD', 'PL']

async function safeFetch(url) {
  // Enregistré AVANT le await (voir fdSpacingTracker.js) — permet à un
  // appel voisin (ex: EC juste après WC, voir fetchWcEcPortion) d'attendre
  // CET appel-ci avant de décider s'il doit patienter.
  const fetchPromise = fdFetch(fdUrl(url))
  registerFdCallAttempt(fetchPromise.then(r => !r.headers.get('X-Cache')).catch(() => false))
  const res = await fetchPromise
  // Erreurs serveur/rate-limit → throw pour que TanStack garde le dernier state valide
  if (res.status === 429 || res.status === 403) throw new Error(String(res.status))
  if (res.status >= 500) throw new Error(`server_${res.status}`)
  if (!res.ok) return []
  const json = await res.json()
  return (json.matches ?? []).filter(m => VALID_STATUS.includes(m.status))
}

function dedupeAndFilterByDate(matches, date) {
  const seen = new Set()
  return matches
    .filter(m => {
      if (seen.has(m.id)) return false
      seen.add(m.id)
      if (m.utcDate) {
        const d = new Date(m.utcDate)
        const localStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
        if (localStr !== date) return false
      }
      return true
    })
    .sort((a, b) => new Date(a.utcDate) - new Date(b.utcDate))
}

// ⚠️ SÉPARÉ d'ESPN (24/07, constat utilisateur : "au bout d'une minute il
// affiche les résultats des 7 derniers jours, y'en a qu'un, ça ralentit de
// fou l'app") : fetchTodayMatches() ci-dessous mergeait WC/EC (FD.org) ET les
// compétitions ESPN dans UN SEUL Promise.allSettled — le délai anti-rafale
// ajouté plus tôt (STAGGER_MS, voir useRecentDaysMatches) retardait alors
// TOUT le jour, ESPN compris, alors qu'ESPN (le plus gros du contenu réel
// affiché — 6 grands championnats + coupes) n'a AUCUN besoin d'attendre, son
// budget (100/min par IP, api/espn.js) n'a rien à voir avec celui de FD.org.
// Extrait à part pour pouvoir démarrer IMMÉDIATEMENT côté useRecentDaysMatches
// (voir plus bas), pendant que seul WC/EC est éventuellement retardé.
// ⚠️ AJOUT (constat utilisateur, logs Vercel réels à l'appui : rafale de
// 15-20 appels /espn dans LA MÊME seconde, plusieurs en 429) : ce Promise.
// allSettled tirait les ~15-17 appels (12 ESPN_SOURCED_COMPS + coupes) tous
// en même temps, sans le moindre espacement — le commentaire d'origine
// jugeait ça "sans risque" (budget 100/min par IP), mais en pratique une
// rafale concentrée sur <1s peut déclencher le rate-limit de api/espn.js
// même largement sous 100/min en moyenne (dépend de l'implémentation exacte
// du compteur), et plusieurs jours (useRecentDaysMatches, voir plus bas)
// appellent CETTE MÊME fonction en parallèle via useQueries, multipliant le
// risque de rafale. Un appel qui échoue en 429 ici ne fait pas planter
// l'app (Promise.allSettled), mais SA compétition reste absente/périmée
// pour ce cycle — ce qui peut ensuite dégrader tout ce qui dépend de cette
// liste plus loin (matching live dans api/fifa-live.js notamment).
// Espacement léger (150ms/appel, ~2.4s pour les 17) : assez pour casser la
// rafale concentrée sur <1s vue dans les logs, sans réintroduire le
// ralentissement perçu déjà corrigé une fois par le passé (STAGGER_MS à
// 15s avait causé une régression de vitesse, voir plus bas) — chaque appel
// individuel reste rapide, seul le DÉMARRAGE est étalé.
const ESPN_CALL_STAGGER_MS = 150

// ⚠️ AJOUT (05/09, constat utilisateur : "message d'erreur, réessayer ça fait
// rien" — 429 en rafale sur /espn, capture réseau à l'appui) : cette fonction
// interroge toujours la MÊME fenêtre glissante (windowRange(), indépendante
// de tout argument — voir espnAdapter.js), jamais un jour précis en
// particulier. Or useRecentDaysMatches (Accueil, "Résultats récents") l'appelle
// UNE FOIS PAR JOUR affiché (jusqu'à 7) avec un queryKey DIFFÉRENT par jour
// (`['todayMatchesEspn', date]`) — React Query ne peut donc pas dédupliquer
// entre ces appels, alors qu'ils redemandent tous, réseau compris, EXACTEMENT
// le même résultat. ~17 appels ESPN par jour × jusqu'à 7 jours = jusqu'à ~120
// requêtes réseau réelles pour une seule ouverture de l'app, rien que pour ce
// panneau — déjà au-dessus du plafond de l'IP (100/60s, api/espn.js) à lui
// seul. Verrou "in-flight" (même idiome que fetchClubMatchesRaw,
// useMatchs.js), sans argument puisque le résultat ne dépend de rien : tous
// les appels concurrents (les 7 jours montent en même temps via useQueries)
// partagent désormais UNE seule salve réseau au lieu de 7.
let espnPortionInFlight = null

async function fetchEspnPortion() {
  if (espnPortionInFlight) return espnPortionInFlight
  const jobs = [
    ...ESPN_SOURCED_COMPS.map(
      id => () => fetchEspnCompMatches(id, COMPETITION_ESPN_SLUG[id], { compId: REAL_COMP_ID[id] }),
    ),
    ...CUP_PARENT_COMPS.map(id => () => fetchEspnCupMatches(id)),
  ]
  espnPortionInFlight = Promise.allSettled(
    jobs.map((job, idx) => new Promise(resolve => setTimeout(resolve, idx * ESPN_CALL_STAGGER_MS)).then(job)),
  )
    .then(settled =>
      settled.flatMap(r => (r.status === 'fulfilled' ? r.value : [])).filter(m => VALID_STATUS.includes(m.status)),
    )
    .finally(() => {
      espnPortionInFlight = null
    })
  return espnPortionInFlight
}

// Calculer le jour UTC précédent pour capturer les matchs après minuit local
// (ex: 00:00 local France UTC+2 = 22:00 UTC la veille → classé J-1 par FD.org)
function prevDateStr(date) {
  const prevD = new Date(date + 'T12:00:00')
  prevD.setDate(prevD.getDate() - 1)
  return `${prevD.getFullYear()}-${String(prevD.getMonth() + 1).padStart(2, '0')}-${String(prevD.getDate()).padStart(2, '0')}`
}

async function fetchWcEcPortion(date, delayMs = 0) {
  // Portillon partagé (voir wcEcGate.js) : évite ces 2 appels FD.org quand on
  // sait déjà (vérifié il y a moins de 6h) qu'aucun match WC/EC n'existe dans
  // une large fenêtre — cas quasi permanent hors Mondial/Euro.
  // ⚠️ AJOUT wait `fresh` (25/07, constat utilisateur : 429 spécifique à WC/EC,
  // jamais aux compétitions club) : le portillon peut lui-même consommer le
  // verrou d'espacement global (~6s) s'il vient de vraiment taper FD.org —
  // sans cette attente, l'appel de données juste en dessous se faisait
  // bloquer par NOTRE PROPRE garde-fou serveur (api/football.js), pas par
  // FD.org. Même remède que partout ailleurs dans ce fichier.
  const { should, fresh } = await shouldQueryWcEcWithMeta()
  if (!should) return []
  if (fresh) await new Promise(r => setTimeout(r, 6_000))
  if (delayMs > 0) await new Promise(r => setTimeout(r, delayMs))
  // ⚠️ AJOUT (26/07, même audit) : useRecentDaysMatches appelle cette
  // fonction UNE FOIS PAR JOUR avec seulement 2s d'écart entre 2 jours
  // (STAGGER_MS) — insuffisant contre le verrou 6s si un jour précédent
  // vient de vraiment taper FD.org. Protège aussi contre un hook voisin
  // totalement différent (useWcKnockout, useUpcomingMatchesAllComps...).
  await waitForFdSpacing()
  const prevDate = prevDateStr(date)

  // ⚠️ BUG CORRIGÉ (26/07, audit "dis moi toutes les requêtes au lancement")
  // : WC et EC tapaient FD.org SIMULTANÉMENT via Promise.allSettled — les 2
  // se disputaient le MÊME verrou d'espacement serveur (spaceKey unique,
  // voir SPACING_MS/api/football.js) au même instant, donc l'un des deux se
  // faisait systématiquement bloquer (429) à chaque appel (silencieusement
  // absorbé par le .flatMap ci-dessous — pas un crash, mais une moitié des
  // données manquante à chaque fois). Séquencé : EC attend la vraie réponse
  // de WC (via le tracker partagé, fdSpacingTracker.js) avant de décider
  // s'il doit patienter — 0ms si WC a été servi depuis le cache serveur.
  const wcPromise = safeFetch(`/api/v4/competitions/WC/matches?dateFrom=${prevDate}&dateTo=${date}`)
  wcPromise.catch(() => {}) // évite un rejet de promesse non intercepté pendant l'attente ci-dessous (même mécanisme que useTeamForm.js)
  await waitForFdSpacing()
  const ecPromise = safeFetch(`/api/v4/competitions/EC/matches?dateFrom=${prevDate}&dateTo=${date}`)

  const settled = await Promise.allSettled([wcPromise, ecPromise])
  return settled.flatMap(r => (r.status === 'fulfilled' ? r.value : []))
}

// ── Matchs du jour préparés par le serveur (06/11, refonte « le serveur prépare l'Accueil ») ──────
// UNE requête (`/espn?feed=1`, matchs du jour et de la veille publiés chaque minute par le Worker) au
// lieu d'une vingtaine de calendriers. Uniquement pour AUJOURD'HUI. Retombe sur fetchEspnPortion (méthode
// d'avant) si le serveur n'a rien, si ce n'est pas frais, si la date locale n'est pas couverte ou si une
// compétition manque — jamais de liste incomplète.
function ymdLocal(dateStr) {
  return dateStr.replace(/-/g, '')
}
async function fetchEspnPortionFromFeed(date) {
  try {
    const r = await fetch(`/espn?feed=1&date=${ymdLocal(date)}`)
    if (!r.ok) return null
    const j = await r.json()
    if (!j?.ok || !j.fresh || !j.bySlug) return null
    if (!(j.dates ?? []).includes(ymdLocal(date))) return null
    const needed = [
      ...ESPN_SOURCED_COMPS.map(id => COMPETITION_ESPN_SLUG[id]),
      ...CUP_PARENT_COMPS.map(id => DOMESTIC_CUPS[id]?.slug),
    ].filter(Boolean)
    if (needed.some(s => !j.slugDates?.[s]?.includes(ymdLocal(date)))) return null
    const out = [
      ...ESPN_SOURCED_COMPS.flatMap(id =>
        normalizeEspnCompEvents(id, j.bySlug[COMPETITION_ESPN_SLUG[id]], { compId: REAL_COMP_ID[id] }),
      ),
      ...CUP_PARENT_COMPS.flatMap(id => normalizeEspnCupEvents(id, j.bySlug[DOMESTIC_CUPS[id].slug])),
    ]
    return out.filter(m => VALID_STATUS.includes(m.status))
  } catch {
    return null
  }
}

function localTodayStr() {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

async function fetchTodayMatches(date) {
  const espnFromFeed = date === localTodayStr() ? await fetchEspnPortionFromFeed(date) : null
  // ⚠️ BUG CORRIGÉ (constat utilisateur : "j'avais tout, 5min après plus
  // rien" — même mécanisme que useStandings.js/useMatchs.js/useScorers.js/
  // useWcKnockout.js, mais amplifié ici) : Promise.all() rejette DÈS QUE UN
  // SEUL des ~10 appels parallèles échoue (safeFetch lève sur 429/403/5xx) —
  // et fait perdre TOUS les autres résultats déjà obtenus avec succès, pas
  // seulement celui qui a raté. Une seule compétition FD.org en erreur
  // transitoire suffisait donc à vider toute la liste "Aujourd'hui" de
  // l'Accueil. Promise.allSettled() (déjà utilisé ailleurs dans l'app pour
  // exactement cette raison, voir useUpcomingMatchesAllComps dans
  // useMatchs.js) : chaque appel réussi garde son résultat, seul celui qui a
  // échoué contribue un tableau vide au lieu de tout faire tomber.
  // Utilisé tel quel par useTodayMatches (1 seul jour — pas de rafale
  // possible, pas besoin de séparer ESPN/WC-EC ici, voir plus bas pour
  // useRecentDaysMatches qui, lui, en a besoin).
  const [espnMatches, wcEcMatches] = await Promise.all([espnFromFeed ?? fetchEspnPortion(), fetchWcEcPortion(date)])
  return dedupeAndFilterByDate([...wcEcMatches, ...espnMatches], date)
}

// Préchargement des jours adjacents
export async function prefetchMatchesForDate(queryClient, date) {
  if (readCache(`matches_${date}`)) return
  await queryClient.prefetchQuery({
    queryKey: ['todayMatches', date],
    queryFn: async () => {
      const result = await fetchTodayMatches(date)
      if (result.length > 0) writeCache(`matches_${date}`, result, 6 * 60 * 60 * 1000)
      return result.length > 0 ? result : (readCacheStale(`matches_${date}`) ?? [])
    },
    staleTime: 30 * 60 * 1000,
  })
}

// Calcule l'intervalle de refetch selon si un match est en cours ou non
// ⚠️ (09/11, demandes utilisateur : « quand aucun match n'est en direct, beaucoup moins
// d'appels — toutes les 30 min pour les matchs à venir », puis « un match en retard dans
// l'app à cause d'un horaire avancé, il faut que ça n'arrive jamais ») :
//   • match en direct, OU coup d'envoi dans moins de 3 h, OU coup d'envoi passé depuis moins
//     de 3 h sans statut terminé → 2 min (un horaire avancé le jour même, même de plusieurs
//     heures, est vu en 2 min au plus — comme la détection normale d'un coup d'envoi) ;
//   • sinon (aucun match avant 3 h) → 30 min.
// Pendant ces 3 h, la requête lit le flux préparé par le Worker (1 appel léger, cache CDN).
const PRE_KICKOFF_MS = 3 * 3600_000
const RECENT_KO_MS = 3 * 3600_000
function getRefetchInterval(query) {
  const matches = query.state.data ?? []
  const now = Date.now()
  const active = matches.some(m => {
    if (m.status === 'IN_PLAY' || m.status === 'PAUSED') return true
    if (m.status === 'FINISHED' || m.status === 'POSTPONED' || m.status === 'CANCELLED') return false
    const ko = Date.parse(m.utcDate)
    return Number.isFinite(ko) && ko - now <= PRE_KICKOFF_MS && now - ko <= RECENT_KO_MS
  })
  return active ? 2 * 60 * 1000 : 30 * 60 * 1000
}

function getLocalDateStr() {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

const UPCOMING_COPY_KEYS = ['matches_ALL_V3_30_SCHEDULED', 'matches_ALL_V3_7_SCHEDULED']
function matchesOfDayFromUpcoming(day) {
  for (const k of UPCOMING_COPY_KEYS) {
    const list = readCacheStale(k)
    if (!Array.isArray(list)) continue
    const out = list.filter(m => {
      if (!m?.utcDate) return false
      const d = new Date(m.utcDate)
      const local = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
      return local === day
    })
    if (out.length > 0) return out
  }
  return null
}

export function useTodayMatches(targetDate) {
  const today = targetDate ?? getLocalDateStr()
  const isToday = today === getLocalDateStr()
  const isPastDay = today < getLocalDateStr() // strictement avant aujourd'hui → FINISHED, immuable
  const cacheKey = `matches_${today}`

  // Pas encore de copie pour ce jour (1re ouverture de la journée) : on pioche les matchs de ce jour
  // dans la copie « à venir » (30 jours, 16/11) — affichage immédiat, mise à jour réseau juste après.
  const ownCopy = readCacheStale(cacheKey)
  const cachedData = ownCopy ?? (isPastDay ? null : matchesOfDayFromUpcoming(today))
  const cachedSavedAt = ownCopy ? getCacheSavedAt(cacheKey) : 0

  const { data, isLoading } = useQuery({
    queryKey: ['todayMatches', today],
    queryFn: async () => {
      let result
      try {
        result = await fetchTodayMatches(today)
      } catch {
        result = []
      }
      // Matchs terminés de la liste du jour → retirés aussitôt des listes du direct (13/12).
      if (isToday) noteDayList(result)
      if (result.length > 0) {
        const hasLive = result.some(m => m.status === 'IN_PLAY' || m.status === 'PAUSED')

        // Durée du cache selon le contexte
        // ⚠️ 6h→7j pour les jours PASSÉS uniquement (24/07, question
        // utilisateur : "ça va pas bouger, pourquoi pas 7j ?") : un jour
        // passé n'a que des matchs FINISHED, immuables — aligné sur le TTL
        // Redis serveur (getTtl, api/football.js) et sur RESULTS_DAYS_BACK
        // (Accueil.jsx, fenêtre du panneau "Résultats récents"). Un jour
        // FUTUR (dayOffset > 0 dans Accueil) reste à 6h : un match SCHEDULED
        // peut encore être reporté/déplacé, contrairement à un résultat déjà
        // joué — pas de raison de risquer 7j de staleness là-dessus.
        let ttl
        if (isPastDay) {
          ttl = 7 * 24 * 60 * 60 * 1000 // jour passé → cache 7j
        } else if (!isToday) {
          ttl = 6 * 60 * 60 * 1000 // jour futur → cache 6h
        } else if (hasLive) {
          ttl = 2 * 60 * 1000 // match en cours → cache 2min
        } else {
          ttl = 60 * 60 * 1000 // aujourd'hui sans live → cache 1h
        }

        writeCache(cacheKey, result, ttl)
        return result
      }
      // Résultat vide : si le cache contient des matchs (dont un live), garder le cache
      // pour éviter que le panel s'efface sur une erreur réseau transitoire
      const stale = readCacheStale(cacheKey)
      if (stale?.length > 0) return stale
      return []
    },
    initialData: cachedData ?? undefined,
    initialDataUpdatedAt: cachedSavedAt,
    staleTime: isToday ? 60 * 1000 : 30 * 60 * 1000,
    refetchInterval: isToday ? getRefetchInterval : false,
    retry: false,
    ...REFETCH_ON_FOCUS,
  })

  return { matches: data ?? [], loading: isLoading }
}

// ── useRecentDaysMatches ──────────────────────────────────────────────────
// Panneau "Résultats récents" (Accueil) — étendu de 2 jours (aujourd'hui +
// hier) à N jours en arrière, à la demande de l'utilisateur. Le coût réseau
// supplémentaire reste très faible : chaque jour PASSÉ (isToday=false) est
// mis en cache localStorage avec un TTL de 6h (voir useTodayMatches
// ci-dessus, réutilisé tel quel ici) — un résultat FINISHED ne change plus
// jamais, donc au-delà du tout premier chargement de chaque jour, tout part
// du cache, pas du réseau. Seul "aujourd'hui" reste rafraîchi souvent (utile
// s'il y a un match en cours). useQueries (même pattern que
// useTeamFormMulti dans useTeamForm.js) : N requêtes indépendantes, mais
// TanStack les dédup/partage déjà avec useTodayMatches si l'un des jours
// (typiquement aujourd'hui) est aussi demandé ailleurs sur la page — même
// queryKey ['todayMatches', date].
export function useRecentDaysMatches(numDays) {
  const today = getLocalDateStr()

  const dates = []
  for (let i = 0; i < numDays; i++) {
    const d = new Date(today + 'T12:00:00')
    d.setDate(d.getDate() - i)
    dates.push(
      `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`,
    )
  }

  // ⚠️ AJOUT (constat utilisateur : "au lancement de l'app, la répartition
  // des appels ESPN/FIFA/FD.org fait planter les appels quand on veut
  // consulter un match juste après" — vérifié dans le code, chiffres à
  // l'appui) : les N jours ci-dessous partent TOUS en parallèle au montage
  // (useQueries), et fetchTodayMatches() fait à lui seul jusqu'à 8 appels
  // ESPN par jour (5 compétitions ESPN_SOURCED_COMPS, dont Europa League +
  // Conference League ajoutées ensuite + 3 coupes nationales
  // CUP_PARENT_COMPS) — pour 7 jours (RESULTS_DAYS_BACK dans Accueil.jsx),
  // ça fait jusqu'à ~56 appels ESPN quasi simultanés rien que pour ce hook,
  // en plus de useTodayMatches/useUpcomingMatchesAllComps/useWcKnockout
  // montés en même temps sur la même page. ⚠️ Plafond ESPN (api/espn.js)
  // relevé 60→100 pour la même raison lors de l'ajout Europa League/
  // Conference League — ce calcul-ci (~56, en légitime pour UN utilisateur)
  // dépassait déjà l'ancien plafond de 60 à lui seul. Si l'utilisateur ouvre
  // un match juste après ce lancement, ses propres appels ESPN (stats/
  // compo/déroulement) arrivent sur un budget déjà partiellement consommé
  // par ce seul chargement de page. STAGGER_MS étale le déclenchement réel
  // des requêtes réseau au lieu d'un seul instant — initialData (cache
  // disque) continue d'afficher les données immédiatement, ce délai ne
  // retarde que le fetch réseau de RAFRAÎCHISSEMENT, jamais l'affichage.
  // Zéro changement de données/format, uniquement le timing.
  //
  // ⚠️ CORRIGÉ (24/07, constat utilisateur : "429 dès le lancement, même la
  // première requête" — reproduit et confirmé via une vraie URL fournie par
  // l'utilisateur, /v4/competitions/WC/matches?dateFrom=...&dateTo=...) :
  // 350ms ci-dessus étalait bien les appels ESPN (budget 100/min PAR IP,
  // api/espn.js) mais fetchTodayMatches() fait AUSSI 2 vrais appels FD.org
  // (WC + EC, seules compétitions encore sur FD.org ici) PAR JOUR — soit 14
  // appels FD.org pour 7 jours, tous dans une fenêtre de ~2s (7 × 350ms).
  // Or le budget FD.org (api/football.js, MINUTE_CAP=8/min) est GLOBAL, tous
  // utilisateurs confondus, ET son verrou d'espacement (spaceKey) est UNIQUE
  // pour tout l'endpoint (pas par URL/compétition) : une seule vraie requête
  // upstream peut passer toutes les SPACING_MS (~7,5s à 8/min), TOUTES clés
  // confondues. 14 appels envoyés en ~2s ne laissent donc passer qu'1 seule
  // requête réelle ; les 13 autres trouvent le verrou déjà pris → bloquées
  // immédiatement → aucune copie stale possible (clé jamais vue, un jour/
  // compétition précis) → vrai 429 renvoyé tel quel côté client. Ça explique
  // le "même la première requête" : le blocage est immédiat, pas progressif.
  // Fix (24/07, 1ère version) : étaler les jours sur ~15s au lieu de 350ms,
  // pour que les paires WC/EC de chaque jour tombent dans des fenêtres
  // d'espacement différentes au lieu de toutes se disputer le même verrou.
  //
  // ⚠️ REFONTE (24/07, constat utilisateur juste après : "au bout d'une
  // minute il affiche les résultats des 7 derniers jours, y'en a qu'un, ça
  // ralentit de fou l'app") : le stagger ci-dessus retardait TOUT le jour
  // d'un coup dès qu'il n'y avait pas encore de cache — y compris la partie
  // ESPN (6 grands championnats + coupes, le GROS du contenu réellement
  // affiché ici), qui n'a POURTANT aucun rapport avec le budget FD.org
  // (seuls WC/EC y sont exposés). Sur un cache froid (1er lancement, ou
  // après un déploiement qui invalide les clés), pire cas ~90s avant que le
  // dernier jour n'affiche quoi que ce soit — pas "sans impact visible"
  // comme espéré, une vraie régression de vitesse perçue.
  //
  // Scindé en 2 requêtes indépendantes par jour PASSÉ (voir
  // fetchEspnPortion/fetchWcEcPortion plus haut) : la partie ESPN part
  // IMMÉDIATEMENT, sans délai (son propre budget, 100/min PAR IP, n'a aucun
  // risque de collision avec quoi que ce soit ici) ; seule la partie WC/EC
  // garde un espacement, ramené à 2s (au lieu de 15s) — le cache Redis 7j
  // posé plus tôt (voir getTtl, api/football.js) fait maintenant l'essentiel
  // du travail anti-collision : après le tout premier chargement RÉUSSI
  // d'un jour (par N'IMPORTE quel visiteur, cache partagé), ce jour reste
  // protégé pendant 7 jours entiers, plus besoin d'un espacement aussi long
  // pour s'en prémunir à chaque fois. Pire cas désormais : ~10s pour le
  // dernier jour au lieu de ~90s, et l'essentiel du contenu (ESPN) s'affiche
  // sans le moindre délai. "Aujourd'hui" (i=0) reste sur la requête combinée
  // unique partagée avec useTodayMatches (même queryKey ['todayMatches',
  // date]) — un seul jour ne pose pas ce risque de rafale, pas besoin d'y
  // toucher.
  const WCEC_STAGGER_MS = 2_000

  // ⚠️ AJOUT (28/10, constat utilisateur : "dans Résultats, l'onglet Copa del
  // Rey montre bien les résultats d'hier, mais pas ici" — root cause trouvée
  // en comparant les 2 chemins : Resultat.jsx (useMatches, staleTime ~1h,
  // TTL.FINISHED) se corrige vite ; CE hook fige chaque jour passé pour 7
  // JOURS ENTIERS dès le tout premier fetch (voir staleTime juste en dessous,
  // commentaire "immuables pour toujours"). Cette hypothèse est fausse dans
  // un cas précis, déjà documenté par ailleurs pour Copa del Rey (CLAUDE.md,
  // "isUntrackedCupQualifyingRound"/premier tour) : ESPN peut mettre
  // plusieurs HEURES après le coup d'envoi réel à confirmer un match de coupe
  // nationale comme FINISHED — si le tout premier fetch de ce jour (sur CET
  // appareil) tombe pendant cette fenêtre, le snapshot (matchs encore
  // SCHEDULED) est figé pour 7 jours, alors que le VRAI résultat est connu
  // d'ESPN quelques heures plus tard. `pastDayStaleTime` retombe sur un délai
  // court tant que le jour contient encore un match NON confirmé FINISHED —
  // le vrai cas immuable (tout FINISHED, ou aucun match ce jour) garde le
  // TTL 7j inchangé. Coût : aucun polling de fond ajouté (pas de
  // refetchInterval) — seul le PROCHAIN remontage/retour au premier plan de
  // ce composant retente, au lieu de rester bloqué toute la semaine.
  const PENDING_PAST_DAY_STALE_MS = 5 * 60 * 1000
  function pastDayStaleTime(query) {
    const matches = query.state.data
    if (matches?.length > 0 && matches.some(m => m.status !== 'FINISHED')) {
      return PENDING_PAST_DAY_STALE_MS
    }
    return 7 * 24 * 60 * 60 * 1000
  }

  const todayCacheKey = `matches_${today}`
  const todayQuery = {
    queryKey: ['todayMatches', today],
    queryFn: async () => {
      let result
      try {
        result = await fetchTodayMatches(today)
      } catch {
        result = []
      }
      // Matchs terminés de la liste du jour → retirés aussitôt des listes du direct (13/12).
      noteDayList(result)
      if (result.length > 0) {
        const hasLive = result.some(m => m.status === 'IN_PLAY' || m.status === 'PAUSED')
        writeCache(todayCacheKey, result, hasLive ? 2 * 60 * 1000 : 60 * 60 * 1000)
        return result
      }
      const stale = readCacheStale(todayCacheKey)
      return stale?.length > 0 ? stale : []
    },
    initialData: readCacheStale(todayCacheKey) ?? undefined,
    initialDataUpdatedAt: getCacheSavedAt(todayCacheKey),
    staleTime: 60 * 1000,
    refetchInterval: getRefetchInterval,
    retry: false,
    ...REFETCH_ON_FOCUS,
  }

  const pastQueries = dates
    .filter(date => date !== today)
    .flatMap((date, idx) => {
      const espnCacheKey = `matches_espn_${date}`
      const wcEcCacheKey = `matches_wcec_${date}`
      return [
        {
          queryKey: ['todayMatchesEspn', date],
          queryFn: async () => {
            let result
            try {
              result = dedupeAndFilterByDate(await fetchEspnPortion(), date)
            } catch {
              result = []
            }
            if (result.length > 0) {
              writeCache(espnCacheKey, result, 7 * 24 * 60 * 60 * 1000)
              return result
            }
            const stale = readCacheStale(espnCacheKey)
            return stale?.length > 0 ? stale : []
          },
          initialData: readCacheStale(espnCacheKey) ?? undefined,
          initialDataUpdatedAt: getCacheSavedAt(espnCacheKey),
          // Jour PASSÉ = matchs FINISHED, immuables pour toujours. 30min était
          // un copier-coller du TTL "aujourd'hui" — ça rendait la donnée
          // "stale" dès l'ouverture de l'app (initialDataUpdatedAt = date du
          // dernier vrai fetch, presque toujours >30min) et redéclenchait un
          // refetch réseau à CHAQUE relance, alors que readCacheStale (7j)
          // suffit largement. Aligné sur le TTL du cache disque (25/07).
          // ⚠️ Pas statique à 7j (28/10, voir pastDayStaleTime plus haut) :
          // un match pas encore confirmé FINISHED par ESPN garde un délai
          // court pour se corriger, le vrai cas immuable garde 7j.
          staleTime: pastDayStaleTime,
          retry: false,
          ...REFETCH_ON_FOCUS,
        },
        {
          queryKey: ['todayMatchesWcEc', date],
          queryFn: async () => {
            let result
            try {
              result = dedupeAndFilterByDate(await fetchWcEcPortion(date, idx * WCEC_STAGGER_MS), date)
            } catch {
              result = []
            }
            if (result.length > 0) {
              writeCache(wcEcCacheKey, result, 7 * 24 * 60 * 60 * 1000)
              return result
            }
            const stale = readCacheStale(wcEcCacheKey)
            return stale?.length > 0 ? stale : []
          },
          initialData: readCacheStale(wcEcCacheKey) ?? undefined,
          initialDataUpdatedAt: getCacheSavedAt(wcEcCacheKey),
          // Même raison que le staleTime ESPN ci-dessus, mais c'est ICI que ça
          // comptait vraiment pour l'utilisateur : c'est ce staleTime qui
          // déclenchait un appel FD.org à chaque relance de l'app pour des
          // résultats WC/EC déjà terminés et jamais amenés à changer (25/07).
          // ⚠️ Même garde-fou pastDayStaleTime que le bloc ESPN ci-dessus
          // (28/10) : même risque théorique si FD.org tarde à confirmer un
          // match WC/EC comme FINISHED.
          staleTime: pastDayStaleTime,
          retry: false,
          ...REFETCH_ON_FOCUS,
        },
      ]
    })

  const results = useQueries({ queries: [todayQuery, ...pastQueries] })

  const seen = new Set()
  const matches = []
  for (const r of results) {
    for (const m of r.data ?? []) {
      if (seen.has(m.id)) continue
      seen.add(m.id)
      matches.push(m)
    }
  }

  return { matches, loading: results.some(r => r.isLoading) }
}
