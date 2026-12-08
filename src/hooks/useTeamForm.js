import { useMemo } from 'react'
import { enrichLigue2Safe } from '../utils/ligue2Rounds'
import { useQuery, useQueries } from '@tanstack/react-query'
import { fdFetch, fdUrl } from '../utils/fdFetch'
import { readCacheStale, getCacheSavedAt, writeCache } from './localCache'
import { outcomeForTeam, resolveFdTeamId } from '../utils/matchUtils'
import { fetchClubMatchesRaw } from './useMatchs'
import { MIN_LEAGUE_GAMES } from '../utils/calcProno'
import { fetchEspnCompMatches } from '../utils/espnAdapter'
import { COMPETITION_ESPN_SLUG } from '../data/competitions'
import { shouldQueryWcEcWithMeta } from '../utils/wcEcGate'
import { registerFdCallAttempt, waitForFdSpacing } from '../utils/fdSpacingTracker'

// Aligné sur le cache serveur (api/football.js retourne déjà ce endpoint avec un
// TTL de 2min par défaut) — 30min côté client empêchait de profiter d'une donnée
// pourtant déjà plus fraîche côté serveur.
const FORM_STALE = 1000 * 60 * 2 // 2min (était 30min)

// Voir le commentaire détaillé dans useTeamFormMulti (même principe EXACT
// qu'EMPTY_LOWER_DIV_STATS, useMatchs.js, plus tôt cette session) : repli
// stable pour formMapByComp/matchesByComp, jamais un littéral {}/[] recréé à
// chaque appel du hook.
const EMPTY_FORM_MAP = {}
const EMPTY_MATCHES = []

// ⚠️ BUG CORRIGÉ (constat utilisateur : "es-tu sûr que c'est la bonne logique
// pour VRAIMENT tous les matchs ?") : Ligue des Nations/CAN/Copa America ne
// sont PAS couvertes par football-data.org en free tier (voir competitions.js,
// espnAdapter.js) — mais fetchTeamForm() interrogeait quand même FD.org sans
// distinction pour CES 3 compétitions, qui répondait donc systématiquement
// vide. Résultat : formMap/compMatches toujours vides pour NL/CAN/COPA → prono
// neutre pour CHAQUE match de ces compétitions, en permanence (pas juste en
// début de saison comme le vrai repli saison précédente plus bas). Corrigé en
// sourçant forme/buts via ESPN pour ces 3 comps (fetchEspnCompMatches, même
// fonction déjà utilisée pour Programme/Résultats — normalise vers exactement
// la même forme d'objet que FD.org, voir espnAdapter.js, donc calcProno.js
// n'a besoin d'aucune modification). Pas de repli "saison précédente" ESPN ici
// : ces compétitions ne suivent pas un cycle annuel comparable aux
// championnats club (getClubSeason() ne s'applique pas), et la fenêtre
// glissante d'espnAdapter.js (60j avant / 150j après) n'a pas de notion de
// "saison" à décaler — si pas assez de matchs dispo, repli normal sur
// calcProno (forme récente), comme pour toute compétition sous-alimentée.
// ⚠️ AJOUT TDC/CS/USC (constat utilisateur, 17/08 : "Historique" (H2H) vide/
// figé sur Lens-PSG, Trophée des Champions) : même trou que NL/CAN/COPA/UEL/
// UECL ci-dessus, jamais comblé pour les supercoupes nationales/européenne
// (SINGLE_MATCH_COMPS, competitions.js — 1 match/an, aucune couverture
// football-data.org). `fetchTeamForm('TDC')` tapait donc FD.org avec un code
// de compétition qui n'existe pas chez eux → toujours vide → compMatches
// TOUJOURS vide pour ces 3 comps → double conséquence : le "Historique"
// (useH2HRows, MatchModal.jsx) n'avait aucune donnée où chercher les
// confrontations passées (repli compH2H) NI le match du jour une fois
// terminé, ET la Forme récente était logiquement vide aussi (pas de bug
// visible, juste vide, contrairement au vrai bug Deportivo/Alavés — cause
// différente, corrigée séparément — mais même trou de données sous-jacent).
// COMPETITION_ESPN_SLUG (competitions.js) couvre déjà ces 3 codes depuis le
// 16/08 — seule cette liste n'avait pas été mise à jour en même temps.
const ESPN_SOURCED_FORM_COMPS = new Set([
  'FL2',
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
  'TDC',
  'CS',
  'USC',
])

// ⚠️ AJOUT (01/10, demande explicite utilisateur après un push Vercel qui a
// réinitialisé le cache ESPN sporadique — "nn 5 a 10min c beaucoup trop
// normalement ça devrait etre instantané enft") : FORM_STALE (2min) protège
// football-data.org d'un risque de suspension bien réel et documenté (voir
// l'historique de ce fichier/CLAUDE.md) — mais les 8 compétitions ci-dessus
// ne tapent JAMAIS FD.org (voir fetchTeamForm plus bas, branche ESPN), ce
// risque ne les concerne donc pas. Leur lenteur de convergence après un
// cache à froid vient d'ailleurs : la fenêtre glissante élargie à 400j/60j
// (espnAdapter.js, fix du 29/09) + le plafond MAX_FETCH_CHUNKS=60
// tranches/requête (api/espn.js, fix du 30/09, anti-pic CPU) imposent
// jusqu'à ~8 cycles de requête pour couvrir toute la fenêtre à froid — avec
// l'ancien staleTime de 2min partagé, ça pouvait prendre jusqu'à ~16min
// dans le pire cas, et seulement SI l'utilisateur redéclenche une requête
// entre-temps (pas de polling auto, juste refetch au remount/re-render une
// fois la donnée périmée). Pour CES 8 comps spécifiquement : staleTime bien
// plus court (15s, ne coûte jamais FD.org, juste des requêtes /api/espn déjà
// cache-first côté serveur — la quasi-totalité des cycles retombent sur du
// cache déjà chaud, coût réel minime) + un vrai polling borné
// (refetchInterval 15s, STOP après ESPN_FORM_POLL_MAX_ATTEMPTS cycles) pour
// que la convergence se fasse automatiquement, sans dépendre d'une
// navigation de l'utilisateur — plus proche de "instantané" (quelques
// dizaines de secondes à ~2min dans le pire cas) tout en restant borné dans
// le temps (pas de polling infini une fois les données déjà synchronisées).
// ⚠️ RALENTI (02/11, root cause trouvée d'un pic de 250 000+ lignes écrites
// Turso en quelques heures sur un compte tout juste créé, confirmé via la
// console SQL Turso elle-même : 1701 clés distinctes dans espn_cache pour
// ~250 000 écritures, soit ~147 réécritures en moyenne PAR CLÉ — impossible
// pour un simple remplissage à froid qui décroît tout seul (chaque clé a
// une PRIMARY KEY, donc COUNT(*) ne grossit jamais sur une clé déjà écrite).
// Root cause : `queryKey: ['teamForm2', code, ...]` (voir plus bas) est
// partagé PAR COMPÉTITION dans le cache React Query d'UN visiteur — le cap à
// ESPN_FORM_POLL_MAX_ATTEMPTS fonctionne donc bien PAR NAVIGATEUR — mais
// CHAQUE NOUVEAU visiteur démarre son propre cycle de polling 15s/8 tentatives
// dans son PROPRE cache (React Query n'est jamais partagé entre navigateurs).
// Sur une base Turso neuve où TOUT est froid, plusieurs visiteurs arrivant
// dans la même fenêtre de quelques secondes voient chacun un cache vide pour
// les MÊMES tranches avant qu'aucun n'ait eu le temps d'écrire — classique
// effet de meute (thundering herd) : chacun refetch ET réécrit la même
// tranche, sans aucune coordination entre eux. Confirmé par la répartition
// par compétition (requête SQL groupée) : les compétitions qui dominent
// `espn_cache` sont EXACTEMENT celles avec ce polling actif (UEL, Trophée
// des Champions, Community Shield, CAN, Supercoupe UEFA...), pas un hasard.
// Pas de verrou distribué ajouté ici (plus de complexité/risque sur un
// fichier déjà sensible, pour un effet qui devient de plus en plus rare à
// mesure que le cache se réchauffe réellement) — réduit plutôt l'AMPLITUDE du
// problème : staleTime 15s→30s + plafond 8→4 tentatives, même durée totale de
// convergence pour un visiteur isolé (4×30s = 2min, identique à 8×15s=2min),
// mais 2x moins de requêtes concurrentes possibles dans la fenêtre à risque.
const ESPN_FORM_STALE = 1000 * 30 // 30s (comps ESPN-only, jamais FD.org — aucun risque de suspension)
const ESPN_FORM_POLL_MAX_ATTEMPTS = 4 // même convergence totale (~2min) que l'ancien 8×15s, moitié moins de requêtes concurrentes

