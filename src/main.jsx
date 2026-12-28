// Doit rester le TOUT PREMIER import : protège chaque écriture localStorage contre le stockage plein
// (voir storageGuard.js), y compris celles faites au chargement des autres modules.
import './utils/storageGuard'
import { applyCardOdds, migrateRemovedThemes } from './utils/theme'
migrateRemovedThemes() // thème « Jaune » retiré (13/12)
applyCardOdds() // réglage Profil « cotes sur les cartes », avant le 1er rendu (pas de flash)
import { initReloadTrace, markReload, noteBootCache } from './utils/reloadTrace'
initReloadTrace()
import { createRoot } from 'react-dom/client'
import './fonts.js'
import './index.css'
import App from './App.jsx'
import { checkAppVersion } from './utils/appUpdate'
import { initErrorReporting } from './utils/errorReporting'
initErrorReporting()

// Efface le garde-fou anti-boucle posé par le script inline d'index.html
// (voir son commentaire) : si CE module s'exécute, c'est que le script
// d'entrée a bien chargé — le filet peut redevenir actif pour un futur
// échec de chargement, plutôt que rester bloqué "déjà tenté" pour toujours
// à cause d'un incident réseau ponctuel résolu depuis.
try {
  sessionStorage.removeItem('sfModuleRetry')
} catch {
  /* stockage inaccessible */
}

// Page restée ouverte pendant un déploiement (14/11, Sentry FOOT-APP-5) : les morceaux de code
// chargés à la demande (pages en lazy) de l'ANCIENNE version n'existent plus sur le serveur →
// l'ouverture d'une page échoue. Vite émet alors `vite:preloadError` : on recharge pour prendre
// la nouvelle version (au plus une fois par 20 s, pour ne jamais boucler si le réseau est coupé).
window.addEventListener('vite:preloadError', e => {
  let last = 0
  try {
    last = Number(sessionStorage.getItem('sfChunkReload')) || 0
  } catch {
    /* stockage inaccessible */
  }
  if (Date.now() - last < 20_000) return
  e.preventDefault()
  try {
    sessionStorage.setItem('sfChunkReload', String(Date.now()))
  } catch {
    /* idem */
  }
  markReload('nouvelle version (morceau de code introuvable)')
  window.location.reload()
})

// Auto-reload quand le SW prend le contrôle (skipWaiting + clientsClaim)
// → plus besoin de vider le cache Safari après chaque déploiement
if ('serviceWorker' in navigator) {
  // ⚠️ GARDE-FOU (04/09) : `controllerchange` se déclenche AUSSI à la toute
  // première installation, quand le service worker prend la main sur une page
  // qui n'en avait aucun (effet de clientsClaim). Recharger dans ce cas n'a
  // aucun sens — il n'y a pas d'ancienne version à remplacer — et ça infligeait
  // un rechargement gratuit à chaque première visite.
  const avaitDejaUnSW = !!navigator.serviceWorker.controller
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (avaitDejaUnSW) {
      markReload('nouvelle version installée (service worker)')
      window.location.reload()
    }
  })

  // Le check natif du navigateur ne se déclenche que sur une vraie navigation.
  // Ouvrir la PWA depuis l'icône (retour au premier plan depuis le fond) n'en
  // est pas toujours une → sans ceci, une PWA restée "en veille" peut ne
  // jamais découvrir qu'une nouvelle version est dispo. On force la vérif
  // à chaque passage au premier plan (via le header Cache-Control: no-cache
  // posé sur /sw.js côté vercel.json, sw.js est toujours revalidé ici).
  // .catch : une vérif ratée (réseau coupé, site momentanément indisponible) n'est pas une erreur
  // — on réessaiera au prochain passage au premier plan (Sentry FOOT-APP-8, 19/11).
  const checkForUpdate = () =>
    navigator.serviceWorker
      .getRegistration()
      .then(reg => reg?.update())
      .catch(() => {})

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') checkForUpdate()
  })

  // ⚠️ AJOUT (constat utilisateur : app iOS installée sur l'écran d'accueil,
  // laissée ouverte plusieurs heures sans être vraiment fermée/rouverte —
  // "j'ai pas les nouveaux articles, ça fait 6h") : sur iOS en mode standalone,
  // visibilitychange ne suffit pas toujours (l'app peut rester "visible" en
  // arrière-plan léger sans déclencher l'événement, ou l'event est raté selon
  // la version iOS) — sans second filet, une session ouverte longtemps peut ne
  // jamais revérifier une nouvelle version tant qu'elle n'est pas vraiment
  // tuée puis relancée. Vérif périodique tant que l'app est au premier plan :
  // coût nul (un simple fetch conditionnel de sw.js, déjà no-cache), et
  // rattrape ce cas sans dépendre d'un événement qui peut ne pas se déclencher.
  setInterval(
    () => {
      if (document.visibilityState === 'visible') checkForUpdate()
    },
    10 * 60 * 1000,
  ) // 10min
}

