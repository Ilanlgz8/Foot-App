import { useQuery } from '@tanstack/react-query'
import { fdFetch, fdUrl } from '../utils/fdFetch'
import { readCacheStale, getCacheSavedAt, writeCache } from './localCache'
import { classifyFetchError } from '../utils/fetchErrors'
import { COMPETITION_ESPN_SLUG } from '../data/competitions'
import { registerFdCallAttempt } from '../utils/fdSpacingTracker'
import { fetchLigue3Standings } from '../utils/ligue3'
import { applyPointCorrections } from '../utils/pointCorrections'

// Aligné sur le TTL du cache serveur (api/football.js).
const STALE_MS = 1000 * 60 * 2 // 2min (était 10min) — se met à jour pendant les matchs live

// ⚠️ RETIRÉ (idée utilisateur : "chaque but met à jour le classement, et dès
// qu'y'a plus de match en live on garde le classement en cache jusqu'au
// prochain match") : ce hook avait un refetchInterval de 5min gaté sur
// hasLiveMatch (idée utilisateur du 23/07 — voir historique git), pensé à
// l'époque comme LE mécanisme de mise à jour pendant un match en direct.
// Devenu redondant depuis : useLiveMinute.js invalide maintenant CE query
// (['standings', code]) directement à chaque but détecté (score qui change,
// pas juste au FT) ET à la confirmation du FT — un mécanisme événementiel
// précis, quasi instantané, et strictement plus réactif que ce sondage
// aveugle toutes les 5min (qui, la plupart du temps, ne trouvait de toute
// façon rien de nouveau — le classement ne bouge qu'aux buts/FT, jamais entre
// deux). Le garder en plus de l'invalidation événementielle ne faisait que
// consommer des commandes Redis en double pour le même résultat. Zéro perte
// de réactivité perçue : l'invalidation par but/FT couvre exactement les
// mêmes instants que ce polling visait à rattraper, en mieux.

// ⚠️ AJOUT 2 (idée utilisateur, même jour : "si toute la journée y'a pas de
// match, autant garder le cache toute la journée plutôt que 2min, et dès
// qu'y'a un match [genre à 18h] on repasse en mode 2min") : STALE_MS (2min)
// n'a de sens QUE les jours où la compétition affichée joue — un classement
// ne peut pas changer sans match. hasMatchToday (passé par l'appelant, dérivé
// des matchs SCHEDULED+FINISHED du jour pour cette compétition — déjà chargés
// par ailleurs, zéro coût réseau en plus) bascule le staleTime : 24h les jours
// sans match (revisiter la page ne retape plus jamais la source), 2min les
// jours où ça joue (comportement actuel inchangé). Défaut à `true` (2min) si
// l'appelant ne précise rien — comportement identique à avant pour les autres
// call sites (FavoritesPage, MatchModal) qui n'ont pas cette info sous la main.
const NO_MATCH_STALE_MS = 1000 * 60 * 60 * 24 // 24h

// ⚠️ PAS de minuteur "minuit" dédié ici (tenté puis retiré, 23/07, même
// jour) : ne sert QUE si la page reste ouverte en continu sans jamais se
// remonter — et un setTimeout ne tourne de toute façon que tant que l'app est
// ouverte, donc inutile dès qu'on ferme l'app (retour utilisateur). hasMatchToday
// est recalculé à chaque re-render (donc à chaque vraie visite/remontage de
// la page), ce qui couvre déjà l'immense majorité des cas réels sans code
// supplémentaire.
// ⚠️ EXTRAIT (28/10, demande utilisateur : classement de l'équipe par
// compétition dans la fiche équipe, voir TeamSearchPage.jsx) : la logique
// de fetch (FD.org prioritaire, repli ESPN, repli cache stale) vivait
// jusqu'ici inline dans le `queryFn` de useStandings — extraite ici en
// fonction pure réutilisable par useTeamStandingsMulti (useTeamSearch.js),
// SANS AUCUN changement de comportement : useStandings l'appelle désormais
// elle aussi, à l'identique. Permet à la fiche équipe de partager la MÊME
// queryKey (['standings', comp]) que ce hook — un classement déjà consulté
// via la page Classement n'est jamais re-fetché pour la fiche équipe, et
// vice-versa.
export async function fetchStandingsData(selectedComp) {
  // Sanctions officielles non appliquées par les sources (ex. OM −1, DNCG 17/12/2026) : voir
  // utils/pointCorrections.js. Sans effet si la source les intègre déjà.
  return applyPointCorrections(selectedComp, await fetchStandingsDataRaw(selectedComp))
}