// ⚠️ AJOUT (01/10, même jour, retour utilisateur juste après le fix ci-dessus
// : "faudrait juste regarder les championnats actifs d'abord en premier et
// ensuite ce qui sont pas joué [...] comme ça on gaspille pas de requêtes
// débiles pour rien") : le polling borné ci-dessus (15s × 8 cycles) a un sens
// pour une compétition qui VIENT de jouer ou va bientôt rejouer (ex. Ligue
// des Nations en pleine trêve internationale, là où la convergence rapide a
// une vraie utilité) — mais CAN/COPA (tournois biennaux, pas en cours la
// plupart du temps) ou TDC/CS/USC (1 seul match/an, joué puis plus rien
// pendant ~11 mois) sont "dormantes" l'essentiel du temps : continuer à
// sonder ESPN toutes les 15s pendant 8 cycles pour une compétition qui n'a
// RIEN de nouveau à offrir est exactement le gaspillage que l'utilisateur
// pointe. Détection "active" sans fetch supplémentaire — basée sur la toute
// première réponse déjà reçue (le plafond MAX_FETCH_CHUNKS d'api/espn.js
// trie déjà les tranches les plus PROCHES d'aujourd'hui en priorité, voir son
// commentaire — donc si un match récent/imminent existe, il apparaît dès le
// 1er cycle) : si aucun match de `compMatches` ne tombe dans une fenêtre de
// ±20j autour d'aujourd'hui (large marge au-delà d'un cycle de trêve
// internationale classique, ~1 mois entre 2 journées), la compétition est
// considérée dormante et le polling s'arrête dès ce 1er cycle au lieu
// d'aller jusqu'à 8 — elle retombe sur le comportement normal (refetch au
// remount/re-render, staleTime 15s toujours appliqué, juste sans sondage
// automatique en tâche de fond).
const ESPN_FORM_ACTIVE_WINDOW_MS = 20 * 24 * 3600 * 1000 // ±20j

function formStaleFor(comp) {
  return ESPN_SOURCED_FORM_COMPS.has(comp) ? ESPN_FORM_STALE : FORM_STALE
}

// `false` pour les comps FD.org (aucun polling, comportement inchangé) ; pour
// les 8 comps ESPN-only, une fonction (API react-query v5) qui s'auto-arrête
// après ESPN_FORM_POLL_MAX_ATTEMPTS mises à jour réussies OU dès qu'un cycle
// ne montre aucune activité récente/imminente (compétition dormante) — jamais
// un polling permanent ni un sondage "pour rien" sur une compétition hors
// saison.
// ⚠️ 06/11 (constat utilisateur : « sur les cards la forme récente n'apparaît pas, alors que sur la page
// du match on la voit ») : au lancement, si la forme d'une compétition échouait (budget football-data.org
// pris, données retéléchargées…), la requête des cards restait vide sans jamais réessayer (pas de
// polling pour les compétitions FD.org) — et ce résultat vide était même enregistré comme cache. La page
// du match, ouverte plus tard, relançait la même requête avec succès, d'où la différence. Désormais : un
// résultat sans forme n'est jamais enregistré, et la requête réessaie toute seule chaque minute tant
// qu'elle n'a pas de forme.
function hasForm(d) {
  return !!d?.formMap && Object.keys(d.formMap).length > 0
}
const EMPTY_FORM_RETRY_MS = 60_000
const EMPTY_FORM_MAX_ATTEMPTS = 6
function formRefetchWhenEmpty(comp) {
  const base = formRefetchIntervalFor(comp)
  return query => {
    // Borné : une compétition réellement sans forme (aucun match joué) ne réessaie pas indéfiniment.
    if (!hasForm(query.state.data)) {
      const attempts = (query.state.dataUpdateCount ?? 0) + (query.state.errorUpdateCount ?? 0)
      return attempts < EMPTY_FORM_MAX_ATTEMPTS ? EMPTY_FORM_RETRY_MS : false
    }
    return typeof base === 'function' ? base(query) : base
  }
}

function formRefetchIntervalFor(comp) {
  if (!ESPN_SOURCED_FORM_COMPS.has(comp)) return false
  return query => {
    if (query.state.dataUpdateCount >= ESPN_FORM_POLL_MAX_ATTEMPTS) return false
    const matches = query.state.data?.matches
    // Pas encore de donnée (tout 1er cycle) : on sonde, on ne peut pas encore
    // savoir si c'est actif ou dormant.
    if (!matches) return ESPN_FORM_STALE
    const hasRecentOrUpcoming = matches.some(m => {
      const t = Date.parse(m.utcDate)
      return Number.isFinite(t) && Math.abs(Date.now() - t) <= ESPN_FORM_ACTIVE_WINDOW_MS
    })
    return hasRecentOrUpcoming ? ESPN_FORM_STALE : false
  }
}

// Un seul fetch "saison" FD.org (season explicite optionnel) → matchs FINISHED
// côté client (status=FINISHED non supporté par le free tier sur certains
// endpoints). Factorisé pour être réutilisé par la saison en cours ET le
// repli saison précédente ci-dessous.
// ⚠️ AJOUT `fresh` (24/07, trouvé via l'audit chronologique demandé par
// l'utilisateur) : expose si la réponse vient d'un vrai appel FD.org à
// l'instant (absence de X-Cache, voir api/football.js) ou d'un cache Redis
// (HIT/STALE) — sert à fetchTeamForm ci-dessous, qui enchaîne 2 appels pour
// la MÊME compétition (saison en cours + repli saison précédente) quasi tout
// le temps en ce moment (intersaison, saison en cours toujours vide) : même
// collision que fetchClubMatchesRaw (useMatchs.js) sur le verrou
// d'espacement global, jamais corrigée ici jusqu'à présent.
async function fetchFinishedSeasonMatches(selectedComp, seasonParam) {
  // Enregistré AVANT le await (voir fdSpacingTracker.js) — permet à
  // useScorers (voisin, même page) d'attendre CET appel-ci s'il a démarré
  // après celui de useStandings.
  const fetchPromise = fdFetch(fdUrl(`/api/v4/competitions/${selectedComp}/matches${seasonParam}`))
  registerFdCallAttempt(fetchPromise.then(r => !r.headers.get('X-Cache')).catch(() => false))
  const res = await fetchPromise
  // 429 → throw pour que React Query retente (rate limit temporaire)
  if (res.status === 429) throw new Error('rate_limit')
  const fresh = !res.headers.get('X-Cache')
  if (!res.ok) return { matches: [], fresh }
  const json = await res.json()
  return { matches: (json.matches ?? []).filter(m => m.status === 'FINISHED'), fresh }
}