// ⚠️ AJOUT (04/09, utilisateur : "pourquoi sur mon tel en PWA je vois encore
// comme avant ?") : tout ce qui précède dépend du navigateur qui redécouvre un
// nouveau /sw.js. Ça n'a pas suffi une seule fois de la session — il a fallu
// purger le service worker à la main après chaque déploiement. Cette
// vérification-ci ne dépend d'aucun mécanisme de service worker : elle compare
// le bundle qui tourne à celui que le serveur sert. Voir appUpdate.js.
const runVersionCheck = () => {
  if (document.visibilityState === 'visible') checkAppVersion()
}
document.addEventListener('visibilitychange', runVersionCheck)
window.addEventListener('focus', runVersionCheck)
// Au démarrage, mais pas avant que React ait eu le temps de monter : recharger
// pendant le tout premier rendu donnerait un écran qui clignote.
setTimeout(runVersionCheck, 4000)
import { BrowserRouter } from 'react-router-dom'
import { QueryClient, defaultShouldDehydrateQuery } from '@tanstack/react-query'
import { PersistQueryClientProvider } from '@tanstack/react-query-persist-client'
import { createAsyncStoragePersister } from '@tanstack/query-async-storage-persister'
import { rqIdbStorage } from './utils/rqIdbStorage'
import { removeOldestQuery } from '@tanstack/query-persist-client-core'
import { purgeExpiredCache, compactExistingCaches, initCacheStore, freezeCacheStore } from './hooks/localCache'

// ⚠️ AJOUT (question utilisateur : "on aura assez de place pour garder tout
// ce qu'on met en cache ?") : le cache disque par match (lineups_*/stats_*,
// voir useMatchDetail.js) n'a, contrairement au blob React Query ci-dessous,
// aucun nettoyage automatique — une entrée expirée n'est supprimée que si on
// la relit précisément après coup. Purge une fois au lancement, coût
// négligeable (scan local, pas de réseau), borne la croissance à la fenêtre
// de TTL réellement active plutôt qu'à tout l'historique jamais consulté.
// 06/11 : déplace les gros caches lus seulement en async vers IndexedDB (voir idbCache.js) — différé
// pour ne pas ralentir le démarrage.
setTimeout(() => {
  import('./hooks/idbCache').then(m => m.migrateBigCachesToIdb()).catch(() => {})
}, 3000)

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      gcTime: 1000 * 60 * 60 * 24, // garde en cache 24h dans localStorage
      retry: false,
      refetchOnWindowFocus: false,
      // 'always' → RQ ne met jamais les requêtes en pause à cause du réseau
      // Fix iOS PWA : au cold start, RQ peut détecter "offline" et bloquer les fetches silencieusement
      networkMode: 'always',
      // Refetch dès que le réseau revient (online event iOS)
      refetchOnReconnect: true,
    },
  },
})