async function fetchStandingsDataRaw(selectedComp) {
  // Ligue 3 : classement officiel FFF (voir src/utils/ligue3.js).
  if (selectedComp === 'L3') {
    const key = `standings_v2_${selectedComp}`
    try {
      const res = await fetchLigue3Standings()
      if (res.table.length > 0) writeCache(key, res, STALE_MS)
      return res
    } catch (err) {
      const stale = readCacheStale(key)
      if (stale) return stale
      throw err
    }
  }
  const espnSlug = COMPETITION_ESPN_SLUG[selectedComp]

  const tryEspn = async () => {
    if (!espnSlug) return null
    try {
      const espnRes = await fetch(`/espn?slug=${espnSlug}&standings=1`)
      if (espnRes.ok) {
        const espnResult = await espnRes.json()
        if ((espnResult.table?.length ?? 0) > 0 || (espnResult.groups?.length ?? 0) > 0) return espnResult
      }
    } catch {
      /* → repli suivant */
    }
    return null
  }

  const tryFdOrg = async () => {
    const fetchPromise = fdFetch(fdUrl(`/api/v4/competitions/${selectedComp}/standings`))
    registerFdCallAttempt(fetchPromise.then(r => !r.headers.get('X-Cache')).catch(() => false))
    const res = await fetchPromise
    if (res.status === 429 || res.status === 403) throw new Error(String(res.status))
    if (!res.ok) throw new Error(`Erreur API: ${res.status}`)
    const json = await res.json()
    const allGroups = json.standings ?? []
    const realGroups = allGroups.filter(g => g.group && (g.table?.length ?? 0) >= 2)
    return realGroups.length > 1
      ? {
          table: realGroups.flatMap(g => g.table ?? []),
          groups: realGroups.map(g => ({ name: g.group, table: g.table ?? [] })),
        }
      : {
          table: allGroups[0]?.table ?? [],
          groups: [],
        }
  }

  const key = `standings_v2_${selectedComp}`

  // Ligue 2 et qualifications CAN : absentes de l'offre gratuite football-data.org → directement ESPN.
  if (selectedComp === 'FL2' || selectedComp === 'CANQ' || selectedComp === 'ECQ') {
    const espnResult = await tryEspn()
    if (espnResult) {
      writeCache(key, espnResult, STALE_MS)
      return espnResult
    }
    const stale = readCacheStale(key)
    if (stale) return stale
    throw new Error('Erreur API')
  }

  try {
    const fdResult = await tryFdOrg()
    const allZeroPlayed = fdResult.table.length > 0 && fdResult.table.every(t => (t.playedGames ?? 0) === 0)
    if (allZeroPlayed) {
      const espnResult = await tryEspn()
      const espnHasProgress = espnResult?.table?.some(t => (t.playedGames ?? 0) > 0)
      if (espnHasProgress) {
        writeCache(key, espnResult, STALE_MS)
        return espnResult
      }
    }
    writeCache(key, fdResult, STALE_MS)
    return fdResult
  } catch (err) {
    const espnResult = await tryEspn()
    if (espnResult) {
      writeCache(key, espnResult, STALE_MS)
      return espnResult
    }

    const stale = readCacheStale(key)
    if (stale) return stale
    throw err
  }
}