// ⚠️ BUG CORRIGÉ (constat utilisateur : "Forme récente" de l'Angleterre
// n'affichait pas son dernier match joué au Mondial 2026) : on lisait avant
// directement le score numérique (finalScore) pour déterminer W/D/L, qui
// peut être temporairement absent juste après le coup de sifflet final
// (FD.org marque parfois FINISHED avant d'avoir fini de renseigner le score
// détaillé) — le match disparaissait alors silencieusement de la liste au
// lieu d'apparaître. outcomeForTeam() (matchUtils.js) résout ça en
// préférant score.winner (champ catégorique, disponible plus tôt) et ne
// retombe sur le score numérique qu'en dernier recours.
//
// ⚠️ BUG CORRIGÉ (constat utilisateur, 02/10 : "forme récente" de la Lettonie
// affichait un match contre Gibraltar datant de mars — alors que l'équipe a
// bien rejoué en Ligue des Nations fin septembre, matchs FINISHED confirmés
// en direct côté ESPN) : `.slice(-5)` ci-dessous suppose `matches` trié par
// date ASCENDANTE (le plus récent en dernier) — hypothèse fausse pour les 8
// compétitions ESPN-only (NL/CAN/COPA/UEL/UECL/TDC/CS/USC, voir
// ESPN_SOURCED_FORM_COMPS). Leur fenêtre glissante fait jusqu'à 460 jours
// (voir espnAdapter.js), bien au-delà de MAX_FETCH_CHUNKS=60 (api/espn.js) —
// les tranches à fetcher sont alors triées par PROXIMITÉ avec aujourd'hui
// (pas par ordre chronologique) avant d'être fusionnées à la suite des
// tranches déjà en cache (elles, chronologiques) — le tableau final mélange
// donc un segment ancien trié ET un segment récent non-trié, sans qu'aucun
// vrai tri par date n'ait jamais lieu. Un match de mars pouvait ainsi se
// retrouver positionné APRÈS un match de septembre dans le tableau, et
// `.slice(-5)` le gardait à tort comme "plus récent". Corrigé en triant
// explicitement par date avant de construire la forme — ne coûte rien
// (quelques dizaines de matchs tout au plus) et rend la fonction correcte
// quel que soit l'ordre réel reçu, sans dépendre d'une hypothèse fragile sur
// l'ordre amont.
export function buildFormMap(matches) {
  const formMap = {}
  const sorted = [...matches].sort((a, b) => Date.parse(a.utcDate) - Date.parse(b.utcDate))
  sorted.forEach(match => {
    const homeId = match.homeTeam.id
    const awayId = match.awayTeam.id
    const homeResult = outcomeForTeam(match, homeId)
    const awayResult = outcomeForTeam(match, awayId)
    if (!homeResult || !awayResult) return

    if (!formMap[homeId]) formMap[homeId] = []
    if (!formMap[awayId]) formMap[awayId] = []

    formMap[homeId].push(homeResult)
    formMap[awayId].push(awayResult)
  })

  // Garde seulement les 5 derniers résultats par équipe
  Object.keys(formMap).forEach(id => {
    formMap[id] = formMap[id].slice(-5)
  })

  return formMap
}

// ⚠️ (09/11, demande utilisateur : « la forme récente, faut que ce soit par compétition, pas
// mélangé entre la Liga et la Copa del Rey ») : la coupe nationale (matchs ESPN `isCup`,
// fusionnés dans les matchs du championnat) a désormais sa PROPRE forme, rangée sous
// `cup:<id>` dans le même formMap. Un match de championnat lit `formMap[id]` (championnat
// seul), un match de coupe lit `formMap['cup:' + id]` (coupe seule) — via formKey().
export const CUP_FORM_PREFIX = 'cup:'
export function formKey(match, id) {
  if (id == null) return null
  return match?.isCup ? `${CUP_FORM_PREFIX}${id}` : id
}
function buildSplitFormMap(finishedMatches) {
  const out = buildFormMap(finishedMatches.filter(m => !m.isCup))
  for (const [id, form] of Object.entries(buildFormMap(finishedMatches.filter(m => m.isCup)))) {
    out[`${CUP_FORM_PREFIX}${id}`] = form
  }
  return out
}