// ⚠️ BUG CORRIGÉ (constat utilisateur : "les matchs de Ligue 1 gardent bien
// leurs stats/compos, mais pour la Coupe du Monde ça finit par disparaître
// avec le temps, alors que le déroulement du match reste, lui" — distinction
// clé qui a permis de trouver la vraie cause) : `createSyncStoragePersister`
// écrit TOUT le cache React Query (toutes les requêtes actives, gcTime 24h)
// en UN SEUL blob JSON dans localStorage à chaque mise à jour. La CM a
// beaucoup plus de matchs consultés qu'une poignée de matchs de Ligue 1 de
// test, et surtout des payloads bien plus gros par match (compos = ~15
// joueurs par équipe avec nom/poste/numéro, pour les 2 équipes, plus les
// stats détaillées) — ce blob grossit donc bien plus vite pour la CM.
// localStorage a un quota par origine (~5-10 Mo selon navigateurs) : une
// fois dépassé, `localStorage.setItem` lève une erreur (QuotaExceededError)
// et l'écriture entière échoue SILENCIEUSEMENT sans `retry` — la mise à jour
// la plus récente (compos/stats fraîchement récupérées) n'est alors jamais
// sauvegardée, et une revisite plus tard retombe sur une version antérieure
// du blob (voire vide) pour CES requêtes précises. Le "déroulement" (juste
// les buteurs/cartons, un petit tableau) reste lui quasi toujours en dessous
// du point de bascule, d'où l'écart observé entre les deux. `retry:
// removeOldestQuery` (utilitaire officiel TanStack) réessaie l'écriture en
// supprimant la requête la plus ancienne du blob à chaque échec, jusqu'à ce
// que ça rentre — élimination progressive des plus vieux matchs consultés
// plutôt qu'une perte totale/aléatoire de la donnée la plus récente.
// 10/11 : cache React Query dans IndexedDB (voir utils/rqIdbStorage.js) — avant, un bloc
// synchrone de ~800 ko dans localStorage, relu en entier à chaque lancement.
const persister = createAsyncStoragePersister({
  storage: rqIdbStorage,
  retry: removeOldestQuery,
})