// `live` (09/11, demande utilisateur) : vrai seulement pendant qu'un match de CETTE
// compétition se joue (voir Classement.jsx, `liveWindow`) → le classement se met à jour tout
// seul toutes les 5 min tant qu'on le regarde. football-data.org intègre le match en cours
// au classement (vérifié le 04/09, voir standingsLive.js) ; le serveur garde sa copie 2 min,
// donc 5 min ne gaspille aucun appel. Sinon : aucune requête périodique, comme avant.
export function useStandings(selectedComp, hasMatchToday = true, { live = false } = {}) {
  // ⚠️ AJOUT "v2" (constat utilisateur, 24/07 : classement Coupe du Monde
  // affichait toujours le Groupe A au lieu du bon groupe des 2 équipes du
  // match) : root cause confirmée — FD.org est bien prioritaire dans le code
  // ACTUEL (voir tryFdOrg ci-dessous, ESPN n'est qu'un repli sur échec), mais
  // à une période antérieure de ce projet l'ordre avait momentanément été
  // inversé (ESPN/TheSportsDB prioritaires). Le cache disque (localStorage,
  // clé partagée avec React Query via `initialData`) écrit à CETTE époque
  // contenait donc des group.table[].team.id au format ESPN (string, ID ESPN
  // interne — voir compactEspnStandings) — jamais purgé depuis, et la Coupe du
  // Monde étant terminée (staleTime 24h, `hasMatchToday=false`), ce vieux
  // cache pouvait rester servi des jours durant sans qu'un fetch frais ne
  // vienne jamais le corriger. `ClassementTab` (MatchModal.jsx) compare
  // ensuite ces ID ESPN à ceux, FD.org, des équipes du match affiché — ne
  // trouve jamais de correspondance, et retombe systématiquement sur le 1er
  // groupe de la liste (Groupe A). Bump de version : purge tout cache
  // contaminé, force un fetch frais qui utilisera le code actuel (FD.org
  // prioritaire, ID cohérents avec les matchs).
  // Seule la clé du cache DISQUE (localStorage, persiste entre sessions) est
  // bumpée — PAS le queryKey React Query : useLiveMinute.js invalide le
  // classement après un FT via `invalidateQueries({queryKey:['standings',code]})`,
  // qui matche par PRÉFIXE — y insérer 'v2' aurait cassé cette invalidation
  // silencieusement. Le cache EN MÉMOIRE (queryKey) ne survit de toute façon
  // pas au rechargement de page, aucune contamination possible à long terme
  // là — seul le disque avait besoin d'être purgé.
  const key = `standings_v2_${selectedComp}`

  const { data, isLoading, error } = useQuery({
    queryKey: ['standings', selectedComp],
    // ⚠️ BUG CORRIGÉ (constat utilisateur : "j'avais le classement, 5min après
    // plus rien, sans erreur visible") : le throw ci-dessous (429/403/!ok)
    // n'était entouré d'AUCUN try/catch — combiné à `retry: false`, une SEULE
    // erreur transitoire (réseau, 429/403 le temps qu'un nouveau compte
    // FD.org se stabilise, blip Redis côté serveur...) faisait échouer la
    // requête DÉFINITIVEMENT (React Query n'insiste pas sans retry), sans
    // aucun repli — contrairement à l'intention du reste du fichier
    // (readCacheStale existe déjà comme filet de secours, mais n'était en
    // réalité jamais atteint sur ce chemin d'erreur). Même mécanisme déjà
    // trouvé et corrigé côté ESPN (fetchEspnCompMatches/fetchEspnCupMatches,
    // espnAdapter.js) — appliqué ici pour rester cohérent.
    // ⚠️ TheSportsDB RETIRÉ (23/07, quelques heures après son ajout) : la clé
    // publique gratuite (`3`) plafonne `lookuptable.php` à 5 lignes SEULEMENT,
    // quelle que soit la ligue — confirmé par 2 appels réels indépendants
    // (Premier League, French Ligue 1), toujours exactement 5 équipes malgré
    // une vraie ligue à 18-20. Mon erreur : la vérification initiale n'avait
    // comparé que le TOP 5 (Arsenal/Man City/... à la bonne place) sans
    // jamais vérifier la longueur totale de la liste — donc jamais détecté
    // que le reste du classement (relégation comprise) manquait purement et
    // simplement. Un classement à 5 lignes est pire qu'aucun classement
    // (trompeur), donc retiré entièrement plutôt que corrigé : rien dans
    // l'offre gratuite de TheSportsDB ne permet d'obtenir la liste complète.
    // Voir l'historique git pour le détail (ajouté puis retiré le même jour).
    // ⚠️ Logique de fetch déplacée dans fetchStandingsData (voir juste avant
    // cette fonction, extraction du 28/10) — appelée ici à l'identique,
    // aucun changement de comportement.
    queryFn: () => fetchStandingsData(selectedComp),
    // Copie disque = réponse brute de la source (écrite avant la correction) : sanctions appliquées
    // ici aussi (30/12, constat : OM à 27 au lieu de 26 sur la page de match tant que la copie
    // disque n'avait pas été rafraîchie).
    initialData: applyPointCorrections(selectedComp, readCacheStale(key)) ?? undefined,
    initialDataUpdatedAt: getCacheSavedAt(key),
    staleTime: hasMatchToday ? STALE_MS : NO_MATCH_STALE_MS,
    refetchInterval: live ? 5 * 60_000 : false,
    // Pas de refetchInterval : voir commentaire en tête de fichier — la mise
    // à jour pendant un match live vient maintenant de l'invalidation
    // événementielle (but/FT, useLiveMinute.js), pas d'un sondage périodique.
    // ⚠️ AJOUT (constat utilisateur : classement affiché périmé — "de départ"
    // — en revenant sur l'onglet Classement de LiveMatchPage après un moment,
    // alors qu'il était à jour ailleurs peu avant). Cause probable : ce
    // composant reste MONTÉ en mémoire (pas de vraie navigation qui le
    // recrée) pendant que l'onglet/app passe en arrière-plan — l'invalidation
    // événementielle (but détecté) dépend du poll ESPN (useLiveMinute.js),
    // lui-même throttlé/suspendu par l'OS/navigateur en arrière-plan
    // prolongé (plusieurs minutes+) : un but marqué pendant cette fenêtre ne
    // déclenche alors jamais l'invalidation, et rien d'autre ne revérifie
    // (refetchOnWindowFocus est désactivé par défaut globalement, voir
    // main.jsx — décision volontaire pour éviter une rafale de refetch sur
    // TOUTES les requêtes actives à chaque changement d'onglet, vu la
    // fragilité connue du budget FD.org). Réactivé ICI seulement, pour cette
    // requête précise : au retour au premier plan, un SEUL refetch (respecte
    // toujours staleTime — no-op si déjà frais) remet le classement à jour
    // sans toucher au comportement des autres requêtes de l'app.
    refetchOnWindowFocus: true,
    retry: false,
    enabled: !!selectedComp,
  })

  return {
    standings: data?.table ?? [],
    groups: data?.groups ?? [],
    loading: isLoading,
    // Voir classifyFetchError (utils/fetchErrors.js) : un 429/403 FD.org est
    // transitoire et déjà géré côté serveur (cache stale + circuit breaker,
    // voir api/football.js) — affiche un message "réessaie plus tard" plutôt
    // que le code HTTP brut ou un silence qui laisserait penser à tort qu'il
    // n'y a aucune donnée.
    error: classifyFetchError(error?.message),
  }
}
