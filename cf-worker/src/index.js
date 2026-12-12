// cf-worker/src/index.js
// ── Worker Cloudflare : polling ESPN + détection (KO/but/carton/mi-temps/fin) ──
//
// CONTEXTE : ce Worker remplace la partie "polling toutes les minutes" de
// api/cron-goals.js (Vercel). Avant, cron-job.org appelait api/cron-goals.js
// chaque minute, 24/7/365, et TOUT (fetch ESPN, détection, ET envoi push VAPID
// chiffré par abonné) tournait sur Vercel — ce qui a fait dépasser le plafond
// gratuit "Fluid Active CPU" (4h/mois) dès la Coupe du Monde 2026, alors que
// tous les championnats européens n'avaient pas encore repris.
//
// NOUVELLE RÉPARTITION :
//   - Cloudflare Worker (ICI, gratuit) : Cron Trigger toutes les minutes →
//     fetch ESPN + détection de changement d'état. Coût CPU quasi nul : le
//     fetch réseau n'est PAS compté dans le budget CPU de Cloudflare (contrairement
//     à Vercel), seul le calcul réel (parsing JSON, comparaisons) compte — et
//     ça reste très en dessous des 10ms/exécution du plan gratuit dans l'usage
//     normal de cette app.
//   - Vercel (api/cron-goals.js, mode "notify") : reçoit UNIQUEMENT un appel
//     HTTP quand ce Worker a détecté un vrai événement à notifier (but, carton,
//     KO, mi-temps, fin — rare, quelques fois par match), fait le travail
//     réellement coûteux en CPU (signature VAPID + chiffrement AES-GCM par
//     abonné) UNIQUEMENT à ce moment-là. Le nombre d'appels Vercel passe ainsi
//     d'environ 1440/jour (24/7, qu'il y ait un match ou non) à quelques
//     dizaines par jour de match — le CPU actif Vercel redevient négligeable.
//
// Toute la logique de DÉTECTION ci-dessous est une adaptation directe de
// api/cron-goals.js (même clés Redis, même state machine, même garde-fous —
// voir les commentaires d'origine repris tels quels quand la logique est
// identique). Seule la partie ENVOI PUSH change : au lieu d'appeler
// webpush.sendNotification() directement (impossible ici : la lib `web-push`
// dépend du module `crypto` de Node, absent du runtime Workers), ce fichier
// appelle notifyVercel() qui fait juste UN fetch() POST vers Vercel avec le
// payload déjà prêt à envoyer.
//
// Redis : @upstash/redis est un client 100% basé sur fetch() (API REST
// Upstash) — aucune dépendance Node (TCP natif), documenté compatible
// Cloudflare Workers par Upstash eux-mêmes. Mêmes identifiants que côté
// Vercel (KV_REST_API_URL / KV_REST_API_TOKEN) : c'est LE MÊME Redis, partagé.

// Chargé à la demande dans createKv() (repli Redis seulement) — voir son commentaire.
import { createTursoKv } from './tursoKv.js'
import { extractPregameOddsFromComp } from '../../src/utils/espnOdds.js'
import { TEAM_NAMES_FR } from '../../src/data/teamNames.js'
import { buildMorningMessage, roundFromCalendar, channelFor } from '../../src/utils/morningMessage.js'
// 12/12 : textes des notifs du direct, style commentateur choisi avec l'utilisateur (voir notifText.js)
import {
  goalNotif,
  goalCancelledNotif,
  redCardNotif,
  kickoffNotif,
  halftimeNotif,
  resumeNotif,
  fulltimeNotif,
  reconstructedScoreReliable,
} from '../../src/utils/notifText.js'

// Équipe pour notifText.js : nom affiché (FR) + noms bruts ESPN (articles « le PSG », classicos…).
const notifTeam = (c, name) => ({
  name,
  names: [c?.team?.displayName, c?.team?.shortDisplayName, c?.team?.name].filter(Boolean),
})
const shootoutOf = c => {
  const v = c?.shootoutScore
  return v == null || v === '' ? null : Number(v)
}
// Logo du club (affiché par Android à la place de l'icône StatFootix ; ignoré par iOS).
const teamLogo = c =>
  typeof c?.team?.logo === 'string' && c.team.logo.startsWith('https://') ? c.team.logo : undefined
import {
  ESPN_SLUG_BY_COMP_ID,
  EXTRA_NOTIFY_SLUGS,
  NATIONAL_COMP_SLUGS,
  EUROPEAN_CUP_SLUGS,
  NATIONAL_SUPER_CUP_SLUGS,
} from '../../src/data/espnSlugs.js'
// ⚠️ Toutes ces fonctions étaient dupliquées ici ET dans api/cron-goals.js —
// risque de divergence si un futur bug est corrigé d'un seul côté. Extraites
// dans src/utils/liveDetection.js (fonctions pures, sans dépendance
// Node/Workers), importées ici ET par Vercel. Voir ce fichier pour le détail
// et liveDetection.test.js pour les tests.
import {
  LIVE_ESPN,
  FINAL_ESPN,
  normalizeEspnStatus,
  fuzzyTeamFifa,
  fifaTeamNamesAll,
  fifaEffectiveStatus,
  fifaConfirmsShootoutOver,
  extractEspnScorers,
  extractEspnCards,
  generateRecap,
  dateStr,
  parseMin,
  pickScorersForNewGoals,
  goalSignature,
  isStaleFinalDone,
} from '../../src/utils/liveDetection.js'

// EXTRA_NOTIFY_SLUGS (coupes nationales + NL/CAN/COPA, voir espnSlugs.js) :
// couvertes pour les notifs ici, mais volontairement absentes de
// ESPN_SLUG_BY_COMP_ID (utilisé ailleurs pour le matching FD.org↔ESPN par id
// numérique, pas ce dont ce Worker a besoin — voir commentaire dans
// espnSlugs.js).
const ESPN_SLUGS = [...new Set([...Object.values(ESPN_SLUG_BY_COMP_ID), ...EXTRA_NOTIFY_SLUGS])]

// ⚠️ AJOUT (02/10, constat utilisateur : Moldavie-Kazakhstan, Ligue des
// Nations, jamais détecté par le Worker alors qu'en direct depuis 25min,
// confirmé par un appel direct à ESPN qui listait bien le match — voir
// NO_MATCH_TTL plus bas) : les compétitions internationales sporadiques
// (NL/CAN/COPA/UEL/UECL/supercoupes) ont des coups d'envoi répartis sur TOUTE
// la journée (14h, 16h, 18h45, 20h45 UTC selon les groupes/fuseaux), contrairement
// aux 6 grands championnats club dont les horaires sont connus et groupés sur
// quelques créneaux fixes. Si ESPN met quelques minutes à publier le
// calendrier du jour pour une de ces compétitions (constaté : scoreboard
// réellement vide tôt dans la journée alors que 10 matchs y figurent
// quelques heures plus tard), le garde-fou double-confirmation (voir
// NO_MATCH_TTL) peut légitimement enregistrer 2 vrais "0 match" consécutifs
// et armer un skip de 20h — bien avant que les matchs du jour n'apparaissent,
// coupant alors TOUTE détection (KO/buts/cartons/fin) pour cette compétition
// le reste de la journée. Risque inexistant pour les 6 grands championnats
// (calendrier quasi toujours déjà publié la veille). Set dédié pour leur
// appliquer un TTL de skip beaucoup plus court (voir NO_MATCH_TTL_SPARSE) —
// un faux-positif s'auto-corrige alors en 2h au lieu de 20h.
const SPARSE_INTL_SLUGS = new Set([
  ...Object.values(NATIONAL_COMP_SLUGS),
  ...Object.values(EUROPEAN_CUP_SLUGS),
  ...Object.values(NATIONAL_SUPER_CUP_SLUGS),
])
const FIFA_LIVE_URL = 'https://api.fifa.com/api/v3/live/football'
// ⚠️ SOLUTION AU BLOCAGE 403 (constat confirmé, 22/08 : ESPN bloque 100% des
// requêtes venant de Cloudflare Workers — testé en direct, la MÊME requête
// depuis Vercel réussit sans problème, header par header identiques, qui
// n'avait donc rien changé). C'est un blocage réseau (IP/plage Cloudflare),
// pas un problème d'en-têtes — aucun en-tête ne peut le contourner depuis ce
// Worker. api/espn.js (Vercel) sait déjà atteindre ESPN sans souci (utilisé
// par toute l'app côté client) — son mode "scoreboard" renvoie le JSON ESPN
// BRUT, tel quel, SANS transformation (voir api/espn.js, mode scoreboard :
// `res.send(body)`, pas de compaction — contrairement au mode "summary" qui
// compacte pour le client) : donc compatible tel quel avec fetchEspnEvents
// ci-dessous, aucun changement de parsing nécessaire. Le calcul/la décision
// (comparaison scores, détection buts/cartons/FT) restent intégralement ici,
// dans le Worker — seul le SAUT RÉSEAU vers ESPN passe désormais par Vercel
// plutôt que direct, un simple relais sans le coût CPU qui avait motivé le
// passage à Cloudflare (voir CLAUDE.md "Fluid Active CPU dépassé") :
// api/espn.js est un pass-through léger (fetch + forward), pas la logique
// complète de l'ancien cron.
const VERCEL_ESPN_PROXY = 'https://statfootix.vercel.app/api/espn'

function t(name) {
  return TEAM_NAMES_FR[name] ?? name
}

// Lecture protégée d'une valeur Redis censée être du JSON (goalTrack/cardTrack) :
// une entrée corrompue (aléa réseau/Upstash, ancien format, tampering externe)
// ferait planter JSON.parse() — rattrapé plus haut par le try/catch par-match
// (ligne ~246, "ERREUR match ignoré"), mais ça bloquerait alors TOUTES les
// notifs de but/carton pour ce match jusqu'à expiration du TTL (12h). Avec ce
// repli, une valeur corrompue redémarre juste le compteur à 0 pour cette passe
// au lieu de black-lister le match pendant des heures.
function safeJsonParse(raw, fallback) {
  try {
    return JSON.parse(raw)
  } catch {
    return fallback
  }
}

// Renvoie { ok, events } — `ok` distingue "ESPN a confirmé 0 événement" (true,
// utilisable pour le cache noMatch plus bas, voir runOnePass) de "on n'a pas
// pu savoir" (false, timeout/erreur réseau/statut HTTP non-ok — surtout ne
// PAS mettre en cache un [] dans ce cas, sinon on figerait un faux "aucun
// match" pour le reste de la journée sur un simple aléa réseau ponctuel).
// ⚠️ Route désormais via VERCEL_ESPN_PROXY (voir commentaire à sa
// déclaration) au lieu d'ESPN en direct — ESPN bloque 100% des requêtes
// Cloudflare Workers (403 confirmé), Vercel non. `?dates=` et le format
// JSON en retour (`{events:[...]}`) sont identiques à un appel ESPN direct
// (mode scoreboard d'api/espn.js = passthrough brut, aucune transformation)
// — aucun changement de parsing nécessaire ici.
// ⚠️ `&forceFresh=1` AJOUTÉ (02/10, bug prod : plusieurs matchs de Ligue des
// Nations jamais détectés alors qu'ESPN les listait bien — voir le
// commentaire détaillé dans api/espn.js, mode scoreboard date simple) : ce
// endpoint renvoyait `Cache-Control: public, s-maxage=40, stale-while-
// revalidate=180` par défaut (ajouté le 24-25/09 pour réduire le coût CPU des
// visiteurs sur useMatchDetail.js, jamais pensé pour CE fichier à l'époque —
// fichier séparé, hors de l'audit grep fait alors) — observé figé plus de 5h
// d'affilée en Edge cache, empêchant ce Worker de voir le moindre nouveau
// match/transition pendant tout ce temps. `forceFresh=1` fait désormais
// répondre `no-store` côté Vercel pour CES appels précis, sans toucher au
// cache dont profitent toujours les visiteurs normaux.
async function fetchEspnEvents(slug, date, log) {
  try {
    const r = await fetch(`${VERCEL_ESPN_PROXY}?slug=${slug}&dates=${date}&forceFresh=1`, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(8_000),
    })
    if (!r.ok) {
      log.push(`[espn:${slug}] status=${r.status}`)
      return { ok: false, events: [] }
    }
    const j = await r.json()
    return { ok: true, events: j.events ?? [] }
  } catch (e) {
    log.push(`[espn:${slug}] error=${e.message}`)
    return { ok: false, events: [] }
  }
}

// ⚠️ AJOUT (02/10, demande explicite utilisateur — "comment on pourrait faire
// fonctionner les notifs sans problème tout en baissant le quota Fluid Active
// CPU de Vercel ?") : avant ça, `pairsToFetch` (voir runOnePass) déclenchait
// un appel `fetchEspnEvents` SÉPARÉ par slug — jusqu'à ~15-17 invocations
// Vercel/minute un jour de match chargé, chacune facturée indépendamment
// (démarrage de fonction compris) même si le travail réel est minime (1 seul
// fetch ESPN). Regroupe tous les slugs PARTAGEANT LA MÊME DATE (today ou
// yesterday — jamais plus de 2 groupes/passe par construction, voir
// slugDatePairs) en un seul appel `/api/espn?slugs=a,b,c&dates=...` (voir son
// commentaire dédié dans api/espn.js) : le Worker passe d'un nombre
// d'invocations proportionnel au nombre de slugs actifs à AU PLUS 2/minute,
// sans aucune perte de fraîcheur (toujours `forceFresh=1`/`no-store`, chaque
// slug fait toujours son propre vrai fetch ESPN côté Vercel). Bénéfice
// secondaire pour le budget de 50 sous-requêtes/exécution de ce Worker : la
// phase de récupération ESPN
// consomme désormais au plus 2 sous-requêtes au lieu d'autant que de slugs
// actifs, libérant de la marge pour les notifs push de la même passe.
// Isolation des pannes : un échec sur l'appel groupé d'UNE date (timeout
// réseau/Vercel en panne) ne renvoie `{ok:false}` QUE pour les slugs de CE
// groupe précis — l'autre date (today/yesterday) garde son propre résultat
// indépendant. Une panne PAR SLUG à l'intérieur d'un groupe (ex. ESPN 403
// pour un seul championnat) est déjà isolée côté Vercel (voir api/espn.js,
// `Promise.allSettled` par slug) — jamais propagée aux autres slugs du même
// groupe. Ce n'est PAS le même mécanisme que le bug `client.batch()` Turso
// (voir CLAUDE.md, 01-02/10) qui, lui, groupait plusieurs ÉCRITURES dans une
// seule transaction atomique (un échec en annulait d'autres) — ici, lecture
// seule, chaque slug est un `fetch()` ESPN indépendant côté Vercel.
async function fetchEspnEventsBatch(pairs, log, env) {
  // Groupes de 20 slugs max par appel (14/11) : 32 compétitions suivies depuis les qualifs/barrages/
  // supercoupes, au-delà de la limite d'un appel groupé côté Vercel.
  const BATCH_MAX = 20
  const byDate = new Map()
  for (const p of pairs) {
    if (!byDate.has(p.date)) byDate.set(p.date, [[]])
    const groups = byDate.get(p.date)
    if (groups[groups.length - 1].length >= BATCH_MAX) groups.push([])
    groups[groups.length - 1].push(p)
  }
  const out = []
  const jobs = [...byDate.entries()].flatMap(([date, groups]) => groups.map(g => [date, g]))
  await Promise.all(
    jobs.map(async ([date, group]) => {
      const slugsParam = group.map(p => p.slug).join(',')
      try {
        const r = await fetch(
          `${VERCEL_ESPN_PROXY}?slugs=${encodeURIComponent(slugsParam)}&dates=${date}&forceFresh=1`,
          {
            // Secret partagé (14/11) : le mode groupé est réservé au Worker côté Vercel.
            headers: { Accept: 'application/json', 'x-cron-secret': env?.CRON_SECRET ?? '' },
            signal: AbortSignal.timeout(8_000),
          },
        )
        if (!r.ok) {
          log.push(`[espn:batch:${date}] status=${r.status}`)
          for (const p of group) out.push({ pair: p, res: { ok: false, events: [] } })
          return
        }
        const j = await r.json()
        for (const p of group) {
          const entry = j.bySlug?.[p.slug]
          // ⚠️ AJOUT (14/10, trou de visibilité trouvé en diagnostiquant un
          // silence de 69min sans crash ni erreur loggée pendant un soir à 11
          // matchs de Ligue des Champions simultanés) : avant ce log, un échec
          // PAR SLUG à l'intérieur d'une réponse HTTP 200 globale (ESPN qui
          // timeout/erreur pour CE slug précis côté api/espn.js, voir son mode
          // `slugs`, chaque slug a son propre timeout de 8s indépendant) était
          // 100% SILENCIEUX — ni le `if (!r.ok)` ni le `catch` plus bas ne le
          // voient, puisque la requête vers Vercel elle-même a bien réussi.
          // Le `{ok:false, events:[]}` qui en résulte tombait alors dans la
          // branche "rien à pousser" sans laisser la moindre trace, pour un
          // slug pourtant HOT (match déjà en cours, voir hotSlugs plus bas) —
          // explique un silence total qui ne crashe jamais (tail montre "Ok")
          // et ne log jamais d'erreur, qui se résorbe seul dès qu'ESPN répond
          // de nouveau (hotSlugs force le refetch chaque minute, sans jamais
          // bloquer). Ce log ne CORRIGE pas la cause (ESPN lent/indisponible
          // pour ce slug, hors de notre contrôle), il la rend enfin visible —
          // même philosophie que le fix runOnePass du même jour : transformer
          // un silence indiagnosticable en une ligne exploitable.
          if (!entry?.ok)
            log.push(`[espn:batch:${date}:${p.slug}] ok=false error=${entry?.error ?? 'absent du bySlug'}`)
          out.push({ pair: p, res: entry?.ok ? { ok: true, events: entry.events ?? [] } : { ok: false, events: [] } })
        }
      } catch (e) {
        log.push(`[espn:batch:${date}] error=${e.message}`)
        for (const p of group) out.push({ pair: p, res: { ok: false, events: [] } })
      }
    }),
  )
  return out
}

async function fetchFifaLiveMatches(kv, log) {
  try {
    const cached = await kv.get('fifa:live')
    if (cached) {
      const data = typeof cached === 'string' ? JSON.parse(cached) : cached
      return data ?? []
    }
  } catch {}
  try {
    const res = await fetch(FIFA_LIVE_URL, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(8_000),
    })
    if (!res.ok) {
      log.push(`[fifa:live] http=${res.status}`)
      return []
    }
    const json = await res.json()
    const data = json.Results ?? []
    try {
      await kv.set('fifa:live', JSON.stringify(data), { ex: 6 })
    } catch {}
    return data
  } catch (e) {
    log.push(`[fifa:live] error=${e.message}`)
    return []
  }
}

// ── Confirmation FT accélérée (retour utilisateur : le tick Cron normal met
// jusqu'à 60s à confirmer un FT, trop lent pour la notif "Fin de match") ──
//
// Au lieu d'attendre passivement le prochain Cron Trigger pour la 2e
// vérification (isFinalConfirmed, voir plus bas), on la déclenche
// activement ~18s après la 1ère détection FINAL, dans une tâche de fond
// AWAIT-ée séparément à la fin de runOnePass (pendingFinalRechecks) — donc
// PAS bloquant pour le traitement des autres matchs de la même passe
// (aucun autre match n'attend ces 18s). Cloudflare ne compte pas le temps
// d'attente réseau/I/O dans le budget CPU 10ms du plan gratuit, et le Cron
// Trigger autorise jusqu'à 15min de temps d'exécution horloge murale — 18s
// est très largement dans ce budget.
//
// Réutilise EXACTEMENT la même source de données que le tick normal
// (fetchEspnEvents → scoreboard, PAS le endpoint /summary qui a un
// problème connu de header.competitions parfois absent) — comportement
// identique à un "tick anticipé", aucune nouvelle logique de détection
// introduite.
//
// Sûr par construction même en cas de double confirmation (ce recheck ET
// le tick normal suivant confirment tous les deux, ex. si ce recheck rate
// son fetch) : notifyVercel() est dédupliqué côté Redis (SET NX sur
// push:espn:ft:{eventId}) et le recap vérifie recapAlready avant d'écrire
// — au pire un no-op silencieux, jamais un doublon visible pour l'utilisateur.
const FINAL_RECHECK_DELAY_MS = 18_000
// Durée de vie de finalDoneKey (voir runOnePass, garde-fou en tête de boucle) —
// doit largement dépasser combien de temps ESPN peut continuer à lister un
// match FINAL dans son scoreboard (le reste de la journée + marge).
// ⚠️ CORRIGÉ 26h → 54h (constat utilisateur, 11/09 : "hier soir j'ai reçu les
// notifs de fin de match des matchs de la veille") — 26h sous-estimait la
// vraie fenêtre : `slugDatePairs` (voir runOnePass) fetch CHAQUE passe le
// scoreboard ESPN "today" ET "yesterday" pour chaque compétition, donc un
// match qui a fini tôt le matin du Jour 1 reste visible dans le fetch
// "today" tout le reste du Jour 1 (~24h), PUIS dans le fetch "yesterday"
// tout le Jour 2 suivant (~24h de plus) — soit jusqu'à ~48h au pire, pas
// "le reste de la journée" comme supposé à l'origine. `alreadyDone` (`if
// (alreadyDone) continue`, seul garde-fou contre un re-traitement, voir plus
// bas) est le SEUL verrou : contrairement à l'ancien schéma Vercel
// (api/cron-goals.js, fallback manuel désormais inactif), qui exige une
// vraie transition LIVE→FINAL entre 2 passes (`LIVE_ESPN.has(prevStatus) &&
// FINAL_ESPN.has(status)`) et redémarre donc jamais tout seul, ce Worker
// confirme un FT sur 2 passes "FINAL" consécutives au même score
// (isFinalConfirmed) — si finalDoneKey a déjà expiré ET que le cache d'état
// par-match (stateKey, 12h) a AUSSI expiré au moment où ESPN reliste encore
// ce match (fenêtre ~48h ci-dessus), le Worker le voit comme "FINAL pour la
// 1ère fois", le confirme sur les 2 passes suivantes comme n'importe quel
// vrai match qui vient de finir, et envoie une VRAIE notif "Fin de match"
// toute neuve (`ts` à l'instant présent) — qui échappe totalement au
// garde-fou côté client (`sw-push.js`, filtre les notifs de plus de 20min
// par rapport à LEUR PROPRE `ts`, inutile ici puisque ce `ts` est frais).
// 26h expirait typiquement en fin de soirée le lendemain d'un match du soir
// — collant exactement avec le symptôme rapporté. 54h laisse une marge large
// au-delà du pire cas (~48h), sans day-off supplémentaire nécessaire.
const FINAL_DONE_TTL = 54 * 3600

// ⚠️ AJOUT (demande utilisateur, 11/09, voir son usage dans runOnePass pour
// le contexte complet) : garde-fou basé sur l'âge réel du match (coup
// d'envoi, `evt.date` ESPN) plutôt que sur des verrous Redis à durée de vie
// fixe — un match commencé il y a plus de ça ne peut plus être un événement
// légitime à notifier, quel que soit l'état des clés Redis. 6h : le plus
// long match possible (90min + prolongations 30min + tirs au but + mi-temps
// + un gros retard) tient largement dans cette marge, tout en étant très en
// dessous de la fenêtre de ~48h où ESPN peut encore lister un match dans
// son scoreboard (voir FINAL_DONE_TTL ci-dessus) — ce garde-fou empêche donc
// par construction toute notif pour un match visiblement trop ancien, même
// dans un scénario totalement différent de celui déjà corrigé par
// FINAL_DONE_TTL.
const STALE_MATCH_MS = 6 * 3600 * 1000

async function recheckFinalMatch(
  env,
  kv,
  slug,
  eventId,
  expectedScore,
  homeTeam,
  awayTeam,
  rawHomeTeam,
  rawAwayTeam,
  scoreStr,
  log,
) {
  await new Promise(resolve => setTimeout(resolve, FINAL_RECHECK_DELAY_MS))
  try {
    const today = dateStr(new Date())
    const yesterday = dateStr(new Date(Date.now() - 86_400_000))
    const [resToday, resYesterday] = await Promise.all([
      fetchEspnEvents(slug, today, log),
      fetchEspnEvents(slug, yesterday, log),
    ])
    const evt = [...resToday.events, ...resYesterday.events].find(e => e.id === eventId)
    if (!evt) {
      log.push(`[final-recheck:${slug}:${eventId}] event introuvable au recheck — le tick normal reprendra le suivi`)
      return
    }
    const comp = evt.competitions?.[0]
    if (!comp) return
    const status = normalizeEspnStatus(comp.status)
    const homeC = comp.competitors?.find(c => c.homeAway === 'home')
    const awayC = comp.competitors?.find(c => c.homeAway === 'away')
    if (!homeC || !awayC) return
    const home = parseInt(homeC.score ?? '0', 10) || 0
    const away = parseInt(awayC.score ?? '0', 10) || 0
    const freshScore = `${home}-${away}`

    if (!FINAL_ESPN.has(status) || freshScore !== expectedScore) {
      log.push(
        `[final-recheck:${slug}:${eventId}] pas confirmé (statut=${status}, score=${freshScore} vs attendu ${expectedScore}) — probable glitch ESPN évité, le tick normal reprendra le suivi normalement`,
      )
      return
    }

    log.push(
      `[final-recheck:${slug}:${eventId}] FT confirmé en avance (~${FINAL_RECHECK_DELAY_MS / 1000}s au lieu de jusqu'à 60s)`,
    )
    // ⚠️ BUG CORRIGÉ (même investigation que sendToVercel/notifyVercel et le
    // bloc FT de runOnePass, voir leurs commentaires) : finalDoneKey +
    // cron:liveIds étaient touchés AVANT même de savoir si notifyVercel
    // allait réussir — un échec ici fermait le match pour de bon (finalDone)
    // ET le retirait du suivi actif (srem), alors que sa notif "Fin de
    // match" n'était jamais réellement partie. Si c'était le dernier match
    // live du jour, le Worker pouvait ensuite sauter jusqu'à 20-25min de
    // fetchs ESPN avant de s'en rendre compte — exactement le symptôme
    // remonté par l'utilisateur. Désormais : en cas d'échec, on ne touche à
    // RIEN (le match reste tel quel dans cron:liveIds, ajouté par le tick
    // normal qui a détecté ce FT potentiel) — le tick normal suivant (60s)
    // retentera tout seul via son propre bloc isFinalConfirmed.
    const ftText = fulltimeNotif({
      slug,
      home: notifTeam(homeC, homeTeam),
      away: notifTeam(awayC, awayTeam),
      homeScore: home,
      awayScore: away,
      goals: extractEspnScorers(comp, homeC.team?.id, awayC.team?.id),
      homeShootout: shootoutOf(homeC),
      awayShootout: shootoutOf(awayC),
    })
    const ftSent = await notifyVercel(
      env,
      `push:espn:ft:${eventId}`,
      { ...ftText, url: '/live' },
      slug,
      { homeTeam, awayTeam, rawHomeTeam, rawAwayTeam },
      log,
      FINAL_DONE_TTL,
    )
    if (!ftSent) {
      log.push(`[final-recheck:${slug}:${eventId}] échec envoi FT — rien de figé, le tick normal (60s) retentera`)
      return
    }
    // ⚠️ REGROUPÉ EN PIPELINE (même audit perf que runOnePass, voir
    // FINAL_SAFE_THRESHOLD plus haut) : ces 4
    // écritures/lecture étaient 4 sous-requêtes séparées — ce recheck à lui
    // seul en coûtait ~11, l'un des postes les plus chers de toute la passe.
    // Comportement identique (commandes indépendantes, aucune n'a besoin du
    // résultat d'une autre pour être ENVOYÉE), juste 1 aller-retour réseau au
    // lieu de 4.
    const recapKey = `recap:${eventId}`
    let recapAlready = null
    try {
      const pipeResults = await kv
        .pipeline()
        .set(`cron:espn:${eventId}`, `${status}|${freshScore}`, { ex: 12 * 3600 })
        // Clos définitivement — voir finalDoneKey en tête de boucle dans
        // runOnePass (bug corrigé : notifs "Fin de match" répétées des heures
        // après la vraie fin).
        .set(`finalDone:${eventId}`, String(Date.now()), { ex: FINAL_DONE_TTL })
        .get(recapKey)
        .srem('cron:liveIds', String(eventId))
        .exec({ keepErrors: true })
      recapAlready = pipeResults[2] && !pipeResults[2].error ? pipeResults[2].result : null
    } catch (e) {
      log.push(`[final-recheck:${slug}:${eventId}] pipeline error=${e.message}`)
    }
    try {
      if (!recapAlready) {
        const scorers = extractEspnScorers(comp, homeC.team?.id)
        const cards = extractEspnCards(comp, homeC.team?.id)
        const recap = generateRecap({ homeTeam, awayTeam, home, away, scorers, cards })
        if (recap) {
          await kv.set(recapKey, recap, { ex: RECAP_TTL })
          log.push(`[recap:${eventId}] généré (via recheck accéléré)`)
        }
      }
    } catch (e) {
      log.push(`[recap:${eventId}] error (recheck)=${e.message}`)
    }
  } catch (e) {
    log.push(`[final-recheck:${slug}:${eventId}] error=${e.message}`)
  }
}