// ⚠️ AJOUT (demande utilisateur : "je veux qu'il n'y ait AUCUN problème,
// même en consultant plusieurs matchs" — traiter la cause plutôt que le
// symptôme) : `retry: removeOldestQuery` ci-dessus est un filet de sécurité
// qui empêche un dépassement de quota de tout casser, mais le blob
// localStorage continue quand même à grossir sans limite tant qu'on ne lui
// dit pas quoi garder. Ces requêtes précises (buteurs/cartons, compos,
// stats détaillées d'un match) sont déjà en cache PERMANENT côté SERVEUR
// (Redis, voir api/espn.js et api/fifa-lineups.js) — un aller-retour vers
// notre propre backend (juste une lecture Redis, quasi instantané, pas un
// vrai appel ESPN) suffit à les retrouver après un rechargement. Les exclure
// de la persistance localStorage règle le problème à la racine plutôt que
// de gérer l'accumulation : elles restent bien en cache MÉMOIRE React Query
// pendant toute la session (navigation instantanée d'un match à l'autre,
// zéro perte de rapidité), seule la sauvegarde disque entre 2 sessions est
// sautée pour CES requêtes précises — celles qui grossissent vraiment vite
// sur une compétition à beaucoup de matchs comme la Coupe du Monde (compos
// = ~15 joueurs par équipe × 2 équipes, en plus des stats détaillées).
// Tout le reste (classements, calendrier du jour, formulaire des équipes...)
// continue d'être persisté normalement : ce sont des listes bornées (une
// entrée par compétition/jour, pas une par match jamais consulté), donc
// aucun risque de croissance illimitée de ce côté-là.
const UNPERSISTED_QUERY_KEYS = new Set([
  'espnMatchDetail2', // déroulement (buteurs/cartons) — useEspnMatchDetail.js
  'commentary', // texte du match (27/12) — CommentaryTab.jsx, ~20-30 Ko par match
  'espnSummary2', // stats live + remplacements (MatchModal.jsx)
  'lineups2', // compos — useLineups
  'espnMatchStats2', // stats + compos (Résultat) — useEspnMatchStats
  'probableLineups3', // compos probables — useProbableLineups
  'espnPregameOdds', // cote pré-match ESPN
  'matchVenueInfo', // stade/ville/arbitre
  'h2h-fd', // confrontations directes
  'aflFixtureInfo',
  'aflLineups',
  'aflStats',
  'aflMatchStats', // api-football (désactivé, voir CLAUDE.md, mais même principe si jamais réactivé)
  // ⚠️ AJOUT (04/11, constat utilisateur : "ça met 10 à 15 secondes à
  // afficher les cartes sur Accueil au lancement" — mesuré en direct sur la
  // prod, pas une impression : localStorage à 10,9 Mo au total sur 225 clés,
  // dont `REACT_QUERY_OFFLINE_CACHE` (CE blob, gcTime 24h) à lui seul 3,85 Mo
  // — très proche du quota localStorage mobile (5-10 Mo selon navigateurs,
  // voir déjà le commentaire au-dessus sur le bug Coupe du Monde qui l'avait
  // dépassé une fois). `createSyncStoragePersister` relit et JSON.parse ce
  // blob ENTIER en SYNCHRONE à chaque démarrage, avant que quoi que ce soit
  // ne puisse s'afficher — un coût réel sur mobile (localStorage est
  // nettement plus lent qu'sur desktop, en particulier sur iOS Safari), qui
  // s'ajoute aux ~225 lectures localStorage SÉPARÉES que les hooks de ce
  // fichier font déjà individuellement au premier rendu (voir localCache.js,
  // `readCacheStale`/`getCacheSavedAt`, appelé par la quasi-totalité des
  // hooks de ce projet). Les clés ci-dessous (confirmées une par une en
  // lisant leur code, jamais au jugé) ont TOUTES déjà leur propre cache
  // disque indépendant via `writeCache`/`readCacheStale` (localCache.js,
  // TTL dédié par clé — 90j pour lowerDivisionStats, etc.) : les persister
  // EN PLUS dans CE blob React Query ne sert donc à rien (double stockage
  // strictement redondant de la même donnée, sous 2 formats différents) —
  // seule la sauvegarde dans CE blob-ci est sautée, le cache mémoire React
  // Query pendant la session ET le cache disque dédié de chaque hook restent
  // tous les deux inchangés, aucune perte de fraîcheur ni de persistance.
  'lowerDivisionStats', // repli "club promu" — useLowerDivisionStats(Multi), cache disque 90j (LOWER_DIV_CACHE_TTL)
  'teamForm2', // forme récente — useTeamForm(Multi), cache disque dédié (teamform3_*, 09/11 : forme séparée championnat/coupe)
  'scorers', // classement buteurs — useScorers, cache disque dédié (scorers3_*)
  'standings', // classement — useStandings, cache disque dédié (standings_*)
  'todayMatches',
  'todayMatchesEspn',
  'todayMatchesWcEc', // Accueil (cartes + Résultats récents) — useTodayMatches.js, cache disque dédié (matches_*/matches_espn_*/matches_wcec_*)
  // 05/11 (stockage plein sur iPhone, voir storageGuard.js) : 3 des plus gros postes mesurés du blob
  // (~4,8 Mo à eux trois), tous déjà en cache disque dédié — doublon pur.
  'matches', // useMatches (Programme/Résultats) — cache disque matches_* (readStaleWithMigration)
  'teamSearchRaw', // fiche équipe, fetchClubMatchesRaw — cache disque matches_*_RAW
  'teamSearchEspn', // fiche équipe, fetchEspnCompMatches — cache disque matches_espn_*
  'h2hHistory', // confrontations directes enrichies (saisons passées) — useH2HHistory, cache disque dédié (h2hHistory_*), l'un des plus gros contributeurs mesurés (~390 Ko par compétition/saison)
])