// Logique de fetch factorisée — réutilisée par useTeamForm (1 compétition) et
// useTeamFormMulti (plusieurs compétitions mélangées, voir plus bas).
async function fetchTeamForm(selectedComp) {
  // NL/CAN/COPA : voir ESPN_SOURCED_FORM_COMPS plus haut — FD.org ne les
  // couvre pas, on source via ESPN à la place (même fonction que Programme/
  // Résultats, objets déjà normalisés au format FD.org-like).
  if (ESPN_SOURCED_FORM_COMPS.has(selectedComp)) {
    const slug = COMPETITION_ESPN_SLUG[selectedComp]
    const all = await fetchEspnCompMatches(selectedComp, slug)
    // ⚠️ BUG CORRIGÉ (constat utilisateur, 02/10 : Lettonie affichait 4 matchs
    // en "forme récente" — 2 barrages de mars (ÉDITION PRÉCÉDENTE de la Ligue
    // des Nations, season.year 2024) + les 2 vrais matchs de l'édition en
    // cours (septembre, season.year 2026) — "alors qu'à l'heure actuelle en
    // Ligue des Nations elle a joué que deux matchs". Le tri par date (fix
    // précédent, même jour) a corrigé l'ORDRE mais pas le MÉLANGE : rien ne
    // filtrait par édition, contrairement aux compétitions club (FD.org, voir
    // plus bas dans ce fichier, 25/07) qui excluent déjà explicitement la
    // saison précédente de "forme récente"/"stats saison". Même principe
    // appliqué ici via `seasonYear` (espnAdapter.js, ESPN fournit nativement
    // l'année d'édition) : ne garder que les matchs de l'édition la plus
    // récente PRÉSENTE dans la fenêtre (y compris les matchs à venir, qui
    // confirment déjà l'édition en cours même avant le 1er match joué) —
    // jamais mélanger 2 éditions, même constat qu'un club dont le mercato a
    // pu tout changer entre 2 saisons (raison d'origine du fix du 25/07).
    const seasonYears = all.map(m => m.seasonYear).filter(y => y != null)
    const latestSeasonYear = seasonYears.length ? Math.max(...seasonYears) : null
    const currentEdition = latestSeasonYear != null ? all.filter(m => m.seasonYear === latestSeasonYear) : all
    // Ligue 2 (06/12, constat utilisateur : forme à moins de 5 matchs sur les cards / pages de match) :
    // la fenêtre ESPN ne couvre que ~30 jours — on complète avec toute la saison FFF (ligue2Rounds.js,
    // équipes ramenées aux ids ESPN), comme Programme/Résultats/Classement le font déjà.
    const withSeason = selectedComp === 'FL2' ? await enrichLigue2Safe(currentEdition) : currentEdition
    const matches = withSeason.filter(m => m.status === 'FINISHED')
    return { formMap: buildFormMap(matches), matches, isLastSeason: false }
  }

  // WC 2026 : forcer season=2026 sinon FD.org renvoie WC 2022
  // Euro : même problème (compétition non-annuelle, FD.org peut résoudre une
  // vieille édition sans ?season= explicite — voir useWcKnockout.js) — année
  // courante plutôt qu'une valeur figée, pas d'édition Euro connue à l'avance
  // ici contrairement à WC 2026.
  const isClub = selectedComp !== 'WC' && selectedComp !== 'EC'

  // ⚠️ RÉÉCRIT (27/07, demande explicite utilisateur : "fusionne, moins de
  // requêtes... et je veux que les compétitions comme coupe de france
  // comptent dans la forme récente, c'est le but") : cette branche refaisait
  // avant sa PROPRE séquence complète (saison en cours + repli saison
  // précédente, 2 appels FD.org), un quasi-doublon de fetchClubMatchesRaw
  // (useMatchs.js) qui fait EXACTEMENT la même chose pour Programme/
  // Résultats (même repli saison précédente) — 2 implémentations séparées,
  // jamais partagées, du même besoin. Réutilise maintenant directement
  // fetchClubMatchesRaw (verrou anti-doublon "in-flight" ajouté là-bas) :
  // si Programme/Résultats ont déjà tapé FD.org pour cette compétition, le
  // cache Redis serveur (voire le verrou in-flight côté client si c'est
  // vraiment simultané) absorbe l'appel — FD.org n'est plus jamais
  // interrogé 2 fois pour la même donnée. Inclut aussi les coupes
  // nationales (Coupe de France/Copa del Rey/FA Cup, déjà mergées par
  // fetchClubMatchesRaw, source ESPN) : elles comptent maintenant dans
  // Forme récente/Stats saison/Compos probables, comme n'importe quel autre
  // match joué par l'équipe — demande explicite.
  if (isClub) {
    const raw = await fetchClubMatchesRaw(selectedComp)
    if (raw == null) {
      const stale = readCacheStale(`teamform3_${selectedComp}`)
      if (stale) return stale
      return { formMap: {}, matches: [], isLastSeason: false }
    }

    const cupMatchesRaw = raw.filter(m => m.isCup)
    const leagueMatches = raw.filter(m => !m.isCup)

    // ⚠️ AJOUT (constat utilisateur, 16/08 : losange "forme récente" de
    // Deportivo — 0 match joué cette saison — affichait le résultat GAGNANT
    // d'un autre club) : cupMatchesRaw est sourcé ESPN (fetchEspnCupMatches,
    // espnAdapter.js) — homeTeam.id/awayTeam.id y sont donc des ids ESPN, un
    // ESPACE D'ID DIFFÉRENT des ids FD.org utilisés par leagueMatches ET par
    // le classement (StandingsTable.jsx fait `formMap[team.team.id]`, un vrai
    // id FD.org). Si un id ESPN coïncide PAR HASARD avec l'id FD.org d'une
    // AUTRE équipe (même bug de fond que resolveFdTeamId ailleurs dans
    // l'app, voir son commentaire), le résultat de ce match de coupe
    // s'affichait sous le mauvais club dans buildFormMap ci-dessous. Chaque
    // équipe du match de coupe est résolue INDÉPENDAMMENT par nom contre
    // leagueMatches (source d'ids FD.org fiable, toujours dispo dès le
    // calendrier publié) — strict:true, une équipe sans correspondance de
    // nom claire (ex. petit club amateur d'un 1er tour de coupe, jamais dans
    // leagueMatches) garde son id ESPN brut plutôt que d'être écartée : ça
    // préserve le résultat du VRAI club suivi (celui dont "forme récente"
    // nous intéresse) même quand son adversaire de coupe n'est pas
    // identifiable côté FD.org. Seul un match où NI L'UN NI L'AUTRE ne
    // résout (round 100% amateur, aucun intérêt ici) est écarté.
    const cupMatches = cupMatchesRaw
      .map(m => {
        const homeId = resolveFdTeamId(m.homeTeam, leagueMatches, { loose: true, strict: true })
        const awayId = resolveFdTeamId(m.awayTeam, leagueMatches, { loose: true, strict: true })
        if (homeId == null && awayId == null) return null
        return {
          ...m,
          homeTeam: { ...m.homeTeam, id: homeId ?? m.homeTeam?.id },
          awayTeam: { ...m.awayTeam, id: awayId ?? m.awayTeam?.id },
        }
      })
      .filter(Boolean)

    // "Saison en cours" = la plus récente présente dans les données FD.org
    // (season.startDate le plus tardif parmi les matchs de championnat).
    // Les matchs de coupe (source ESPN, pas de champ `season` FD.org)
    // rejoignent toujours ce lot : fetchEspnCupMatches (espnAdapter.js) ne
    // renvoie qu'une fenêtre glissante autour d'aujourd'hui (±60/150j),
    // jamais d'historique multi-saisons — toujours "actuel" par construction.
    const latestStart = leagueMatches.reduce((max, m) => {
      const s = m.season?.startDate
      return s && s > max ? s : max
    }, '')
    const currentLeague = leagueMatches.filter(m => m.season?.startDate === latestStart)
    const olderLeague = leagueMatches.filter(m => m.season?.startDate !== latestStart)
    const current = [...currentLeague, ...cupMatches]
    const matches = current.filter(m => m.status === 'FINISHED')

    // Repli saison précédente (constat utilisateur : cotes de pronos
    // identiques pour tous les matchs en tout début de saison club, ex.
    // août) — tant que la saison en cours n'a pas encore MIN_LEAGUE_GAMES
    // matchs FINISHED, formMap est vide et compMatches ne permet pas à
    // calcPronoAdvanced de construire un modèle de buts fiable (calcProno.js)
    // → repli neutre identique pour tous les matchs. Cas équipe promue :
    // aucune entrée dans la saison précédente de CETTE compétition (elle
    // jouait dans une autre division) → reste neutre plutôt que comparée à
    // tort à un autre championnat, comportement voulu.
    if (matches.length < MIN_LEAGUE_GAMES) {
      const fallbackMatches = olderLeague.filter(m => m.status === 'FINISHED')
      // Vérification a posteriori sur la date du match le plus RÉCENT du
      // lot : si même celui-là est plus vieux que ~450j (saison + trêve),
      // le repli n'est pas fiable — on ne l'utilise pas, quel que soit le
      // nombre de matchs (même logique qu'avant ce refactor).
      // ⚠️ BUG CORRIGÉ (30/07, trouvé via repro test avec données réalistes) :
      // Math.max(max, new Date(m.utcDate).getTime()) — si UN SEUL match de
      // fallbackMatches a un utcDate invalide/absent, .getTime() renvoie NaN
      // et Math.max(..., NaN) VAUT NaN, ce qui contamine TOUT le reduce pour
      // toujours (NaN se propage à chaque itération suivante). Résultat :
      // newestFallbackTs devient NaN → fallbackIsRecent devient false → le
      // repli "saison précédente" entier est silencieusement désactivé, alors
      // que fallbackMatches contient pourtant une saison complète valide.
      // Un seul match mal formé (edge case FD.org réel : date reportée non
      // confirmée, etc.) suffisait à vider Stats saison/Forme récente/Historique
      // pour TOUS les matchs à venir de la compétition. Ignore maintenant
      // silencieusement les dates invalides au lieu de laisser NaN se propager.
      const MAX_FALLBACK_AGE_DAYS = 450
      const newestFallbackTs = fallbackMatches.reduce((max, m) => {
        const t = new Date(m.utcDate).getTime()
        return Number.isFinite(t) ? Math.max(max, t) : max
      }, 0)
      const fallbackIsRecent =
        newestFallbackTs > 0 && (Date.now() - newestFallbackTs) / 86_400_000 <= MAX_FALLBACK_AGE_DAYS
      if (fallbackMatches.length >= MIN_LEAGUE_GAMES && fallbackIsRecent) {
        // formMap (losanges "forme récente") ne doit PAS venir de la saison
        // précédente — le mercato a pu tout changer entre-temps (demande
        // explicite, 25/07). `matches` (saison en cours, quasi vide en
        // intersaison) donne donc un formMap vide. `matches` RETOURNÉ
        // (compMatches, 2e champ) reste `fallbackMatches` — le modèle de
        // pronostic et le repli H2H continuent d'utiliser la saison passée.
        return { formMap: buildSplitFormMap(matches), matches: fallbackMatches, isLastSeason: true }
      }
    }

    // ⚠️ REVERT (constat utilisateur, 20/08 : "tu as remis la forme récente
    // de la saison d'avant sur certaines équipes, surtout la Serie A") :
    // une tentative plus tôt le même jour retournait `current` (non filtré
    // FINISHED, saison en cours + SCHEDULED) au lieu de `matches` ici, pour
    // que le H2H d'un match à venir se résolve même sans confrontation
    // encore jouée CETTE saison (cas Rayo-Alavés). Mais TeamFormTable/
    // calcSeasonTeamStats (MatchModal.jsx/MatchPage.jsx) filtrent bien
    // FINISHED — vérifié — mais ne filtrent PAS par SAISON : une fois fusionné
    // avec `fallbackMatches` (saison précédente) dans la branche juste
    // au-dessus, `.slice(-5)` de TeamFormTable pouvait piocher des matchs des
    // 2 saisons mélangés (ex. Serie A, saison en cours encore trop jeune) —
    // exactement le mélange que le commentaire "formMap ne doit PAS venir de
    // la saison précédente" (25/07, juste au-dessus) était censé empêcher.
    // Le H2H reste corrigé malgré ce revert : useH2HHistory (fetch 100%
    // indépendant de ce hook, voir MatchDuJourCard.jsx/MatchPoster.jsx/
    // MatchPage.jsx/LiveMatchPage.jsx, commit dédié du même jour) fournit
    // déjà les saisons passées SPÉCIFIQUEMENT au pool de résolution H2H, sans
    // jamais toucher au `compMatches` utilisé ici pour Forme récente/Stats
    // saison — la bonne séparation était d'utiliser ce hook-là pour ce
    // besoin-là, pas d'élargir ce que ce fichier-ci expose partout.
    return { formMap: buildSplitFormMap(matches), matches, isLastSeason: false }
  }

  // ── WC/EC : compétitions non-annuelles, pas de "saison précédente"
  // comparable au sens sportif — comportement historique inchangé (propre
  // séquence FD.org avec le portillon partagé wcEcGate.js). ──
  // Portillon partagé (voir wcEcGate.js) : évite la cascade FD.org ci-dessous
  // quand on sait déjà qu'aucun match WC/EC n'existe dans une large fenêtre —
  // cas quasi permanent hors Mondial/Euro. Repli sur le cache existant (même
  // clé que useTeamForm/useTeamFormMulti, teamform2_${comp}) plutôt qu'un
  // objet vide, pour ne jamais régresser une forme déjà affichée.
  // ⚠️ AJOUT wait `fresh` (25/07, constat utilisateur : 429 spécifique à WC,
  // jamais aux compétitions club) : sans cette attente, un portillon qui
  // vient de vraiment taper FD.org fait bloquer l'appel plus bas par notre
  // propre garde-fou serveur (verrou d'espacement ~6s).
  const { should, fresh } = await shouldQueryWcEcWithMeta()
  if (!should) {
    const stale = readCacheStale(`teamform3_${selectedComp}`)
    if (stale) return stale
    return { formMap: {}, matches: [], isLastSeason: false }
  }
  if (fresh) await new Promise(r => setTimeout(r, 6_000))
  // Protège aussi contre un hook voisin totalement différent (useWcKnockout,
  // useTodayMatches...) qui viendrait de taper FD.org — voir fdSpacingTracker.js.
  await waitForFdSpacing()

  const seasonParam =
    selectedComp === 'WC' ? '?season=2026' : selectedComp === 'EC' ? `?season=${new Date().getFullYear()}` : ''
  const primary = await fetchFinishedSeasonMatches(selectedComp, seasonParam)
  const matches = primary.matches

  return { formMap: buildFormMap(matches), matches, isLastSeason: false }
}