// extractEspnScorers/extractEspnCards/generateRecap : importés de
// src/utils/liveDetection.js (voir en tête de fichier) — anciennement
// dupliqués ici et dans api/cron-goals.js, désormais une seule source, testée.
const RECAP_TTL = 60 * 24 * 3600

// ── Envoi (relais Vercel) ─────────────────────────────────────────────────
// Remplace sendDeduped()+sendPushToMatch() de api/cron-goals.js : le dédup
// (SET NX) reste ici (pur Redis, gratuit) — Vercel n'est appelé QUE si ce
// Worker vient d'acquérir la clé de dédup pour de vrai, jamais pour un
// événement déjà notifié. Vercel ne fait plus que le travail réellement
// coûteux (charger les abonnés, chiffrer, envoyer).
// Tentative d'acquisition d'une clé de dédup (SET NX) — extrait de notifyVercel
// ci-dessous pour pouvoir être appelé À L'AVANCE, groupé dans le pipeline
// Redis de la boucle principale (voir plus bas, audit perf limite Cloudflare
// 50 subrequests/exécution). Comportement identique à l'ancien bloc interne
// de notifyVercel, juste extrait tel quel.
async function acquireDedup(kv, dedupKey, ttl) {
  try {
    return await kv.set(dedupKey, '1', { ex: ttl, nx: true })
  } catch {
    return null
  }
}

// Envoi réel vers Vercel — extrait de notifyVercel ci-dessous.
// ⚠️ AJOUT (constat utilisateur, 24/07 : "certains matchs, rien reçu" pendant
// un dépassement de budget CPU Vercel) : un seul essai — si Vercel répond une
// erreur transitoire (429/5xx, souvent le signe d'un budget CPU/quota
// temporairement épuisé) ou si le réseau glisse, la notif était perdue pour
// de bon, sans aucune 2e tentative. Un seul retry (1,5s plus tard) rattrape
// les ratés PONCTUELS — ne règle pas un vrai blocage persistant (ex: budget
// CPU épuisé pour le reste du mois), seulement le cas, bien plus fréquent,
// d'un aléa transitoire d'une seule requête. Pas de retry sur 4xx (401/403 —
// secret invalide/refusé : réessayer donnerait exactement le même résultat).
// ⚠️ BUG CORRIGÉ (constat utilisateur, 28/08 : "2-3 buts presque en même
// temps + fin de match, pas de notif pour ça, et 10min après pour un autre
// but j'ai tout reçu d'un coup") — root cause trouvée en relisant ce fichier
// et ses appelants : `sendToVercel` ne renvoyait RIEN (void), donc TOUS les
// appelants (notifyVercel ci-dessous, mais aussi le KO plus bas) traitaient
// un échec (timeout Vercel sous charge, 429/5xx même après le seul retry
// déjà en place) EXACTEMENT comme un succès — la clé de dédup Redis restait
// posée pour de bon (3h, ou 26h pour un FT) et les compteurs track[side]/
// cardTrack[side] avançaient quand même (voir plus bas), rendant CET
// évènement précis irrécupérable pour toujours, sans la moindre 2e chance.
// Un pic de plusieurs évènements dans la même passe (le scénario même du
// signalement : 2-3 buts + fin de match quasi simultanés) est justement le
// moment où plusieurs appels Vercel enchaînés en série ont le plus de risque
// qu'un seul d'entre eux tombe sur un aléa transitoire — un seul perdu au
// milieu d'une rafale suffit à reproduire exactement le symptôme. Renvoie
// désormais `true`/`false` : chaque appelant peut alors choisir de NE PAS
// faire avancer son propre état tant que l'envoi n'est pas confirmé.
async function sendToVercel(env, payload, slug, options = {}, log = null, attempt = 1) {
  // ⚠️ AJOUT (15/10, voir `isRecoveryPass`/`cron:heartbeat` dans runOnePass) :
  // un seul point de contrôle pour TOUTE notif (KO/but/carton/mi-temps/
  // reprise/fin — ils passent tous par cette fonction, directement ou via
  // notifyVercel). En passe de rattrapage, la notif est abandonnée plutôt
  // qu'envoyée en retard — demande explicite utilisateur ("si elle passe
  // pas, elle passe pas"), après une rafale de 72 notifications d'un coup
  // au redémarrage du Worker. Renvoie `true` (comme un envoi réussi) SANS
  // appeler Vercel : chaque appelant avance alors son état exactement comme
  // si la notif était partie — jamais retentée plus tard non plus (la clé de
  // dédup, elle, a déjà été posée par acquireDedup avant cet appel).
  if (env._isRecoveryPass) {
    log?.push(`[notify→vercel] passe de rattrapage — notif abandonnée (pas envoyée en retard)`)
    return true
  }
  try {
    // Secret passé en HEADER (pas en query string) : une URL avec ?secret=
    // finit dans les logs d'accès Vercel/Cloudflare en clair — le header ne
    // l'est pas. api/cron-goals.js accepte déjà x-cron-secret en priorité.
    const res = await fetch(env.VERCEL_NOTIFY_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-cron-secret': env.CRON_SECRET },
      body: JSON.stringify({ mode: 'notify', payload, slug, options }),
      signal: AbortSignal.timeout(8_000),
    })
    if (res.ok) {
      // ⚠️ AJOUT (14/10, même incident que le fix côté api/cron-goals.js,
      // mode notify) : un simple `res.ok` (HTTP 200) ne prouve RIEN sur le
      // succès RÉEL de la livraison webpush — api/cron-goals.js répond
      // toujours 200 même si `webpush.sendNotification` a échoué pour TOUS
      // les abonnés. On lit maintenant le corps JSON (`logs`, le résumé
      // "sent=X failed=Y stale=Z total=W" + chaque échec individuel, voir
      // son propre commentaire) et on le reporte DANS NOTRE log — persisté
      // par l'appelant dans `cron:goals:logHistory`, visible via
      // `/api/debug-push`. Avant ce fix, un sent=0/failed>0 ne laissait
      // AUCUNE trace nulle part, quel que soit le nombre de buts détectés.
      try {
        const data = await res.json()
        if (Array.isArray(data?.logs)) {
          for (const line of data.logs) log?.push(`[vercel→push] ${line}`)
        }
      } catch {}
      return true
    }
    const transient = res.status === 429 || res.status >= 500
    log?.push(`[notify→vercel] status=${res.status}${attempt === 1 && transient ? ' — retry dans 1.5s' : ''}`)
    if (attempt === 1 && transient) {
      await new Promise(r => setTimeout(r, 1_500))
      return sendToVercel(env, payload, slug, options, log, 2)
    }
    return false
  } catch (e) {
    log?.push(`[notify→vercel] error=${e.message}${attempt === 1 ? ' — retry dans 1.5s' : ''}`)
    if (attempt === 1) {
      await new Promise(r => setTimeout(r, 1_500))
      return sendToVercel(env, payload, slug, options, log, 2)
    }
    return false
  }
}

// ⚠️ MODIFIÉ (même bug, voir commentaire sendToVercel ci-dessus) : renvoie
// désormais `true` (déjà envoyé — soit à l'instant, soit par un passage
// précédent qui détenait déjà la clé de dédup) ou `false` (échec confirmé,
// après le retry de sendToVercel). Sur `false`, la clé de dédup vient d'être
// RELÂCHÉE (del) — un futur passage (60s plus tard) peut donc réellement
// retenter cet envoi précis, au lieu de rester bloqué pour de bon derrière
// une clé posée mais jamais honorée.
async function notifyVercel(env, dedupKey, payload, slug, options = {}, log = null, ttl = 3 * 3600) {
  const acquired = await acquireDedup(env._kv, dedupKey, ttl)
  if (!acquired) return true
  const ok = await sendToVercel(env, payload, slug, options, log)
  if (!ok) {
    try {
      await env._kv.del(dedupKey)
    } catch {}
    return false
  }
  return true
}

// ⚠️ `pushLiveTicker` SUPPRIMÉ (27/10, constat utilisateur : "quand je
// sélectionne que certains championnats [...] je reçois les notifications
// des minutes du match aussi [...] très chiant [...] pas toutes les minutes
// [...] quand je sélectionne aucun championnat [...] j'ai pas ça"). Root
// cause : ce ticker "score en direct" (icône horloge ⏱, titre = équipes+score,
// corps = minute du match) n'était envoyé QU'aux abonnés ayant configuré au
// moins un championnat suivi (matchesFavoriteStrict, voir api/cron-goals.js —
// un abonné SANS filtre recevait `false` donc rien) — exactement le symptôme
// inversé décrit par l'utilisateur. Le `silent: true` censé le rendre discret
// (voir sw-push.js) ne supprime que le son/la vibration, PAS l'affichage
// visuel : la notif reste bien visible (icône, équipes, minute), ce que
// l'utilisateur ne voulait jamais recevoir. Cette fonctionnalité n'avait
// jamais été demandée explicitement comme telle — c'était une déduction
// implicite ("championnat suivi" → "ticker minute par minute") qui ne
// correspond pas à l'attente réelle de l'utilisateur (filtrer par
// championnat doit juste restreindre QUELS matchs déclenchent les notifs
// d'événements réels — but/carton/KO/mi-temps/reprise/fin — jamais ajouter
// un nouveau type de notif). Retiré entièrement plutôt que retouché : plus
// simple, plus direct, et aligné avec le comportement déjà attendu par
// l'utilisateur (celui observé sans filtre configuré). `shouldSendLiveTicker`/
// `SUBREQUEST_SAFE_LIVE_THRESHOLD`/`liveMatchesSeenThisPass`/
// `underSubrequestSafeLimit` (uniquement utilisés par ce ticker, vérifié par
// grep avant suppression) retirés avec lui plus bas dans ce fichier.

// ⚠️ AJOUT (même incident, même audit — SUBREQUEST_SAFE_LIVE_THRESHOLD, qui
// gatait aussi le ticker "score en direct" retiré le 27/10, a été supprimé
// avec lui) : les postes "bonus" liés à une fin de match confirmée (résumé
// auto, priorisation warm FD.org, recap texte) et le recheck ESPN accéléré à
// 18s (voir recheckFinalMatch) coûtent à eux seuls ~8-11 sous-requêtes PAR
// match qui termine — et n'étaient protégés par AUCUN seuil. Sur une passe où
// plusieurs matchs finissent à peu près en même temps (très plausible :
// beaucoup de championnats calent leurs coups d'envoi à la même heure), ce
// poste peut à lui seul faire dépasser le plafond Cloudflare (plan gratuit,
// 50 sous-requêtes/exécution). Au-delà de ce seuil de fins de match traitées
// dans la MÊME passe, on garde TOUJOURS l'envoi de la notif "Fin de match"
// elle-même (jamais coupé) mais on saute les 3 bonus + le recheck accéléré —
// rattrapés normalement au cycle suivant (60s) sans rien perdre, juste un
// peu moins vite.
const FINAL_SAFE_THRESHOLD = 3

// ── Une passe complète (équivalent runOnePass() de api/cron-goals.js) ──────
// ── État officiel des matchs (06/11, étape 1 « le serveur décide, le téléphone affiche ») ──────────
// À chaque passe, résumé de chaque événement ESPN vu : état ESPN (pre/in/post), statut, minute, score, et
// `final` = fin CONFIRMÉE (finalDone, posé par recheckFinalMatch — la même double vérification que la
// notif « Fin de match »). Lu par api/fifa-live.js et joint aux réponses : le téléphone suit cet état au
// lieu de deviner seul (src/utils/serverLiveState.js). Fusionné avec la version précédente (les
// compétitions « froides » ne sont interrogées qu'une minute sur deux) ; un événement non revu depuis 6 h
// est retiré. 1 lecture + 1 écriture par passe AVEC événements, rien sinon.
// ⚠️ PLAN GRATUIT CLOUDFLARE (06/11) : 10 ms de calcul et 50 sous-requêtes par exécution, et ce Worker
// en consomme déjà beaucoup les soirs chargés. Les 2 publications (état officiel + matchs du jour) tiennent
// donc dans UNE clé `pub:all` : lecture de la version précédente dans le mget de début de passe (0
// sous-requête en plus), et au plus 1 écriture — seulement si le contenu a changé (minute, score, statut)
// ou si la dernière écriture a plus de 2 min (pour que les lecteurs sachent que c'est toujours à jour).
const PUB_ALL_KEY = 'pub:all'
const PUB_LIVE_KEEP_MS = 6 * 3600 * 1000
const PUB_REFRESH_MS = 2 * 60_000

function compactScoreboardEvent(e) {
  const c = e?.competitions?.[0]
  const st = c?.status
  return {
    id: e?.id,
    date: e?.date,
    season: e?.season ? { year: e.season.year ?? null, slug: e.season.slug ?? null } : null,
    competitions: c
      ? [
          {
            status: st
              ? {
                  type: st.type
                    ? { name: st.type.name ?? null, state: st.type.state ?? null, completed: st.type.completed ?? null }
                    : null,
                  displayClock: st.displayClock ?? null,
                  period: st.period ?? null,
                }
              : null,
            competitors: (c.competitors ?? []).map(x => ({
              homeAway: x.homeAway,
              score: x.score ?? null,
              // 18/11 : score des tirs au but (ESPN le donne à part du score 120 min). Il manquait ici →
              // Accueil/Résultats/page du match terminé affichaient « 0 – 0 » sans « T.A.B (4-1) ».
              shootoutScore: x.shootoutScore ?? null,
              winner: x.winner ?? null,
              // 24/11 : forme ESPN (« WWDLW ») pour le rappel du matin (série de victoires, morningMessage.js)
              form: typeof x.form === 'string' ? x.form : null,
              team: x.team
                ? {
                    id: x.team.id ?? null,
                    displayName: x.team.displayName ?? null,
                    name: x.team.name ?? null,
                    shortDisplayName: x.team.shortDisplayName ?? null,
                    logo: x.team.logo ?? null,
                  }
                : null,
            })),
          },
        ]
      : [],
  }
}
// Empreinte courte (FNV-1a 32 bits) du contenu, gardée dans la publication : évite de recalculer celle de
// la version précédente à chaque passe (budget de 10 ms de calcul du plan gratuit).
function fnv1a(str) {
  let h = 0x811c9dc5
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(36)
}
function pubSignature(live, feed) {
  // Contenu sans les horodatages qui changent à chaque passe.
  const l = Object.entries(live)
    .map(([id, e]) => `${id}:${e.state}:${e.status}:${e.clock}:${e.period}:${e.home}:${e.away}:${e.final}`)
    .sort()
    .join('|')
  const f = Object.entries(feed)
    .map(([k, v]) => `${k}:${JSON.stringify(v.events)}`)
    .sort()
    .join('|')
  return `${l}#${f}`
}

// ── Rappel du matin (22/11, demande utilisateur) ─────────────────────────────────────────────────
// Le jour d'un match, vers 10 h (heure de Paris), une notif « ⚽ Ce soir 21:00 : A – B » aux SEULS
// abonnés qui ont l'une des deux équipes en favori (clubsOnly → api/cron-goals.js). Source : la liste
// des matchs du jour déjà publiée (pub:all, lue en début de passe : aucun appel ESPN en plus).
// Jamais en double : liste des matchs déjà traités du jour (morning:AAAAMMJJ) + verrou anti-doublon
// de notifyVercel. Au plus MORNING_MAX_PER_PASS envois par passe (plafond de sous-requêtes du plan
// gratuit Cloudflare) — la fenêtre 10:00-10:29 laisse 30 passes, largement assez.
const MORNING_MAX_PER_PASS = 4
// championnats dont le classement sert au rappel du matin (morningMessage.js)
const MORNING_STANDINGS_SLUGS = new Set(['fra.1', 'fra.2', 'eng.1', 'esp.1', 'ger.1', 'ita.1', 'uefa.champions'])
const MORNING_ROUND_SLUGS = new Set([
  'fra.coupe_de_france',
  'esp.copa_del_rey',
  'eng.fa',
  'ita.coppa_italia',
  'ger.dfb_pokal',
  'uefa.champions',
  'uefa.europa',
  'uefa.europa.conf',
])
const parisParts = d =>
  Object.fromEntries(
    new Intl.DateTimeFormat('fr-FR', {
      timeZone: 'Europe/Paris',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    })
      .formatToParts(d)
      .map(p => [p.type, p.value]),
  )

// Rattrapage UNIQUE du 25/11 (rappels de 10h perdus à cause du bug corrigé le jour même) : même envoi
// entre 12:00 et 12:29, avec sa propre liste « déjà envoyés ». Ne fait plus rien à partir du 26/11.
const MORNING_CATCHUP = { date: '20261125', hour: 12 }
const isMorningCatchup = (today, hour) => today === MORNING_CATCHUP.date && Number(hour) === MORNING_CATCHUP.hour

async function morningReminders(env, kv, prevPub, now, today, log) {
  const { hour, minute } = parisParts(now)
  const catchup = isMorningCatchup(today, hour)
  if ((Number(hour) !== 10 && !catchup) || Number(minute) >= 30) return
  // 25/11 (bug : rappel du matin jamais reçu) : la « passe de rattrapage » (> 5 min depuis la dernière
  // vérification, cas normal d'une matinée sans match en cours) jette les notifs pour ne pas envoyer
  // un but en retard — mais elle jetait AUSSI le rappel du matin, en le marquant comme envoyé.
  // Le rappel n'est pas un événement en direct : il est toujours envoyé, la fenêtre 10:00-10:29 suffit.
  const wasRecovery = env._isRecoveryPass
  env._isRecoveryPass = false
  try {
    await morningRemindersInner(env, kv, prevPub, now, today, log, { catchup })
  } finally {
    env._isRecoveryPass = wasRecovery
  }
}

async function morningRemindersInner(env, kv, prevPub, now, today, log, opts = {}) {
  const entries = prevPub?.feed?.entries ?? {}
  const doneKey = opts.catchup ? `morning:catchup:${today}` : `morning:${today}`
  let done = []
  try {
    done = JSON.parse((await kv.get(doneKey)) ?? '[]')
  } catch {
    done = []
  }
  if (!Array.isArray(done)) done = []
  const todo = []
  for (const [k, v] of Object.entries(entries)) {
    if (!k.startsWith(`${today}|`)) continue
    const slug = k.split('|')[1]
    for (const evt of v?.events ?? []) {
      const comp = evt?.competitions?.[0]
      const kickoff = Date.parse(evt?.date)
      if (!evt?.id) continue
      if (opts.force ? String(evt.id) !== String(opts.force) : done.includes(String(evt.id))) continue
      if (comp?.status?.type?.state !== 'pre' || !Number.isFinite(kickoff) || kickoff <= now.getTime()) continue
      todo.push({ slug, evt, comp, kickoff })
    }
  }
  if (!todo.length) return
  todo.sort((a, b) => a.kickoff - b.kickoff)
  const batch = todo.slice(0, MORNING_MAX_PER_PASS)
  // Classements ESPN (24/11, « choc au sommet » / « 1er contre 5e ») : un appel par championnat
  // concerné, mis en cache côté Vercel (api/espn.js mode standings). Échec = message sans classement.
  const standings = new Map()
  const standingsFor = async slug => {
    if (!MORNING_STANDINGS_SLUGS.has(slug)) return null
    if (standings.has(slug)) return standings.get(slug)
    let table = null
    try {
      const r = await fetch(`${VERCEL_ESPN_PROXY}?slug=${slug}&standings=1`, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(6_000),
      })
      if (r.ok) table = (await r.json())?.table ?? null
    } catch (e) {
      log.push(`[morning] standings ${slug} error=${e.message}`)
    }
    standings.set(slug, table)
    return table
  }
  // Tour en jeu (coupes, phases finales européennes) : calendrier ESPN de la compétition, renvoyé avec
  // le tableau des matchs (leagues[0].calendar) ; un appel par compétition concernée, mis en cache.
  const calendars = new Map()
  const calendarFor = async slug => {
    if (!MORNING_ROUND_SLUGS.has(slug)) return null
    if (calendars.has(slug)) return calendars.get(slug)
    let cal = null
    try {
      const r = await fetch(`${VERCEL_ESPN_PROXY}?slug=${slug}&dates=${today}`, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(6_000),
      })
      if (r.ok) cal = (await r.json())?.leagues?.[0]?.calendar ?? null
    } catch (e) {
      log.push(`[morning] calendar ${slug} error=${e.message}`)
    }
    calendars.set(slug, cal)
    return cal
  }
  for (const { slug, evt, comp, kickoff } of batch) {
    const homeC = comp.competitors?.find(c => c.homeAway === 'home')
    const awayC = comp.competitors?.find(c => c.homeAway === 'away')
    const rawHomeTeam = homeC?.team?.shortDisplayName ?? homeC?.team?.displayName ?? ''
    const rawAwayTeam = awayC?.team?.shortDisplayName ?? awayC?.team?.displayName ?? ''
    const homeTeam = t(rawHomeTeam || '?'),
      awayTeam = t(rawAwayTeam || '?')
    const kp = parisParts(new Date(kickoff))
    const table = await standingsFor(slug)
    const rowOf = c => (Array.isArray(table) ? table.find(r => String(r?.team?.id) === String(c?.team?.id)) : null)
    const side = (c, name) => {
      const row = rowOf(c)
      return {
        id: c?.team?.id ?? null,
        name,
        form: c?.form ?? null,
        names: [c?.team?.displayName, c?.team?.shortDisplayName, c?.team?.name].filter(Boolean),
        rank: Number.isFinite(row?.position) ? row.position : undefined,
        points: Number.isFinite(row?.points) ? row.points : undefined,
      }
    }
    const roundLabel = roundFromCalendar(await calendarFor(slug), evt.date)
    const tableRows = Array.isArray(table)
      ? table.map(r => ({
          id: r?.team?.id,
          position: r?.position,
          points: r?.points,
          played: r?.playedGames,
          gd: r?.goalDifference,
          won: r?.won,
          lost: r?.lost,
          name: t(r?.team?.shortName ?? r?.team?.name ?? ''),
          names: [r?.team?.name, r?.team?.shortName].filter(Boolean),
        }))
      : null
    // équipes de cette compétition qui jouent aujourd'hui (un enjeu « passe devant X » n'est sûr que si X ne joue pas)
    const playingToday = new Set()
    for (const e of entries[`${today}|${slug}`]?.events ?? [])
      for (const c of e?.competitions?.[0]?.competitors ?? []) if (c?.team?.id) playingToday.add(String(c.team.id))
    const msg = buildMorningMessage({
      slug,
      utcDate: evt.date,
      hhmm: `${kp.hour}:${kp.minute}`,
      roundLabel,
      table: tableRows,
      playingToday,
      home: side(homeC, homeTeam),
      away: side(awayC, awayTeam),
    })
    // variantes : api/cron-goals.js envoie à chaque abonné celle de l'équipe qu'il suit
    const ok = await notifyVercel(
      env,
      opts.force
        ? `push:morning:test:${evt.id}:${now.getTime()}`
        : opts.catchup
          ? `push:morning:catchup:${evt.id}`
          : `push:morning:${evt.id}`,
      {
        title: msg.home.title,
        body: msg.home.body,
        url: '/',
        tag: `morning-${evt.id}`,
        variants: { home: msg.home, away: msg.away },
      },
      slug,
      { homeTeam, awayTeam, rawHomeTeam, rawAwayTeam, clubsOnly: true, ttl: 3 * 3600 },
      log,
      36 * 3600,
    )
    log.push(`[morning] ${evt.id} ${msg.kind}`)
    if (ok) done.push(String(evt.id))
  }
  if (!opts.force) {
    try {
      await kv.set(doneKey, JSON.stringify(done), { ex: 36 * 3600 })
    } catch {}
  }
  log.push(`[morning] envoyés=${batch.length} restants=${todo.length - batch.length}`)
}