// ⚠️ BUG TROUVÉ DE NOUVEAU (constat utilisateur : "j'ai pas autant de stats
// que les autres matchs" sur la finale CM, alors que fermer/rouvrir l'app
// avait déjà été fait — donc pas un problème de bundle JS/SW, voir
// l'explication complète juste au-dessus). Deux correctifs coup sur coup
// (buteurs/cartons vides + fusion FIFA/ESPN des stats) ont changé la forme
// de ce que renvoient useEspnMatchDetail et useEspnMatchStats, MAIS le buster
// n'avait pas été bumpé pour ces deux commits précis — le résultat incomplet
// déjà persisté (jusqu'à 24h, voir gcTime) pour un match aussi consulté que
// la finale continuait donc d'être resservi tel quel, masquant totalement le
// fix côté serveur malgré un vrai reload complet de l'app. Toujours
// incrémenter ce buster à chaque correctif qui touche la logique/forme d'une
// requête déjà en cache — pas juste "des fois", à chaque fois.
// v9 : correctif du plafond de nouvelles tentatives côté client (constat
// utilisateur : "ça disparaît au bout de 5min alors que c'est censé être en
// cache permanent") — useEspnMatchDetail.js et useMatchDetail.js
// abandonnaient DÉFINITIVEMENT après 10 tentatives × 30s (5min) si les
// compos/stats/déroulement n'étaient pas encore dispo, ce qui pouvait
// arriver sur un match à très fort trafic (la finale CM). Pire : cet état
// "abandonné, vide" était lui-même persisté dans le cache localStorage — un
// simple rechargement ne redonnait pas une vraie nouvelle chance. Plafond
// remonté à 1h. Ce bump vide tout état "abandonné" déjà persisté côté
// client suite à ce bug, pour repartir sur un plafond propre.
// v11 : les grosses requêtes par match (compos/stats/déroulement, voir
// UNPERSISTED_QUERY_KEYS ci-dessus) ne sont plus persistées en localStorage
// du tout — élimine la cause racine du quota dépassé (v10 ne faisait que
// gérer le symptôme). Bump pour repartir sur un blob propre.
// v12 : useScorers.js (constat utilisateur : "aucun buteur disponible" sur
// La Liga/Serie A alors que football-data.org a bien de vraies données,
// confirmé par appel réel direct sur l'API déployée) — un échec transitoire
// (timeout backend FD.org, reproduit plusieurs fois précisément sur ces 2
// compétitions à limit=500) n'était pas distingué d'un vrai "0 buteur" et
// pouvait être persisté tel quel jusqu'à 24h (NO_MATCH_STALE_MS). Corrigé
// côté hook (tryFetch lève désormais sur tout échec, repli limit=100 avant
// d'abandonner) — ce bump vide tout résultat "[]" déjà persisté pour ce
// query key précis suite à ce bug, pour repartir sur un vrai fetch propre.
// v13 : 2e bug useScorers.js trouvé le même jour (constat utilisateur :
// "aucun buteur" sur La Liga/Serie A malgré le fix v12) — le catch englobant
// avalait un 429 (budget FD.org partagé) sans jamais le relancer, écrivant un
// faux [] au lieu d'afficher "Veuillez patienter quelques instants" comme le
// fait déjà useStandings.js. Corrigé (`throw err` en dernier recours, aligné
// sur useStandings.js). Bump pour vider tout faux [] déjà écrit sous ce
// mécanisme avant le fix.
// v14 : "forme récente" (losanges Accueil) fausse pour certaines équipes
// (constat utilisateur, 12/09 : Aston Villa n'affichait qu'1 seul losange
// vert alors qu'elle avait joué 3 matchs de Premier League cette saison) —
// investigation en direct (React DevTools via le navigateur intégré,
// inspection des props RÉELLEMENT reçues par MatchPoster) : preuve formelle
// que la carte affichée recevait `compMatches` CORRECT (les 3 vrais matchs,
// L/L/D) mais un `formMap['58']` FAUX (`['W']`, un seul résultat qui ne
// correspond même pas au début de la vraie séquence) — les deux venant
// pourtant du MÊME objet `{formMap, matches}` renvoyé par une seule requête
// `fetchTeamForm('PL')` (`useTeamForm.js`), donc censés être TOUJOURS
// cohérents entre eux. `queryClient.getQueryData(['teamForm2','PL','cur'])`
// et le blob persisté (`REACT_QUERY_OFFLINE_CACHE`) contenaient eux DÉJÀ la
// bonne valeur au moment du test — la donnée en cache s'était donc
// autocorrigée entre-temps (un refetch en arrière-plan a fini par écraser la
// mauvaise valeur), mais la carte déjà affichée à l'écran, elle, ne s'est
// jamais mise à jour avec cette correction. Cause précise non confirmée à
// 100% (aucun accès aux logs d'un fetch passé pour savoir QUAND/POURQUOI
// `formMap['58']` a valu `['W']` la première fois) — l'hypothèse la plus
// crédible reste la même famille de bug déjà documentée le 16/08 (Deportivo) :
// un match de coupe (Community Shield en août, sourcé ESPN) mal résolu vers
// le mauvais id FD.org via `resolveFdTeamId` contre un `leagueMatches` encore
// quasi vide en tout début de saison — mais cette fois la valeur fausse
// semble être restée figée dans le cache PERSISTÉ (`PersistQueryClientProvider`,
// gcTime 24h) plus longtemps qu'un simple cycle de `FORM_STALE` (2min)
// n'aurait dû le permettre, plutôt que d'être un bug de logique encore actif
// aujourd'hui (le calcul refait à l'identique avec les données actuelles,
// testé indépendamment via vitest, donne bien le bon résultat). Remède
// appliqué, cohérent avec le mécanisme déjà en place dans ce fichier pour
// exactement ce type de symptôme (voir v11/v12/v13 ci-dessus) : bump du
// buster pour purger IMMÉDIATEMENT toute entrée `teamForm2` déjà persistée
// chez les utilisateurs actuels, quelle que soit son ancienneté exacte,
// plutôt que de compter sur un futur refetch dont le délai n'est pas
// garanti. Honnêteté : ceci corrige le symptôme observé avec certitude (plus
// aucune vieille valeur ne peut survivre à ce déploiement) mais je n'ai pas
// pu remonter jusqu'au commit/appel exact qui a écrit `['W']` la toute
// première fois — si le même symptôme réapparaît sur une AUTRE équipe après
// ce bump, ce sera le signe qu'un vrai bug de logique est encore actif
// (pas juste un résidu de cache) et qu'il faudra creuser resolveFdTeamId/
// cupMatches plus profondément.
//
// v15 (16/09, même incident que le découpage ESPN par date simple — voir
// CLAUDE.md) : pendant la fenêtre où ESPN rejetait les plages de dates
// (400/502 en cascade sur `api/espn.js`), chaque requête `todayMatchesEspn`/
// `todayMatchesWcEc` par jour est retombée sur `[] ` (repli "pas de copie
// stale disponible" côté client) — React Query a mis ce tableau VIDE en
// cache avec `status:'success'` (aucune erreur remontée, juste un résultat
// vide), donc persisté normalement comme n'importe quel résultat valide.
// Conséquence pour l'utilisateur : même après le déploiement du vrai fix
// serveur, "Résultats récents" sur l'Accueil restait vide — les entrées déjà
// en cache (`success`, vide) ne sont pas considérées périmées avant leur
// vrai staleTime, donc pas re-fetchées automatiquement à l'ouverture. Bump
// du buster pour purger IMMÉDIATEMENT ces résultats vides déjà persistés
// chez les utilisateurs actuels (même mécanisme que v14 ci-dessus) plutôt
// que d'attendre une expiration naturelle.
const CACHE_BUSTER = 'v17-2026-11-05-storage-full-iphone'
// v16 : voir le commentaire détaillé au-dessus de UNPERSISTED_QUERY_KEYS —
// exclut du blob persisté les clés déjà doublement mises en cache (leur
// propre cache disque dédié existe déjà) pour réduire sa taille (3,85 Mo
// avant ce fix) et le temps de restauration synchrone au démarrage. Bump
// nécessaire pour que l'exclusion s'applique IMMÉDIATEMENT (sans ça, le
// vieux blob déjà gonflé resterait servi tel quel jusqu'à sa prochaine
// réécriture complète) plutôt que d'attendre que chaque clé expire une par
// une selon son propre gcTime.