// ⚠️ AJOUT `delayMs` (24/07, trouvé via l'audit chronologique demandé par
// l'utilisateur) : même collision que celle documentée dans useScorers.js —
// Classement.jsx ET ClassementTab (MatchModal.jsx) appellent useStandings +
// useTeamForm pour LA MÊME compétition quasi au même instant, sans le savoir
// l'un de l'autre, sur le même verrou d'espacement FD.org global. Défaut à 0
// (comportement inchangé pour MatchPage.jsx/MatchDuJourCard.jsx/
// LiveMatchPage.jsx, qui n'appellent jamais useStandings en parallèle).
// ⚠️ AJOUT `enabled` (24/07, même audit) : permet à un appelant qui reçoit
// déjà formMap/compMatches tout faits via props (voir MatchPoster.jsx) de
// désactiver la requête réseau de CETTE instance sans violer les Rules of
// Hooks (le Hook doit toujours être appelé, juste avec la query désactivée)
// — évite un fetch FD.org redondant avec celui déjà fait ailleurs (ex.
// useTeamFormMulti côté Accueil.jsx) pour la même compétition.
export function useTeamForm(selectedComp, delayMs = 0, enabled = true) {
  const cacheKey = `teamform3_${selectedComp}`

  const { data, isLoading } = useQuery({
    queryKey: ['teamForm2', selectedComp, selectedComp === 'WC' ? '2026' : 'cur'],
    queryFn: () => {
      const run = async () => {
        // delayMs>0 : signal "un hook voisin (useStandings, même page) peut
        // avoir déjà tapé FD.org juste avant" — attente ADAPTATIVE (voir
        // fdSpacingTracker.js), pas un délai fixe : 0ms si ce voisin n'a en
        // fait rien tapé de réel (cache déjà chaud), sinon juste le temps
        // qui reste avant l'expiration du verrou serveur.
        if (delayMs > 0) await waitForFdSpacing(delayMs)
        return fetchTeamForm(selectedComp)
      }
      const result = run()
      // ⚠️ BUG CORRIGÉ (constat utilisateur : "Uncaught (in promise) Error:
      // rate_limit" dans la console) : `result.then(...)` crée une PROMESSE
      // DÉRIVÉE distincte de `result` — quand `result` rejette (429 FD.org,
      // voir fetchFinishedSeasonMatches plus haut), React Query gère bien le
      // rejet du `result` qu'on retourne (retry automatique), mais cette
      // promesse dérivée-là rejette aussi de son côté, SANS jamais être
      // interceptée nulle part → rejet de promesse non géré, visible en
      // console. Le `.catch(() => {})` ne fait qu'absorber CETTE promesse
      // dérivée précise (write en cache, best-effort) — ne change rien au
      // `result` original ni à sa gestion d'erreur/retry par React Query.
      result
        .then(r => {
          if (hasForm(r)) writeCache(cacheKey, r, FORM_STALE)
        })
        .catch(() => {})
      return result
    },
    enabled: !!selectedComp && enabled,
    // ⚠️ BUG CORRIGÉ (21/09, constat utilisateur : colonne "Forme" vide pour
    // certaines compétitions dans Classement — Ligue 1 à zéro entièrement,
    // alors que le classement lui-même s'affichait bien) : `readCache` (strict,
    // renvoie null passé le TTL de 2min, voir localCache.js) faisait que
    // `initialData` valait `undefined` dès qu'on revisitait la page après
    // 2min — si le tout premier fetch de ce montage tombait ensuite sur un
    // 429 FD.org (budget partagé, voir historique CLAUDE.md), `data` restait
    // `undefined` jusqu'au prochain retry réussi, formMap valait `{}` pour
    // TOUTE la table (vérifié en direct : le localStorage contenait pourtant
    // un formMap complet et correct, juste "trop vieux" pour `readCache`).
    // `readCacheStale` (ignore le TTL) laisse afficher IMMÉDIATEMENT ce
    // dernier résultat connu — `initialDataUpdatedAt` (déjà en place)
    // continue de le marquer périmé et de déclencher un refetch en arrière-
    // plan normalement, la donnée affichée se met à jour dès qu'il réussit.
    initialData: readCacheStale(cacheKey) ?? undefined,
    initialDataUpdatedAt: getCacheSavedAt(cacheKey),
    staleTime: formStaleFor(selectedComp),
    // Voir le commentaire de ESPN_FORM_STALE/formRefetchIntervalFor plus haut
    // — polling borné UNIQUEMENT pour les 8 comps ESPN-only, `false` (aucun
    // changement de comportement) pour toutes les autres.
    refetchInterval: formRefetchWhenEmpty(selectedComp),
    retry: 2,
    retryDelay: attempt => Math.min(1000 * 2 ** attempt, 15_000),
  })

  return {
    formMap: data?.formMap ?? {},
    // Matches bruts — utilisés pour extraire le H2H en modal
    compMatches: data?.matches ?? [],
    // ⚠️ AJOUT (bug réel trouvé le 27/07, demande explicite utilisateur :
    // "pas la peine de recuperer la forme recente et stat saison des
    // dernieres saison... juste h2h") : fetchTeamForm calcule bien
    // `isLastSeason` (voir ci-dessus) et MatchPage.jsx/LiveMatchPage.jsx
    // s'en servaient DÉJÀ (destructuré depuis ce hook, transmis à
    // MpSeasonStats) — mais ce hook ne le renvoyait jamais dans son objet
    // de retour : `isLastSeason` valait donc toujours `undefined` côté
    // appelant, quelle que soit la réalité. Le garde-fou existait dans le
    // code mais n'a jamais été branché — Stats saison/Forme récente
    // affichaient silencieusement la saison précédente en intersaison
    // depuis le début. Corrigé ici ; redevient automatiquement `false` dès
    // que la vraie saison en cours atteint MIN_LEAGUE_GAMES matchs
    // FINISHED (voir fetchTeamForm plus haut) — pas besoin d'y retoucher
    // quand les championnats démarreront.
    isLastSeason: data?.isLastSeason ?? false,
    isLoading,
  }
}