async function publishAll(
  kv,
  prevParsed,
  allEvents,
  allResults,
  finalIds,
  today,
  yesterday,
  now,
  log,
  skippedIdlePairs = 0,
) {
  // Couples « au repos » sautés (voir pairIsIdle dans runOnePass) : leur version
  // publiée reste valable, on continue donc de rafraîchir updatedAt (sinon
  // l'app jugerait le flux périmé et retomberait sur ~20 appels ESPN).
  if (!allEvents?.length && !(allResults ?? []).some(r => r.value?.res?.ok) && !skippedIdlePairs) return
  try {
    const nowMs = now.getTime()
    const prev = prevParsed ?? {}
    // 1. état officiel des matchs (voir api/fifa-live.js, src/utils/serverLiveState.js)
    const live = { ...(prev.live?.events ?? {}) }
    for (const { slug, evt } of allEvents ?? []) {
      const comp = evt?.competitions?.[0]
      const st = comp?.status ?? evt?.status
      if (!evt?.id || !st) continue
      const homeC = comp?.competitors?.find(c => c.homeAway === 'home')
      const awayC = comp?.competitors?.find(c => c.homeAway === 'away')
      // Cote d'avant-match (19/11) : relevée tant que le match n'a pas commencé, puis GARDÉE telle
      // quelle (`po`, 3 cotes décimales domicile/nul/extérieur) — toutes les apps font repartir le
      // direct de ce même chiffre, même ouvertes après le coup d'envoi. Aucun appel en plus : la
      // donnée est dans le scoreboard déjà téléchargé ; publiée avec le reste (pas d'écriture en plus).
      let po = live[String(evt.id)]?.po ?? null
      if ((st.type?.state ?? null) === 'pre') {
        const o = extractPregameOddsFromComp(comp)
        if (o) po = [o.decimal.home, o.decimal.draw, o.decimal.away].map(x => Math.round(x * 100) / 100)
      }
      live[String(evt.id)] = {
        slug,
        state: st.type?.state ?? null,
        status: st.type?.name ?? null,
        clock: st.displayClock ?? null,
        period: st.period ?? null,
        home: homeC?.score != null ? Number(homeC.score) : null,
        away: awayC?.score != null ? Number(awayC.score) : null,
        final: finalIds.has(evt.id) || finalIds.has(String(evt.id)),
        seenAt: nowMs,
        ...(po ? { po } : {}),
      }
    }
    for (const [id, e] of Object.entries(live)) if (!e || nowMs - (e.seenAt ?? 0) > PUB_LIVE_KEEP_MS) delete live[id]
    // 2. matchs du jour et de la veille (voir api/espn.js mode feed, useTodayMatches.js)
    const keep = new Set([today, yesterday])
    const feed = {}
    for (const [k, v] of Object.entries(prev.feed?.entries ?? {})) if (keep.has(k.split('|')[0])) feed[k] = v
    for (const r of allResults ?? []) {
      if (r.status !== 'fulfilled' || !r.value?.res?.ok) continue
      const { pair, res } = r.value
      feed[`${pair.date}|${pair.slug}`] = { at: nowMs, events: (res.events ?? []).map(compactScoreboardEvent) }
    }
    const sig = fnv1a(pubSignature(live, feed))
    if (sig === prev.sig && nowMs - (prev.updatedAt ?? 0) < PUB_REFRESH_MS) return
    await kv.set(
      PUB_ALL_KEY,
      JSON.stringify({
        updatedAt: nowMs,
        sig,
        live: { events: live },
        feed: { dates: [today, yesterday], entries: feed },
      }),
      { ex: 36 * 3600 },
    )
  } catch (e) {
    log.push(`[pub:all] error=${e.message}`)
  }
}