// ══════════════════════════════════════════════════════════════════════
// FILET ANTI-ÉCRAN BLANC (02/09, constat utilisateur : "pourquoi j'ai un
// écran blanc quand je lance l'app ?", toujours présent après réinstallation
// de la PWA — donc sans rapport avec le cache du service worker).
//
// L'ErrorBoundary (App.jsx) ne couvre QUE les erreurs de rendu d'une app déjà
// montée. Si quelque chose échoue AVANT — un module qui ne charge pas, une
// donnée persistée illisible, une API non supportée par le navigateur — React
// ne monte jamais et l'écran reste vide, sans le moindre message. C'est
// exactement ce que décrit l'utilisateur, et c'est aussi ce qui m'empêchait
// de diagnostiquer à distance : aucune information ne remonte.
//
// Ce filet affiche l'erreur réelle à l'écran et propose de repartir propre.
// Le bouton vide TOUT le stockage du site (localStorage, sessionStorage,
// caches du service worker) : le cache React Query persisté et les caches par
// match survivent à une réinstallation de la PWA, ils font donc partie des
// suspects qu'une réinstallation seule n'élimine pas.
function showBootError(err) {
  const root = document.getElementById('root')
  if (!root || root.childElementCount > 0) return // l'app tourne, rien à faire
  document.getElementById('boot')?.remove() // l'écran de lancement (index.html) cacherait l'erreur
  const msg = (err && (err.message || err.reason?.message || String(err))) || 'Erreur inconnue'
  root.innerHTML = `
    <div style="min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;padding:24px;background:#0a0a0d;color:#fff;font-family:system-ui,sans-serif;text-align:center">
      <div style="font-size:19px;font-weight:700">StatFootix n'a pas pu démarrer</div>
      <div style="font-size:13px;color:#9aa3bb;max-width:340px;line-height:1.5">Voici l'erreur exacte, utile pour la corriger :</div>
      <code style="font-size:12px;color:#ff9aa2;background:rgba(255,255,255,.06);padding:10px 12px;border-radius:8px;max-width:340px;word-break:break-word">${String(msg).slice(0, 300)}</code>
      <button id="sfReset" style="margin-top:6px;padding:11px 18px;border-radius:22px;border:1px solid rgba(255,255,255,.2);background:#ef4444;color:#fff;font-size:14px;font-weight:700;font-family:inherit">Vider les données et relancer</button>
    </div>`
  document.getElementById('sfReset')?.addEventListener('click', async () => {
    try {
      localStorage.clear()
    } catch {
      /* stockage inaccessible */
    }
    try {
      sessionStorage.clear()
    } catch {
      /* idem */
    }
    try {
      const keys = await caches.keys()
      await Promise.all(keys.map(k => caches.delete(k)))
      const regs = (await navigator.serviceWorker?.getRegistrations?.()) ?? []
      await Promise.all(regs.map(r => r.unregister()))
    } catch {
      /* pas de SW/caches : rien à nettoyer */
    }
    markReload('bouton « Vider les données »')
    location.reload()
  })
}