// ⚠️ AJOUT (25/07, demande explicite utilisateur) : Programme (Match.jsx) ne
// précharge PAS la forme (pas de losanges affichés là-bas, contrairement à
// Accueil/useTeamFormMulti) — cliquer une card déclenche donc un tout premier
// chargement à froid sur la fiche match (useTeamForm(compId), voir
// MatchPage.jsx), dont dépendent aussi le prono, "Stats saison" et le repli
// H2H. Plutôt que précharger la forme de TOUTES les compétitions affichées
// dans la liste (gaspillage FD.org pour des matchs jamais cliqués — écarté
// explicitement, voir discussion), ce helper précharge UNIQUEMENT la
// compétition du match sur lequel l'utilisateur vient de cliquer, au moment
// précis du clic (juste avant la navigation) — même queryKey que useTeamForm
// ci-dessus, donc la fiche match retrouve directement le résultat déjà en
// vol/en cache au montage, sans le redemander.
export function prefetchTeamForm(queryClient, selectedComp) {
  if (!selectedComp) return
  const cacheKey = `teamform3_${selectedComp}`
  queryClient.prefetchQuery({
    queryKey: ['teamForm2', selectedComp, selectedComp === 'WC' ? '2026' : 'cur'],
    queryFn: async () => {
      const result = await fetchTeamForm(selectedComp)
      writeCache(cacheKey, result, FORM_STALE)
      return result
    },
    staleTime: formStaleFor(selectedComp),
  })
}