async function runOnePass(env) {
  const kv = env._kv
  const log = []
  const now = new Date()
  const today = dateStr(now)
  const yesterday = dateStr(new Date(now - 86_400_000))

  const emptyDayKey = 'cron:emptyDay'
  const nextCheckKey = 'cron:nextCheck'
  // ⚠️ AJOUT (question utilisateur : "5min avant le match, t'es sûr qu'y'aura
  // aucun problème ?") : abaissé de 90min à 5min après vérification — tant
  // qu'un match est encore STATUS_SCHEDULED, rien de détectable ne peut se
  // produire (aucun but/carton/mi-temps possible avant le coup d'envoi), la
  // SEULE chose qui compte est le changement de statut au moment même du
  // coup d'envoi. Aucune notif "match dans X minutes" n'existe dans le code
  // qui dépendrait d'un polling en avance (la notif liée au coup d'envoi se
  // déclenche seulement une fois le statut réellement passé à LIVE, voir
  // dédup koKey plus bas). Les 90min de polling 1x/min AVANT le coup d'envoi
  // ne servaient donc à rien fonctionnellement — juste une marge large et
  // jamais justifiée précisément. Avec 5min, le coup d'envoi reste détecté à
  // la minute près comme avant (on repasse en 1x/min bien avant qu'il ait
  // lieu), seul le polling inutile des ~85min précédentes disparaît.
  const NEXT_CHECK_BUFFER_MS = 5 * 60 * 1000
  const NEXT_CHECK_MAX_MS = 25 * 60 * 1000
  // ⚠️ AJOUT (question utilisateur : "pourquoi revérifier toutes les 20min si
  // on sait déjà qu'il n'y a aucun match aujourd'hui ?") : emptyDayKey ne
  // s'arme QUE quand le scoreboard ESPN vient de confirmer, À L'INSTANT, zéro
  // match programmé aujourd'hui pour TOUTES les compétitions couvertes (voir
  // armement plus bas) — pas juste "rien en direct". Le seul scénario où 20min
  // protégeait vraiment quelque chose : un match ajouté au calendrier APRÈS
  // cette vérification pour AUJOURD'HUI MÊME — en football pro, une pratique
  // quasi inexistante (aucune compétition n'ajoute une rencontre le jour même
  // sans préavis d'au moins plusieurs heures, souvent des semaines). 20min
  // était donc une prudence largement disproportionnée par rapport au risque
  // réel, payée par un aller-retour ESPN + une réécriture Redis à CHAQUE
  // fenêtre, 24h/24, y compris pendant les longues coupures (trêve estivale,
  // entre 2 Coupes du Monde...). 3h : toujours réactif dans la même journée
  // pour le cas extrême d'un ajout de dernière minute, mais ~9x moins de
  // vérifications qu'avant — gros gain pendant les périodes creuses, aucun
  // effet sur la détection live elle-même (cron:liveIds, voir garde-fou
  // juste en dessous, prime de toute façon toujours sur cette optimisation).
  // ⚠️ RACCOURCI 3h → 30min (13/10, constat utilisateur : notifs reçues "1h,
  // 2h, 3h après le match", en 2 vagues, sur 3-4 matchs à la fois — diagnostic
  // via /api/debug-push?match=<eventId ESPN> sur un cas précis, Atalanta-
  // Venezia : baseline (1ère observation du Worker) DÉJÀ à STATUS_FULL_TIME
  // 3-1, suivie 1min après d'un carton rouge + FT confirmé — coup d'envoi et
  // les 4 buts jamais vus, donc jamais notifiés). Le raisonnement d'origine
  // ci-dessus ("aucune compétition n'ajoute une rencontre le jour même") était
  // juste pour le calendrier RÉEL, mais confondait "le match n'existe pas
  // encore dans la réalité" avec "ESPN n'a pas encore exposé ce match déjà
  // programmé via CET endpoint précis à CET instant" — un vrai décalage de
  // publication côté API (constaté, pas supposé : impossible pour un match de
  // Serie A d'être ajouté au calendrier le jour même dans la vraie vie, donc
  // le scoreboard ESPN était simplement vide pour `ita.1` au moment où
  // emptyDayKey s'est armé, avant qu'ESPN ne finisse de publier la journée).
  // Une fois armé, ce blackout de 3h n'a AUCUN garde-fou pour se réveiller si
  // ESPN publie un nouveau match EN COURS de blackout (contrairement à
  // nextCheckKey, qui lui connaît déjà un coup d'envoi et se cale dessus) —
  // un match programmé puis joué entièrement DANS cette fenêtre de 3h est
  // invisible à 100% du coup d'envoi jusqu'à la réouverture, expliquant à la
  // fois "rien pendant le match" ET "plusieurs matchs d'un coup" (un seul
  // flag `cron:emptyDay`, partagé par TOUTES les compétitions, donc TOUTES
  // également aveugles pendant la même fenêtre). Compromis assumé : 30min
  // borne le pire cas à 6x moins qu'avant (au lieu de 3h), au prix de plus de
  // vérifications pendant les VRAIES périodes creuses (nuit, entre journées de
  // championnat) — un sujet déjà sensible sur ce projet (plusieurs incidents
  // de quota Upstash/Turso documentés dans CLAUDE.md) mais la fiabilité des
  // notifs prime, demande explicite de l'utilisateur après ce diagnostic.
  const EMPTY_DAY_TTL = 30 * 60
  // ⚠️ AJOUT (13/10, même diagnostic Atalanta-Venezia que le raccourci
  // 3h→30min ci-dessus — remarque utilisateur, après coup, en voyant les
  // cards Accueil déjà affichées 7-30 jours à l'avance : "comment le Worker
  // peut-il voir zéro match si l'app elle-même le montre déjà d'avance ?").
  // Réponse honnête trouvée en relisant ce fichier : ce n'est pas que le
  // Worker regarde une fenêtre de dates différente de celle de l'app (les
  // deux interrogent bien le même scoreboard ESPN pour LE MÊME jour) — c'est
  // qu'une requête "aujourd'hui" en direct (jamais mise en cache, ni côté
  // front ni côté Worker, voir scoreboardChunkTtl/api/espn.js) peut
  // légitimement renvoyer 0 événement à un instant T précis (ex. juste après
  // minuit, avant qu'ESPN n'ait fini de publier la journée) puis un résultat
  // correct quelques minutes plus tard — un simple décalage de publication
  // ponctuel, pas une vraie absence de match. L'app, elle, montre la bonne
  // donnée dès qu'UN SEUL chargement (n'importe quand dans la journée, par
  // n'importe quel visiteur) tombe après ce décalage — ce qui arrive presque
  // toujours, vu le volume de visites, contrairement au Worker qui ne fait
  // QU'UNE SEULE vérification par minute et peut donc, par malchance, tomber
  // pile sur l'instant creux. Or `noMatchFlags` (le mécanisme PAR SLUG, plus
  // bas) a déjà une protection exactement pour ce cas — double confirmation
  // avant d'armer un vrai skip, suite à un incident similaire (Angleterre-
  // Argentine, voir son historique) — mais `emptyDayKey` (le blackout GLOBAL,
  // qui coupe TOUS les slugs à la fois) n'avait jamais reçu la même
  // protection : il s'armait sur la base d'UNE SEULE passe à 0 événement,
  // sans aucune 2e confirmation. Corrigé en appliquant le même principe :
  // `emptyDayPendingKey` mémorise une 1ère passe vide (TTL court, 3min, même
  // valeur que NO_MATCH_PENDING_TTL plus bas) sans armer le blackout — ce
  // n'est QUE si la MÊME vérification globale retombe à 0 événement à la
  // passe suivante (pending déjà posé, donc à au plus 1min d'écart) que le
  // vrai blackout de 30min s'arme. Un décalage de publication isolé d'une
  // seule minute (le cas visé ici) ne peut donc plus jamais déclencher de
  // blackout à lui seul.
  const emptyDayPendingKey = 'cron:emptyDayPending'
  const EMPTY_DAY_PENDING_TTL = 3 * 60

  // Garde-fou (audit bug notifs groupées) : si on suit encore un match vu
  // live sans confirmation de fin (cron:liveIds non vide), on ignore les 2
  // clés de skip ci-dessous même si l'une d'elles était déjà armée — un
  // match en cours qu'on connaît prime toujours sur une optimisation "aucun
  // match" potentiellement erronée.
  //
  // ⚠️ AJOUT (question utilisateur : "1,4M/500K commandes Upstash ce mois-ci,
  // c'est lié aux compos ?") : ces 2 branches de skip sont de très loin le cas
  // le plus fréquent (la grande majorité des minutes d'une journée sans match
  // en direct/imminent) — avant ce fix, chacune renvoyait un log NON VIDE, et
  // handlePass() persiste TOUJOURS en Redis (rpush+ltrim+expire, 3 commandes)
  // dès que log.length > 0. Résultat concret : ~3 commandes Redis gaspillées
  // CHAQUE MINUTE, 24h/24, 7j/7, rien que pour re-répéter en boucle "rien à
  // faire" dans un historique de debug (/api/debug-push) que personne ne
  // consulte en temps normal — jusqu'à ~130-190K commandes/mois pour zéro
  // valeur (aucune logique de notif/détection live ne lit logHistory). Log
  // vide ici : plus aucune écriture Redis pour ce cas 100% routinier — le
  // comportement de skip lui-même (fetch ESPN sauté) est totalement inchangé,
  // seul le log persistant de la raison disparaît.
  // ⚠️ AJOUT (question utilisateur : "pourquoi ça coûte encore des milliers de
  // commandes des jours ENTIERS sans le moindre match ?") : emptyDayKey et
  // nextCheckKey étaient lus par 2 commandes GET séparées, CHAQUE minute où
  // aucun match n'est suivi (donc la quasi-totalité des minutes d'un jour
  // sans match) — un MGET groupé les lit en 1 SEULE commande Redis (même
  // principe que le pré-filtre finalDone plus haut/api/fifa-live.js), sans
  // changer la moindre décision : skip immédiat si emptyDayKey posé, sinon
  // skip jusqu'à nextCheckKey si encore valide — comportement identique.
  // ⚠️ AJOUT (question utilisateur : "86K commandes/mois rien que pour ce
  // check, c'est beaucoup sur 500K") puis RETIRÉ LE MÊME JOUR (voir le bloc
  // juste en dessous) : une 1ère version de cette optimisation fusionnait ce
  // check avec le mget ci-dessus via un flag dérivé (`cron:anyLive`) — abandon-
  // née, elle a causé un vrai bug de désync (blackout de plusieurs heures,
  // voir l'historique détaillé dans CLAUDE.md du 10/10). `cron:liveIds` (le
  // vrai Set) reste la SEULE source consultée pour ce check, via un
  // `scard` direct — 1 commande de plus par passe, coût accepté pour ne
  // plus jamais risquer cette classe de bug.
  // ⚠️ BUG CRITIQUE CORRIGÉ (constat utilisateur, 10/10 : "coup d'envoi reçu
  // normalement pour 3 matchs, mais plus rien pendant les buts, et tout
  // arrive d'un coup quelques dizaines de minutes après la fin des matchs")
  // — reproduit sur les vrais logs du 09/10 : Dortmund-Werder Brême ET
  // Lens-Lyon montrent chacun un trou total de PILE ~2h (aucune ligne, pas
  // même une transition mi-temps/reprise, qui se logue pourtant toujours
  // sans condition) entre leur coup d'envoi et leur rattrapage d'un coup
  // (4 buts + FT loggés à la MÊME milliseconde pour Dortmund). Root cause :
  // ce garde-fou utilisait `cron:anyLive`, un simple FLAG dérivé écrit UNE
  // SEULE FOIS en fin de passe complète (voir le pipeline plus bas) — alors
  // que la vraie source de vérité, `cron:liveIds` (Set), est mise à jour en
  // TEMPS RÉEL à chaque match via sadd/srem (voir stayTrackedAsLive plus
  // bas), dans un appel séparé et déjà logué en cas d'erreur. Si l'écriture
  // groupée de `cron:anyLive` en fin de passe échoue pour une raison
  // quelconque (ex. un aléa Turso transitoire — ce fichier vient d'être
  // migré le 01/10, ce chemin n'a jamais été vérifié contre une vraie base)
  // — son `catch {}` est totalement SILENCIEUX, aucune trace dans les logs —
  // `cron:anyLive` reste alors à sa valeur précédente (souvent "rien n'est
  // en direct", si c'était le cas juste avant le coup d'envoi) MÊME SI
  // `cron:liveIds` contient bien le match qui vient de démarrer. La passe
  // suivante lit alors `trackingLiveAtStart === 0` à tort, et si
  // `emptyDayKey`/`nextCheckKey` étaient déjà armés depuis avant (légitime,
  // avant que le match ne démarre), le garde-fou renvoie un early-return
  // TOTAL (`{events:0, log:[], quiet:true}`) — qui ne vérifie JAMAIS
  // `cron:liveIds` lui-même (ce check n'existe que PLUS BAS dans la
  // fonction, jamais atteint ici) — pour TOUTE la durée du TTL déjà armé
  // (jusqu'à 3h), expliquant le trou total observé. Corrigé : `cron:anyLive`
  // entièrement retiré (plus de 2e source de vérité pouvant désynchroniser)
  // — ce garde-fou consulte désormais directement `scard('cron:liveIds')`,
  // la même source déjà utilisée plus bas dans ce fichier pour la décision
  // d'armement (stillTrackingLive) — un seul endroit, toujours à jour, ne
  // peut plus jamais se désynchroniser de lui-même. Coût : 1 commande de
  // plus par passe (scard séparé du mget restant) — négligeable face à un
  // bug qui pouvait couper toute notif pendant des heures.
  let trackingLiveAtStart
  let knownEmpty = false
  let skipUntil = null
  // Lu ici, dans le même mget que le reste (voir emptyDayPendingKey plus
  // haut) : la décision d'armer emptyDayKey (double confirmation) a besoin
  // de savoir si une 1ère passe vide a déjà été vue, AVANT même de refaire le
  // fetch de cette passe — 0 sous-requête en plus, même principe que le
  // reste de ce mget groupé.
  let emptyPendingAtStart = null
  // Voir "cron:liveSlugs" plus bas (audit CPU, "Exceeded CPU Limit" en prod
  // confirmé via npm run tail) — lu ici, dans le MÊME mget que le reste
  // (aucune sous-requête en plus), même si ce chemin fait un early-return :
  // coût négligeable, évite un aller-retour Redis séparé plus bas.
  let rawLiveSlugs = null
  let rawPubAll = null // publication précédente (voir publishAll), lue dans le mget existant : 0 sous-requête en plus
  let rawWarmPlan = null // plan de préchauffage classement/buteurs (voir warmLiveCompetitions), même mget
  // ⚠️ BUG CRITIQUE CORRIGÉ (14/10, même soirée que le fix hotSlugs/
  // noMatchFlags/runOnePass try-catch ci-dessus/plus bas — nouveau trou de
  // 69min, 17:24→18:33, confirmé par /api/debug-push : zéro ligne de log
  // nulle part, pas même la transition "mi-temps" qui se logue pourtant
  // SANS AUCUNE CONDITION dès qu'elle est détectée — donc `runOnePass`
  // n'a jamais pu atteindre cette ligne pendant tout ce temps, ce qui ne
  // peut arriver que via LE garde-fou ci-dessous). Avant ce fix, un
  // `catch {}` totalement silencieux laissait `trackingLiveAtStart` à sa
  // valeur initiale (0, "rien n'est en direct") si `kv.scard` levait une
  // exception — EXACTEMENT la même famille de bug déjà corrigée une fois
  // pour `cron:anyLive` (voir le commentaire détaillé juste au-dessus) :
  // une erreur Turso PONCTUELLE sur CETTE seule commande (appelée à CHAQUE
  // passe, donc statistiquement vouée à échouer tôt ou tard) se traduit en
  // "aucun match en cours" plutôt qu'en "je ne sais pas" — si emptyDayKey/
  // nextCheckKey étaient malheureusement déjà armés depuis avant le coup
  // d'envoi (cas normal : rien n'était en direct juste avant), ça suffit à
  // déclencher l'early-return total de la ligne juste en dessous, qui elle
  // ne revérifie JAMAIS cron:liveIds directement. Corrigé : sur erreur, on
  // ne sait PAS si un match est en cours — traiter ça comme "peut-être" (1,
  // pas 0) plutôt que comme une confirmation "non" coûte au pire un fetch
  // ESPN de plus cette passe, contre le risque d'un blackout de plusieurs
  // dizaines de minutes à chaque fois que ça arrive. L'erreur est aussi
  // maintenant loggée (plus un silence total) — si ça se reproduit, la
  // prochaine ligne `[cron:liveIds:scard] error=...` dans un futur
  // /api/debug-push confirmera (ou infirmera) cette cause précise.
  try {
    trackingLiveAtStart = (await kv.scard('cron:liveIds')) > 0 ? 1 : 0
  } catch (e) {
    trackingLiveAtStart = 1
    log.push(`[cron:liveIds:scard] error=${e.message}`)
  }
  try {
    const [rawEmpty, rawNextCheck, rawSlugs, rawEmptyPending, rawPub, rawWarm] = await kv.mget(
      emptyDayKey,
      nextCheckKey,
      'cron:liveSlugs',
      emptyDayPendingKey,
      PUB_ALL_KEY,
      WARM_PLAN_KEY,
    )
    rawPubAll = rawPub
    rawWarmPlan = rawWarm
    knownEmpty = !!rawEmpty
    skipUntil = rawNextCheck
    emptyPendingAtStart = rawEmptyPending
    rawLiveSlugs = rawSlugs
  } catch {}

  // 25/11 (bug : rappel du matin jamais reçu) : pendant la fenêtre du rappel (10:00-10:29, heure de
  // Paris), on ne saute AUCUNE passe — sinon un « blackout » de 25 min (nextCheck) pouvait ne laisser
  // passer qu'une ou deux passes dans la fenêtre, et seuls les premiers matchs du jour étaient traités.
  const inMorningWindow = (() => {
    const pp = parisParts(now)
    return (Number(pp.hour) === 10 || isMorningCatchup(today, pp.hour)) && Number(pp.minute) < 30
  })()
  if (trackingLiveAtStart === 0 && !inMorningWindow) {
    if (knownEmpty) {
      return { events: 0, log: [], quiet: true, warmPlan: safeJsonParse(rawWarmPlan, null) }
    }
    if (skipUntil && Number(skipUntil) > now.getTime()) {
      return { events: 0, log: [], quiet: true, warmPlan: safeJsonParse(rawWarmPlan, null) }
    }
  }

  // ⚠️ AJOUT (retour utilisateur : "35 fetchs ESPN par minute pour TOUTES les
  // compétitions suivies, même celles sans le moindre match aujourd'hui, c'est
  // beaucoup trop") : avant ce fix, les 17 compétitions × 2 (today+yesterday)
  // étaient interrogées à CHAQUE passe sans exception — alors qu'en pratique
  // les 6 grands championnats jouent rarement tous le même jour (calendriers
  // décalés vendredi→lundi), et les coupes/compétitions européennes ne jouent
  // que sur leurs jours de coupe d'Europe. Un jour normal, souvent seulement
  // 2-4 des 17 slugs ont un vrai match ce jour précis.
  // Dès qu'un slug+date est CONFIRMÉ vide par ESPN (evts.length===0 ET fetch
  // réussi — voir fetchEspnEvents ci-dessus, un échec réseau n'est PAS un
  // "vide confirmé"), on le mémorise en cache — les passes suivantes, pour ce
  // même jour, sautent carrément ce fetch. La clé inclut la date : elle
  // s'auto-invalide chaque jour, la TTL (20h) n'est qu'une sécurité en plus.
  // ⚠️ DOUBLE CONFIRMATION (relecture avant déploiement — même risque que le
  // bug historique emptyDayKey/cron:liveIds documenté plus bas dans ce fichier,
  // incident Angleterre-Argentine : un GLITCH ESPN ponctuel — réponse 200 mais
  // events vide alors qu'un match est bien en cours — sur UNE SEULE passe
  // aurait figé "aucun match" pendant 20h pour ce slug, coupant toute
  // notif/détection pour un vrai match en cours). Donc : 1ère passe vide →
  // simple marqueur "pending" (TTL 3min, survit à une passe ratée/lente) ; ce
  // n'est QUE si la MÊME date+slug est retrouvée vide à une 2e passe (avec un
  // pending déjà posé) que le skip réel (20h) s'arme. Un glitch isolé d'une
  // seule minute ne peut donc plus jamais couper un slug pour le reste du
  // jour — il faut 2 confirmations consécutives.
  // Lecture : 1 seul mget groupé (68 clés — flag + pending par slug/date —
  // toujours 1 seule sous-requête, même principe que finalDone plus bas).
  // Écriture : 1 seul pipeline groupé en fin de fetch. Gain concret un jour
  // normal : ~34 fetchs ESPN/minute → ~4-8 (après la 2e minute de la journée).
  const NO_MATCH_TTL = 20 * 3600
  // Voir SPARSE_INTL_SLUGS plus haut : les compétitions internationales
  // sporadiques peuvent publier leur calendrier du jour en retard — un
  // faux-positif "aucun match" n'y bloque la détection que 2h au lieu de 20h.
  const NO_MATCH_TTL_SPARSE = 2 * 3600
  const NO_MATCH_PENDING_TTL = 3 * 60
  const slugDatePairs = ESPN_SLUGS.flatMap(slug => [
    { slug, date: today, key: `noMatch:${slug}:${today}`, pendingKey: `noMatchPending:${slug}:${today}` },
    { slug, date: yesterday, key: `noMatch:${slug}:${yesterday}`, pendingKey: `noMatchPending:${slug}:${yesterday}` },
  ])
  let noMatchFlags = new Set()
  let noMatchPending = new Set()
  try {
    const flatKeys = slugDatePairs.flatMap(p => [p.key, p.pendingKey])
    const flags = await kv.mget(...flatKeys)
    slugDatePairs.forEach((p, i) => {
      if (flags[i * 2]) noMatchFlags.add(p.key)
      if (flags[i * 2 + 1]) noMatchPending.add(p.pendingKey)
    })
  } catch {}

  // ⚠️ AJOUT (28/08, "Exceeded CPU Limit" confirmé en prod via npm run tail —
  // limite RÉELLE de calcul du plan gratuit, 10ms/exécution, complètement
  // différente du plafond de 50 sous-requêtes vu plus haut) : même une fois
  // le fetch ESPN sauté par noMatchFlags, TOUS les slugs restants (souvent
  // 10-15+ un jour de match, la plupart sans rien en direct) étaient quand
  // même fetchés ET parsés (JSON.parse) à CHAQUE minute — ce parsing est du
  // vrai calcul CPU (contrairement au réseau, gratuit sur Cloudflare), et
  // s'additionne vite avec plusieurs championnats actifs en même temps.
  // Distinction : un championnat qui a VRAIMENT un match en cours (ou une fin
  // pas encore confirmée) reste vérifié CHAQUE minute, sans exception — voir
  // hotSlugs/cron:liveSlugs plus bas dans ce fichier, alimenté à la fin de
  // CHAQUE passe complète. Les championnats SANS rien en cours (aucun match
  // aujourd'hui, ou match pas encore commencé/déjà fini) alternent 1 minute
  // sur 2 — répartis en 2 groupes fixes selon la position du slug dans
  // ESPN_SLUGS (déterministe, aucun état Redis supplémentaire nécessaire).
  // Contrepartie : un match qui démarre PENDANT la minute "off" de son
  // championnat peut avoir jusqu'à 1min de retard sur le tout premier coup
  // d'envoi détecté (rattrapé dès la minute suivante, puis ce championnat
  // devient "hot" et n'est plus jamais ralenti tant qu'il a un match actif) —
  // largement préférable à zéro notif pendant des heures.
  let hotSlugs = new Set()
  try {
    hotSlugs = new Set(JSON.parse(rawLiveSlugs) ?? [])
  } catch {}
  const coldMinuteParity = now.getMinutes() % 2
  const isColdSlugActiveThisMinute = slug => ESPN_SLUGS.indexOf(slug) % 2 === coldMinuteParity

  // ⚠️ BUG CRITIQUE CORRIGÉ (constat utilisateur, 05/10 : "aucune notif
  // pendant les matchs, et 2h après je reçois seulement la notif de fin de
  // match" — déclenché, selon l'utilisateur, un jour où 4 matchs tournaient
  // en même temps) : l'ordre des 2 checks ci-dessous était inversé par
  // rapport à l'intention. noMatchFlags.has(p.key) était vérifié EN PREMIER
  // et bloquait le fetch à 100%, même si hotSlugs.has(p.slug) était vrai —
  // alors que le commentaire plus haut dans ce fichier (EMPTY_DAY_TTL/
  // skipUntil) énonce explicitement le principe inverse : "un match en cours
  // qu'on connaît prime toujours sur une optimisation 'aucun match'
  // potentiellement erronée". Pire : un VRAI deadlock. Si un slug+date se
  // fait flagger noMatch (2 passes consécutives "0 event" — typiquement tôt
  // le jour même, avant que ESPN publie les events du jour), et qu'un match
  // démarre PLUS TARD ce même jour sur ce même slug, hotSlugs ne peut pas
  // encore le savoir (hotSlugsThisPass n'est alimenté QUE par les matchs
  // trouvés dans `allEvents`, qui lui-même ne contient QUE ce qui a été
  // fetché — exactement ce que noMatchFlags empêchait). Le seul moyen de
  // DÉCOUVRIR que ce slug a un match live était bloqué par le flag censé
  // n'agir que sur un jour VRAIMENT vide — un match de championnat (plusieurs
  // rencontres sous le même slug, ex. "uefa.champions" un soir de phase de
  // ligue) resterait alors TOTALEMENT invisible (buts/cartons/fin — rien)
  // jusqu'à expiration du TTL (20h, ou 2h pour une compétition sporadique) —
  // collant exactement au symptôme "rien pendant le match, notif de fin
  // reçue bien plus tard" une fois le TTL enfin écoulé et le match retrouvé
  // déjà FINAL au 1er fetch suivant.
  // Corrigé en 2 temps : (1) hotSlugs passe EN PREMIER — un slug déjà connu
  // comme "a un match live/pas-confirmé-fini" ne peut plus JAMAIS être
  // bloqué par noMatchFlags, quel que soit son état. (2) Pour casser le
  // deadlock initial (avant que hotSlugs ait eu la moindre chance d'exister
  // pour CE match précis) : noMatchFlags ne bloque plus le fetch à 100%,
  // seulement 9 minutes sur 10 (NOMATCH_PROBE_EVERY_N_MIN) — perd une partie
  // de l'économie CPU visée par ce flag sur un jour VRAIMENT vide, mais
  // garantit qu'un nouveau match est redécouvert en au PLUS 10 minutes au
  // lieu d'être invisible pour le reste du TTL.
  // ⚠️ RESSERRÉ 10 → 2 (05/10, suite du même incident — l'utilisateur précise
  // après les 4 fixes précédents : "les autres notifs sont apparus après mais
  // deja de base y'avait 10min de retard au moins", sur un soir à 7 matchs de
  // Ligue des Nations démarrant tous à la même minute). Root cause de ce
  // retard-ci, DIFFÉRENTE des 4 fixes précédents (qui corrigeaient des pertes/
  // blocages, pas un simple délai systématique) : les 7 matchs partagent le
  // MÊME slug ESPN (`uefa.nations`) — un seul fetch groupé ramène les 7
  // d'un coup, donc aucune raison structurelle qu'ils arrivent étalés. Mais
  // `uefa.nations:today` a très probablement été flaggé `noMatch` plus tôt
  // dans la journée (scoreboard ESPN encore vide avant que les 7 matchs n'y
  // apparaissent, heures avant le coup d'envoi) — une fois ce flag posé,
  // CE mécanisme-ci (probe 1 minute sur N) est le SEUL point qui décide à
  // quelle vitesse le Worker redécouvre que ce slug a maintenant des matchs :
  // avec N=10, le pire cas est un délai de 10 minutes complètes avant la
  // toute première détection (KO compris) — exactement le "10min de retard
  // au moins" rapporté, pour TOUS les matchs de ce slug à la fois (pas un
  // sous-ensemble). Resserré à 2 : pire cas ramené à 2min. Coût accepté :
  // les slugs noMatch-flaggés (la quasi-totalité du temps pour les
  // compétitions sporadiques, hors jour de match) passent de "fetché 1 minute
  // sur 10" à "1 minute sur 2" — mais ce fetch supplémentaire ne coûte PAS de
  // sous-requêtes Cloudflare en plus : il rejoint simplement le même appel
  // Vercel déjà groupé par date (voir fetchEspnEventsBatch, au plus 2 appels/
  // minute QUEL QUE SOIT le nombre de slugs dans le groupe) — seul le travail
  // CÔTÉ VERCEL (1 fetch ESPN de plus par slug concerné, déjà parallélisé via
  // Promise.allSettled dans api/espn.js) augmente légèrement, pas le budget
  // de 50 sous-requêtes/exécution du Worker qui avait motivé le fix précédent
  // (4e bug du jour). Combiné à ce fix (writePipe fusionné en 1 sous-requête/
  // match au lieu de 2-3), ce resserrement ne risque pas de recréer le
  // dépassement de budget qu'il visait justement à corriger.
  const NOMATCH_PROBE_EVERY_N_MIN = 2
  // ⚠️ ÉCONOMIE (08/11, quota Vercel « Fluid Active CPU » du plan Hobby à
  // 3h39/4h sur 30 jours glissants — au-delà Vercel met le projet en pause) :
  // /api/espn = ~65 % du CPU Vercel, dont l'essentiel vient de CE Worker
  // (21K appels ESPN en 12 h). Un couple slug+date dont la dernière version
  // publiée (pub:all, déjà lu en début de passe : 0 sous-requête en plus) ne
  // contient QUE des matchs pas encore proches du coup d'envoi (> 10 min) ou
  // terminés depuis longtemps (coup d'envoi > 3 h) n'a rien à apprendre
  // chaque minute → il n'est plus interrogé que 2 minutes sur 30 (les deux
  // parités, pour garder la couverture complète qui arme le mode repos plus
  // bas) ou si sa version publiée a plus d'1 h. Jamais sauté : slug en direct
  // (hotSlugs), couple sans version publiée, liste vide (logique noMatch
  // inchangée), match au statut inattendu, coup d'envoi passé mais pas encore
  // « post », match fini depuis moins de 3 h (confirmation de fin + retours
  // en arrière). Les couples sautés gardent leur dernière version dans pub:all.
  const prevPub = safeJsonParse(rawPubAll, null)
  const prevFeedEntries = prevPub?.feed?.entries ?? {}
  const nowMsPairs = now.getTime()
  // 09/11 : 2 minutes sur 30 (avant 2 sur 15) — demande utilisateur, une vérification toutes les
  // 30 min suffit pour un horaire modifié ; à 10 min du coup d'envoi, le couple n'est plus « au repos ».
  const idleRefreshMinute = now.getMinutes() % 30 < 2
  // 09/11 (demande utilisateur : un match en retard dans l'app à cause d'un horaire avancé au
  // dernier moment, « il faut que ça n'arrive jamais ») : un couple dont un match `pre`
  // commence dans moins de 3 h n'est JAMAIS « au repos » → interrogé toutes les 2 min comme
  // avant l'économie (rotation de parité), donc un horaire avancé le jour même est vu en 2 min
  // au plus. Au repos seulement : matchs à plus de 3 h, ou finis depuis plus de 3 h.
  const pairIsIdle = p => {
    const entry = prevFeedEntries[`${p.date}|${p.slug}`]
    if (!entry || !Array.isArray(entry.events) || entry.events.length === 0) return false
    if (nowMsPairs - (entry.at ?? 0) > 60 * 60_000) return false
    return entry.events.every(e => {
      const ko = Date.parse(e?.date)
      const state = e?.competitions?.[0]?.status?.type?.state
      if (!Number.isFinite(ko)) return false
      if (state === 'pre') return ko > nowMsPairs + 3 * 3600_000
      if (state === 'post') return ko < nowMsPairs - 3 * 3600_000
      return false
    })
  }
  let skippedIdlePairs = 0
  const pairsToFetch = slugDatePairs.filter(p => {
    if (hotSlugs.has(p.slug)) return true
    if (noMatchFlags.has(p.key)) return now.getMinutes() % NOMATCH_PROBE_EVERY_N_MIN === 0
    if (!isColdSlugActiveThisMinute(p.slug)) return false
    if (!idleRefreshMinute && pairIsIdle(p)) {
      skippedIdlePairs++
      return false
    }
    return true
  })
  // Voir fetchEspnEventsBatch (plus haut) : regroupe tous les pairsToFetch
  // par date (today/yesterday, au plus 2 groupes) en au plus 2 appels Vercel
  // au lieu d'un par slug — `.map(v => ({status:'fulfilled', value:v}))`
  // pour garder EXACTEMENT la même forme que l'ancien Promise.allSettled,
  // aucun changement nécessaire dans la boucle de traitement ci-dessous.
  const allResults = (await fetchEspnEventsBatch(pairsToFetch, log, env)).map(v => ({ status: 'fulfilled', value: v }))

  const allEvents = []
  const newlyEmptyKeys = [] // 2e confirmation consécutive → skip réel (20h, ou 2h si sporadique)
  const newlyPendingKeys = [] // 1ère confirmation seulement → juste marquer, pas encore skip
  for (const r of allResults) {
    if (r.status !== 'fulfilled') continue
    const { pair, res } = r.value
    if (res.ok && res.events.length === 0) {
      if (noMatchPending.has(pair.pendingKey))
        newlyEmptyKeys.push({ key: pair.key, sparse: SPARSE_INTL_SLUGS.has(pair.slug) })
      else newlyPendingKeys.push(pair.pendingKey)
    } else {
      for (const evt of res.events) allEvents.push({ slug: pair.slug, evt })
    }
  }

  // ⚠️ AJOUT (28/08, demande utilisateur : "si on dépasse la limite, que ça
  // bouchonne pas tout, faut laisser passer les autres") : allEvents était
  // toujours traité dans le MÊME ordre fixe (ESPN_SLUGS, toujours les mêmes
  // compétitions en tête) — si jamais le plafond de 50 sous-requêtes finit
  // par être atteint en cours de passe (résiduel possible malgré les
  // garde-fous ci-dessus, voir FINAL_SAFE_THRESHOLD), ce sont TOUJOURS les
  // mêmes matchs (les derniers de
  // la liste) qui se retrouvent pénalisés, minute après minute. Rotation
  // simple et déterministe (basée sur l'horloge, pas de random) : le point de
  // départ change chaque minute, donc un match désavantagé une minute a de
  // bonnes chances d'être traité en premier la minute suivante — sur la
  // durée, aucune compétition n'est structurellement toujours la dernière
  // servie. Chaque match reste traité dans son propre try/catch (voir plus
  // bas, `ERREUR match ignoré`) : un plafond atteint sur un match n'empêche
  // déjà PAS les autres déjà traités avant lui d'avoir été notifiés
  // normalement cette même passe — cette rotation ne fait qu'assurer que ce
  // ne sont pas toujours les mêmes qui passent en dernier.
  if (allEvents.length > 1) {
    const offset = Math.floor(Date.now() / 60_000) % allEvents.length
    allEvents.push(...allEvents.splice(0, offset))
  }
  if (newlyEmptyKeys.length > 0 || newlyPendingKeys.length > 0) {
    try {
      let flagPipe = kv.pipeline()
      for (const { key, sparse } of newlyEmptyKeys)
        flagPipe = flagPipe.set(key, '1', { ex: sparse ? NO_MATCH_TTL_SPARSE : NO_MATCH_TTL })
      for (const k of newlyPendingKeys) flagPipe = flagPipe.set(k, '1', { ex: NO_MATCH_PENDING_TTL })
      await flagPipe.exec()
    } catch {}
  }

  const espnFetchFailed = log.some(l => /^\[espn:.*\] error=/.test(l))
  // ⚠️ Armement des 2 optimisations "on peut sauter le prochain fetch"
  // (emptyDayKey / nextCheckKey) déplacé APRÈS la boucle de traitement des
  // matchs ci-dessous — voir le commentaire à cet endroit pour le bug réel
  // que ça corrige (notifs but/mi-temps/fin reçues d'un coup avec ~1h43 de
  // retard sur Angleterre-Argentine).

  const hasWc = allEvents.some(({ slug }) => slug === 'fifa.world')
  const fifaLiveMatches = hasWc ? await fetchFifaLiveMatches(kv, log) : []

  // Tâches de fond "recheck FT accéléré" (voir recheckFinalMatch) — collectées
  // ici et attendues tout à la fin de runOnePass, APRÈS le reste de la passe
  // (armement cron:emptyDay/cron:nextCheck inclus) pour ne rien changer à
  // l'ordre/timing de la logique existante, seulement prolonger la passe.
  const pendingFinalRechecks = []

  // ⚠️ AJOUT (question utilisateur : "6K commandes Redis en <10h une nuit sans
  // nouveau match, c'est pas normal") : ESPN continue de lister un match dans
  // son scoreboard/dates=... pendant tout le reste de sa journée ET le
  // lendemain (via le fetch "yesterday" ci-dessus), même des HEURES après sa
  // vraie fin — donc allEvents contient encore des matchs déjà clos
  // (finalDoneKey déjà posé, voir plus bas) pendant ~48h après chaque journée
  // de championnat. AVANT ce fix, CHAQUE match déjà clos payait quand même le
  // pipeline complet (5-7 commandes Redis) à CHAQUE passe où il traînait
  // encore ici, avant de découvrir (via `alreadyDone`, plus bas) qu'il n'y
  // avait plus rien à faire — un coût jugé "inévitable" à l'origine (voir
  // commentaire historique sur finalDoneKey) parce qu'on ne connaissait
  // alreadyDone qu'APRÈS avoir exécuté le pipeline (depuis le 10/09, les
  // lectures sont séparées des écritures — voir plus bas — donc ce n'est
  // même plus vrai pour le pipeline par-match non plus, ce pré-filtre reste
  // néanmoins utile pour éviter même le coût du mget par-match). Avec plusieurs
  // championnats qui reprennent la même semaine (donc souvent 10-20+ matchs
  // clos qui traînent en même temps dans la fenêtre 48h), ce coût devient vite
  // significatif — y compris la nuit, quand aucun nouveau match ne justifie
  // pourtant la moindre commande.
  //
  // Fix : un seul MGET groupé lit le statut "clos" de TOUS les matchs de
  // cette passe en 1 SEULE commande Redis (peu importe leur nombre — même
  // principe déjà utilisé dans api/fifa-live.js/fetchEspnEvents) — donc aussi
  // 1 seule sous-requête Cloudflare, pas 1 par match (important : un get()
  // séparé par match aurait doublé le nombre de sous-requêtes pour CHAQUE
  // match encore actif, au risque de re-cogner la limite de 50/exécution que
  // le passage en pipeline, voir plus bas, avait justement réglée). Les
  // matchs déjà clos sautent alors la boucle avant de payer le moindre coût
  // du pipeline par-match. Purement ADDITIF : le mget par-match et sa propre
  // lecture de finalDoneKey (voir `alreadyDone` plus bas) restent INCHANGÉS —
  // ce pré-filtre ne fait que sauter les matchs qu'on sait DÉJÀ clos depuis
  // AVANT cette passe ; un match qui vient tout juste d'être confirmé clos
  // PENDANT cette passe (1ère fois) n'est pas concerné, traité normalement
  // comme avant.
  let alreadyDoneIds = new Set()
  // 09/12 : clôtures périmées (match repris) effacées dans CETTE passe — voir isStaleFinalDone.
  // Gardées ici car l'effacement a lieu AVANT la lecture groupée `batchedReads` (qui ne les voit plus).
  const reopenedIds = new Set()
  // ⚠️ AJOUT (15/10, demande explicite utilisateur après le fix sadd/srem
  // groupé du même jour : "si une notif part pas à temps, ne la laisse pas
  // en attente — si elle a plus de 5min de retard, on l'enlève, on l'envoie
  // pas" — suite à un redémarrage du Worker ayant provoqué une rafale de 72
  // notifications d'un coup, le temps de rattraper tout ce qui s'était
  // accumulé pendant que le Worker était arrêté/bloqué). `cron:heartbeat`
  // mémorise l'instant de la DERNIÈRE passe qui avait vraiment des matchs à
  // traiter (`allEvents.length > 0`, donc jamais pendant les vraies journées
  // sans le moindre match — cette lecture/écriture ne coûte donc rien
  // pendant les périodes creuses, un sujet déjà sensible sur ce fichier, voir
  // les incidents de quota Upstash/Turso documentés dans CLAUDE.md). Si
  // l'écart depuis cette dernière vraie vérification dépasse 5min, c'est le
  // signe que le Worker vient de reprendre après un arrêt/blocage prolongé
  // (déploiement, panne Cloudflare, ou tout autre incident) plutôt qu'un
  // cycle normal (60s) — tout ce qui sera détecté dans CETTE passe précise
  // décrit forcément des évènements déjà vieux d'au moins 5min. `env.
  // _isRecoveryPass` est alors posé pour toute la durée de cette exécution —
  // lu par `sendToVercel` (voir son commentaire), qui abandonne alors
  // CHAQUE notif individuelle (KO/but/carton/mi-temps/reprise/fin) au lieu de
  // l'envoyer en retard, tout en laissant le suivi interne (track[side]/
  // cardTrack/cron:liveIds/dédup) avancer normalement — ces évènements ne
  // sont donc jamais retentés plus tard non plus, conformément à la demande
  // ("si elle passe pas, elle passe pas"). Lu dans le MÊME mget que
  // `finalDone:*` (1 clé de plus, toujours 1 seule sous-requête) ; écrit une
  // seule fois par passe, UNIQUEMENT quand il y a vraiment des matchs à
  // traiter — pas de coût ajouté les jours sans aucun match.
  const HEARTBEAT_KEY = 'cron:heartbeat'
  const RECOVERY_GAP_MS = 5 * 60 * 1000
  let isRecoveryPass = false
  if (allEvents.length > 0) {
    try {
      const keys = [...allEvents.map(({ evt }) => `finalDone:${evt.id}`), HEARTBEAT_KEY]
      const flags = await kv.mget(...keys)
      allEvents.forEach(({ evt }, i) => {
        if (!flags[i]) return
        // 09/12 : match interrompu puis REPRIS (même id ESPN) — clôture périmée, voir
        // isStaleFinalDone (liveDetection.js). On l'efface (et la notif « Fin de match » déjà
        // éventuellement envoyée à tort) pour que buts et vraie fin soient de nouveau notifiés.
        if (isStaleFinalDone(flags[i], evt)) reopenedIds.add(evt.id)
        else alreadyDoneIds.add(evt.id)
      })
      if (reopenedIds.size) {
        log.push(`[finalDone] match repris, clôture effacée : ${[...reopenedIds].join(', ')}`)
        try {
          const p = kv.pipeline()
          for (const id of reopenedIds) p.del(`finalDone:${id}`).del(`push:espn:ft:${id}`)
          await p.exec({ keepErrors: true })
        } catch (e) {
          log.push(`[finalDone] effacement échoué=${e.message}`)
        }
      }
      const prevHeartbeat = flags[flags.length - 1]
      if (prevHeartbeat) {
        const gapMs = now.getTime() - Number(prevHeartbeat)
        if (Number.isFinite(gapMs) && gapMs > RECOVERY_GAP_MS) isRecoveryPass = true
      }
    } catch {}
    try {
      await kv.set(HEARTBEAT_KEY, now.getTime(), { ex: 24 * 3600 })
    } catch {}
  }
  env._isRecoveryPass = isRecoveryPass
  if (isRecoveryPass) {
    log.push(
      `[cron] passe de rattrapage (>${RECOVERY_GAP_MS / 60000}min depuis la dernière vérification) — notifs individuelles abandonnées pour cette passe, pas envoyées en retard`,
    )
  }

  // Voir FINAL_SAFE_THRESHOLD plus haut — compteur de matchs qui FINISSENT
  // dans cette passe (résumé/FD-warm/recap/recheck accéléré), sert à couper
  // ces bonus au-delà du seuil sûr (un match FINAL n'est pas "isLive").
  let finalEventsSeenThisPass = 0

  // ⚠️ `anyStillLive`/`cron:anyLive` RETIRÉS (10/10, voir le commentaire
  // détaillé sur `trackingLiveAtStart` plus haut) : ce drapeau dénormalisé,
  // écrit UNE SEULE FOIS en fin de passe complète avec un `catch {}`
  // silencieux, pouvait se désynchroniser de `cron:liveIds` (la vraie
  // source, mise à jour en temps réel par match) si cette écriture finale
  // échouait — causant un blackout total de plusieurs heures. `cron:liveIds`
  // (scard) est maintenant la SEULE source consultée, au début ET à la fin
  // de la passe, ne peut plus se désynchroniser de lui-même.
  // Voir hotSlugs/isColdSlugActiveThisMinute plus haut — mémorise quels
  // championnats ont un match tracké live/final-pas-confirmé DANS CETTE
  // passe, pour que la prochaine passe sache lesquels ne jamais ralentir.
  const hotSlugsThisPass = new Set()
  // ⚠️ 3e BUG CRITIQUE CORRIGÉ, MÊME INCIDENT (05/10, retour utilisateur
  // après le 2e fix déployé : "il vient d'avoir un but sur un match en cours
  // et j'ai rien reçu" — confirmé par `/api/debug-push` : les MÊMES ~6
  // eventId "trop vieux" (voir STALE_MATCH_MS plus bas) reviennent en boucle
  // depuis 3 jours, avec des écarts de ~25min et ~3h26 entre les passes —
  // exactement NEXT_CHECK_MAX_MS et EMPTY_DAY_TTL). Root cause : le `continue`
  // de STALE_MATCH_MS (voir plus bas) saute bien le traitement de l'event,
  // mais ne le retire JAMAIS de `activeEvents` (seul `alreadyDoneIds`, basé
  // sur `finalDone:{id}`, en retire — un match jamais confirmé FINAL, ex.
  // POSTPONED ou coincé par un bug antérieur, n'a pas ce flag et reste donc
  // DANS `activeEvents` POUR TOUJOURS). Résultat : ces quelques matchs
  // zombies maintenaient `activeEvents.length > 0` à chaque passe SANS
  // jamais être `anyLive` (ils sont trop vieux, jamais LIVE_ESPN) — ce qui
  // réarmait `nextCheckKey` (jusqu'à 25min de blackout TOTAL, voir plus bas)
  // en boucle INDÉFINIMENT, bien après mon fix `fullyCovered` (qui garantit
  // seulement "chaque slug a une info non expirée", pas "l'info vient d'être
  // vérifiée cette minute précise") — et ce blackout de 25min, plus long que
  // le cycle de probe `NOMATCH_PROBE_EVERY_N_MIN` (10min) du 1er fix, avale
  // des cycles de probe entiers, empêchant la découverte d'un NOUVEAU match
  // (but compris) sur une TOUTE AUTRE compétition pendant toute sa durée.
  // Corrigé : `staleIds` collecte CHAQUE event sauté par STALE_MATCH_MS
  // (ajout juste avant son `continue`, zéro coût Redis, même logique) ;
  // `activeEvents` (plus bas) exclut désormais ces ids EN PLUS de
  // `alreadyDoneIds` — un match visiblement trop vieux ne peut plus jamais
  // faire croire que "rien ne bouge aujourd'hui" et bloquer la découverte
  // d'un match réellement en cours ailleurs.
  const staleIds = new Set()

  // ⚠️ BUG CRITIQUE TROUVÉ ET CORRIGÉ (15/10, constat utilisateur : "tout se
  // passait bien dans les 20 premières minutes [...] et juste après, plus
  // rien" sur Europa League/Ligue Conférence — "j'ai eu 15 matchs en même
  // temps"). Confirmé par un vrai /api/debug-push : silence TOTAL de plus de
  // 2h sur 10 matchs de Ligue Conférence après leurs KO, sans la MOINDRE
  // ligne de log (pas même une erreur) — alors que presque tous les chemins
  // d'échec connus loggent désormais explicitement leur erreur (voir les
  // bugs précédents de cette série). Un silence aussi total pointe vers
  // quelque chose qu'AUCUN try/catch de ce fichier ne peut intercepter : le
  // plafond Cloudflare Workers (plan gratuit, 50 sous-requêtes/exécution) —
  // Cloudflare tue
  // l'exécution NET en cas de dépassement, sans lever d'exception JS
  // récupérable. Root cause trouvée par lecture directe du code : le
  // `kv.sadd`/`kv.srem` sur `cron:liveIds` (voir plus bas, juste après le
  // calcul de `stayTrackedAsLive`) était appelé UNE FOIS PAR MATCH, 1 sous-
  // requête chacun — EN PLUS du writePipe déjà fusionné par match (1 sous-
  // requête). Avec 15 matchs live, le seul bookkeeping "rien de spécial ce
  // match cette minute" coûtait déjà ~30 sous-requêtes (15×2) sur les 50
  // disponibles — ne laissant qu'une marge dérisoire avant que quelques
  // buts/cartons dans la même passe (chacun +2-3 sous-requêtes via
  // notifyVercel) ne fassent dépasser le plafond, tuant l'exécution pour TOUS
  // les matchs pas encore traités cette passe-ci — et comme ce blocage se
  // reproduit à l'IDENTIQUE tant que ~15 matchs restent en direct (le même
  // bookkeeping coûte la même chose chaque minute), le symptôme reste
  // "permanent" tout le reste de la soirée plutôt qu'un raté isolé —
  // collant exactement à "20 min puis plus rien du tout".
  // Corrigé (ici + tursoKv.js, dont `sadd`/`srem` acceptent maintenant
  // plusieurs membres en un seul appel) : au lieu d'écrire `cron:liveIds`
  // immédiatement par match, chaque itération de la boucle principale note
  // juste sa décision (ajouter ou retirer) dans ces 2 Sets locaux — AUCUNE
  // sous-requête ici, une simple opération mémoire — puis UN SEUL sadd +
  // UN SEUL srem regroupent TOUTE la passe en 1-2 sous-requêtes au lieu de
  // jusqu'à 2×N. Pour 15 matchs : ~30 sous-requêtes → 1-2, libérant presque
  // tout le budget pour les vrais événements (buts/cartons) de la passe.
  const liveIdsToAdd = new Set()
  const liveIdsToRemove = new Set()

  // ⚠️ AJOUT (10/10, incident 11 matchs simultanés — constat utilisateur :
  // "j'ai reçu aucune notif sur les buts [...] je les reçois soit après le
  // match, longtemps après" — KO reçus normalement, buts jamais pendant le
  // direct). Sans accès réseau depuis cet environnement pour confirmer sur
  // de vrais logs (demandé, mais l'utilisateur a déjà redéployé le fix
  // précédent — cron:anyLive — avant cet incident, donc ce n'est a priori
  // pas ce bug-là qui revient), la piste la plus solide trouvée par lecture
  // du code : CHAQUE match faisait jusqu'ici son propre `mget` (5 clés —
  // stateKey/trackKey/cardTrackKey/finalDoneKey/recapKey) EN SÉQUENCE DANS
  // LA BOUCLE, avant même d'arriver à son writePipe/sadd puis ses éventuels
  // envois de notif (chacun aussi séquentiel, avec jusqu'à 1,5s de retry en
  // cas d'aléa). Avec 11 matchs live, ça fait potentiellement des dizaines
  // d'allers-retours Turso + Vercel l'un après l'autre dans UNE SEULE
  // exécution. Risque structurel : le Cron Trigger tourne 1x/minute — si la
  // somme de ces allers-retours finit par dépasser 60s un soir chargé, la
  // passe suivante démarre AVANT que celle-ci soit terminée : 2 exécutions
  // concurrentes qui retraitent LES MÊMES matchs en parallèle, se marchant
  // dessus sur `goalLock` (SET NX 5s, voir `lockAcquired` plus bas — un
  // verrou "déjà pris" devient alors un vrai refus, pas un faux positif) ET
  // doublant la charge Turso au même moment, ce qui ralentit encore plus
  // les deux passes à la fois — un cercle vicieux cohérent avec le symptôme
  // exact rapporté (rien pendant la congestion, rattrapé d'un coup une fois
  // moins de matchs en direct en même temps, donc moins de risque de
  // chevauchement). Ni confirmé ni infirmé par des logs réels à ce stade —
  // une hypothèse de lecture de code, pas une certitude.
  //
  // Corrigé dans la mesure du raisonnable sans réécrire toute la boucle en
  // parallèle (risque jugé disproportionné sur ce fichier déjà fragile,
  // 7 bugs critiques corrigés ici en une semaine) : les 5 lectures de CHAQUE
  // match sont désormais regroupées en UN SEUL mget pour TOUS les matchs de
  // la passe, avant la boucle — même principe déjà éprouvé plus haut dans ce
  // fichier (alreadyDoneIds/noMatchFlags/emptyDayKey) : Turso facture un
  // mget multi-clés comme 1 SEULE commande/sous-requête, peu importe le
  // nombre de clés. 11 allers-retours séquentiels (un par match) deviennent
  // 1 seul — le gain grandit avec le nombre de matchs simultanés, pile le
  // scénario qui a posé problème. Purement un changement de TRANSPORT : le
  // contenu lu pour chaque match (reads[0..4] plus bas) reste rigoureusement
  // identique, aucune logique de détection but/carton/mi-temps/fin touchée.
  // Les écritures (writePipe) et les envois de notif restent séquentiels,
  // par match — cette partie reste un vrai risque résiduel si le symptôme
  // persiste malgré ce changement (à vérifier via un `npm run tail` en
  // direct la prochaine fois, plutôt qu'une 9e théorie).
  // ⚠️ SUITE (10/10, même jour, même incident — ce batching seul n'a PAS
  // suffi : but suivant toujours sans notif). `goalLock`/`lockAcquired`
  // retiré entièrement (voir son commentaire détaillé juste avant la
  // construction de `writePipe` plus bas) — ce verrou n'était pas
  // nécessaire (la vraie protection anti-doublon, `acquireDedup`, existe
  // déjà et suffit, exactement comme pour les cartons rouges qui n'ont
  // jamais eu ce verrou) et pouvait faire échouer silencieusement TOUTE
  // détection de but sur une simple erreur d'écriture Turso, un risque qui
  // grandit avec le nombre de matchs traités dans la même passe.
  const perMatchReadKeys = allEvents.map(({ evt }) => [
    `cron:espn:${evt.id}`,
    `goalTrack:${evt.id}`,
    `cardTrack:${evt.id}`,
    `finalDone:${evt.id}`,
    `recap:${evt.id}`,
  ])
  const batchedReads = new Map()
  if (perMatchReadKeys.length > 0) {
    try {
      const flatResults = await kv.mget(...perMatchReadKeys.flat())
      perMatchReadKeys.forEach((_, i) => {
        batchedReads.set(allEvents[i].evt.id, flatResults.slice(i * 5, i * 5 + 5))
      })
    } catch (e) {
      log.push(`[espn:batch] mget error=${e.message}`)
    }
  }

  for (const { slug, evt } of allEvents) {
    if (alreadyDoneIds.has(evt.id)) continue
    try {
      const comp = evt.competitions?.[0]
      if (!comp) continue

      let status = normalizeEspnStatus(comp.status)
      const homeC = comp.competitors?.find(c => c.homeAway === 'home')
      const awayC = comp.competitors?.find(c => c.homeAway === 'away')
      if (!homeC || !awayC) continue

      let home = parseInt(homeC.score ?? '0', 10) || 0
      let away = parseInt(awayC.score ?? '0', 10) || 0
      const homeTeam = t(homeC.team?.shortDisplayName ?? homeC.team?.displayName ?? '?')
      const awayTeam = t(awayC.team?.shortDisplayName ?? awayC.team?.displayName ?? '?')
      // Noms ESPN BRUTS (avant traduction FR) — transmis à Vercel pour le
      // filtre par club favori (voir matchesFavoriteClub dans api/cron-goals.js).
      const rawHomeTeam = homeC.team?.shortDisplayName ?? homeC.team?.displayName ?? ''
      const rawAwayTeam = awayC.team?.shortDisplayName ?? awayC.team?.displayName ?? ''
      const eventId = evt.id
      const homeT = notifTeam(homeC, homeTeam)
      const awayT = notifTeam(awayC, awayTeam)
      const allGoals = () => extractEspnScorers(comp, homeC.team?.id, awayC.team?.id)

      // ⚠️ AJOUT (demande utilisateur, 11/09 : "ça sert à rien de recevoir la
      // notif si le match est déjà terminé" — après le fix `FINAL_DONE_TTL`
      // 26h→54h ci-dessus, qui referme la fenêtre de course avec le verrou
      // Redis mais reste une histoire de TIMING de verrou). Garde-fou
      // INDÉPENDANT, plus direct : peu importe l'état des verrous Redis, un
      // match dont le coup d'envoi (`evt.date`, fourni par ESPN) remonte à plus
      // de `STALE_MATCH_MS` ne peut plus, par construction, être un événement
      // qui vient RÉELLEMENT de se produire — même le plus long match possible
      // (prolongations + tirs au but + gros retard) est terminé bien avant ce
      // délai. Zéro coût Redis (juste une comparaison de date), donc peut
      // tourner à CHAQUE passe sans se soucier du budget de commandes/
      // sous-requêtes déjà serré ailleurs dans ce fichier. Complète le fix
      // TTL au lieu de le remplacer : celui-ci reste utile pour éviter de
      // retraiter inutilement les matchs récents déjà clos (routine normale,
      // voir alreadyDoneIds plus haut) — celui-ci n'intervient QUE dans le cas
      // extrême où, malgré tout, un match visiblement trop vieux se
      // présenterait encore comme "à notifier".
      const kickoffMs = Date.parse(evt.date)
      if (Number.isFinite(kickoffMs) && now.getTime() - kickoffMs > STALE_MATCH_MS) {
        log.push(
          `[espn:${slug}:${eventId}] match trop vieux (coup d'envoi il y a >${STALE_MATCH_MS / 3_600_000}h) — notif sautée par sécurité`,
        )
        staleIds.add(eventId)
        continue
      }

      // ⚠️ BUG CRITIQUE CORRIGÉ (retour utilisateur : notif "🏁 Fin de match"
      // reçue 3 fois à plusieurs heures d'intervalle sur un match terminé
      // depuis longtemps) : ESPN continue de lister un match FINAL dans son
      // scoreboard/dates=... pendant potentiellement des HEURES après la vraie
      // fin (le reste de la journée, parfois même le lendemain via le fetch
      // "yesterday"). Or finalConfirmKey (voir plus bas) n'a qu'un TTL de 5min
      // — pensé pour combler l'écart entre 2 passes consécutives, PAS pour
      // durer des heures. Une fois ces 5min passées, si ESPN liste TOUJOURS ce
      // match comme FINAL à la passe suivante, finalConfirmKey se ré-acquiert
      // (la clé a expiré) → le match repasse en "1ère détection, pas encore
      // confirmé" comme si c'était un tout nouveau FT → redéclenche tout le
      // circuit de confirmation (dont recheckFinalMatch) → et une fois que le
      // dédup de la notif elle-même (push:espn:ft:{id}, TTL 3h par défaut) a
      // fini par expirer depuis le DERNIER envoi réel, une vraie notif
      // repart — en boucle, tant qu'ESPN garde le match dans son scoreboard.
      // finalDoneKey (TTL 26h, largement au-delà de ce qu'ESPN peut lister un
      // même jour + marge) mémorise "ce match est confirmé clos pour de bon" —
      // dès qu'il existe, on saute TOUT traitement de cet évènement (buts,
      // cartons, mi-temps, reprise, FT, recheck), plus aucune notif ne peut
      // repartir, quel que soit le nombre de fois qu'ESPN le re-liste ensuite.
      // Lue dans le MÊME pipeline groupé que le reste (voir plus bas, audit
      // perf limite Cloudflare 50 subrequests/exécution) — PAS un await séparé
      // ici, qui coûterait 1 subrequest de plus par match à CHAQUE passe,
      // même pour les matchs encore en cours (le cas de très loin le plus
      // fréquent) : gaspillage inutile du budget pour une lecture qui n'est
      // utile QUE pour les quelques matchs déjà terminés depuis longtemps.
      const finalDoneKey = `finalDone:${eventId}`

      if (slug === 'fifa.world' && fifaLiveMatches.length > 0) {
        const rawHome = homeC.team?.displayName ?? homeC.team?.shortDisplayName ?? ''
        const rawAway = awayC.team?.displayName ?? awayC.team?.shortDisplayName ?? ''
        const fifaMatch = fifaLiveMatches.find(m => {
          const homeNames = fifaTeamNamesAll(m.HomeTeam)
          const awayNames = fifaTeamNamesAll(m.AwayTeam)
          return homeNames.some(n => fuzzyTeamFifa(rawHome, n)) && awayNames.some(n => fuzzyTeamFifa(rawAway, n))
        })
        if (fifaMatch) {
          const fifaStatus = fifaEffectiveStatus(fifaMatch)
          if (status === 'STATUS_SCHEDULED' && fifaStatus) {
            status = fifaStatus
            log.push(`[fifa-override:${eventId}] ESPN=SCHEDULED → FIFA=${fifaStatus}`)
          } else if (status === 'STATUS_IN_PROGRESS' && fifaStatus === 'STATUS_HALFTIME') {
            status = 'STATUS_HALFTIME'
            log.push(`[fifa-override:${eventId}] ESPN=IN_PROGRESS → FIFA=HALFTIME`)
          } else if (status === 'STATUS_SHOOTOUT' && fifaConfirmsShootoutOver(fifaMatch)) {
            status = 'STATUS_FINAL_PEN'
            log.push(`[fifa-override:${eventId}] ESPN=STATUS_SHOOTOUT → FIFA=FINAL`)
          }
          const fh = fifaMatch.HomeTeam?.Score
          const fa = fifaMatch.AwayTeam?.Score
          if (typeof fh === 'number') home = Math.max(home, fh)
          if (typeof fa === 'number') away = Math.max(away, fa)
        }
      }

      const score = `${home}-${away}`
      const scoreStr = `${home} – ${away}`
      const isLive = LIVE_ESPN.has(status)
      const notPostponed = status !== 'STATUS_POSTPONED' && status !== 'STATUS_CANCELED'
      const isFinalNow = FINAL_ESPN.has(status)

      // Voir FINAL_SAFE_THRESHOLD plus haut — même principe pour les bonus liés
      // à une fin de match (résumé/FD-warm/recap/recheck accéléré), jamais pour
      // la notif "Fin de match" elle-même (toujours envoyée, voir plus bas).
      if (isFinalNow) finalEventsSeenThisPass++
      const underFinalSafeLimit = finalEventsSeenThisPass <= FINAL_SAFE_THRESHOLD

      if (status === 'STATUS_SCHEDULED' && notPostponed) continue

      // ── Regroupement Redis en 1 seul aller-retour (audit perf : limite
      // Cloudflare Workers gratuit = 50 requêtes sortantes/exécution, CHAQUE
      // commande Redis Upstash en compte une — constat : un match live "sans
      // rien de particulier cette minute" (le cas de très loin le plus
      // fréquent) coûtait à lui seul ~7-8 requêtes séparées : sadd/srem
      // liveIds, dédup KO, get+set état, get compteur buts, get compteur
      // cartons, verrou but — de quoi épuiser le budget dès 2-3 matchs
      // simultanés (samedi normal multi-championnats, ou simple soirée Ligue
      // des Champions). Ces commandes sont toutes INDÉPENDANTES les unes des
      // autres (aucune n'a besoin du RÉSULTAT d'une autre pour être ENVOYÉE —
      // seul le code plus bas, une fois les résultats revenus, décide quoi en
      // faire), donc regroupables sans rien changer au comportement : un
      // pipeline Upstash exécute chaque commande dans l'ordre et de façon
      // atomique côté serveur, exactement comme si elles étaient envoyées une
      // par une — seul le TRANSPORT réseau est mutualisé en une seule requête
      // HTTP (voir doc Upstash : "each command in the pipeline will be
      // executed in order").
      //
      // ⚠️ goalTrack/cardTrack/verrou but sont ici toujours inclus dans le
      // pipeline dès qu'un match n'est pas SCHEDULED (donc aussi un match
      // reporté/annulé/déjà terminé), même si la condition qui les UTILISE
      // plus bas reste IDENTIQUE à avant (LIVE_ESPN sur le statut précédent OU
      // actuel — nécessaire pour ne pas rater un but marqué à la toute
      // dernière seconde, pile au coup de sifflet final). Coût : quelques
      // lectures/un verrou tenté sans être utilisés sur les matchs
      // reportés/déjà terminés (rares, sans effet de bord observable — le
      // verrou expire tout seul en 5s, jamais lu ailleurs), en échange d'un
      // seul aller-retour réseau au lieu de plusieurs branches séparées.
      const stateKey = `cron:espn:${eventId}`
      const trackKey = `goalTrack:${eventId}`
      const cardTrackKey = `cardTrack:${eventId}`
      const koKey = `push:espn:ko:${eventId}`
      const recapKey = `recap:${eventId}`
      // ⚠️ AJOUT (retour utilisateur : "j'ai eu comme quoi le match est fini
      // alors qu'il est pas fini, on est encore dans le temps additionnel, c'est
      // pas normal") : ESPN peut renvoyer un statut FINAL de façon transitoire
      // pendant une seule passe (glitch ponctuel côté API — déjà rencontré une
      // fois pour un tout autre symptôme, voir le commentaire sur les notifs
      // groupées reçues avec ~10min de retard plus bas). Avant ce fix, la
      // notif "🏁 Fin de match" ET le passage "Terminé" côté client (voir
      // confirmFt, useLiveMinute.js) faisaient confiance à UNE SEULE passe
      // FINAL — un unique glitch (le temps additionnel confondu avec la fin
      // par erreur côté ESPN) suffisait à déclarer le match terminé pour de
      // bon. finalConfirmKey (SET NX, TTL 5min) sert de compteur "vu au moins
      // une fois" : la 1ère passe FINAL l'acquiert et n'est PAS encore
      // considérée confirmée (le match reste traité comme en cours) ; ce n'est
      // qu'à la 2e passe FINAL consécutive (~1min plus tard, Cron Trigger
      // toutes les minutes) — ET score inchangé entretemps (voir
      // isFinalConfirmed plus bas) — que la fin est vraiment confirmée. Coût :
      // ~1min de délai supplémentaire sur les notifs/passage "Terminé" pour
      // TOUS les matchs (même ceux qui se terminent normalement), largement
      // acceptable face au risque d'une fausse alerte "match terminé" envoyée
      // en push à tous les abonnés en plein temps additionnel.
      const finalConfirmKey = `finalConfirm:${eventId}`

      // ⚠️ OPTIMISÉ (10/09, réduction commandes Upstash — voir CLAUDE.md) :
      // LECTURES et ÉCRITURES séparées en 2 groupes au lieu d'un seul pipeline
      // mélangeant les deux. Upstash facture CHAQUE commande d'un pipeline
      // individuellement (déjà documenté plus haut) — mais un MGET portant sur
      // plusieurs clés est facturé comme UNE SEULE commande, quel que soit le
      // nombre de clés (même principe déjà exploité ailleurs dans ce fichier
      // pour emptyDayKey/nextCheckKey/cron:anyLive/cron:liveSlugs et les flags
      // noMatch — voir plus haut). Les 5 lectures (stateKey/trackKey/
      // cardTrackKey/finalDoneKey/recapKey, cette dernière toujours incluse
      // même hors match terminé — un mget ne coûte pas plus cher avec une clé
      // de plus) passent ainsi de 4-5 commandes à 1 seule.
      // Les ÉCRITURES (stateKey, dédup KO NX, 1ère confirmation FT NX) restent
      // un pipeline séparé, INCHANGÉES commande par commande : ce sont des
      // SET...NX dont la garantie d'atomicité (une seule exécution concurrente
      // peut "gagner") dépend de rester des commandes Redis individuelles
      // distinctes ; les fusionner dans un objet JSON unique aurait cassé
      // cette garantie (lecture+comparaison+écriture n'est PAS atomique sans
      // script Lua) — délibérément non fait, pour ne pas risquer de
      // réintroduire le genre de bug de notifs dupliquées/manquées déjà
      // rencontré sur ce fichier par le passé (voir historique finalConfirmKey
      // ci-dessus).
      // ⚠️ `goalLock`/`lockAcquired` RETIRÉS (10/10, 8e bug probable, même
      // incident que le constat "11 matchs en même temps, but reçu aucune
      // notif") : ce verrou SET NX 5s ne protégeait en réalité qu'un scénario
      // déjà couvert PAR AILLEURS — une race entre 2 exécutions qui
      // chevaucheraient le traitement du MÊME match (la seule vraie raison
      // d'en avoir un, puisqu'une même exécution ne traite jamais 2 fois le
      // même eventId dans sa propre boucle). Preuve directe que ce n'était pas
      // nécessaire : le bloc carton rouge juste en dessous (🟥) n'a JAMAIS eu
      // ce verrou — il s'appuie uniquement sur `notifyVercel`/`acquireDedup`
      // (clé `push:espn:red:{id}:{side}:{n}`, SET NX) pour empêcher un envoi
      // double, et ce mécanisme fonctionne sans souci documenté depuis le
      // début. Même raisonnement pour les buts : si 2 exécutions lisaient le
      // MÊME `track[side]` avant que l'une des deux l'ait mis à jour, elles
      // tenteraient toutes les deux `notifyVercel` avec LE MÊME dedupKey
      // (`push:espn:goal:{id}:{side}:{goalIndex+1}`) — une seule gagne la
      // course sur cette clé, l'autre reçoit `acquired=false` et s'arrête sans
      // renvoyer la notif, sans jamais écraser `track[side]` de façon
      // incohérente (un `SET` simple, pas de NX, donc idempotent). Le vrai
      // risque d'un but non notifié était donc ailleurs : `goalLock` échouait
      // aussi sur une simple ERREUR D'ÉCRITURE Turso (traitée identiquement à
      // "verrou déjà pris", voir `pickWrite`) — avec 11 matchs à traiter dans
      // la même passe, le risque qu'AU MOINS un de ces verrous essuie un aléa
      // transitoire grandit mécaniquement, et bloquait ALORS TOUTE détection
      // de but pour ce match cette passe-ci (next retry 60s plus tard, mais
      // rien ne garantit que l'aléa ne se reproduise pas). Retiré : la
      // détection de but tourne désormais à chaque passe SANS dépendre d'un
      // verrou séparé, exactement comme les cartons rouges — un verrou de moins
      // qui peut échouer pour rien, la vraie protection anti-doublon
      // (`acquireDedup`) restant pleinement en place.
      // ⚠️ MODIFIÉ (10/10, voir le commentaire détaillé sur `batchedReads` juste
      // avant la boucle) : ce mget individuel par match est remplacé par une
      // simple lecture dans le batch déjà fait pour TOUTE la passe — même 5
      // valeurs dans le même ordre, 0 sous-requête supplémentaire ici (le
      // mget global, lui, a déjà été payé 1 seule fois avant la boucle).
      const reads = batchedReads.get(eventId) ?? [null, null, null, null, null]
      // 09/12 : clôture périmée (match repris, voir isStaleFinalDone) → l'état lu date d'AVANT la
      // reprise : on repart d'une observation de base (prevState null → `baseline` plus bas) pour ne
      // pas envoyer en retard, d'un coup, les buts déjà marqués depuis la reprise.
      const reopenedClosure = reopenedIds.has(evt.id) || isStaleFinalDone(reads[3], evt)
      const prevState = reopenedClosure ? null : (reads[0] ?? null)
      const rawTrack = reads[1] ?? null
      const rawCardTrack = reads[2] ?? null
      const alreadyDone = reopenedClosure ? null : (reads[3] ?? null)
      const recapRaw = reads[4] ?? null

      // Match déjà confirmé clos pour de bon lors d'une passe précédente (voir
      // finalDoneKey plus haut) → on s'arrête ICI, avant tout le reste (buts,
      // cartons, mi-temps, reprise, FT, recheck).
      // ⚠️ AMÉLIORÉ par rapport à avant : comme les lectures sont maintenant
      // séparées des écritures, on connaît `alreadyDone` AVANT de payer le
      // coût du pipeline d'écriture ci-dessous — un match déjà clos pour de
      // bon ne coûte donc plus que CETTE seule commande (le mget), au lieu
      // d'écrire quand même stateKey/koKey/etc. pour rien (ancienne
      // limitation du pipeline combiné lecture+écriture d'origine, qui ne
      // connaissait alreadyDone qu'APRÈS avoir déjà tout exécuté).
      if (alreadyDone) continue

      // ⚠️ OPTIMISATION ÉCRITURES TURSO (27/10, constat utilisateur : "j'ai
      // dépassé la limite [...] 10 648 000 sur 10 000 000" — quota mensuel
      // d'ÉCRITURES Turso dépassé, au moins une notif déjà cassée en
      // conséquence). Root cause la plus probable trouvée en relisant ce
      // fichier avec cette contrainte précise en tête (Turso facture par LIGNE
      // ÉCRITE, pas par requête — contrairement à Upstash/Redis, voir
      // tursoKv.js : fusionner des requêtes, comme fait le 05/10/15/10, réduit
      // le nombre d'allers-retours mais PAS le nombre de lignes réellement
      // modifiées) : `stateKey` était écrit SANS CONDITION à CHAQUE passe, pour
      // CHAQUE match tracké (tout match pas encore SCHEDULED/alreadyDone — live,
      // mi-temps, terminé pas encore confirmé...) — alors que `status`/`score`
      // restent identiques l'immense majorité des minutes d'un match (aucun but,
      // aucun changement de statut). Avec le Worker qui tourne 1x/minute 24/7/
      // 365 et plusieurs matchs trackés en moyenne plusieurs heures/jour sur
      // toute une saison (documenté à plusieurs reprises dans ce fichier :
      // soirées à 7, 10, 11, 15 matchs simultanés), cette seule écriture
      // répétée pour rien est la source la plus plausible et la plus massive de
      // lignes écrites — bien plus que les écritures PONCTUELLES (but/carton/
      // KO/FT, qui ne surviennent que quelques fois par match). Corrigé : on
      // compare `prevState` (déjà lu gratuitement via le mget groupé de toute
      // la passe, voir `batchedReads` — une LECTURE, quasiment illimitée côté
      // quota Turso) à la nouvelle valeur — `stateKey` n'est réécrit QUE si elle
      // a réellement changé. Sûr : `prevStatus`/`prevScore` (utilisés juste en
      // dessous pour détecter les transitions) restent lus à chaque passe sans
      // aucun changement ; le TTL de 12h sur `stateKey` reste largement
      // suffisant même sans réécriture à chaque minute (aucun match ne dure
      // 12h), et une valeur non réécrite reste simplement celle du dernier VRAI
      // changement, toujours correcte. koKey/finalConfirmKey (dédup NX)
      // continuent d'être tentés à chaque passe comme avant — une tentative NX
      // refusée (verrou déjà acquis) n'écrit de toute façon aucune ligne (voir
      // `execSetBatch`, `RETURNING key` ne retourne que les lignes RÉELLEMENT
      // modifiées), donc rien à optimiser de ce côté. Honnêteté : pas de
      // confirmation par log réel que c'était EXACTEMENT la cause des 10,6M
      // lignes constatées (aucun accès au dashboard Turso depuis cet
      // environnement) — mais c'est un vrai gaspillage structurel, confirmé par
      // lecture directe du code (une écriture inconditionnelle, identique,
      // répétée chaque minute), cohérent avec l'ordre de grandeur du dépassement
      // (le Worker tourne en continu, toute l'année, sur toutes les
      // compétitions suivies) — et qui ne change RIEN au comportement
      // fonctionnel (même détection, mêmes notifs), uniquement le nombre de
      // lignes écrites pour un résultat identique.
      const newStateValue = `${status}|${score}`
      const stateChanged = prevState !== newStateValue
      let writePipe = kv.pipeline()
      if (stateChanged) writePipe = writePipe.set(stateKey, newStateValue, { ex: 12 * 3600 })
      // Position de koKey/finalConfirmKey dans le pipeline : [1] si stateKey a
      // été inclus juste au-dessus, [0] sinon — calculé une seule fois ici pour
      // que pickWrite() pointe toujours au bon endroit plus bas.
      const koFinalIdx = stateChanged ? 1 : 0
      // isLive et isFinalNow sont mutuellement exclusifs (aucun statut
      // n'appartient aux 2 ensembles à la fois), jamais les deux en même temps
      // dans le même pipeline.
      if (isLive) writePipe = writePipe.set(koKey, '1', { ex: 6 * 3600, nx: true })
      else if (isFinalNow) writePipe = writePipe.set(finalConfirmKey, '1', { ex: 300, nx: true })

      let writeResults = []
      // Rien à écrire du tout (match ni live/final-now, ni changé) : on
      // n'appelle même pas exec() — 0 ligne, 0 aller-retour.
      if (stateChanged || isLive || isFinalNow) {
        try {
          writeResults = await writePipe.exec({ keepErrors: true })
        } catch (e) {
          log.push(`[espn:${slug}:${eventId}] pipeline error=${e.message}`)
        }
      }
      // ⚠️ AJOUT (01/10, suite du bug "lockAcquired toujours faux" — voir
      // tursoKv.js) : `pickWrite` traitait jusqu'ici une erreur par-opération
      // exactement comme un refus de verrou normal (les deux donnent `null`),
      // sans jamais logger le message d'erreur réel — impossible de distinguer
      // après coup "verrou légitimement déjà pris" de "Turso/Redis a vraiment
      // échoué sur cette commande". Chaque erreur est maintenant visible dans
      // les logs (`npm run tail`), sans changer le comportement (toujours
      // traité comme "non acquis" par sécurité — on ne veut jamais risquer un
      // doublon en traitant une erreur inconnue comme un succès).
      writeResults.forEach((r, i) => {
        if (r?.error) log.push(`[espn:${slug}:${eventId}] writePipe[${i}] error=${r.error}`)
      })
      const pickWrite = i => (writeResults[i] && !writeResults[i].error ? writeResults[i].result : null)

      // ⚠️ Index [1] ou [0] selon stateChanged (27/10, voir koFinalIdx
      // ci-dessus) — avant, toujours [1] (10/10 : `lockKey`/`goalLock` retiré du
      // writePipe, koKey/finalConfirmKey occupait alors systématiquement [1]).
      const koAcquired = isLive ? pickWrite(koFinalIdx) : false
      const recapAlready = !isLive && isFinalNow ? recapRaw : null
      // true = c'est la 1ère fois qu'on voit ce match FINAL (clé tout juste
      // créée) → PAS encore confirmé. false/null = la clé existait déjà → au
      // moins une passe FINAL précédente → confirmation possible (sous réserve
      // du score inchangé, voir isFinalConfirmed plus bas).
      const finalFirstSeen = isFinalNow ? pickWrite(koFinalIdx) : null

      const [prevStatus = null, prevScore = null] = prevState ? prevState.split('|') : []
      // Confirmé seulement à la 2e passe FINAL consécutive (ou plus), avec un
      // score identique à la passe précédente — voir commentaire finalConfirmKey.
      const isFinalConfirmed = isFinalNow && !finalFirstSeen && FINAL_ESPN.has(prevStatus) && prevScore === score

      // Marque ce match comme "toujours en cours" côté Redis, indépendamment du
      // résultat de CETTE passe précise — voir cron:liveIds (garde-fou contre
      // le bug de blackout notifs, déjà en place). Un match FINAL mais PAS
      // ENCORE confirmé (1ère passe, potentiel glitch) reste traité comme
      // "encore en direct" ici — sinon cron:liveIds pourrait se vider et
      // armer l'optimisation "sauter le prochain fetch ESPN pendant 20-25min"
      // en pleine confusion, empêchant toute correction rapide si c'était
      // effectivement un faux FINAL.
      const stayTrackedAsLive = isLive || (isFinalNow && !isFinalConfirmed)
      if (stayTrackedAsLive) hotSlugsThisPass.add(slug)
      // ⚠️ MODIFIÉ (15/10, voir liveIdsToAdd/liveIdsToRemove en tête de
      // fonction) : écriture immédiate remplacée par une simple note en
      // mémoire — 0 sous-requête ici, le vrai sadd/srem groupé pour TOUTE la
      // passe se fait APRÈS la boucle principale.
      if (stayTrackedAsLive) {
        liveIdsToRemove.delete(String(eventId))
        liveIdsToAdd.add(String(eventId))
      } else {
        liveIdsToRemove.add(String(eventId))
      }

      // 🔴 Coup d'envoi — dédup déjà tenté ci-dessus (pipeline) : on n'envoie
      // que si on vient vraiment de l'acquérir, comportement identique à avant.
      // ⚠️ Emojis mi-temps/reprise changés le 11/09 (voir le commentaire détaillé
      // dans api/cron-goals.js, même changement appliqué ici pour rester
      // identique aux 2 implémentations) — 🔴 gardé tel quel pour le coup
      // d'envoi (demande explicite utilisateur), malgré un essai vers 🟢 entre
      // les deux, reverté. Puis "encadré" des deux côtés (même jour, demande
      // explicite) — le "!" retiré au profit de la symétrie visuelle des 2
      // points rouges (choix assumé, à ajuster si préféré avec le "!" gardé).
      // 09/12 : pas de « Coup d'envoi » à la réouverture d'un match repris (vue en plein match, la
      // notif partirait en retard) ; koKey est quand même pris ci-dessus → pas d'envoi plus tard non plus.
      if (isLive && notPostponed && koAcquired && !reopenedClosure) {
        const koText = kickoffNotif({
          slug,
          home: homeT,
          away: awayT,
          channel: channelFor(slug, homeC.team?.displayName, awayC.team?.displayName, evt.date),
        })
        const koSent = await sendToVercel(
          env,
          { ...koText, url: '/live' },
          slug,
          { homeTeam, awayTeam, rawHomeTeam, rawAwayTeam },
          log,
        )
        if (koSent) {
          log.push(`[espn:${slug}:${eventId}] ${homeTeam}-${awayTeam} KO (confirmé ESPN)`)
        } else {
          // Échec confirmé — koKey a été posé dans le pipeline plus haut (SET
          // NX) AVANT de savoir si l'envoi allait réussir ; on le relâche pour
          // qu'un futur passage puisse retenter, même bug/même fix que
          // notifyVercel ci-dessus.
          try {
            await kv.del(koKey)
          } catch {}
          log.push(`[espn:${slug}:${eventId}] échec envoi KO — retenté au prochain passage`)
        }
      }

      if (prevState === null) {
        log.push(`[espn:${slug}:${eventId}] ${homeTeam}-${awayTeam} baseline ${status}|${score}`)
        try {
          await kv.set(trackKey, JSON.stringify({ home, away }), { ex: 12 * 3600 })
        } catch {}
        continue
      }

      if (status !== prevStatus) {
        log.push(`[espn:${slug}:${eventId}] ${homeTeam}-${awayTeam} transition ${prevStatus} → ${status}`)
      }

      // ⚠️ RETIRÉ (05/10, bug confirmé — constat utilisateur : "y'a deux buts
      // pour italie - turquie ou j'ai pas reçu la notif", alors que KO/mi-temps/
      // reprise de CE match sont bien tous les 3 dans les logs, aucune autre
      // anomalie). Variable `steadyHalftime` (prevStatus===HALFTIME ET
      // status===HALFTIME) utilisée plus bas pour absorber silencieusement
      // TOUTE hausse de score pendant une "vraie pause" mi-temps→mi-temps,
      // présumée être "une correction tardive de données ESPN, jamais un but
      // réel" (hypothèse plausible en théorie — aucun but ne PEUT être marqué
      // pendant un arrêt de jeu — mais fausse dans au moins 2 cas réels :
      // (1) un but marqué dans les derniers instants du 1er acte peut être
      // confirmé par la VAR APRÈS que l'arbitre ait sifflé la mi-temps, le
      // score n'arrivant alors côté ESPN qu'une fois déjà à l'arrêt ;
      // (2) le champ "statut" et le champ "score" d'ESPN se synchronisent de
      // façon asynchrone — si "statut" bascule sur HALFTIME un poll avant que
      // "score" rattrape un but de fin de 1ère mi-temps, ce poll ET le suivant
      // sont tous les deux HALFTIME→HALFTIME, pile le cas absorbé ici).
      // Italie-Turquie colle exactement à ce scénario : mi-temps détectée à
      // 19:32:26, reprise à 19:48:25 (16min à l'arrêt) — toute hausse de score
      // pendant cette fenêtre était donc silencieusement avalée dans track[side]
      // (jamais notifiée) plutôt que traitée comme un vrai but. Le risque
      // inverse que ce code visait à éviter (un faux pic de score qui
      // redescend juste après) est déjà couvert PAR AILLEURS : si le score
      // redescend ensuite, `cancelledSides` (juste au-dessus) envoie "❌ But
      // annulé" — mieux vaut notifier puis corriger que ne jamais notifier un
      // vrai but. Supprimé : un but marqué pendant la mi-temps (VAR tardive ou
      // simple lag de synchro ESPN) est désormais traité EXACTEMENT comme un
      // but en pleine action, même chemin de notification plus bas.

      // ⚽ But (+ ❌ but annulé) — même state machine que api/cron-goals.js
      // ⚠️ ÉLARGI (question utilisateur, 11/09 : "si une notif part pas pendant
      // un match, si le match est fini je recevrai pas de notif de ce match ?")
      // — bonne pioche : condition trouvée trop stricte. `track[side]` n'avance
      // QUE si l'envoi réussit (voir goalSent plus bas, déjà corrigé pour un
      // bug antérieur) — donc un but jamais notifié DEVRAIT être retenté à
      // chaque passe tant que le match n'est pas définitivement clos
      // (`alreadyDone`, déjà vérifié en tête de boucle, seul vrai garde-fou
      // nécessaire). Mais cette condition-ci ne laissait REtenter que pendant
      // que `prevStatus` était encore "live" (donc seulement 1 passe après la
      // fin réelle du direct, le temps que prevStatus rattrape le nouveau
      // statut FINAL) — au-delà (une fois `prevStatus` lui-même passé à FINAL,
      // ce qui arrive dès la 2e passe FINAL, celle-là même qui confirme le FT
      // et pose `finalDoneKey`), un but resté non envoyé après 2 échecs
      // consécutifs (~2min de panne Vercel/réseau) n'était plus JAMAIS retenté
      // — perdu silencieusement, sans erreur visible, alors même que la notif
      // "Fin de match" partait normalement. Ajout de `isFinalNow` : couvre
      // aussi les passes où le match est déjà FINAL (avant et après
      // confirmation) — sans risque, `alreadyDone` (ligne ~1018) protège déjà
      // totalement contre tout retraitement d'un match réellement clos pour de
      // bon, cette condition-ci ne fait que retarder le moment où on arrête
      // d'essayer, jamais le dépasser.
      if (LIVE_ESPN.has(prevStatus) || isLive || isFinalNow) {
        let track = rawTrack
        track = track ? (typeof track === 'string' ? safeJsonParse(track, { home, away }) : track) : { home, away }

        const sides = []
        if (home > track.home) sides.push('home')
        if (away > track.away) sides.push('away')

        let trackChanged = false

        const cancelledSides = []
        if (home < track.home) cancelledSides.push('home')
        if (away < track.away) cancelledSides.push('away')

        for (const side of cancelledSides) {
          const newCount = side === 'home' ? home : away
          const prevCount = track[side]
          log.push(`[espn:${slug}:${eventId}] BUT ANNULÉ ${side} ${prevCount}→${newCount}`)
          // Buteur du but retiré : signature « nom|minute » déjà notifiée (voir goalSignature), si connue.
          const cancelledSig = Array.isArray(track[`${side}Sent`]) ? track[`${side}Sent`][newCount] : null
          const [cancelledName = null, cancelledMinute = null] =
            typeof cancelledSig === 'string' ? cancelledSig.split('|') : []
          const cancelText = goalCancelledNotif({
            slug,
            home: homeT,
            away: awayT,
            side,
            homeScore: home,
            awayScore: away,
            scorerName: cancelledName && cancelledName !== '?' ? cancelledName : null,
            minute: cancelledMinute,
          })
          const cancelSent = await notifyVercel(
            env,
            `push:espn:goalcancel:${eventId}:${side}:${newCount}`,
            {
              ...cancelText,
              icon: teamLogo(side === 'home' ? homeC : awayC),
              url: '/live',
              matchId: eventId,
              tag: `goal-cancel-${eventId}-${side}-${newCount}`,
            },
            slug,
            { homeTeam, awayTeam, rawHomeTeam, rawAwayTeam },
            log,
          )
          if (!cancelSent) {
            // Échec confirmé — voir commentaire sendToVercel/notifyVercel en
            // tête de fichier : on ne touche PAS track[side]/les anciennes
            // clés de dédup "but", le prochain passage retentera cette même
            // annulation depuis le début.
            log.push(`[espn:${slug}:${eventId}] échec envoi but annulé ${side} — retenté au prochain passage`)
            continue
          }
          for (let i = newCount; i < prevCount; i++) {
            try {
              await kv.del(`push:espn:goal:${eventId}:${side}:${i + 1}`)
            } catch {}
          }
          // Les signatures "déjà envoyées" (voir pickUnsentGoalScorers
          // ci-dessous) doivent rester cohérentes avec le compteur track[side]
          // qu'on vient de réduire — sinon un but réel qui remplace celui
          // annulé pourrait être vu à tort comme "déjà notifié".
          const sentKeyCancel = `${side}Sent`
          if (Array.isArray(track[sentKeyCancel])) {
            track[sentKeyCancel] = track[sentKeyCancel].slice(0, newCount)
          }
          // Compteur "buts notifiés sans buteur" : jamais plus que (buts restants - buts signés).
          track[`${side}Generic`] = Math.min(
            track[`${side}Generic`] || 0,
            Math.max(0, newCount - (Array.isArray(track[sentKeyCancel]) ? track[sentKeyCancel].length : 0)),
          )
          track[side] = newCount
          trackChanged = true
        }

        for (const side of sides) {
          const targetCount = side === 'home' ? home : away

          const goalScorers = extractEspnScorers(comp, homeC.team?.id)
            .filter(g => g.team === side)
            .sort((a, b) => parseMin(a.minute) - parseMin(b.minute))

          // ⚠️ Appariement par SIGNATURE (nom+minute), pas par position — voir
          // le commentaire de pickUnsentGoalScorers dans liveDetection.js
          // (bug trouvé le 18/10 : un but déjà notifié pouvait se faire voler
          // sa position par un réordonnancement ESPN entre 2 polls, décalant
          // tous les buts suivants vers le mauvais buteur).
          const sentKey = `${side}Sent`
          const sentSigs = Array.isArray(track[sentKey]) ? track[sentKey] : []
          const genericKey = `${side}Generic`
          const pendingScorers = pickScorersForNewGoals(goalScorers, sentSigs, targetCount, track[genericKey] || 0)
          let pendingIdx = 0

          while (track[side] < targetCount) {
            const goalIndex = track[side]
            const scorer = pendingScorers[pendingIdx] ?? null
            // Score juste après CE but (plusieurs buts peuvent arriver dans la même passe).
            const goalText = goalNotif({
              slug,
              home: homeT,
              away: awayT,
              side,
              homeScore: side === 'home' ? goalIndex + 1 : track.home,
              awayScore: side === 'away' ? goalIndex + 1 : track.away,
              currentHome: home,
              currentAway: away,
              // Reconstitution sûre ? (voir reconstructedScoreReliable ; sinon notifText recompte sur la
              // liste ESPN, ou n'affiche que la minute et le score actuel).
              reliable: reconstructedScoreReliable({
                side,
                pendingSides: sides.length,
                goalIndex,
                targetCount,
                scorer,
                goals: allGoals(),
                home,
                away,
              }),
              scorer,
              goals: allGoals(),
            })

            log.push(`[espn:${slug}:${eventId}] BUT ${side} ${goalIndex + 1}/${targetCount}`)
            const goalSent = await notifyVercel(
              env,
              `push:espn:goal:${eventId}:${side}:${goalIndex + 1}`,
              {
                ...goalText,
                icon: teamLogo(side === 'home' ? homeC : awayC),
                url: '/live',
                matchId: eventId,
                tag: `goal-${eventId}-${side}-${goalIndex + 1}`,
              },
              slug,
              { homeTeam, awayTeam, rawHomeTeam, rawAwayTeam },
              log,
            )
            if (!goalSent) {
              // ⚠️ AJOUT (demande utilisateur, 11/09 : "si le match est
              // terminé sur l'app, on jette les notifs bloquées plutôt que de
              // continuer à les retenter" — proposition plus simple que la
              // fenêtre de retry élargie ajoutée juste avant, adoptée ici) :
              // si le match vient JUSTEMENT d'être confirmé terminé
              // (`isFinalConfirmed`, calculé plus haut) PENDANT cette passe
              // précise, on ne retente plus ce but — on l'abandonne
              // sciemment (`track[side]` avance quand même, comme si envoyé)
              // au lieu de le laisser traîner indéfiniment. Différent de
              // `STALE_MATCH_MS` (qui protège contre un match vieux de PLUSIEURS
              // HEURES) : ici c'est la même minute que la fin du match, mais le
              // choix produit fait qu'on préfère ne RIEN envoyer plutôt qu'un
              // but notifié après-coup une fois le score final déjà connu —
              // l'essentiel (le score final juste, via la notif "Fin de
              // match") reste correct, seul le détail "but marqué par X à la
              // Ye minute" de CE but précis est perdu, sciemment, plutôt que
              // retenté sans fin.
              if (isFinalConfirmed) {
                log.push(
                  `[espn:${slug}:${eventId}] échec envoi but ${side} ${goalIndex + 1}, match déjà terminé — abandonné (pas retenté)`,
                )
                track[side] = targetCount
                trackChanged = true
                break
              }
              // Échec confirmé — voir commentaire sendToVercel/notifyVercel en
              // tête de fichier : on N'AVANCE PAS track[side], sinon ce but
              // précis ne serait plus jamais redétecté (le prochain passage
              // comparerait le score à un compteur déjà à jour). On arrête ici
              // pour ce côté cette passe (garde l'ordre chronologique des
              // buts) — retenté depuis ce même but au prochain passage (60s).
              log.push(
                `[espn:${slug}:${eventId}] échec envoi but ${side} ${goalIndex + 1} — retenté au prochain passage`,
              )
              break
            }
            track[side]++
            // Mémorise la signature (nom+minute) du but qu'on vient de
            // notifier — c'est elle, pas la position, qui empêchera de le
            // reprendre à tort pour "nouveau" si ESPN réordonne sa liste au
            // prochain poll (voir pickUnsentGoalScorers).
            if (scorer) {
              const sigs = Array.isArray(track[sentKey]) ? track[sentKey] : []
              sigs.push(goalSignature(scorer))
              track[sentKey] = sigs.slice(-30)
            } else {
              track[genericKey] = (track[genericKey] || 0) + 1
            }
            pendingIdx++
            trackChanged = true
          }
        }

        if (trackChanged) {
          try {
            await kv.set(trackKey, JSON.stringify(track), { ex: 12 * 3600 })
          } catch {}
        }
      }

      // 🟥 Carton rouge — même élargissement que le bloc but juste au-dessus
      // (voir son commentaire, 11/09) : sans `isFinalNow`, un carton rouge non
      // envoyé après la fin du direct pouvait cesser d'être retenté avant
      // d'avoir réussi, silencieusement.
      if (isLive || LIVE_ESPN.has(prevStatus) || isFinalNow) {
        const reds = extractEspnCards(comp, homeC.team?.id)
          .filter(c => c.red)
          .sort((a, b) => parseMin(a.minute) - parseMin(b.minute))
        const redsBySide = { home: reds.filter(c => c.team === 'home'), away: reds.filter(c => c.team === 'away') }

        let cardTrack = rawCardTrack
        cardTrack = cardTrack
          ? typeof cardTrack === 'string'
            ? safeJsonParse(cardTrack, { home: 0, away: 0 })
            : cardTrack
          : { home: 0, away: 0 }
        let cardTrackChanged = false

        for (const side of ['home', 'away']) {
          const list = redsBySide[side]
          while (cardTrack[side] < list.length) {
            const card = list[cardTrack[side]]
            log.push(`[espn:${slug}:${eventId}] carton rouge ${side} ${card.name}`)
            const redText = redCardNotif({
              slug,
              home: homeT,
              away: awayT,
              side,
              homeScore: home,
              awayScore: away,
              playerName: card.name,
              minute: card.minute,
              redsForSide: cardTrack[side] + 1,
            })
            const redSent = await notifyVercel(
              env,
              `push:espn:red:${eventId}:${side}:${cardTrack[side] + 1}`,
              {
                ...redText,
                icon: teamLogo(side === 'home' ? homeC : awayC),
                url: '/live',
              },
              slug,
              { homeTeam, awayTeam, rawHomeTeam, rawAwayTeam },
              log,
            )
            if (!redSent) {
              // Même choix produit que le but ci-dessus (voir son commentaire,
              // 11/09) : match déjà confirmé terminé cette passe → abandonné,
              // pas retenté indéfiniment.
              if (isFinalConfirmed) {
                log.push(
                  `[espn:${slug}:${eventId}] échec envoi carton rouge ${side}, match déjà terminé — abandonné (pas retenté)`,
                )
                cardTrack[side] = list.length
                cardTrackChanged = true
                break
              }
              // Même fix que le but ci-dessus : ne pas avancer cardTrack[side]
              // tant que l'envoi n'est pas confirmé, sinon ce carton précis ne
              // serait plus jamais redétecté.
              log.push(`[espn:${slug}:${eventId}] échec envoi carton rouge ${side} — retenté au prochain passage`)
              break
            }
            cardTrack[side]++
            cardTrackChanged = true
          }
        }
        if (cardTrackChanged) {
          try {
            await kv.set(cardTrackKey, JSON.stringify(cardTrack), { ex: 12 * 3600 })
          } catch {}
        }
      }

      // ⏳ Mi-temps (11/09, retour au sablier après essai 🟡 point jaune le même jour —
      // demande explicite utilisateur, gardé simple)
      if (LIVE_ESPN.has(prevStatus) && prevStatus !== 'STATUS_HALFTIME' && status === 'STATUS_HALFTIME') {
        log.push(`[espn:${slug}:${eventId}] mi-temps`)
        await notifyVercel(
          env,
          `push:espn:ht:${eventId}`,
          {
            ...halftimeNotif({ slug, home: homeT, away: awayT, homeScore: home, awayScore: away, goals: allGoals() }),
            url: '/live',
          },
          slug,
          { homeTeam, awayTeam, rawHomeTeam, rawAwayTeam },
          log,
        )
      }

      // ⚡ Reprise 2ème MT (11/09, choisi parmi 4 options proposées à l'utilisateur)
      if (prevStatus === 'STATUS_HALFTIME' && status === 'STATUS_IN_PROGRESS') {
        log.push(`[espn:${slug}:${eventId}] reprise`)
        await notifyVercel(
          env,
          `push:espn:2h:${eventId}`,
          { ...resumeNotif({ home: homeT, away: awayT, homeScore: home, awayScore: away }), url: '/live' },
          slug,
          { homeTeam, awayTeam, rawHomeTeam, rawAwayTeam },
          log,
        )
      }

      // 🏁 Fin de match — seulement une fois CONFIRMÉ (2e passe FINAL
      // consécutive, score inchangé — voir finalConfirmKey/isFinalConfirmed
      // plus haut). Sur la 1ère passe FINAL (potentiel glitch ESPN, ex. temps
      // additionnel confondu avec la fin), on ne notifie PAS encore — juste
      // au cas où la passe suivante infirme ce statut.
      if (isFinalConfirmed) {
        log.push(`[espn:${slug}:${eventId}] FT (confirmé)`)
        // ⚠️ BUG CORRIGÉ (même investigation que sendToVercel/notifyVercel en
        // tête de fichier) : finalDoneKey était posé AVANT même de savoir si
        // l'envoi allait réussir — un échec (timeout/429/5xx) laissait quand
        // même le match "clos pour de bon" (plus aucun traitement possible,
        // voir `if (alreadyDone) continue` en tête de boucle), la notif "Fin de
        // match" perdue pour toujours. Posé désormais SEULEMENT si l'envoi est
        // confirmé.
        const ftText = fulltimeNotif({
          slug,
          home: homeT,
          away: awayT,
          homeScore: home,
          awayScore: away,
          goals: allGoals(),
          homeShootout: shootoutOf(homeC),
          awayShootout: shootoutOf(awayC),
        })
        const ftSent = await notifyVercel(
          env,
          `push:espn:ft:${eventId}`,
          { ...ftText, url: '/live' },
          slug,
          { homeTeam, awayTeam, rawHomeTeam, rawAwayTeam },
          log,
          FINAL_DONE_TTL,
        )
        if (ftSent) {
          try {
            await kv.set(finalDoneKey, String(Date.now()), { ex: FINAL_DONE_TTL })
          } catch {}
          // ⚠️ Gaté par underFinalSafeLimit (voir FINAL_SAFE_THRESHOLD) — bonus
          // non-essentiels (résumé/warm FD.org), JAMAIS la notif "Fin de match"
          // elle-même (ftSent ci-dessus, déjà envoyée à ce stade, inconditionnel).
          // Au-delà du seuil, simplement pas fait pour CE match cette passe —
          // aucune notif perdue, juste le résumé/classement un peu moins vite à jour.
          if (underFinalSafeLimit) {
            // Voir FD_SLUG_TO_WARM_COMP/queueFdPriorityRefresh plus bas dans ce
            // fichier — priorise le rafraîchissement FD.org (calendrier+classement)
            // de cette compétition au lieu d'attendre la rotation aveugle.
            await queueFdPriorityRefresh(kv, slug, log)
          } else {
            log.push(
              `[espn:${slug}:${eventId}] résumé/warm FD.org sautés (seuil sous-requêtes, ${finalEventsSeenThisPass}e fin de match cette passe)`,
            )
          }
        } else {
          // Échec confirmé — ANNULE le retrait de cron:liveIds fait plus haut
          // (stayTrackedAsLive, calculé uniquement sur le statut/score ESPN,
          // pas sur le succès de l'envoi) : sinon ce match serait considéré
          // "plus rien à surveiller", et si c'était le DERNIER match live du
          // jour, le Worker pourrait sauter jusqu'à 20-25min de fetchs ESPN
          // (optimisation "aucun match en direct", voir plus haut dans ce
          // fichier) avant de retenter — exactement le symptôme remonté par
          // l'utilisateur ("notifs reçues d'un coup ~10min plus tard").
          log.push(`[espn:${slug}:${eventId}] échec envoi FT — match gardé "en direct", retenté au prochain passage`)
          // ⚠️ MODIFIÉ (15/10, même fix que ci-dessus) : annule la décision
          // "retirer" déjà notée plus haut dans cette même itération, remplacée
          // par "ajouter" — toujours 0 sous-requête ici, réglé au moment du
          // sadd/srem groupé après la boucle.
          liveIdsToRemove.delete(String(eventId))
          liveIdsToAdd.add(String(eventId))
        }
      } else if (isFinalNow) {
        log.push(`[espn:${slug}:${eventId}] FT potentiel (1ère passe, pas encore confirmé)`)
        // 1ère détection cette passe (finalConfirmKey tout juste acquis) → programmer
        // le recheck accéléré (~18s) au lieu d'attendre le tick normal (jusqu'à 60s).
        // finalFirstSeen garantit que ceci ne se déclenche qu'UNE SEULE fois par
        // 5min — voir finalDoneKey en tête de boucle pour ce qui empêche
        // vraiment toute répétition au-delà (finalConfirmKey seul ne suffisait
        // pas : sa courte TTL pouvait se ré-armer des heures plus tard tant
        // qu'ESPN listait encore le match FINAL, voir bug corrigé ci-dessus).
        // ⚠️ Gaté par underFinalSafeLimit (voir FINAL_SAFE_THRESHOLD) : ce
        // recheck coûte à lui seul ~11 sous-requêtes (2 fetchs ESPN + envoi +
        // plusieurs écritures Redis) — au-delà du seuil, on saute juste
        // l'accélération, le tick normal (60s) confirmera et enverra la vraie
        // notif "Fin de match" comme d'habitude via isFinalConfirmed ci-dessus,
        // seulement un peu moins vite (jusqu'à ~60s au lieu de ~18s).
        if (finalFirstSeen && underFinalSafeLimit) {
          pendingFinalRechecks.push(
            recheckFinalMatch(
              env,
              kv,
              slug,
              eventId,
              score,
              homeTeam,
              awayTeam,
              rawHomeTeam,
              rawAwayTeam,
              scoreStr,
              log,
            ),
          )
        } else if (finalFirstSeen) {
          log.push(
            `[espn:${slug}:${eventId}] recheck accéléré sauté (seuil sous-requêtes) — confirmation normale au prochain tick (60s)`,
          )
        }
      }

      // 📝 Résumé auto — écrit directement en Redis, aucun appel Vercel. Le
      // "déjà généré ?" vient du pipeline ci-dessus (recapAlready) — seule
      // l'écriture reste un appel séparé, rare (une fois par match, jamais
      // ensuite puisque recapAlready sera non-null derrière). Gêné derrière le
      // même garde-fou isFinalConfirmed — un résumé généré sur un faux FT
      // (temps additionnel toujours en cours) risquerait d'omettre un
      // but/carton arrivé juste après. Gaté aussi par underFinalSafeLimit (voir
      // FINAL_SAFE_THRESHOLD) — bonus non-essentiel, simplement pas fait pour
      // CE match cette passe au-delà du seuil.
      if (isFinalConfirmed && underFinalSafeLimit) {
        try {
          if (!recapAlready) {
            const scorers = extractEspnScorers(comp, homeC.team?.id)
            const cards = extractEspnCards(comp, homeC.team?.id)
            const recap = generateRecap({ homeTeam, awayTeam, home, away, scorers, cards })
            if (recap) {
              await kv.set(recapKey, recap, { ex: RECAP_TTL })
              log.push(`[recap:${eventId}] généré`)
            }
          }
        } catch (e) {
          log.push(`[recap:${eventId}] error=${e.message}`)
        }
      }

      // ⚠️ Ticker "score en direct" RETIRÉ (27/10, voir le commentaire détaillé
      // plus haut dans ce fichier, à l'endroit où vivait pushLiveTicker —
      // constat utilisateur : notif minute par minute non voulue dès qu'un
      // championnat est suivi).
    } catch (e) {
      log.push(`[espn:${slug}:${evt?.id ?? '?'}] ERREUR match ignoré : ${e.message}`)
    }
  }

  // ⚠️ AJOUT (15/10, voir liveIdsToAdd/liveIdsToRemove en tête de fonction) :
  // UN SEUL sadd + UN SEUL srem pour TOUTE la passe, au lieu de jusqu'à 2×N
  // (un par match) — le vrai correctif du silence total observé avec 15
  // matchs simultanés. `liveIdsToAdd` prime toujours sur `liveIdsToRemove`
  // (déjà garanti par les `.delete()` faits au moment de chaque décision,
  // mais un filet de sécurité ici ne coûte rien et documente l'invariant) :
  // un match qu'on vient de décider de GARDER en direct ne doit jamais être
  // retiré par erreur dans le même appel groupé.
  for (const id of liveIdsToAdd) liveIdsToRemove.delete(id)
  try {
    if (liveIdsToAdd.size > 0) await kv.sadd('cron:liveIds', ...liveIdsToAdd)
    if (liveIdsToRemove.size > 0) await kv.srem('cron:liveIds', ...liveIdsToRemove)
  } catch (e) {
    log.push(`[cron:liveIds:batch] error=${e.message}`)
  }

  // `cron:anyLive` retiré (10/10, voir le commentaire détaillé sur
  // `trackingLiveAtStart` en tout début de fonction) — cron:liveIds (déjà
  // maintenu en temps réel par match, voir stayTrackedAsLive plus haut)
  // reste l'unique source de vérité, plus aucune écriture redondante ici.
  try {
    if (hotSlugsThisPass.size > 0) {
      await kv.set('cron:liveSlugs', JSON.stringify([...hotSlugsThisPass]), { ex: 3 * 3600 })
    } else {
      await kv.del('cron:liveSlugs')
    }
  } catch {}

  // ── Armement des optimisations "on peut sauter le prochain fetch" ──────────
  // ⚠️ BUG CORRIGÉ (constat utilisateur : notifs but/mi-temps/fin reçues
  // toutes d'un coup ~10min après la fin du match, alors que le coup d'envoi
  // était arrivé à l'heure — reproduit sur les logs réels du direct
  // Angleterre-Argentine : trou total de 19h47 à 21h30, un seul but/mi-temps/
  // reprise jamais loggés individuellement). AVANT : ces 2 clés (emptyDayKey/
  // nextCheckKey, jusqu'à 20-25min de fetch ESPN sauté chacune) s'armaient sur
  // la seule base du fetch de CETTE passe — si ESPN renvoyait par accident (glitch
  // ponctuel, statut mal classé le temps d'une passe...) une réponse qui ne
  // montrait plus le match comme "live", le Worker croyait le match terminé/
  // absent et coupait le prochain fetch pendant 20-25min, potentiellement
  // reconduit passe après passe si le même aléa persistait — exactement le
  // scénario reproduit ici. MAINTENANT : cron:liveIds (Set Redis) retient tout
  // match qu'on a VU live à un moment (ajouté dès LIVE_ESPN, retiré seulement
  // une fois FINAL/POSTPONED/CANCELED confirmé) — tant qu'il contient au moins
  // un match, on n'arme JAMAIS ces 2 optimisations, même si LE FETCH DE CETTE
  // PASSE PRÉCISE ne montre rien de live. Le coût : dans le pire cas, quelques
  // minutes de fetch ESPN "pour rien" de plus après la vraie fin d'un match
  // (le temps que FINAL_ESPN soit confirmé) — largement acceptable face au
  // risque de rater des buts en direct.
  let stillTrackingLive
  // ⚠️ Même correctif que `trackingLiveAtStart` plus haut (14/10, même
  // incident) : sur erreur Turso ponctuelle, ne JAMAIS traiter ça comme une
  // confirmation "plus aucun match en cours" (0) — ça armerait emptyDayKey/
  // nextCheckKey sur la base d'une inconnue, pas d'un vrai constat. Défaut
  // à 1 (non-zéro) sur erreur : empêche juste d'armer l'optimisation cette
  // passe précise (aucun autre effet), au lieu de risquer un blackout.
  try {
    stillTrackingLive = await kv.scard('cron:liveIds')
  } catch (e) {
    stillTrackingLive = 1
    log.push(`[cron:liveIds:scard] error=${e.message}`)
  }

  // ⚠️ AJOUT (question utilisateur : "pourquoi revérifier toutes les 25min
  // alors qu'il n'y a plus de match jusqu'au lendemain ou plusieurs jours
  // après ?") : ce calcul se basait sur allEvents.length — TOUT ce qu'ESPN
  // liste aujourd'hui/hier, y COMPRIS les matchs déjà entièrement traités et
  // clos (finalDone posé, plus aucun but/carton/recap à en tirer). Un match
  // fini la veille reste listé par ESPN dans sa fenêtre "yesterday" jusqu'à
  // ~24-48h après sa vraie fin — pendant tout ce temps, allEvents.length
  // restait > 0 à cause de lui SEUL, forçant une revérification toutes les
  // 25min (nextCheckKey) au lieu de passer au mode économie 3h (emptyDayKey)
  // dès qu'il n'y a plus RIEN à surveiller activement. activeEvents réutilise
  // alreadyDoneIds (déjà calculé plus haut pour le pré-filtre de la boucle
  // principale, donc AUCUNE lecture Redis supplémentaire ici) pour exclure
  // ces matchs clos du calcul — "plus rien à faire aujourd'hui" est détecté
  // dès la confirmation FINAL de tous les matchs du jour, pas seulement quand
  // ESPN cesse de les lister des heures/jours plus tard.
  // `staleIds` (voir sa définition plus haut, 3e bug du 05/10) rejoint
  // `alreadyDoneIds` ici : un match trop vieux (STALE_MATCH_MS) n'a RIEN de
  // plus à offrir qu'un match finalDone pour cette décision précise — les
  // deux doivent être exclus pour que "rien ne se passe aujourd'hui" ne soit
  // jamais faussé par un zombie qui traîne.
  const activeEvents = allEvents.filter(({ evt }) => !alreadyDoneIds.has(evt.id) && !staleIds.has(evt.id))

  // ⚠️ 2e BUG CRITIQUE CORRIGÉ, MÊME INCIDENT (05/10, le fix hotSlugs/
  // noMatchFlags ci-dessus NE SUFFISAIT PAS — constat utilisateur après
  // déploiement : "45min après le début d'un match, toujours aucune notif").
  // activeEvents/allEvents ci-dessus ne contiennent QUE ce qui a été
  // RÉELLEMENT fetché cette passe (pairsToFetch) — jamais les slugs
  // volontairement sautés cette minute (parité froide isColdSlugActiveThisMinute,
  // ou probe 1/10 de noMatchFlags). Or emptyDayKey/nextCheckKey juste en
  // dessous s'armaient sur la base de CE SEUL sous-ensemble partiel, comme
  // s'il représentait la journée ENTIÈRE : si les quelques slugs fetchés
  // cette passe précise sont vides, emptyDayKey s'arme pour 3h — un BLACKOUT
  // GLOBAL qui coupe le fetch de TOUS les slugs (y compris ceux pas encore
  // vérifiés, potentiellement en train de démarrer un match) pendant 3h
  // d'affilée, sans que le fix hotSlugs/noMatchFlags ci-dessus n'ait la
  // moindre prise là-dessus (ce blackout empêche même d'ATTEINDRE pairsToFetch
  // la prochaine passe). Coïncide exactement avec les écarts de ~3h26 observés
  // dans logHistory. Corrigé : n'arme emptyDayKey/nextCheckKey QUE si TOUS les
  // couples slug+date sont couverts avec certitude — soit fetchés cette passe,
  // soit déjà confirmés noMatch par une passe précédente — jamais sur la base
  // d'un sous-ensemble partiel. Sans couverture complète, on s'abstient juste
  // d'armer l'optimisation cette passe (aucun autre effet) ; la couverture se
  // complète naturellement en 1-2 passes (rotation de parité + confirmations
  // noMatch), donc cette économie continue de s'armer dès que l'état réel du
  // jour est vraiment connu en entier — jamais sur une vue partielle.
  const pairsToFetchKeySet = new Set(pairsToFetch.map(p => p.key))
  const fullyCovered = slugDatePairs.every(p => noMatchFlags.has(p.key) || pairsToFetchKeySet.has(p.key))

  if (stillTrackingLive === 0 && fullyCovered) {
    if (activeEvents.length === 0 && !espnFetchFailed) {
      // Double confirmation (voir emptyDayPendingKey plus haut) : une 1ère
      // passe à 0 événement ne pose qu'un marqueur court (3min) — ce n'est
      // QUE si la passe précédente avait déjà posé ce marqueur (donc 2
      // vérifications globales consécutives à 0, à au plus 1min d'écart)
      // que le vrai blackout de 30min s'arme. Un décalage de publication
      // ESPN isolé d'une seule minute ne peut plus jamais, à lui seul,
      // couper le fetch de toutes les compétitions pendant 30min.
      if (emptyPendingAtStart) {
        try {
          await kv.set(emptyDayKey, '1', { ex: EMPTY_DAY_TTL })
        } catch {}
      } else {
        try {
          await kv.set(emptyDayPendingKey, '1', { ex: EMPTY_DAY_PENDING_TTL })
        } catch {}
      }
    } else if (activeEvents.length > 0 && !espnFetchFailed) {
      const anyLive = activeEvents.some(({ evt }) => LIVE_ESPN.has(normalizeEspnStatus(evt.competitions?.[0]?.status)))
      if (!anyLive) {
        const upcomingKickoffs = activeEvents
          .filter(({ evt }) => normalizeEspnStatus(evt.competitions?.[0]?.status) === 'STATUS_SCHEDULED')
          .map(({ evt }) => Date.parse(evt.date))
          .filter(t => Number.isFinite(t))
        const nextKickoff = upcomingKickoffs.length ? Math.min(...upcomingKickoffs) : null
        const farEnough = nextKickoff == null || nextKickoff - now.getTime() > NEXT_CHECK_BUFFER_MS
        if (farEnough) {
          const skipCandidate =
            nextKickoff != null
              ? Math.min(nextKickoff - NEXT_CHECK_BUFFER_MS, now.getTime() + NEXT_CHECK_MAX_MS)
              : now.getTime() + NEXT_CHECK_MAX_MS
          try {
            await kv.set(nextCheckKey, skipCandidate, { ex: Math.ceil(NEXT_CHECK_MAX_MS / 1000) + 60 })
          } catch {}
        }
      }
    }
  }

  // Attendu en tout dernier, après TOUT le reste de la passe (armement des
  // optimisations inclus juste au-dessus) — voir recheckFinalMatch/
  // pendingFinalRechecks plus haut : n'affecte l'ordre/timing d'AUCUNE
  // logique existante, prolonge seulement la durée totale de CETTE passe de
  // ~18s quand un match vient de flasher FINAL pour la 1ère fois (rare — une
  // fois par match). Le Cron Trigger suivant se déclenche de toute façon sur
  // son propre horaire, indépendamment de la fin de cette passe.
  if (pendingFinalRechecks.length > 0) {
    await Promise.allSettled(pendingFinalRechecks)
  }

  try {
    await morningReminders(env, kv, prevPub, now, today, log)
  } catch (e) {
    log.push(`[morning] error=${e.message}`)
  }
  await publishAll(kv, prevPub, allEvents, allResults, alreadyDoneIds, today, yesterday, now, log, skippedIdlePairs)
  const warmPlan = await updateWarmPlan(kv, rawWarmPlan, allEvents, now, log)
  return { events: allEvents.length, log, warmPlan }
}