// Un module qui ne charge pas remonte en `error`, une promesse rejetée au
// démarrage en `unhandledrejection` — les deux mènent au même écran vide.
window.addEventListener('error', e => showBootError(e.error ?? e))
window.addEventListener('unhandledrejection', e => showBootError(e.reason))
// Filet de dernier recours : si rien n'a levé d'erreur mais que React n'a
// toujours rien monté au bout de 8s, c'est un blocage silencieux.
setTimeout(() => showBootError(new Error("L'application n'a pas fini de démarrer (aucune erreur remontée).")), 8000)

// 06/11 (refonte « un seul cache », voir initCacheStore dans localCache.js) : les caches sont chargés
// depuis IndexedDB AVANT le premier rendu (lectures synchrones ensuite). Si IndexedDB ne répond pas en
// 1,5 s, on démarre quand même, en localStorage comme avant, pour toute la session.
let booted = false
const bootT0 = performance.now()
function boot(how = 'idb') {
  if (booted) return
  booted = true
  noteBootCache(how, Math.round(performance.now() - bootT0))
  freezeCacheStore()
  purgeExpiredCache()
  compactExistingCaches()
  renderApp()
}
// Animations d'entrée de l'Accueil seulement au premier affichage (16/11, « ça fait comme un refresh et
// ça se voit ») : quand les données fraîches remplacent la copie du téléphone, des blocs se
// re-montaient et rejouaient leur fondu. Passé 1,5 s, plus aucun fondu (voir .sf-settled, accueil.css).
setTimeout(() => document.documentElement.classList.add('sf-settled'), 1500)
initCacheStore().then(
  () => boot('idb'),
  () => boot('erreur'),
)
setTimeout(() => boot('délai dépassé'), 1500)

function renderApp() {
  try {
    createRoot(document.getElementById('root')).render(
      <PersistQueryClientProvider
        client={queryClient}
        persistOptions={{
          persister,
          buster: CACHE_BUSTER,
          dehydrateOptions: {
            shouldDehydrateQuery: query => {
              if (UNPERSISTED_QUERY_KEYS.has(query.queryKey[0])) return false
              return defaultShouldDehydrateQuery(query)
            },
          },
        }}
      >
        <BrowserRouter>
          <App />
        </BrowserRouter>
      </PersistQueryClientProvider>,
    )
  } catch (err) {
    // Échec synchrone du montage (persister illisible, API manquante...) :
    // sans ce catch, la page resterait blanche sans aucune explication.
    showBootError(err)
  }
}