// ── useTeamFormMulti ──────────────────────────────────────────────────────
// L'Accueil affiche des matchs de plusieurs championnats mélangés (contrairement
// à Classement/MatchModal/MatchPoster qui sont toujours dans le contexte d'UNE
// seule compétition) — un formMap fusionné pour toutes les compétitions
// présentes dans les listes affichées. Même queryKey que useTeamForm ci-dessus
// → partage de cache si l'utilisateur a déjà consulté Classement pour l'une
// de ces compétitions (pas de double fetch).
export function useTeamFormMulti(compCodes) {
  const codes = [...new Set((compCodes ?? []).filter(Boolean))]

  // ⚠️ AJOUT (24/07, trouvé via l'audit chronologique demandé par
  // l'utilisateur — "regarde chaque requête dans l'ordre, dis-moi si ça se
  // croise") : AUCUN espacement n'existait ici entre les compétitions —
  // l'Accueil affichant souvent des matchs de plusieurs grands championnats
  // en même temps, ce hook lançait autant de fetchTeamForm() SIMULTANÉS,
  // chacun pouvant lui-même faire jusqu'à 2 vrais appels FD.org (saison en
  // cours + repli saison précédente, voir fetchTeamForm) — un vrai risque de
  // rafale à chaque lancement de l'Accueil, resté invisible jusqu'ici. Même
  // remède qu'ailleurs dans l'app (ALL_COMPS_STAGGER_MS, useMatchs.js) :
  // léger espacement entre compétitions.
  const STAGGER_MS = 1_000

  const results = useQueries({
    queries: codes.map((code, i) => {
      const cacheKey = `teamform3_${code}`
      return {
        queryKey: ['teamForm2', code, code === 'WC' ? '2026' : 'cur'],
        queryFn: async () => {
          if (i > 0) await new Promise(r => setTimeout(r, i * STAGGER_MS))
          const result = await fetchTeamForm(code)
          // Voir le commentaire équivalent dans useTeamForm ci-dessus. Jamais un résultat vide (06/11).
          if (hasForm(result)) writeCache(cacheKey, result, FORM_STALE)
          return result
        },
        // Voir le commentaire détaillé dans useTeamForm ci-dessus (même fix,
        // même symptôme possible sur l'Accueil : readCache strict → formMap
        // vide dès qu'un 429 FD.org tombe pile sur le tout premier fetch).
        // ⚠️ PERF (05/11) : forme FONCTION — évalué seulement quand la requête est créée
        // (React Query l'ignore ensuite), au lieu d'un JSON.parse du cache localStorage
        // (x2 : donnée + date) pour CHAQUE compétition à CHAQUE rendu de la page.
        initialData: () => readCacheStale(cacheKey) ?? undefined,
        initialDataUpdatedAt: () => getCacheSavedAt(cacheKey),
        staleTime: formStaleFor(code),
        // Voir le commentaire de ESPN_FORM_STALE/formRefetchIntervalFor plus
        // haut dans ce fichier — polling borné uniquement pour les 8 comps
        // ESPN-only (NL/CAN/COPA/UEL/UECL/TDC/CS/USC).
        refetchInterval: formRefetchWhenEmpty(code),
        retry: 2,
        retryDelay: attempt => Math.min(1000 * 2 ** attempt, 15_000),
      }
    }),
  })

  // ⚠️ AJOUT (constat utilisateur : Deportivo — 0 match joué cette saison —
  // affichait un losange vert de victoire sur sa card de match Accueil,
  // contre Elche, un match 100% La Liga) : les compétitions ESPN-only
  // (NL/CAN/COPA/UEL/UECL, voir ESPN_SOURCED_FORM_COMPS plus haut) ont un
  // formMap keyé par des ids ESPN — un espace DIFFÉRENT des ids FD.org
  // utilisés par les championnats club. Object.assign fusionnait
  // auparavant TOUTES les compétitions affichées le même jour sur
  // l'Accueil dans un SEUL objet plat, sans distinction d'origine.
  // ⚠️ 1ère version de ce fix (insuffisante, gardée en mémoire pour la
  // suite) : ne fusionnait les compétitions ESPN-only QUE sur les clés
  // encore vides — protège contre l'écrasement d'une vraie entrée FD.org,
  // mais PAS contre le cas de Deportivo, justement 0 match joué : sa clé
  // est vide côté PD (rien à écraser), donc un id ESPN coïncidant par
  // hasard avec le sien "comblait" ce vide avec le résultat d'un club
  // totalement différent — exactement le bug resté après ce 1er passage.
  // Fix complet : chaque match des compétitions ESPN-only est résolu PAR
  // NOM contre les matchs des compétitions FD.org du jour (même technique
  // que pour les matchs de coupe, voir fetchTeamForm plus haut) AVANT de
  // reconstruire son formMap — un id ESPN qui ne correspond au nom
  // d'AUCUN club FD.org du jour ne peut plus jamais entrer dans le formMap
  // partagé, qu'une clé soit déjà prise ou non.
  // ⚠️ AJOUT fallbacks STABLES (04/11, suite directe du fix EMPTY_LOWER_DIV_STATS
  // plus tôt cette session — useLowerDivisionStatsMulti, useMatchs.js — même
  // bug, constat utilisateur persistant : "la page prono bug trop encore...
  // c pas navigable" MALGRÉ ce fix déjà en place) : exactement le même
  // mécanisme, mais dans ce hook FRÈRE plutôt que useLowerDivisionStatsMulti.
  // `formMapByComp[c] = resultByCode[c]?.data?.formMap ?? {}` et
  // `matchesByComp[code] = results[i]?.data?.matches ?? []` créaient un
  // NOUVEL objet/tableau vide à CHAQUE appel de useTeamFormMulti (donc à
  // chaque render de Pronos/Accueil) dès qu'une compétition n'avait pas
  // encore de données (chargement, ESPN sans match terminé, etc.) —
  // situation très fréquente sur Pronos (jusqu'à 16 compétitions suivies,
  // dont les 8 ESPN-only qui pollent jusqu'à toutes les 30s). Même si
  // `byComp`/`formMapByComp` lui-même (l'objet conteneur) est reconstruit à
  // chaque appel — sans importance, le comparateur de MatchPredictRow
  // (Pronos.jsx) ne regarde jamais CET objet, seulement `formMapByComp[code]`
  // — ce repli-ci, LUI, doit être une référence STABLE pour que `prev.
  // formMapByComp?.[code] !== next.formMapByComp?.[code]` reste `false`
  // (rien à re-render) tant que cette compétition précise n'a pas réellement
  // refetché. Fix : 2 constantes vides au niveau module (même principe EXACT
  // qu'EMPTY_LOWER_DIV_STATS) remplacent les littéraux `{}`/`[]` recréés à
  // chaque appel — recalcule le Poisson (calcPronoAdvanced, Pronos.jsx)
  // beaucoup plus rarement, plus seulement quand une compétition a
  // réellement de nouvelles données.
  // ⚠️ PERF (05/11) : tout ce qui suit est DÉRIVÉ des données des requêtes — on ne le
  // recalcule que quand l'une d'elles a réellement été mise à jour (dataUpdatedAt),
  // plus à chaque rendu. Bonus : formMap/formMapByComp/matchesByComp gardent la même
  // référence entre deux rendus, donc les useMemo des pages (Pronos : pronoByMatchId,
  // etc.) ne se relancent plus à vide.
  const derivedKey = codes.join(',') + '#' + results.map(r => r.dataUpdatedAt).join(',')
  const derived = useMemo(() => {
    const formMap = {}
    const resultByCode = Object.fromEntries(codes.map((c, i) => [c, results[i]]))
    const fdCodes = codes.filter(c => !ESPN_SOURCED_FORM_COMPS.has(c))
    const espnCodes = codes.filter(c => ESPN_SOURCED_FORM_COMPS.has(c))
    for (const c of fdCodes) Object.assign(formMap, resultByCode[c]?.data?.formMap ?? {})
    // Capturé par code (voir `formMapByComp` plus bas) — même formMap résolu
    // que celui fusionné dans `formMap` juste en dessous, juste gardé SÉPARÉ
    // par compétition plutôt qu'aplati dans un seul objet partagé.
    // ⚠️ BUG CORRIGÉ (constat utilisateur, 29/09 : "sur les matchs d'aujourd'hui
    // on voit pas la forme récente... alors qu'ils ont tous joué des matchs" —
    // repro sur un jour de trêve internationale, Ligue des Nations) : le
    // `if (homeId == null && awayId == null) return null` ci-dessous (ajouté
    // pour le bug Deportivo au-dessus) DROPAIT ENTIÈREMENT tout match dont
    // AUCUN des 2 camps ne se résolvait contre `fdTeamPool` — correct pour
    // UEL/UECL/TDC/CS/USC (compétitions de CLUBS, un vrai club a normalement
    // une correspondance dans les championnats domestiques affichés le même
    // jour), mais absurde pour NL/CAN/COPA (compétitions d'ÉQUIPES NATIONALES) :
    // `fdTeamPool` ne contient QUE des matchs de club (fdCodes exclut déjà les
    // comps ESPN-only) — l'Espagne ou la Croatie ne "matchent" JAMAIS un nom de
    // club. Un jour de trêve internationale (aucun championnat club ne joue),
    // fdTeamPool est même totalement VIDE : 100% des matchs NL échouaient donc
    // la résolution des DEUX côtés, étaient filtrés, et `formMapByComp['NL']`
    // (la table réellement consommée par Accueil/MatchPoster depuis le 12/09)
    // restait vide en permanence pour cette compétition — pas de bug occasionnel,
    // un vide garanti à chaque fois. Fix : `formMapByComp` (indexé PAR
    // compétition, jamais partagé) garde désormais TOUJOURS le match, avec
    // repli sur l'id ESPN natif de chaque équipe quand la résolution par nom
    // échoue — sans risque de collision propre à cette table (elle n'est jamais
    // fusionnée avec une autre compétition). Le `formMap` LEGACY fusionné
    // (toujours exposé pour compat, plus consommé par aucun appelant réel)
    // reste protégé à l'identique qu'avant : n'y entrent que les matchs où AU
    // MOINS un des 2 camps a été identifié avec certitude par nom — pour ne
    // jamais réintroduire le bug Deportivo sur cette table partagée.
    const espnFormMapByCode = {}
    if (espnCodes.length) {
      const fdTeamPool = fdCodes.flatMap(c => resultByCode[c]?.data?.matches ?? [])
      // ⚠️ PERF (05/11, "la page Pronos est innavigable") : mesuré avec un processeur
      // de téléphone, ~96 % du rendu de Pronos (et d'Accueil) passait ICI —
      // resolveFdTeamId parcourt TOUT fdTeamPool (1 800+ matchs) en normalisant les
      // noms à chaque comparaison, pour chaque équipe de chaque match européen,
      // et ça se refaisait à CHAQUE rendu. Le résultat ne dépend que de l'équipe
      // (id + noms) et du pool : on le calcule une fois par équipe distincte, et
      // tout ce bloc est mémoïsé plus bas (useMemo).
      const resolveCache = new Map()
      const resolveCached = team => {
        const k = `${team?.id}|${team?.name}|${team?.shortName}`
        if (resolveCache.has(k)) return resolveCache.get(k)
        const id = resolveFdTeamId(team, fdTeamPool, { loose: true, strict: true })
        resolveCache.set(k, id)
        return id
      }
      for (const c of espnCodes) {
        const espnMatches = resultByCode[c]?.data?.matches ?? []
        const resolved = espnMatches
          .filter(m => m.status === 'FINISHED')
          .map(m => {
            const homeId = resolveCached(m.homeTeam)
            const awayId = resolveCached(m.awayTeam)
            return {
              bothUnresolved: homeId == null && awayId == null,
              match: {
                ...m,
                homeTeam: { ...m.homeTeam, id: homeId ?? m.homeTeam.id },
                awayTeam: { ...m.awayTeam, id: awayId ?? m.awayTeam.id },
              },
            }
          })
        // ⚠️ BUG CORRIGÉ (05/11, constat utilisateur : forme récente absente sur les
        // cards Ligue Europa de l'Accueil, présente en Conférence) : cette table
        // était construite avec les ids FD.org résolus par nom. Or CHAQUE lecteur de
        // `formMapByComp` (MatchPoster, MatchCard, Pronos) résout l'id du club
        // contre `matchesByComp[code]`, c'est-à-dire les matchs ESPN de la
        // compétition → il cherche avec l'id ESPN natif. Un club d'un grand
        // championnat (Real Sociedad, Lyon…) était donc rangé sous son id FD.org
        // (ex. 92) et jamais retrouvé avec son id ESPN (89). La Conférence marchait
        // parce que ses clubs, absents des championnats du jour, gardaient leur id
        // ESPN. Cette table est propre à UNE compétition (jamais fusionnée) : on la
        // clé donc sur les ids natifs, sans résolution. La résolution par nom ne
        // sert plus qu'au `formMap` fusionné (`safeFormMap` ci-dessous).
        espnFormMapByCode[c] = buildFormMap(espnMatches.filter(m => m.status === 'FINISHED'))
        const safeFormMap = buildFormMap(resolved.filter(r => !r.bothUnresolved).map(r => r.match))
        for (const [id, form] of Object.entries(safeFormMap)) {
          if (!(id in formMap)) formMap[id] = form
        }
      }
    }

    // matchesByComp : nécessaire à calcPronoAdvanced (calcProno.js) pour le
    // modèle buts marqués/encaissés — contrairement à formMap (fusionné, une
    // seule table id équipe → forme), les matchs saison doivent rester séparés
    // PAR compétition (la moyenne du championnat n'a de sens que dans une
    // seule compétition à la fois).
    const matchesByComp = {}
    codes.forEach((code, i) => {
      matchesByComp[code] = results[i]?.data?.matches ?? EMPTY_MATCHES
    })

    // ⚠️ AJOUT `formMapByComp` (constat utilisateur, 12/09 : "real madrid a
    // joué quatre match déjà et la sur la card dans accueil ya que un losange
    // vert [...] alors que lorsque l'on va dans livematchpage [...] y'a bien
    // quatre losange [...] ça le fait pas à toutes les équipes") : bug réel
    // trouvé dans `formMap` (fusionné) ci-dessus — `Object.assign(formMap,
    // resultByCode[c]?.data?.formMap ?? {})` ÉCRASE purement et simplement
    // l'entrée d'une équipe déjà présente dès qu'un CODE SUIVANT dans `codes`
    // contient aussi cette équipe. Réel Madrid joue à la fois en Liga (PD) et
    // en Ligue des Champions (CL) : si l'Accueil affiche des matchs des deux
    // compétitions le même jour, `codes` contient ['PD', ..., 'CL'] — le
    // formMap de 'CL' (peu de matchs joués en tout début de phase de ligue)
    // écrase alors intégralement celui de 'PD' (Liga + Copa del Rey fusionnées,
    // voir fetchTeamForm plus haut) pour l'id partagé de Real Madrid, même si
    // la card affichée est un match DE LIGA. Vérifié en direct sur la prod
    // (navigateur intégré, lecture des props réelles via fiber React) :
    // `accueilFormMapForHome` valait `['W']` (1 seul résultat, cohérent avec un
    // tout début de campagne C1) alors que `matchesByComp.PD` contenait bien 45
    // matchs — la carte Real Madrid-Rayo (Liga) affichait donc la forme
    // Champions League de Real Madrid, pas sa forme Liga. N'affecte QUE les
    // équipes jouant simultanément dans ≥2 compétitions affichées le même jour
    // sur l'Accueil (explique "ça le fait pas à toutes les équipes") — une
    // équipe dans une seule compétition n'a jamais de collision d'id à
    // résoudre, `formMap` fusionné et `formMapByComp[soncode]` sont alors
    // strictement identiques pour elle.
    //
    // Plutôt que de fusionner "intelligemment" les tableaux (mélanger la forme
    // Liga et la forme C1 d'un même club n'aurait pas de sens sportif clair, et
    // risquerait de réintroduire le bug Deportivo du 16/08 sur le repli saison
    // précédente — voir le commentaire détaillé dans fetchTeamForm plus haut),
    // ce nouveau champ expose le formMap DE CHAQUE compétition séparément,
    // jamais fusionné entre elles — exactement ce que `useTeamForm(compCode)`
    // (MatchPage.jsx/LiveMatchPage.jsx, appelé UNE compétition à la fois)
    // retourne déjà pour cette compétition précise. Les appelants (Accueil.jsx/
    // MatchCard.jsx/Pronos.jsx) piochent maintenant `formMapByComp[match.
    // competition.code]` au lieu du `formMap` fusionné pour choisir/afficher la
    // forme d'un match précis — la carte Accueil affiche alors EXACTEMENT la
    // même donnée que MatchPage/LiveMatchPage pour ce même match, par
    // construction (même fonction fetchTeamForm, même queryKey React Query).
    // `formMap` (fusionné) est conservé tel quel ci-dessus pour compat/tests
    // existants, mais n'est plus utilisé par aucun appelant depuis ce fix.
    const formMapByComp = {}
    for (const c of fdCodes) formMapByComp[c] = resultByCode[c]?.data?.formMap ?? EMPTY_FORM_MAP
    for (const c of espnCodes) formMapByComp[c] = espnFormMapByCode[c] ?? EMPTY_FORM_MAP

    return { formMap, formMapByComp, matchesByComp }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [derivedKey])

  return { ...derived, isLoading: results.some(r => r.isLoading) }
}