// ⚠️ AJOUT (même contexte que le log ci-dessus, quota Upstash 1,4M/500K) :
// lastRun/lastResult ne servent qu'au diagnostic (/api/debug-push, staleness
// "depuis combien de temps le Worker tourne encore") — une précision à la
// minute près n'apporte rien de plus qu'une précision à 5min près pour cet
// usage (détecter que le Worker s'est complètement arrêté, pas un monitoring
// fin). N'écrire qu'1 minute sur 5 divise ce coût par 5 (~86K → ~17K
// commandes/mois à elles deux) SANS lecture Redis supplémentaire pour décider
// (gate purement local sur l'horloge, aucun coût ajouté) — au pire 5min de
// retard sur l'affichage debug, sans aucun effet sur les notifs/détection.
// ⚠️ REVU (investigation "~10K commandes un jour sans match") : même
// raisonnement poussé plus loin — 15min de retard max sur un diagnostic qui
// sert uniquement à détecter "le Worker s'est arrêté depuis combien de
// temps" reste largement suffisant (personne ne consulte ça en temps réel,
// et un vrai arrêt du Worker se voit de toute façon dans les minutes qui
// suivent, pas besoin de précision à 5min près pour ça). ~17K → ~5,8K
// commandes/mois à elles deux, sans aucun changement fonctionnel.
function shouldWriteDebugBookkeeping() {
  return new Date().getMinutes() % 15 === 0
}

// ⚠️ `shouldSendLiveTicker` SUPPRIMÉE (27/10) — ne servait qu'au ticker
// "score en direct" (pushLiveTicker), retiré entièrement le même jour (voir
// le commentaire détaillé plus haut dans ce fichier, à l'endroit où vivait
// pushLiveTicker — constat utilisateur : notif minute par minute non voulue
// dès qu'un championnat est suivi).

// ⚠️ ÉTUDIÉ, DÉPLOYÉ PUIS REVERTÉ (28/08, optimisation latence notifs) :
// l'idée était de faire tourner runOnePass() 2 fois dans la même invocation
// (même technique que recheckFinalMatch : setTimeout dans un ctx.waitUntil)
// pour réduire la latence moyenne de détection (~30s → ~15s), sans
// invocation Worker ni appel Vercel supplémentaire.
// Reverté après un vrai incident (retour utilisateur : silence total sur les
// notifs pendant un pic de 5 matchs simultanés, puis rattrapage isolé et très
// en retard). Root cause identifiée : le plafond Workers gratuit de 50
// sous-requêtes externes par invocation (ESPN + Upstash Redis confondus,
// déjà calé par une session précédente pour 1 SEULE passe) était compté
// correctement pour 1 passe,
// mais le passage à 2 passes fait consommer ce même budget 2x DANS LA MÊME
// invocation. Un seul match chargé (plusieurs buts + FT confirmé) coûte à
// lui seul ~15 sous-requêtes (dédup+envoi Vercel par but/carton, écritures
// finalDone/résumé/warm FD.org sur le FT) — avec 5 matchs simultanés, une
// passe peut déjà approcher les 30-35, la 2e passe 25s après pousse au-delà
// des 50 → Cloudflare interrompt l'exécution EN PLEIN TRAITEMENT, expliquant
// exactement les 2 symptômes remontés (silence pendant le pic, rattrapage
// tardif une fois qu'une passe finit par passer sous le plafond).
// Gain réel (~15s de latence en moins) pas assez pour justifier de re-tenter
// tant qu'aucune réduction fiable du coût par match n'est trouvée d'abord
// (ex: grouper les écritures but/carton restantes en pipeline, comme déjà
// fait pour les lectures).
// ⚠️ MIGRATION TURSO (01/10, demande explicite utilisateur : "un max de truc
// sur turso pour alleger upstach") : ce Worker tourne 1x/minute 24h/24 —
// c'est le plus gros poste FIXE de commandes Upstash de toute l'app. Bascule
// conditionnelle, même principe que src/utils/tursoCache.js côté Vercel : si
// TURSO_DATABASE_URL/TURSO_AUTH_TOKEN sont configurées comme secrets
// Cloudflare (`wrangler secret put`, voir wrangler.toml), TOUT l'état de ce
// fichier (y compris les verrous anti-doublon but/carton/KO/FT) passe par
// tursoKv.js au lieu de Redis — sinon repli intégral et silencieux sur Redis,
// comportement strictement inchangé. Les 2 bases Turso (scoreboard ESPN côté
// Vercel, état de ce Worker) peuvent être LA MÊME base `statfootix` — tables
// différentes (`worker_kv`/`worker_set`/`worker_queue` ici vs `espn_cache`
// côté Vercel), aucune collision.
// ⚠️ ALLÈGEMENT (07/11) : `@upstash/redis` n'est plus importé en tête de
// fichier — en production Turso est configuré, ce module ne servait JAMAIS
// mais était évalué à chaque démarrage d'isolate (≈ chaque minute, la passe
// tourne dans un datacenter différent presque à chaque fois). Import
// dynamique : chargé uniquement si le repli Redis est réellement utilisé,
// comportement du repli strictement identique.
async function createKv(env) {
  if (env.TURSO_DATABASE_URL && env.TURSO_AUTH_TOKEN) {
    const tursoKv = createTursoKv({ url: env.TURSO_DATABASE_URL, authToken: env.TURSO_AUTH_TOKEN })
    if (tursoKv) return tursoKv
  }
  const { Redis } = await import('@upstash/redis')
  return new Redis({ url: env.KV_REST_API_URL, token: env.KV_REST_API_TOKEN })
}

async function handlePass(env) {
  const kv = await createKv(env)
  env._kv = kv

  // ⚠️ AJOUT (14/10, constat utilisateur : "un but à la 63e, je reçois la
  // notif alors que le match est déjà à la 69e... comme un bouchon pendant
  // les matchs en live", plusieurs matchs à la fois, tantôt à l'heure tantôt
  // en retard de plusieurs minutes, sans motif visible) — diagnostiqué via
  // un vrai /api/debug-push?secret=... (pas une théorie) : logHistory
  // montrait les MÊMES transitions ("reprise", "BUT", "carton rouge")
  // loggées 3 à 7 FOIS CHACUNE, à quelques centaines de ms d'écart (ex.
  // 20:04:51.895 / 52.080 / 52.109 / 52.470Z, <600ms entre chaque répétition)
  // — bien trop rapide pour être 2 vrais ticks du Cron Trigger (1x/minute,
  // voir wrangler.toml). Aucun garde-fou de concurrence n'existait nulle
  // part dans ce fichier (vérifié par lecture exhaustive) : si pour une
  // raison quelconque 2 exécutions de handlePass() tournent en même temps
  // (retry automatique de Cloudflare sur un rejet non intercepté ailleurs
  // dans l'invocation, ou tout autre déclenchement concurrent des handlers
  // `scheduled`/`fetch`), les 2 lisent le MÊME état stateKey/trackKey encore
  // "ancien" — aucune des 2 n'a encore eu le temps d'écrire sa mise à jour —
  // et détectent chacune, INDÉPENDAMMENT, la même transition/le même but.
  // Pire : pendant que ces exécutions concurrentes retraitent les MÊMES
  // matchs déjà vus, d'AUTRES matchs de la même minute (plus loin dans la
  // boucle séquentielle de runOnePass) prennent du retard — collant
  // exactement au symptôme "parfois à l'heure, parfois en retard, sur
  // plusieurs matchs à la fois, sans motif clair".
  // Corrigé par un verrou de concurrence (SET NX, TTL 55s — juste sous le
  // tick de 60s) : la toute première chose que fait une exécution est
  // d'essayer de le poser ; si une autre exécution le détient déjà, on
  // s'arrête IMMÉDIATEMENT sans rien retraiter (aucun fetch ESPN, aucune
  // notif) — la détection reprend normalement au prochain tick/retry, une
  // fois le verrou relâché. Relâché explicitement en fin de passe RÉUSSIE
  // (pour ne jamais retarder le tick suivant, légitime, de 60s) ;
  // volontairement PAS relâché si runOnePass()/warmFdCache() lève une
  // exception plus bas — l'expiration naturelle (55s) agit alors comme un
  // frein anti-retry-storm plutôt que de laisser un retry Cloudflare
  // immédiat retomber aussitôt sur le même problème. Fail-open si le verrou
  // lui-même ne peut pas être vérifié (Turso/Redis en panne) — même
  // principe que les autres garde-fous de ce fichier (noMatchFlags, etc.) :
  // on ne bloque jamais une vraie passe pour un verrou qu'on n'a pas pu lire.
  // ⚠️ AJOUT (18/10, constat utilisateur : 2-3 notifs quasi identiques pour le
  // MÊME but — même buteur, minutes 26'/27'/27' — reçues en rafale) : le
  // verrou ci-dessus protège contre une 2e exécution qui démarre pendant
  // qu'une 1ère tourne encore, MAIS sa libération (plus bas, `kv.del
  // (passLockKey)`) était INCONDITIONNELLE — n'importe quelle passe pouvait
  // supprimer le verrou, même celui d'une AUTRE passe plus récente. Scénario
  // concret : une passe A, sur un gros soir à beaucoup de matchs live, prend
  // plus de 55s (le TTL du verrou) à cause du travail séquentiel par match
  // (writePipe + notifyVercel, non parallélisés) — son verrou EXPIRE tout
  // seul avant qu'elle ait fini. Le tick suivant (60s) ne voit alors plus de
  // verrou, en pose un NOUVEAU et démarre une passe B EN PARALLÈLE de A, qui
  // tourne toujours — exactement la concurrence que ce verrou est censé
  // empêcher. Pire : quand A finit enfin, son `kv.del` supprime le verrou de
  // B (pas le sien, déjà expiré) avant que B ait terminé, ouvrant la porte à
  // une 3e passe C en parallèle de B — explique un TRIPLE envoi, pas
  // seulement double. Corrigé : chaque passe génère un jeton aléatoire propre
  // (`lockToken`) et ne supprime le verrou QUE s'il porte encore CE jeton
  // (comparaison avant suppression) — une passe en retard ne peut plus jamais
  // supprimer le verrou d'une passe plus récente qu'elle n'a pas posé.
  // N'élimine pas le cas où une passe dépasse carrément 55s (ça reste
  // possible sous forte charge), mais empêche la cascade "A supprime le
  // verrou de B" qui aggravait le problème au lieu de le limiter à un seul
  // doublon.
  const passLockKey = 'cron:passLock'
  const lockToken = `${Date.now()}-${Math.random().toString(36).slice(2)}`
  let lockAcquired = false
  try {
    lockAcquired = await kv.set(passLockKey, lockToken, { ex: 55, nx: true })
  } catch {
    lockAcquired = true
  }
  if (!lockAcquired) {
    return { events: 0, log: ['[cron] passe ignorée — une autre exécution est déjà en cours'], quiet: true }
  }
  async function releasePassLock() {
    try {
      const cur = await kv.get(passLockKey)
      if (cur === lockToken) await kv.del(passLockKey)
    } catch {}
  }

  const writeBookkeeping = shouldWriteDebugBookkeeping()
  if (writeBookkeeping) {
    try {
      await kv.set('cron:goals:lastRun', Date.now(), { ex: 7 * 24 * 3600 })
    } catch {}
  }

  // ⚠️ AJOUT (14/10, même soir que le verrou ci-dessus, NOUVEL incident :
  // constat utilisateur "ça se passait bien, puis à partir de la 40-45e,
  // plus rien — pas de mi-temps, pas de reprise, pas de buts après" sur
  // LASK Linz-Liverpool/Feyenoord-Côme, confirmé par /api/debug-push : la
  // dernière ligne de logHistory est le 3e but Linz à 17:24:05, puis RIEN
  // pendant 35+ minutes (cron.lastRunAgo stale), alors que la mi-temps de
  // ces 2 matchs tombait juste après (KO 16:48 + 40-45min). Root cause
  // trouvée en relisant le code tel qu'il existait DÉJÀ avant le fix du
  // verrou ce soir (vérifié via `git show`, cette ligne n'a jamais changé) :
  // `runOnePass(env)` n'a JAMAIS eu de try/catch à cet endroit. Si elle lève
  // une exception (pour une raison encore inconnue, peut-être spécifique à
  // cette mi-temps précise — aucun accès aux vrais logs d'exécution
  // Cloudflare depuis cet environnement pour la confirmer), TOUT s'arrête
  // net : aucun log n'est jamais construit (result.log n'existe pas),
  // aucun bookkeeping, et le verrou cron:passLock n'est jamais relâché
  // explicitement — exactement le silence total observé. Si cette
  // exception est déterministe (même cause à chaque minute), le Worker
  // reste bloqué dans cette boucle INDÉFINIMENT : chaque tick retente après
  // expiration du verrou (55s < 60s), échoue pareil, sans jamais rien
  // logger — un vrai trou noir, pas juste un délai borné comme le verrou
  // de concurrence le suppose. Corrigé : `runOnePass` est maintenant dans
  // son propre try/catch, qui écrit l'erreur DIRECTEMENT dans
  // cron:goals:logHistory (impossible de passer par result.log, qui
  // n'existe pas dans ce cas) — la prochaine fois que ça arrive, on aura le
  // message d'erreur réel au lieu d'un silence total, et le verrou est
  // relâché immédiatement (pas d'attente artificielle de 55s une fois
  // qu'on sait déjà que ça a échoué).
  let result
  try {
    result = await runOnePass(env)
  } catch (e) {
    try {
      const line = `${new Date().toISOString()} [cron] ERREUR runOnePass (passe avortée) : ${e?.message || e}${e?.stack ? ' | ' + String(e.stack).slice(0, 400) : ''}`
      await kv.rpush('cron:goals:logHistory', line)
      if (shouldTrimLogHistory()) await kv.ltrim('cron:goals:logHistory', -30_000, -1)
      await kv.expire('cron:goals:logHistory', 4 * 24 * 3600)
    } catch {}
    await releasePassLock()
    return { events: 0, log: [], quiet: true }
  }

  // Préchauffage FD.org (voir warmFdCache) — volontairement INDÉPENDANT de la
  // logique ESPN ci-dessus (early-return "aucun match aujourd'hui" incluse) :
  // Programme/Résultats/Classement sont consultés par les visiteurs même les
  // jours sans match en direct, donc ce préchauffage doit tourner tout le
  // temps, pas seulement pendant les fenêtres où le direct est actif.
  // 09/11 (demande utilisateur : beaucoup moins d'appels quand aucun match n'est en direct) :
  // le préchauffage du calendrier/classements/buteurs passe au rythme « repos » (toutes les
  // 30 min) dès qu'aucun championnat n'est en direct — avant, toutes les 4 min dès que la
  // passe n'était pas en mode repos (jours de match, même des heures avant le 1er coup d'envoi).
  const anyLiveNow =
    !!result.warmPlan &&
    Object.values(result.warmPlan).some(p => p?.lastLiveAt && Date.now() - p.lastLiveAt < WARM_LIVE_GRACE_MS)
  await warmFdCache(result.log, kv, result.quiet || !anyLiveNow)
  await warmLiveCompetitions(kv, result.warmPlan, result.log)

  if (writeBookkeeping) {
    try {
      await kv.set(
        'cron:goals:lastResult',
        JSON.stringify({
          at: Date.now(),
          events: result.events,
          source: 'cf-worker',
        }),
        { ex: 7 * 24 * 3600 },
      )
    } catch {}
  }

  try {
    if (result.log.length) {
      const stamped = result.log.map(l => `${new Date().toISOString()} ${l}`)
      await kv.rpush('cron:goals:logHistory', ...stamped)
      if (shouldTrimLogHistory()) await kv.ltrim('cron:goals:logHistory', -30_000, -1)
      await kv.expire('cron:goals:logHistory', 4 * 24 * 3600)
    }
  } catch {}

  await releasePassLock()

  return result
}

// ── Préchauffage cache FD.org (Programme/Résultats/Classement) ─────────────
// CONTEXTE (demande utilisateur, 23/07 — "si plusieurs personnes consultent
// l'app en même temps faudrait trouver une solution") : le budget FD.org
// partagé (8/min, voir MINUTE_CAP dans api/football.js) peut être épuisé
// pile au moment où un visiteur demande une requête JAMAIS encore mise en
// cache — dans ce cas précis, aucune copie stale n'existe pour servir de
// secours, la requête échoue dur (403/429 visible côté utilisateur). Plus il
// y a de visiteurs simultanés, plus ce cas devient probable.
//
// Solution : ce Worker (déjà actif chaque minute, gratuit, coût CPU quasi
// nul — le réseau ne compte pas dans le budget Cloudflare) rafraîchit
// PROACTIVEMENT, en tournante, les requêtes FD.org les plus demandées — une
// copie récente existe alors TOUJOURS en cache avant qu'un visiteur la
// demande, quel que soit le nombre de visiteurs simultanés. Appelle notre
// PROPRE /api/football (jamais FD.org directement) : passe par le même
// budget/circuit-breaker que les vrais utilisateurs, aucun chemin parallèle
// qui contournerait la protection existante.
//
// Liste limitée aux 6 grands championnats (FL1/PL/PD/BL1/SA/CL) × 2
// endpoints (calendrier+résultats fusionnés, classement) — la combinaison la
// plus consultée (Programme/Résultats/Classement). WC/EC/coupes nationales
// hors périmètre pour l'instant (trafic plus faible, moins exposées au
// problème).
// ⚠️ CORRIGÉ (constat utilisateur, 24/07 : "Programme LaLiga affiche Veuillez
// réessayer quelques secondes après un retour sur la page, pas les autres
// championnats") — Programme et Résultats ont été fusionnés le même jour en
// UN SEUL appel FD.org par compét (`/matches?season=X`, SANS `status=`, voir
// useMatchs.js fetchMatchesForComp) pour partager la même clé de cache Redis
// serveur. Cette liste ici n'avait PAS été mise à jour en même temps : elle
// continuait à préchauffer les 2 ANCIENNES clés (`status=FINISHED` et
// `status=SCHEDULED`), qui ne sont plus jamais demandées par personne depuis
// la fusion — la VRAIE clé désormais utilisée (`season=X`, sans status)
// n'était donc jamais préchauffée par ce Worker, et dépendait entièrement du
// trafic utilisateur réel pour obtenir sa toute première copie de secours
// ("stale", voir api/football.js) — si son tout premier appel réel tombait
// pile pendant un blocage FD.org (voir incidents 403 documentés le même
// jour), aucun filet de secours n'existait encore pour elle, contrairement
// aux clés plus anciennes déjà préchauffées depuis des mois. Remplacé les 2
// entrées `status=` par la vraie clé fusionnée.
function getClubSeasonWarm() {
  const now = new Date()
  const month = now.getUTCMonth() + 1
  const year = now.getUTCFullYear()
  return month <= 7 ? year - 1 : year
}
// ⚠️ 2e CORRECTIF le même jour (constat utilisateur : "Résultats charge,
// Programme jamais, même après le 1er correctif ci-dessus") — le 1er
// correctif ne réchauffait QUE `season=X`. Or fetchMatchesForComp
// (useMatchs.js) fait un 2e essai SANS season du tout dès que le résultat
// filtré du 1er essai est vide pour le statut demandé — exactement le cas de
// Programme (SCHEDULED) en ce moment : `season=X` (la saison qui vient de
// finir) ne contient QUE des matchs FINISHED, donc Programme est TOUJOURS
// obligé de retomber sur le repli sans season pour trouver les matchs à
// venir. Résultats (FINISHED), lui, est déjà satisfait par `season=X` seul —
// il n'atteint donc JAMAIS ce repli, qui reste une clé de cache Redis
// totalement différente et jamais préchauffée. D'où l'asymétrie observée :
// Résultats toujours bon, Programme jamais. Les deux URLs (avec ET sans
// season) sont maintenant préchauffées pour ne plus dépendre de qui, de
// Programme ou Résultats, "gagne la course" pour warmer la bonne clé.
// ⚠️ BUG TROUVÉ ET CORRIGÉ (retour utilisateur, log réel : tous les appels
// `season=1969`, échec systématique 403/404 depuis des heures) : FD_WARM_LIST
// est un `const` de PORTÉE MODULE — évalué UNE SEULE FOIS, au chargement du
// script par l'isolate Cloudflare, jamais réévalué ensuite. `getClubSeasonWarm()`
// était appelée directement DANS cette évaluation, donc `new Date()` s'exécutait
// à ce moment précis — hors de tout event/handler. Cloudflare Workers ne
// garantit PAS l'heure réelle pour `Date`/`Date.now()` en dehors d'un handler
// (fetch/scheduled) : par mesure de sécurité (anti timing side-channel), le
// scope module peut voir une horloge figée à l'epoch Unix (1970) — d'où
// `getUTCFullYear() - 1 = 1969`, gelé pour toute la durée de vie de l'isolate
// (potentiellement des heures/jours). Fix : season calculée PARESSEUSEMENT,
// à l'intérieur de warmFdCache() (appelée depuis handlePass(), donc dans le
// contexte réel du scheduled() handler — Date y est fiable). FD_WARM_LIST ne
// stocke plus qu'un marqueur `dynamicSeason: true`, résolu au moment de l'appel.
const FD_WARM_COMPS = ['FL1', 'PL', 'PD', 'BL1', 'SA', 'CL']
const FD_WARM_LIST = FD_WARM_COMPS.flatMap(id => [
  { apiPath: `/v4/competitions/${id}/matches`, qs: '', dynamicSeason: true },
  { apiPath: `/v4/competitions/${id}/matches`, qs: '' },
  { apiPath: `/v4/competitions/${id}/standings`, qs: '' },
])
const FD_WARM_BASE_URL = 'https://statfootix.vercel.app/api/football'

// Construit l'URL de préchauffage — résout dynamicSeason ICI (temps réel,
// dans le contexte du handler), jamais au chargement du module. Voir
// commentaire ci-dessus sur FD_WARM_LIST.
function buildWarmUrl({ apiPath, qs, dynamicSeason }) {
  const effectiveQs = dynamicSeason ? `season=${getClubSeasonWarm()}` : qs
  return `${FD_WARM_BASE_URL}?apiPath=${encodeURIComponent(apiPath)}${effectiveQs ? `&${effectiveQs}` : ''}`
}

// ⚠️ AJOUT (24/07, demande utilisateur : "un vrai dispositif" pour ne plus
// jamais se prendre de 429 FD.org) : la rotation aveugle ci-dessous protège
// les 18 clés "en moyenne" sur un cycle de 36min, mais un match qui vient de
// finir peut laisser Programme/Résultats/Classement de SA compétition à
// découvert jusqu'à 34min avant que la rotation ne repasse dessus par hasard
// — exactement le genre de trou qui a produit un vrai 429 (constat
// utilisateur, switch LaLiga→Serie A). Ce Worker sait déjà, À LA MINUTE
// PRÈS, quand un match finit VRAIMENT (isFinalConfirmed dans runOnePass,
// même garde-fou anti-faux-positif que la notif "Fin de match") — on
// réutilise ce signal : dès qu'un match d'une des 6 ligues suivies par
// FD.org (voir FD_WARM_COMPS) se termine, ses clés (calendrier ×2 +
// classement) passent en PRIORITÉ dans les prochains ticks de warmFdCache,
// à la place de la rotation aveugle — au lieu d'attendre le hasard du cycle.
// Toujours 1 seul vrai appel FD.org par minute au maximum (même discipline
// qu'avant), juste mieux ciblé sur ce qui vient RÉELLEMENT de changer plutôt
// que sur une rotation fixe déconnectée des vrais événements du jour.
const FD_SLUG_TO_WARM_COMP = {
  'fra.1': 'FL1',
  'eng.1': 'PL',
  'esp.1': 'PD',
  'ger.1': 'BL1',
  'ita.1': 'SA',
  'uefa.champions': 'CL',
}
const FD_PRIORITY_QUEUE_KEY = 'fd:warmPriority'

// Appelé depuis runOnePass juste après un FT confirmé (voir isFinalConfirmed) —
// met en file les index FD_WARM_LIST (calendrier + classement) de la
// compétition concernée, pour que warmFdCache les traite avant la rotation
// aveugle. Pas d'effet pour WC/EC (endpoint dateFrom/dateTo différent, voir
// useTodayMatches.js — hors scope de FD_WARM_LIST) ni pour une compétition
// non couverte par FD.org (NL/CAN/COPA/UEL/UECL, ESPN pur) — `comp` est alors
// `undefined` et la fonction ne fait rien.
async function queueFdPriorityRefresh(kv, slug, log) {
  const comp = FD_SLUG_TO_WARM_COMP[slug]
  if (!comp || !kv) return
  try {
    const indices = FD_WARM_LIST.map((entry, i) => ({ entry, i }))
      .filter(
        ({ entry }) =>
          entry.apiPath === `/v4/competitions/${comp}/matches` ||
          entry.apiPath === `/v4/competitions/${comp}/standings`,
      )
      .map(({ i }) => i)
    if (indices.length === 0) return
    await kv.rpush(FD_PRIORITY_QUEUE_KEY, ...indices.map(String))
    // Garde-fou anti-croissance illimitée (ne devrait normalement jamais
    // dépasser ~18 vu le nombre fini de clés possibles) — même pattern que
    // cron:goals:logHistory plus haut dans ce fichier.
    await kv.ltrim(FD_PRIORITY_QUEUE_KEY, -60, -1)
    await kv.expire(FD_PRIORITY_QUEUE_KEY, 3600)
    log.push(`[fd-warm:queue] ${comp} → ${indices.length} clé(s) mise(s) en priorité (FT confirmé)`)
  } catch (e) {
    log.push(`[fd-warm:queue] error=${e.message}`)
  }
}

// Un seul élément traité par tick (1min) au maximum : soit une clé en attente
// suite à un vrai FT (queueFdPriorityRefresh ci-dessus), soit — file vide —
// l'entrée suivante de la rotation aveugle habituelle (aligné sur le TTL
// serveur le plus court, FINISHED=120s — voir getTtl() dans api/football.js).
// Rotation déterministe basée sur l'horloge (pas besoin de state Redis dédié)
// pour le cas passif : cycle complet de la liste (18 entrées, 6 compét × 3 :
// matches avec season, matches sans season, standings) en 36min. Consomme au
// pire 1 des 8 créneaux/min disponibles par tick, jamais plus — impact
// négligeable sur le budget partagé avec les vrais utilisateurs même les
// jours de match chargés (plusieurs FT à la même minute se drainent sur les
// ticks suivants, pas d'un coup).
// ⚠️ AJOUT (03/08, demande utilisateur : "le jour où y'a pas de match y'a
// déjà 100k commandes cramées, comment optimiser sans casser le direct") —
// AVANT ce fix, seule la rotation aveugle plus bas était déjà espacée à 1
// tick sur 2 (voir `now.getMinutes() % 2`) — mais le kv.lpop(priorityQueue)
// juste en dessous tournait, lui, à CHAQUE minute, INCONDITIONNELLEMENT,
// 1440 fois/jour, MÊME les jours sans un seul match qui se termine (donc la
// file d'attente reste vide en permanence — cas de très loin le plus
// fréquent hors saison/période creuse). Coût : ~1440 commandes Redis/jour
// (~43K/mois) pour vérifier une file quasi toujours vide. Alignée sur LE
// MÊME gate horloge que la rotation juste en dessous (déjà en place, déjà
// jugé sans risque pour Programme/Résultats/Classement — TTL le plus court
// 120s largement au-dessus de 2min) : au pire, un match qui vient de finir
// attend jusqu'à 1min de plus avant que SA priorité soit traitée — sans
// aucun rapport avec le direct (score/buts/notifs, gérés entièrement par le
// pipeline runOnePass ci-dessus, jamais touché ici) — juste un délai
// négligeable sur la fraîcheur de Résultats/Classement juste après un FT.
// ⚠️ AJOUT (question utilisateur : "pourquoi ça coûte encore des milliers de
// commandes des jours ENTIERS sans le moindre match, même les heures sans
// rien en direct ?") : ce préchauffage tourne INCONDITIONNELLEMENT 24h/24
// (voir commentaire en tête de handlePass — Programme/Résultats/Classement
// sont consultés même sans match en direct, donc ce warm ne peut pas dépendre
// de l'optimisation "jour vide" ci-dessus). Espacé 1 tick sur 2 (2min) le
// 03/08 ; repassé à 1 tick sur 4 (4min) ici — double la marge par rapport à
// avant. Contrepartie honnête : le TTL le plus court protégé (FINISHED/
// standings, 120s) est désormais plus court que ce cycle de préchauffage —
// une clé peut donc rester stale jusqu'à ~2min de plus avant d'être
// rafraîchie PROACTIVEMENT. Sans risque de casse pour autant : ce préchauffage
// n'est qu'un FILET DE SECOURS (voir commentaire plus haut, "copie stale
// servie en secours") — un vrai visiteur qui tombe sur une clé pas encore
// rechauffée déclenche simplement son propre vrai appel FD.org (protégé par
// le même budget/circuit-breaker que d'habitude, voir api/football.js), au
// lieu d'un cache HIT instantané — juste un peu de latence en plus dans ce
// cas précis (rare), jamais d'erreur/429 nouveau.
// ⚠️ AJOUT (investigation : "~10K commandes Upstash un mardi SANS aucun
// match") : ce warm tournait à la même cadence (1 tick/4min, 24h/24) qu'il y
// ait match ou non — alors que runOnePass SAIT déjà, sans lecture Redis
// supplémentaire (résultat déjà calculé, voir `quiet` sur les 2 early-return
// du skip-fast-path ci-dessus), quand la journée est confirmée sans match ni
// reprise imminente. Programme/Résultats/Classement ne bougent pas entre 2
// matchs — pas besoin de les réchauffer aussi souvent dans ce cas précis.
// Cadence ralentie à 1 tick/30min (au lieu de 4min) quand `quiet` est vrai :
// divise ce poste par 7,5 les jours creux (lpop file de priorité + fetch
// warm → ~6-8 commandes Redis côté api/football.js à chaque tick, voir son
// rate-limit/cache), sans aucun effet les jours de match (`quiet` redevient
// faux dès qu'un match est suivi ou programmé sous peu — TTL le plus court
// protégé, 120s, reste largement couvert par les 2 cadences). 30min plutôt
// qu'un intervalle encore plus long : un jour "quiet" reste réversible à tout
// moment (nouveau match ajouté au calendrier en dernière minute, voir
// emptyDayKey plus haut) — on garde une marge de fraîcheur raisonnable pour
// le tout premier visiteur de la journée, plutôt que de pousser l'économie
// au maximum théorique au prix d'un 1er chargement plus souvent en cache MISS.
function shouldWarmFdCache(quiet) {
  const m = new Date().getMinutes()
  return quiet ? m % 30 === 0 : m % 4 === 0
}

// ⚠️ AJOUT (02/11, "Top Queries" Turso — c'était LE plus gros poste de
// lecture de toute l'app : 2,58M lignes lues pour 900 appels, ~2870/appel).
// `ltrim('cron:goals:logHistory', -30_000, -1)` était appelé après CHAQUE
// rpush (donc à chaque KO/but/carton/mi-temps/reprise/FT loggé, sur
// N'IMPORTE quel match) — pour vérifier et éventuellement couper une file
// qui, en régime normal, est très loin d'avoir atteint son plafond de
// 30 000 lignes. Même index posé dessus, SQLite doit comparer chaque ligne
// de la partition pour savoir si elle fait partie des N à garder — coût
// proportionnel à la taille de la file à CHAQUE appel, quasi toujours pour
// ne rien couper du tout. Plutôt que de retenter d'optimiser la requête
// elle-même (déjà tenté une fois pour expire(), limité), on réduit
// simplement la fréquence : un tirage à faible probabilité (1 chance sur 50
// en moyenne) suffit largement à garder la file sous 30 000 (le pire cas
// réaliste — quelques dizaines de lignes de plus avant le prochain
// passage — est totalement anodin face à ce plafond), tout en divisant le
// coût par ~50x. Le TTL de 4 jours (expire()) reste la vraie garantie de
// non-croissance infinie, ltrim n'est qu'un garde-fou de taille en plus.
function shouldTrimLogHistory() {
  return Math.random() < 0.02
}

// 05/11 (demande utilisateur : "le classement buteurs met ~1 min à charger, il faut que ce soit
// instantané") : les buteurs n'étaient JAMAIS préchauffés (FD_WARM_LIST = matches + classement
// seulement) — le premier visiteur d'une ligue après un moment calme déclenchait un vrai appel
// FD.org, et s'il tombait sur un budget saturé, il attendait ou échouait. On préchauffe donc la
// clé EXACTE que demande le client quand aucune mise à jour n'est due (`limit=500&live=0`, voir
// fetchScorersData dans useScorers.js, TTL serveur 6 h — api/football.js getTtl). Un tick sur deux
// créneaux libres (m%4===2 ; m%30===15 en mode calme) : jamais la même minute que le préchauffage
// existant (m%4===0 / m%30===0), donc 1 seul appel par minute au maximum comme avant. Tant que la
// copie Redis est valide, l'appel est un simple HIT côté serveur (0 appel FD.org, 0 budget) — il ne
// coûte un vrai appel que quand la copie a expiré (≤ 1 fois / 6 h / compétition).
const FD_WARM_SCORERS_COMPS = ['FL1', 'PL', 'PD', 'BL1', 'SA', 'CL']
async function warmScorersLive0(log, quiet) {
  const slot = quiet ? 30 * 60_000 : 240_000
  const comp = FD_WARM_SCORERS_COMPS[Math.floor(Date.now() / slot) % FD_WARM_SCORERS_COMPS.length]
  const url = `${FD_WARM_BASE_URL}?apiPath=${encodeURIComponent(`/v4/competitions/${comp}/scorers`)}&limit=500&live=0`
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(8_000) })
    if (!res.ok) log.push(`[fd-warm:scorers:${comp}] status=${res.status}`)
  } catch (e) {
    log.push(`[fd-warm:scorers:${comp}] error=${e.message}`)
  }
}

async function warmFdCache(log, kv, quiet) {
  try {
    const mnt = new Date().getMinutes()
    if (quiet ? mnt % 30 === 15 : mnt % 4 === 2) {
      await warmScorersLive0(log, quiet)
      return
    }
    if (kv && shouldWarmFdCache(quiet)) {
      try {
        const queued = await kv.lpop(FD_PRIORITY_QUEUE_KEY)
        if (queued != null) {
          const idx = Number(queued)
          if (Number.isInteger(idx) && FD_WARM_LIST[idx]) {
            const entry = FD_WARM_LIST[idx]
            const url = buildWarmUrl(entry)
            const res = await fetch(url, { signal: AbortSignal.timeout(8_000) })
            if (!res.ok) log.push(`[fd-warm:priority:${entry.apiPath}] status=${res.status} url=${url}`)
            else log.push(`[fd-warm:priority:${entry.apiPath}] ok`)
            return
          }
        }
      } catch (e) {
        log.push(`[fd-warm:priority] error=${e.message}`)
      }
    }

    if (!shouldWarmFdCache(quiet)) return
    const idx = Math.floor(Date.now() / 240_000) % FD_WARM_LIST.length
    const entry = FD_WARM_LIST[idx]
    const url = buildWarmUrl(entry)
    const res = await fetch(url, { signal: AbortSignal.timeout(8_000) })
    if (!res.ok) log.push(`[fd-warm:${entry.apiPath}] status=${res.status} url=${url}`)
  } catch (e) {
    log.push(`[fd-warm] error=${e.message}`)
  }
}

// Comparaison constant-time (audit sécurité, cohérent avec safeCompare côté
// Vercel dans api/debug-push.js / api/cron-goals.js). Le runtime Worker n'a
// pas node:crypto (donc pas crypto.timingSafeEqual) — implémentation manuelle :
// on compare TOUJOURS la longueur du secret attendu (jamais la longueur reçue,
// qui pourrait fuiter via son propre timing) et on XOR chaque caractère sans
// sortir en avance sur une différence, pour ne pas laisser le temps de réponse
// varier selon où survient le premier caractère différent.
// ── Classement + buteurs tenus à jour par le serveur pendant les matchs (09/11) ──────────
// Demande utilisateur : « que le Worker mette à jour le classement et les buteurs, seulement
// pendant les matchs en cours, puis une dernière fois environ 1 h après les matchs ».
// `warm:plan` = { [codeFD]: { lastLiveAt, finalDone } } — lu dans le mget de début de passe
// (0 sous-requête en plus, même en mode repos), écrit au plus toutes les 4 min par
// championnat en direct + une fois pour la mise à jour finale.
//   • en direct (vu en direct il y a < 6 min) : classement toutes les 4 min, buteurs toutes
//     les 8 min, décalés par championnat — juste avant l'expiration de la copie serveur
//     (api/football.js : classement 5 min, buteurs 10 min) → l'app lit toujours une copie
//     prête, instantanée ;
//   • 60 min après la dernière fois où le championnat était en direct : une dernière mise à
//     jour (classement + buteurs), puis plus rien jusqu'au prochain match.
// Les appels ne lisent pas la réponse (même principe que warmScorersLive0) : coût CPU
// quasi nul ici ; au plus 4 appels par passe.
const WARM_PLAN_KEY = 'warm:plan'
const WARM_LIVE_GRACE_MS = 6 * 60_000
const WARM_FINAL_AFTER_MS = 60 * 60_000
const WARM_FINAL_MAX_MS = 6 * 3600_000
const WARM_MAX_PER_PASS = 4

async function updateWarmPlan(kv, rawPlan, allEvents, now, log) {
  const plan = safeJsonParse(rawPlan, null) ?? {}
  try {
    const nowMs = now.getTime()
    const liveSlugs = new Set()
    for (const { slug, evt } of allEvents ?? []) {
      const st = evt?.competitions?.[0]?.status ?? evt?.status
      if (st?.type?.state === 'in') liveSlugs.add(slug)
    }
    let changed = false
    for (const [slug, comp] of Object.entries(FD_SLUG_TO_WARM_COMP)) {
      if (!liveSlugs.has(slug)) continue
      const p = plan[comp]
      if (!p?.lastLiveAt || p.finalDone || nowMs - p.lastLiveAt >= 4 * 60_000) {
        plan[comp] = { lastLiveAt: nowMs, finalDone: false }
        changed = true
      }
    }
    if (changed) await kv.set(WARM_PLAN_KEY, JSON.stringify(plan), { ex: 2 * 86400 })
  } catch (e) {
    log.push(`[warm:plan] error=${e.message}`)
  }
  return plan
}

async function warmLiveCompetitions(kv, plan, log) {
  if (!plan || typeof plan !== 'object') return
  const nowMs = Date.now()
  const minute = new Date().getMinutes()
  const finals = []
  const live = []
  let changed = false
  FD_WARM_COMPS.forEach((comp, idx) => {
    const p = plan[comp]
    if (!p?.lastLiveAt) return
    const since = nowMs - p.lastLiveAt
    const standingsUrl = `${FD_WARM_BASE_URL}?apiPath=${encodeURIComponent(`/v4/competitions/${comp}/standings`)}`
    const scorersUrl = `${FD_WARM_BASE_URL}?apiPath=${encodeURIComponent(`/v4/competitions/${comp}/scorers`)}&limit=500`
    if (since < WARM_LIVE_GRACE_MS) {
      if ((minute + idx) % 4 === 0) live.push([comp, 'classement', standingsUrl])
      if ((minute + idx) % 8 === 2) live.push([comp, 'buteurs', scorersUrl])
    } else if (!p.finalDone && since >= WARM_FINAL_AFTER_MS && since < WARM_FINAL_MAX_MS) {
      finals.push([comp, 'classement final', standingsUrl], [comp, 'buteurs final', scorersUrl])
      plan[comp] = { ...p, finalDone: true }
      changed = true
    }
  })
  const todo = [...finals, ...live].slice(0, WARM_MAX_PER_PASS)
  if (todo.length) {
    await Promise.allSettled(
      todo.map(async ([comp, what, url]) => {
        try {
          const res = await fetch(url, { signal: AbortSignal.timeout(8_000) })
          if (!res.ok) log.push(`[warm:${comp}:${what}] status=${res.status}`)
        } catch (e) {
          log.push(`[warm:${comp}:${what}] error=${e.message}`)
        }
      }),
    )
  }
  if (changed) {
    try {
      await kv.set(WARM_PLAN_KEY, JSON.stringify(plan), { ex: 2 * 86400 })
    } catch (e) {
      log.push(`[warm:plan] error=${e.message}`)
    }
  }
}

function safeCompare(received, expected) {
  let diff = received.length === expected.length ? 0 : 1
  const len = expected.length
  for (let i = 0; i < len; i++) {
    diff |= (received.charCodeAt(i) || 0) ^ expected.charCodeAt(i)
  }
  return diff === 0
}

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(handlePass(env))
  },
  // Handler HTTP manuel — pratique pour tester/déclencher une passe à la main
  // pendant le déploiement, protégé par le même secret que Vercel.
  async fetch(req, env) {
    const url = new URL(req.url)
    const secret = url.searchParams.get('secret') ?? req.headers.get('x-cron-secret') ?? ''
    if (!env.CRON_SECRET || !safeCompare(secret, env.CRON_SECRET)) {
      return new Response(JSON.stringify({ error: 'Non autorisé' }), { status: 401 })
    }
    // 25/11 : test manuel du rappel du matin pour UN match (?morningTest=<id ESPN>), à n'importe quelle
    // heure — envoie le vrai message aux abonnés qui suivent l'une des deux équipes, sans toucher à
    // la liste « déjà envoyés » du jour. Même protection par secret que la passe manuelle.
    const morningTest = url.searchParams.get('morningTest')
    if (morningTest) {
      const kv = await createKv(env)
      env._kv = kv
      env._isRecoveryPass = false
      const log = []
      const now = new Date()
      let prevPub = null
      try {
        prevPub = safeJsonParse(await kv.get(PUB_ALL_KEY), null)
      } catch {}
      await morningRemindersInner(env, kv, prevPub, now, dateStr(now), log, { force: morningTest })
      return new Response(JSON.stringify({ ok: true, morningTest, log }, null, 2), {
        headers: { 'Content-Type': 'application/json' },
      })
    }
    const result = await handlePass(env)
    return new Response(JSON.stringify({ ok: true, ...result }), {
      headers: { 'Content-Type': 'application/json' },
    })
  },
}
