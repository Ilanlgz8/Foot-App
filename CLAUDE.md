# StatFootix — PWA Football

React + Vite + Vercel. Déployé sur `https://statfootix.vercel.app`.

## Stack
- **Frontend** : React 18, Vite, React Router, React Query, vite-plugin-pwa (Workbox)
- **APIs** : ESPN (primaire, live), football-data.org (matchs/classements). api-football (compos) **désactivé définitivement** (`PERMANENTLY_DISABLED` dans `api/apifootball.js` — compte suspendu à répétition, ESPN/FD.org couvrent déjà l'essentiel en fallback). xG retiré (`api/fifa-live.js`) : jamais présent en pratique dans le boxscore ESPN, aucune intégration FotMob n'a jamais existé malgré une ancienne mention ici
- **Backend Vercel** : `/api/*` serverless functions (12/12 — limite dure Hobby, plus aucun slot libre : tout nouvel endpoint doit être fusionné dans un fichier existant)
- **Push notifs** : Web Push VAPID via `web-push`, subscriptions dans Upstash Redis (KV)
- **Cache scoreboard ESPN** (`api/espn.js`, clés `espn:sb:*`) : sur Turso (SQLite distribué,
  `src/utils/tursoCache.js`) si `TURSO_DATABASE_URL`/`TURSO_AUTH_TOKEN` sont configurées côté
  Vercel, sinon repli automatique sur Upstash Redis — voir l'entrée du 01/10 dans Problèmes
  connus/résolus. Rate-limit, H2H, news... restent sur Redis côté Vercel.
- **État du Worker Cloudflare** (`cf-worker/src/index.js`, polling+notifs — voir plus bas) : sur
  Turso aussi (`cf-worker/src/tursoKv.js`, MÊME base Turso `statfootix` que ci-dessus, tables
  différentes) si `TURSO_DATABASE_URL`/`TURSO_AUTH_TOKEN` sont configurées comme SECRETS
  Cloudflare (`wrangler secret put`, voir `cf-worker/wrangler.toml`), sinon repli intégral sur
  Redis — voir l'entrée du 01/10 "Migration de l'état du Worker Cloudflare vers Turso". Couvre
  TOUT l'état de ce fichier, y compris les verrous anti-doublon but/carton/KO/FT (émulation SQL
  de l'atomicité SET NX de Redis, choix assumé par l'utilisateur après mise en garde explicite
  sur le risque — voir cette même entrée pour le détail).
- **Temps quasi réel** : Ably (pub/sub) — `api/fifa-live.js` publie sur `live-{matchId}` quand un poll détecte un vrai changement ; `useLiveMinute.js` s'abonne et relance son propre poll en réveil (complément du poll, ne le remplace pas)
- **Fast-path cache partagé** (`api/fifa-live.js`) : marqueur `fm:fresh:{id}` (TTL 12s) posé à chaque calcul réel (fetch ESPN/FIFA + matching). Si TOUS les matchs demandés par un client ont ce marqueur encore valide (posé par un AUTRE utilisateur entre-temps), le calcul complet est sauté et le dernier résultat Redis renvoyé directement — le coût CPU par utilisateur baisse quand il y a plus de spectateurs simultanés sur les mêmes matchs, au lieu d'augmenter
- **Cron (polling ESPN + notifs)** : Worker Cloudflare (`cf-worker/`, gratuit, Cron Trigger `* * * * *`) — fait le fetch ESPN + la détection (but/carton/KO/mi-temps/fin) chaque minute, coût CPU quasi nul (le réseau ne compte pas dans le budget CPU Cloudflare). N'appelle `/api/cron-goals` (mode `notify`, voir plus bas) QUE quand un vrai événement est détecté — Vercel ne fait plus que l'envoi push (VAPID + chiffrement par abonné), quelques dizaines de fois/jour de match au lieu de 1440x/jour inconditionnellement. Ancien schéma (cron-job.org → tout sur Vercel 1x/min 24/7) conservé intact en fallback manuel dans le même fichier — voir `cf-worker/README.md` pour le contexte complet et la procédure de déploiement/rollback.
- **Robustesse** : `ErrorBoundary` (`src/components/ErrorBoundary.jsx`) autour de chaque route dans `App.jsx` (keyée par pathname) + une autour de tout le shell — un bug de rendu imprévu dans une page ne fait plus planter toute l'app (navbar comprise), contient les dégâts à la page concernée. Tests unitaires (`vitest`) sur la logique la plus fragile : `src/utils/liveDetection.test.js` (détection ESPN/FIFA, buteurs/cartons, recap — logique partagée entre `api/cron-goals.js` et `cf-worker/`) et `src/utils/calcProno.test.js` (modèle de pronostic).

## Architecture clé

### Live
- `LiveProvider` (context) — polling ESPN global, survit aux changements de route
- `useLiveMinute.js` — watchdog ESPN, met à jour le state (sons retirés)
- `liveTracker.js` — source de vérité des matchs live (localStorage)
- `matchStateTracker.js` — state machine par match (kickoffAt, pausedAt, ft…)
- Route `/live` → `Live.jsx` (grille de cards) → clic → `/live/:matchId` → `LiveMatchPage.jsx`

### Notifications
- **Source unique** : cron `/api/cron-goals` envoie VAPID push à tous les abonnés Redis
- `useLiveMinute.js` N'APPELLE PLUS les fonctions notify (supprimé pour éviter doublons)
- `notify.js` garde les fonctions comme fallback mais n'est plus appelé en live
- `usePushNotifications.js` — hook d'abonnement, auto-subscribe au 1er lancement, re-sync Redis toutes les 5 min
- `NotificationBell.jsx` — dans la navbar, utilise `usePushNotifications`
- `public/sw-push.js` — handler `push` event dans le service worker (importé via `importScripts`)
- **Filtre des notifs (23/11)** : `subscriberWantsThis` (api/cron-goals.js) — équipes seules → que ces équipes ; équipes + championnats → championnats cochés ET équipes (même hors de ces championnats) ; championnats seuls → ces championnats ; rien → tout. Rappel du matin : équipes seulement (`clubsOnly`).

### Assistant IA (Pronos)
- `Pronos.jsx` — switcher top-level `mode` (`pronos`/`ia`, 2 boutons tout en haut de la page, indépendant de `activeTab`) ; Assistant accessible sans rejoindre de groupe
- `AiAssistant.jsx` — chat foot uniquement (règles, historique, clubs, joueurs, tactique). **Remplace l'ancien Simulateur** (confrontation hypothétique 2 équipes, score exact simulé) — retiré le 28/08 après 2 réécritures du modèle statistique qui donnait encore trop souvent des scores plats (1-1), demande explicite utilisateur de passer à une IA plutôt que continuer à bricoler le modèle
- Backend : `api/apifootball.js` mode `ask` (POST `{mode:'ask', question}`) — fichier déjà mort en pratique (`PERMANENTLY_DISABLED`, voir Stack), slot réutilisé sans toucher son comportement GET existant (12/12 fonctions, aucun autre slot libre)
- Modèle : Cloudflare Workers AI (`@cf/meta/llama-3.1-8b-instruct`), REST API (`api.cloudflare.com/client/v4/accounts/{id}/ai/run/...`), même compte Cloudflare que `cf-worker/`. Gratuit jusqu'à 10 000 neurones/jour (~15-25 réponses) — **aucun fallback payant** au-delà, erreur claire côté client une fois le quota atteint (cohérent avec le reste de l'app, 100% APIs gratuites)
- Rate limit Redis : cap global 15/jour + cap 3/jour/IP (`ai:ask:day:*` dans Upstash), reset 00:00 UTC
- System prompt scope strictement le foot et interdit explicitement d'inventer un score/classement — le modèle n'a AUCUN accès aux données live de l'app (rappelé aussi dans l'UI, `AI_NOTE`)
- `api/h2h.js` + `src/data/fdcoukTeamNames.js` — H2H multi-années (jusqu'à 6 saisons), football-data.co.uk (site distinct de football-data.org, CSV statiques sans clé API), utilisé par l'onglet H2H réel d'un match (`useH2HRows`, `MatchModal.jsx`, opt-in `extendedH2H`). Limite honnête : fichiers PAR championnat national, aucune confrontation européenne (ex. PSG-Bayern) n'y figure jamais

### Modal / Onglets
- `MatchModal.jsx` — modal pré-match avec onglets (Stats/Compos/Classement/Prono)
- `useSwipe.js` — swipe tactile fluide avec finger-follow, axis locking, spring-back
- `StandingsTable.jsx` — composant partagé classement (utilisé dans Classement.jsx et MatchModal)
- Swipe classement : détecte la limite de scroll horizontal avant de changer d'onglet

## Fichiers importants
```
src/
  components/
    Live.jsx          — grille des matchs live
    MatchModal.jsx    — modal pré/pendant match (exporte LiveStatsTab, ComposTab, ClassementTab, PronoSection)
    StandingsTable.jsx
    NotificationBell.jsx
    Classement.jsx
    navbar.jsx
    ErrorBoundary.jsx — filet de sécurité anti-écran-noir, utilisé dans App.jsx
  pages/
    LiveMatchPage.jsx  — page dédiée /live/:matchId
    LiveMatchPage.css
  hooks/
    useLiveMinute.js   — watchdog ESPN (pas de notify, sons retirés)
    useSwipe.js        — swipe tactile
    usePushNotifications.js
    useStandings.js
    useTeamForm.js
    liveTracker.js
    useOnline.js
  context/
    LiveProvider.jsx
  utils/
    notify.js          — fonctions notif avec translateTeam + persistance localStorage
    matchStateTracker.js
    matchUtils.js
    calcProno.js        — modèle de pronostic (voir calcProno.test.js)
    liveDetection.js    — détection ESPN/FIFA PARTAGÉE entre api/cron-goals.js et
                           cf-worker/ (voir liveDetection.test.js) — source unique,
                           ne JAMAIS redupliquer dans l'un des deux sans l'autre
  data/
    teamNames.js       — TEAM_NAMES_FR + translateTeam()
    competitions.js
  App.jsx
  live.css
  matchModal.css

api/
  cron-goals.js   — mode `notify` (appelé par cf-worker/, envoi push uniquement) + mode complet
                    historique (polling ESPN, fallback manuel si le Worker Cloudflare est en panne)
  subscribe.js    — stocke subscriptions dans Redis (rate limit 20/h, check Origin)
  vapid-key.js    — expose la clé VAPID publique (+ token Ably via ?ably=1)
  debug-push.js   — diagnostic : nb subs Redis, VAPID ok (protégé par CRON_SECRET)
  espn.js         — proxy ESPN (scoreboard/summary/recap), rate limit 60/min/IP
  fifa-live.js    — live WC+club (FIFA+ESPN), fast-path cache partagé (voir Stack)
  fifa-lineups.js — compos/stats FIFA (WC), rate limit 30/min/IP (amplification)
  football.js     — proxy football-data.org, budget global 7/min + spacing
  apifootball.js  — PERMANENTLY_DISABLED pour les compos (voir Stack) + mode
                    `ask` fusionné (Assistant IA foot, Cloudflare Workers AI,
                    voir Architecture clé > Assistant IA)
  pulse.js        — (fusion pulse+curve) prono/courbe post-match
  news.js         — agrégateur RSS, cache Redis 5min
  h2h.js          — H2H multi-années même championnat (football-data.co.uk,
                    CSV statiques sans clé, voir Architecture clé > Assistant IA)
  (12/12 — dernier slot libre utilisé, plus aucune marge : tout nouvel
  endpoint doit être fusionné dans un fichier existant)

public/
  sw-push.js      — service worker push handler (vanilla JS, importé par Workbox)

cf-worker/
  src/index.js    — Worker Cloudflare : polling ESPN + détection, appelle /api/cron-goals
                    (mode notify) uniquement quand il y a vraiment un événement à notifier
  src/tursoKv.js  — adaptateur Turso (01/10) réimplémentant le sous-ensemble @upstash/redis
                    utilisé par index.js (get/set/mget/del/sadd/srem/scard/rpush/lpop/ltrim/
                    pipeline, y compris l'émulation SET NX pour les verrous anti-doublon) —
                    utilisé si TURSO_DATABASE_URL/TURSO_AUTH_TOKEN sont configurées comme
                    secrets Cloudflare, sinon repli intégral sur Redis (voir wrangler.toml)
  wrangler.toml   — Cron Trigger toutes les minutes + liste des secrets (dont Turso, optionnel)
  README.md       — procédure de déploiement/vérification/rollback
```

## Env vars Vercel (toutes configurées)
- `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`
- `CRON_SECRET` — header `x-cron-secret` requis pour `/cron-goals` et `/debug-push`
- `KV_REST_API_URL`, `KV_REST_API_TOKEN` — Upstash Redis
- `FOOTBALL_DATA_API_KEY` — football-data.org
- `API_FOOTBALL_KEY` — api-football (clé toujours présente mais inutilisée, voir `PERMANENTLY_DISABLED`)
- `ABLY_API_KEY` — pub/sub temps quasi réel (token borné généré via `/api/vapid-key?ably=1`)
- `CF_ACCOUNT_ID`, `CF_AI_API_TOKEN` — Cloudflare Workers AI (Assistant IA, `api/apifootball.js` mode `ask`). Même compte Cloudflare que `cf-worker/` : ID de compte visible dans le dashboard Cloudflare (barre latérale droite) ; token créé dans dashboard Cloudflare → "Manage Account" → "Account API Tokens" → "Create Token" → template "Workers AI" (ou permission personnalisée "Account.Workers AI: Read/Edit")
- `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN` — base Turso `statfootix` (AWS EU West Ireland), configurées côté Vercel ET comme secrets Cloudflare (`wrangler secret put`). Côté Vercel : cache scoreboard ESPN (`espn_cache`) et lecture des publications du Worker (`worker_kv`, `workerKvGet`). Côté Worker : tout son état (`worker_kv`/`worker_set`/`worker_queue`). Le reste (rate-limit, H2H, news, pronos, abonnements push) reste sur Upstash Redis. Jeton : dashboard Turso → base → « Create Token » (affiché une seule fois).

## État actuel (10/11) — à lire avant toute modification
Historique complet de chaque problème/correction : `docs/HISTORIQUE.md` (déplacé d'ici le 10/11).

### Principe : le serveur décide, l'app affiche
- **Worker Cloudflare** (`cf-worker/`, plan GRATUIT obligatoire — refus de payer : ≤ 10 ms CPU visés, ≤ 50 sous-requêtes/passe, 1 passe/min). Interroge ESPN via `/api/espn` (ESPN bloque Cloudflare), détecte buts/cartons/fins, envoie les notifs via `/api/cron-goals?mode=notify`.
- **`pub:all`** (Turso `worker_kv`, écrit au plus 1×/passe si l'empreinte change ou > 2 min) : `live.events` (état officiel par événement ESPN, `final` = fin confirmée) + `feed` (matchs d'aujourd'hui/hier par compétition, champs réduits). Lu par `api/fifa-live.js` (`serverState` joint à chaque réponse) et `api/espn.js?feed=1` (Accueil).
- **App** : `serverStateVerdict` (utils/serverLiveState.js) — un match suivi par le serveur n'utilise plus les garde-fous locaux (`isServerManaged` dans useLiveMinute.js) ; fin locale seulement si le serveur ne répond plus 10 min. L'ancienne logique locale reste pour les matchs non suivis par le serveur.
- **Accueil, matchs du jour** : `fetchEspnPortionFromFeed` (1 requête) si le flux est frais, sinon ancienne méthode (~20 calendriers).

### Rythme des appels (économie validée par mesures)
- Worker, couple compétition+date « au repos » (que des matchs à > 3 h ou finis depuis > 3 h) : revérifié 2 min sur 30 ; à < 3 h d'un coup d'envoi : toutes les 2 min (parité) ; en direct : chaque minute. Préchauffage FD (`warmFdCache`) : toutes les 30 min s'il n'y a rien en direct, sinon toutes les 4 min.
- Worker, classement + buteurs (`warm:plan`, `warmLiveCompetitions`) : pendant les matchs d'un championnat FL1/PL/PD/BL1/SA/CL → classement toutes les 4 min, buteurs toutes les 8 min ; 1 h après le dernier passage en direct → une mise à jour finale. TTL serveur (`api/football.js`) : classement 5 min, buteurs 10 min.
- App : matchs du jour toutes les 2 min si un match est en direct / commence dans < 3 h / a commencé il y a < 3 h ; sinon 30 min. Page Classement ouverte pendant un match de la compétition : classement 5 min, buteurs 10 min.
- Mesures (10/11) : Worker ~15-16 ms CPU médian (avant 30), 0 erreur ; Vercel ~5 min CPU/jour (avant 12-16), limite Hobby 4 h / 30 jours glissants (au-delà : projet mis en pause).

### CPU Vercel (19/11) — projet suspendu une fois pour dépassement (4 h / 30 jours, plan Hobby)
- Compteur par fonction : `api/_cpuMeter.js` (Redis `cpu:AAAA-MM-JJ`), lecture `/api/debug-push?cpu=1` (ou Upstash → Data Browser). Mesure du 19/11 : calendriers ESPN (`espn:scoreboard`) ≈ 75 % du CPU, 147 ms/appel. **Coupé par défaut depuis le 22/11** (coûtait des milliers de commandes Upstash/jour) : `CPU_METER=1` côté Vercel + Redeploy pour mesurer une journée. Mesures 19-21/11 après corrections : 4,4 / 5,2 / 4,7 min de CPU par jour.
- Corrections : mois de calendrier gardés en mémoire (`getMonthEvents`, api/espn.js) ; connexions ESPN réutilisées (`api/_espnHttp.js`, aussi mode groupé du Worker, fifa-live) ; `football.js` renvoie le cache Redis en texte (`automaticDeserialization: false`) ; fifa-live : scoreboards en mémoire de l'instance (plus dans Redis), veille seulement si utile, résumé ESPN 30 s.
- Frein d'urgence : variable Vercel `CPU_SAVER=1` + Redeploy (`api/_cpuSaver.js`, caches ×2,5 à ×4, rien de coupé).
- Le déblocage exceptionnel Vercel ne sert qu'UNE fois : surveiller le compteur avant tout ajout coûteux côté serveur.

### Stockage côté app
- `localCache.js` : moteur IndexedDB (`statfootix-store`) + copie mémoire, chargé avant le 1er rendu. Copies de secours `matches_espn_*` et liste « à venir » gardées 24 h (`KEEP_STALE_FOR`).
- Cache React Query : IndexedDB (`statfootix-rq`, `utils/rqIdbStorage.js`, persisteur asynchrone).
- `storageGuard.js` (1er import de main.jsx) : libère de la place si localStorage est plein (quota iOS ~5 Mo).
- Client Turso du Worker : `cf-worker/src/tursoHttp.js` (HTTP pipeline v2, requêtes simultanées regroupées), validé par `cf-worker/scripts/test-turso-http.mjs`.

### Règles métier à respecter
- **Forme récente par compétition** : championnat sous `formMap[id]`, coupe nationale sous `formMap['cup:'+id]` → toujours lire via `formKey(match, id)` (useTeamForm.js). Classement : forme sur le seul championnat (`leagueFormMap`, StandingsTable).
- **Ids** : ESPN et football-data.org ont des ids différents qui peuvent coïncider → toujours résoudre via `resolveFdTeamId(..., { strict: true })` sur des matchs football-data.org avant de lire une table rangée par id FD (bugs « forme d'un autre club »).
- Classement FD en retard sur les matchs : `catchUpStandings` (standingsLive.js).
- Tirs au but : score 120 min + `penalties` séparés (ESPN `shootoutScore`) ; un match TERMINÉ dans la liste garde son score, jamais `mergeScore` (gonflé par les tab).
- Mi-temps : `halftimeLabel` (utils/halftimeCountdown.js) partagé par les cards. Après la 120e, jamais « Prolongation » (`overrunLabel`).
- Pronos : écrits d'abord en local (`pronos_my_preds`), renvoyés jusqu'à confirmation (usePronosGroup.js).
- Heures des matchs : police Lexend 700 (index.css, bloc « HEURES ») ; scores : Inter 900.

### Temporaire (à retirer quand tout est stable)
- ~~`LiveDiag.jsx`~~ retiré le 24/11 ; journal des relances (`sf_boot_log`, battement 5 s) et diagnostics `window.__sfAllComps` / `__sfEspnWin` retirés le 30/12. `utils/reloadTrace.js` ne garde que `markReload`/`shouldSkipSplash` (pas d'écran de lancement après un rechargement voulu).
- Journal de l'ancienne logique du direct (`noteLegacyFt` → `sf_legacy_ft`, useLiveMinute.js ; plus affiché depuis le retrait de LiveDiag le 24/11, lisible dans localStorage) : chaque fin de match décidée par le TÉLÉPHONE (garde-fous 1-4, double confirmation locale, repli 10 min). S'il reste vide pendant une semaine de matchs, désactiver ces chemins (code gardé) — étape prévue après validation.

### Déploiement
- **Usine logicielle (08/12)** : `.github/workflows/ci.yml`. Sur chaque PR et push sur `main` : job Front (`npm ci`, `lint`, `format:check`, `test`, `build`) + job Worker (`wrangler deploy --dry-run`). Sur push sur `main` seulement, si tout est vert et la variable GitHub `ENABLE_WORKER_DEPLOY=true` : déploiement du Worker (`cloudflare/wrangler-action`, secrets GitHub `CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID`). Travail par branche + PR, `main` protégée. Avant de committer : `npm run format` (Prettier, config `.prettierrc.json`). ⚠️ `index.html` exclu de Prettier : ses scripts inline ont leur empreinte sha256 figée dans la CSP de vercel.json. Règles ESLint react-hooks récentes en avertissement (eslint.config.js).
- **Chaque modif (08/12, demande utilisateur)** : Claude gère tout le circuit — branche depuis `main` à jour, commit (après `npm run format`, lint, tests, build en local), push de la branche, PR (API REST GitHub), attente des checks verts, merge, puis remise du Mac de l'utilisateur sur `main` (`git switch main && git pull`). Jamais de push direct sur `main` (protégée). Ensuite : dire à l'utilisateur de recharger l'app 2 fois.
- **Vérif à l'écran = adresse FIXE (16/12, demande utilisateur : « chiant d'autoriser à chaque fois »)** : chaque branche a sa propre adresse de préversion, que le navigateur intégré redemande d'autoriser. Toujours vérifier sur `https://statfootix-git-apercu-ilanlgz8s-projects.vercel.app` (autorisée une fois pour toutes) : pousser sur `apercu` un commit qui a pour parents l'ancien `apercu` ET la branche, avec l'arbre de la branche (avance rapide, pas de force-push ; la suppression de branche est refusée par le proxy) : `git fetch origin apercu && T=$(git commit-tree HEAD^{tree} -p FETCH_HEAD -p HEAD -m "aperçu") && git push origin $T:refs/heads/apercu`.
- **Équipe d'agents (08/12, demande utilisateur : « le modèle suffisant qui consomme le moins »)** — fiches dans `.claude/agents/` :

  | Agent | Modèle | Quand |
  |---|---|---|
  | **chercheur** | Haiku (le moins cher) | localiser du code (« où est… », « qui utilise… ») au lieu de lire de gros fichiers soi-même |
  | **testeur** | Sonnet | toute tâche qui touche de la logique (direct, cotes, classements, forme, pronos, notifs, Worker, rapprochement des sources) : écrit et lance les tests |
  | **relecteur** | Sonnet | relecture à froid de toute tâche **substantielle** (code, bug, logique, texte de notif, recherche, CI, design) avant de la présenter comme terminée ou de merger ; corriger ce qu'il remonte et le dire à l'utilisateur |
  | **agent principal** | modèle de la session (Opus) | conception, décisions, bugs difficiles, code du direct/Worker/cotes, dialogue avec l'utilisateur |

  Pas d'agent pour une simple question, une réponse de conversation ou un changement trivial (une ligne de texte, un renommage) : le coût d'un agent (il relit le projet à froid) dépasse alors le gain. Pour une relecture d'une zone critique (minute du direct, détection des buts/fins, verrous anti-doublon du Worker, cotes), passer `model: opus` à l'appel du relecteur.
- Front : déployé par Vercel à chaque merge sur `main`. Worker : déployé par GitHub Actions au même moment (plus de `npm run deploy` à la main, sauf secours) ; retour arrière `npx wrangler rollback` ou PR de revert.
- Observability Cloudflare activée (gratuit) : CPU réel par passe.

- **Ligue 3 (12/11)** : source = API publique FFF (`api-dofa.fff.fr`, sans clé ; ESPN/FD ne l'ont pas). `src/utils/ligue3Parse.js` + `src/utils/ligue3.js` : appel DIRECT depuis le navigateur (l'API FFF bloque les IP serveur Vercel → 403 ; CORS ouvert ; `connect-src` dans vercel.json). Choisie via le menu déroulant du nom « Ligue 1 » (voir Ligue 2 + menu) — jamais dans `COMPETITIONS` (Accueil, Tous les matchs, direct, notifs, Worker), car la FFF publie le score ~2 h après le match (pas de direct). Pas de buteurs, pas de page détail (`_noDetail`). Logos détourés par `/espn?l3logo=` (`src/utils/logoNoBg.js`, cache CDN 1 an). ⚠️ `L3_CP_NO` change chaque saison (à mettre à jour en août).

- **Ligue 2 + menu du nom (12/11)** : Ligue 2 = `FL2` (ESPN `fra.2`, direct complet : scores, buts, compos, stats ; notifs via `LOWER_LEAGUE_SLUGS` dans espnSlugs.js → Worker à redéployer). Entrée `COMPETITIONS` avec `parent: 'FL1'` : absente des sélecteurs (`TOP_COMPETITIONS`), choisie via le menu déroulant du nom (`CompFamilyMenu`, `getCompFamily`/`resolveCompFamily` dans competitions.js, clé partagée `shared_subComp`) : Ligue 1 ▾ → Ligue 2 / Ligue 3 / Coupe de France (autres championnats → leur coupe). Coupe = vue « Par journée » + « Tableau » ; Classement sans coupe. Journées de Ligue 2 : rapprochement ESPN↔FFF (`src/utils/ligue2Rounds.js`, `L2_CP_NO` à mettre à jour en août) + matchs FFF hors fenêtre ESPN (toute la saison, sans page détail).

- **Sentry (12/11)** : `src/utils/errorReporting.js` (chargé en temps mort, ErrorBoundary + erreurs globales). DSN du projet `foot-app` (org moi-iw, UE) en dur dans errorReporting.js (non secret), surchargeable par `VITE_SENTRY_DSN` ; actif en production seulement. CSP `connect-src` autorise `*.ingest.sentry.io` (US/EU).

- **Qualifications CAN 2027 (14/11)** : `CANQ` (ESPN `caf.nations_qual`, direct complet), `parent: 'CAN'` → dans le menu du nom « CAN ▾ ». Sélection nationale (drapeaux), notifs via NATIONAL_COMP_SLUGS (Worker à redéployer). Renommer pour la prochaine édition.

- **Qualifications coupes d'Europe (14/11)** : `CLQ`/`UELQ`/`UECLQ` (ESPN `uefa.*_qual`), `parent` CL/UEL/UECL → menu du nom ; pas de classement (NO_STANDINGS_COMPS, exclus du menu dans Classement) ni de buteurs. Worker à redéployer.

- **Cotes (19/11)** : un seul calcul pour toute l'app, `src/hooks/useMatchOdds.js` (cartes, Match du jour, pages de match) — ne jamais recréer un calcul de cotes ailleurs. Le direct repart de la cote d'avant-match mémorisée (`src/utils/pregameOdds.js`, priorité : affichée sur ce téléphone > publiée par le Worker (`po` dans `pub:all` live.events, relevée tant que `state === 'pre'`, `src/utils/espnOdds.js` partagé app/Worker) > cote de marché lue après le coup d'envoi). `calcLiveProno` : intensités de buts calées sur `marketPre`, possession/tirs/corners pondérés progressivement sur 30 min. 23/11 : équipe menée = rythme de buts augmenté (+8 % à +28 % selon l'écart de niveau d'avant-match : une grosse équipe menée 0-1 tôt reste favorite, ~2,1 au lieu de ~4,3), tirs cadrés renforcés (2,5 pts par tir d'écart, plafond 15), plafond « l'équipe menée ≤ nul » seulement à partir de 2 buts d'écart, rythme observé pris en compte après 30 min et borné à ×1,6. Prolongations/tab : 2 cotes de qualification partout. Animation : `AnimatedOdd.jsx`.

- **Elo (19/11)** : `src/utils/elo.js`, mélangé à 65 % au modèle maison (`calcPronoAdvanced`, option `elo`) pour les matchs SANS cote de bookmaker (et le direct qui en repart). Saison en cours + saison précédente déjà chargée (`h2hHistory`) → aucune requête en plus. Validé par `scripts/backtest-elo.mjs` (PL/FL1/PD/SA 2023 et 2024, log loss meilleur partout) — toute retouche d'elo.js doit être re-mesurée avec ce script. Fatigue (jours de repos) testée et écartée (moins bonne partout). Pronos.jsx (jeu entre amis) reste sans Elo.

- **Classements (19/11)** : zones (Europe, montée, barrages, relégation) = source unique `src/data/standingsRules.js` (`getStandingsRules(comp, { teamCount, groupName })`), utilisée par Classement, MatchModal et TeamSearchPage — règles 2026-27 vérifiées, détail en tête du fichier. Flèches ▲▼ = évolution depuis AVANT la dernière journée, recalculée à partir des matchs (`src/utils/standingsMovement.js`) ; pas de flèche si le recomptage ne retombe pas exactement sur les matchs joués officiels (jamais de flèche fausse). Fini l'instantané localStorage `standings_prev_*` (dépendait de la dernière visite du téléphone).

- **Remplacements (20/11)** : source ESPN `summary.keyEvents` (type `substitution`, participants[0] = entrant, [1] = sortant) + `rosters[].roster[].subbedIn/subbedOut/plays`. Parsés dans `espnSummaryParse.js` (`extractSubstitutions`, `attachChanges`) → `lineups.home/away.changes`, `starter.replacedBy` (joueur qui a fini le match, chaîne suivie), `subOn`/`subOff`. Cache serveur `espn:summary:v4`, React Query `espnSummaryShared2` (persisté !), disque `lineups_*_v3`/`stats_*_v3`. Affichage : déroulement du hero, repliés derrière le bouton `SubsToggle` (choix par match, `useShowSubs(matchId)`, gardé le temps de la session) (LiveMatchPage via `useLiveSubstitutions`, MatchPage via `useEspnMatchDetail` → `subs`), après buts et cartons, `SubIcon` double flèche, entrant ↑ vert / sortant ↓ rouge ; Compos (`LineupPitch.jsx`) : pastille du titulaire qui se retourne en 2D (keyframes `sfDotFlip` dans index.css — pas de 3D : sur iPhone elle cachait les ballons) en boucle (remplaçant 8 s, titulaire 5 s), étiquette double flèche + minute permanente, ↑/↓ minute dans la liste.

- **Bande passante Upstash (22/11)** : ~5 Go/mois sur 10 Go gratuits, venue surtout des réponses football-data.org mises en cache en entier dans Redis (`api/football.js`, relues à chaque appel). Désormais stockées compressées (`packBody`/`unpackBody`, préfixe `gz:`, gzip + base64 ; anciennes valeurs non compressées toujours lisibles). Toute nouvelle grosse valeur dans Redis : la compresser pareil.

- **Partage & calendrier (22-23/11)** : bouton Partager en haut à droite de LiveMatchPage et MatchPage terminée → image 1080×1920 dessinée sur le téléphone (`src/utils/shareCard.js`). Design FIXE choisi par l'utilisateur le 23/11 au soir (sa 3e maquette) : fond noir + lueurs rouges sur les bords + plans diagonaux très discrets ; en-tête logo StatFootix + trait + compétition/« JOURNÉE n » + barre rouge ; date du match EN HAUT AU CENTRE ; logo de la compétition TEL QUEL, sans cadre ni arrondi (`emblemOnDark` dans competitions.js si le logo de l'app est une tuile : Ligue 1 → ligue1-2026-transparent.png) ; « FIN DU MATCH » JUSTE DESSOUS (demande explicite) ; blasons 260 px (`inkBox`) + trait vertical ; noms d'équipes dans la police de l'app (Inter/système 800, Archivo Expanded Bold essayée puis refusée) ; score en Archivo Expanded Black (`src/assets/fonts/archivo-expanded-black.woff2`, instance statique wght 900/wdth 125 de l'Archivo variable OFL, choisie par l'utilisateur ; Saira Expanded essayée et refusée) 270 px, dégradé blanc → gris clair, centré au pixel (`inkCenterX`) + fin tiret rouge centré sur les chiffres ; buteurs (emoji ⚽ comme dans l'app, carton rouge) en bloc centré sous chaque chiffre ; « statfootix.vercel.app » en bas entre deux traits. Essais refusés : couleurs du championnat, trait diagonal, éclairs, phrase de résumé, carte en verre, affiche géante, score en ligne, stade/fumée « IA ». Rendu : aucun shadowBlur / ctx.filter (taches noires sur iPhone). Score chargé à part (FontFace `SFShareScore` depuis le woff2 de src/assets/fonts, amorçage canvas ; repli Archivo 900, jamais une police fine — constat 23/11 : police fine au 1er partage sur iPhone). Sélections : drapeaux en carré arrondi 22 % comme dans l'app (`drawFlag`, `isNational`). Image PRÉPARÉE à l'avance (ShareMatchButton : polices préchargées `preloadShareFonts`, buteurs complets = nb buts du score ou 6 s, rendu en arrière-plan à chaque changement ; bouton qui tourne tant que pas prête — partage instantané, appui récent exigé par iOS). Partage du fichier seul en JPEG (Snapchat : écran noir avec titre/PNG) ; blasons via `/espn?crest=` (proxy, cache CDN 1 an, sinon canvas bloqué). Calendrier (match à venir) : icône en haut à droite, un appui = `addToCalendar` (Android → Google Agenda, sinon .ics rappel 1 h avant), bouton vert ensuite (`lmp__heroAction--done`, mémorisé `sf_calendarAdded`) ; idem bandeau « Mon équipe » ; aucun emoji. Rappel du matin : Worker `morningReminders` (10:00-10:29 Paris, notif aux seuls abonnés qui suivent l'équipe, `clubsOnly`, sans doublon : `morning:AAAAMMJJ` + `push:morning:{id}`, ≤ 4 envois/passe). ⚠️ Bug corrigé 25/11 (rappel jamais reçu) : la « passe de rattrapage » (> 5 min sans passe complète, normal une matinée sans direct à cause du blackout nextCheck) jetait le rappel ET le marquait envoyé → `morningReminders` force `_isRecoveryPass=false`, et aucune passe n'est sautée entre 10:00 et 10:29 (`inMorningWindow`). Texte (25/11, refait avec l'utilisateur) : `src/utils/morningMessage.js` (+ test sur le vrai classement LDC) — titre « Le PSG reçoit l'AS Rome en Ligue des champions » (« défie » à l'extérieur, articles le PSG/l'OM/le Real…, classico : « C'est le classico : le PSG reçoit l'OM », 5 classicos seulement), ligne 1 « Ce soir à 21:00 · À regarder sur CANAL+ », ligne 2 = UNE phrase d'enjeu SEULEMENT SI SÛRE (`safeStake` : champion/relégué/maintien, top 8/barrages/éliminé en LDC calculés sur les matchs restants de toutes les équipes ; « passe devant X »/« prend la tête » seulement si X ne joue pas aujourd'hui ou est l'adversaire, égalité départagée à la diff. de buts seulement en LDC et Premier League ; tour de coupe à match unique « file en quarts »/« remporte la Coupe de France ») sinon un fait (« 4 victoires en 4 matchs de LDC », invaincu, 5 victoires de suite) sinon rien ; AUCUN emoji ni cote ; variantes home/away choisies par api/cron-goals.js (`payloadFor`) selon l'équipe suivie.

- **Barre du bas (04/12)** : Accueil · Matchs · [orb Direct] · Classement · Pronos (`TABS_LEFT`/`TABS_RIGHT`, navbar.jsx). « Matchs » reste allumé sur /matchs ET /resultats ; sélecteur Programme | Résultats en haut des 2 pages (`MatchsSwitch.jsx`, mobile uniquement, style `.hubSeg`). Pronos : icône Tabler `trophy`. Menu du haut (ordinateur) inchangé (`NAV`).

- **Minute du direct + Programme (06/12)** : la minute suit le CHRONO ESPN — repères locaux (kickoffAt/half2Start) gardés seulement s'ils sont à ≤ 3 min de ce chrono (relevé de moins de 3 min), sinon ignorés dans `calcMinute` et recalés dans useLiveMinute (`setKickoffAt(..., { force: true })`). Chrono à 0 → « Débute », ou « Retardé » si l'heure prévue est passée de 5 min ; `STATUS_DELAYED` → « Retardé ». Cas réel : Man United – Coventry, 1 h 35 de retard, « 90+67' » au lieu de 53' (tests dans matchUtils.test.js). Programme : jamais un match dont le coup d'envoi date de > 3 h (`kickoffLongPast`, Match.jsx) ; une copie de secours (FD.org injoignable ou serveur `X-Cache: STALE`) n'est plus prise pour une donnée fraîche (`notUpToDate`, useMatchs.js : pas de réécriture disque, nouvel essai 90 s) ; match commencé non terminé dans les 36 h → revérification toutes les 2 min.

- **Programme / forme / flèches (06/12, suite)** : Programme retire aussi tout match que le serveur donne commencé ou fini (`startedOnServer`, Match.jsx : flux du Worker `useTodayMatches()` + direct, rapprochement par noms + compétition + ±6 h, jamais par id). Forme et rattrapage du classement : `withServerResults` (standingsLive.js) ajoute les résultats terminés du flux serveur aux matchs football-data.org (Classement + MatchModal) → forme et classement bougent ensemble. Ligue 2 : forme des cards/pages de match complétée par la saison FFF (`enrichLigue2Safe` dans fetchTeamForm). Flèches : nombre de places sous la flèche (`classement__rankChangeN`) ; dernier calcul complet gardé par journée (`keepMovementUntilNextRound`, localStorage `sf_move_{comp}`) et réaffiché tant que la dernière journée n'a pas changé. Ligue 3 en direct : aucune source gratuite exploitable trouvée (06/12, seulement des sites grand public).

- **Écran de lancement (25/12)** : animation néon dans index.html (`#boot`, HTML/CSS seuls, police `public/splash-archivo-900.woff2` préchargée) → démarre dès l'ouverture, plus d'écran noir. « Stat » arrive de la gauche, « Footix » de la droite (rideau), puis le ballon roule et se pose sur le i, trait rouge. `SplashScreen.jsx` ne fait que le fondu (MIN 3,5 s / MAX 4,5 s depuis l'ouverture de la page) et le retrait ; retiré aussi par ErrorBoundary/showBootError ; filet CSS 12 s. Essai logo sur deux lignes (#109) refusé par l'utilisateur.

- **Sanctions / retraits de points (27/12)** : `src/utils/pointCorrections.js` (`POINT_DEDUCTIONS`, ajout MANUEL après décision officielle confirmée, source en commentaire), appliqué dans `fetchStandingsData` (useStandings.js) ET le mode standings de `api/espn.js` (Worker, rappel du matin). Le total est affiché déjà corrigé (OM 26, pas « 27 −1 », demande utilisateur). Anti double retrait : appliqué seulement si points = 3V + N dans la source. Premier cas : OM −1 (DNCG 17/12/2026), FD et ESPN toujours à 27 le 27/12. Retirer les entrées en août (`until`).

- **Référencement match par match (27/12)** : `useMatchSeo` (utils/routeMeta.js, testé) dans MatchPage et LiveMatchPage → titre (« Lens – PSG : compos, cotes et score en direct »), description, canonical et JSON-LD SportsEvent propres au match (lieu seulement s'il est connu). `/sitemap.xml` = réécriture vers `api/espn.js?sitemap=1` (pages fixes + `/match/espn-{code}-{id}` des 9 grandes compétitions, J-2 à J+21, CDN 6 h) — l'ancien public/sitemap.xml est supprimé (un fichier statique passerait avant la réécriture).

- **Texte du match (27-28/12)** : sous-onglet « Résumé » de Statistiques (`StatsSubTabs` showResume) sur LiveMatchPage (30 s) et MatchPage terminé — PAS d'onglet à part (demande utilisateur). Source : `api/espn.js?commentary=1&eventId&slug` (ALLOWED_SLUGS, cache CDN 30 s / 1 j, aucun Redis). Traduction sans IA `src/utils/commentaryFr.js` (règles Opta, phrase non reconnue → texte anglais en italique, jamais à moitié traduite ; tests + fixtures réelles). Requête `commentary` non persistée (main.jsx). Ordinateur (28/12) : panneau « Résumé » sous Compositions dans `LiveMatchDesktop` (direct + match terminé, défilement interne 520 px).

- **Fiches équipe à leur adresse (28/12)** : `/equipe/{slug}` (`src/utils/teamSlug.js`, slug = clé de recherche `teamIdentityKey` avec tirets ; ø/ß… normalisés). Équipe résolue depuis l'adresse (clé exacte, sinon nom en mots entiers, fiche la plus complète, adresse remplacée). `useTeamSeo` (titre, canonical, JSON-LD SportsTeam). Sitemap : ~166 clubs des grandes compétitions (sans Ligue 2). Clé de page commune `/equipe` dans App.jsx (la page n'est pas recréée en tapant). Compo du dernier match (30/12) : terrain = 11 titulaires sans aucun changement (`startersOnly`), liste des remplaçants gardée dessous (minute d'entrée ↑), pas de minute de sortie côté titulaires.

- **Fiches joueurs (29/12)** : page Fiches (`/equipe`) avec sélecteur Équipes | Joueurs (`?joueurs=texte` dans l'adresse), onglet **Effectif** de la fiche équipe (championnat seulement, jamais une coupe), page joueur `/joueur/{nom}-{idESPN}` (`src/pages/PlayerPage.jsx`, design validé le 29/12). Données : `api/_players.js` via `api/espn.js` modes `players=1&slug` (index des effectifs d'un championnat : L1, PL, Liga, Bundesliga, Serie A, L2 ; cache CDN 1 jour, 10 min si incomplet) et `player=1&id` (overview + stats détaillées « core » ESPN par compétition ; cache CDN 6 h, 1 min si un appel a échoué). Aucun Redis. Stats en nombre ET en % : `src/utils/playerStats.js` recalcule tous les pourcentages (jamais ceux d'ESPN : son savePct est faux), masque une stat absente (jamais « 0 » inventé) ; certaines stats ESPN d'un joueur sont celles de l'équipe (goalDifference, cleanSheet d'un joueur de champ, attemptsInBox) → non affichées. Coupes nationales : stats de base seulement (core API → 404). Pas de photo (ESPN n'en a presque pour personne). Nationalités : `nationalityFr`. Refonte du 29/12 au soir (demande utilisateur) : menu déroulant des compétitions (`CompSelect`, logos via COMPETITIONS/DOMESTIC_CUPS, buts · passes D. par compétition) avec « Toutes les compétitions » en tête (`sumComps` : somme des stats de BASE seulement, une stat n'est sommée que si toutes les compétitions la donnent ; inclut la sélection), 3 anneaux de % (passes, tirs cadrés, duels ; gardien : arrêts, passes, longs ballons), une couleur par bloc (attaque rouge, passes bleu, duels vert, discipline ambre, gardien violet). Ouverture par défaut sur le championnat.

- **Noms d'équipes cliquables (30/12)** : `src/components/TeamLink.jsx` (`teamHref` = `/equipe/{slugFromKey(teamIdentityKey(team))}`, même clé que la page Fiches) dans StandingsTable (prop `linkComp`, repli `compCode`), DkMatchTable, en-têtes de LiveMatchPage/MatchPage/LiveMatchDesktop. Lien seulement si la compétition a des fiches (`TEAM_PAGE_COMPS`, teamSlug.js, = comps de useTeamSearch.js, vérifié par TeamLink.test.js) et jamais sur un match de coupe nationale (`isCup`). Pas sur les cartes de match (un appui ouvre déjà le match). Noms toujours tronqués (…) : `.teamLink:has(> …)` en bloc dans index.css.

- **Image de partage (29/12)** : `public/og-image-v2.jpg` (logo avec ballon sur le i, slogan ; nouveau nom pour casser les caches des messageries), `twitter:card` = `summary_large_image`.

- **Classement en direct (29/12)** : pendant les matchs de championnat, page Classement = tableau recalculé avec le score du moment (`buildLiveTable`, standingsLive.js : tout est RECOMPTÉ à partir des matchs terminés + score en cours, garde-fou de cohérence avec le classement officiel, sinon classement officiel + teinte seule), flèches depuis le coup d'envoi, lignes des équipes qui jouent teintées + trait rouge (`classement__row--live`, version B choisie par l'utilisateur), bandeau « EN DIRECT · Classement provisoire · N matchs en cours ». Matchs de coupe ignorés ; match déjà terminé côté serveur (autre id) jamais compté deux fois ; égalité entre deux équipes qui ne jouent pas → ordre officiel ; sanctions via `deductionFor` (pointCorrections.js). Validé le 29/12 sur 3 matchs de Premier League réels (calcul vérifié à la main). Pas dans l'onglet Classement des matchs (il surligne déjà les 2 équipes).

- **Accueil ordinateur en lignes (29/12)** : sous le Match du jour, matchs en direct ET matchs du jour = une ligne par match, même carte que Programme (`DkRowCard`, DkUpcomingCard.jsx, classes `matchs__*`, conteneur `.dk-rows`) — plus de widgets (DkLiveCard / tuiles) sur l'Accueil. Direct : minute en texte rouge 1,1rem + point qui pulse, au-dessus du score (décalée de 4 px à gauche), SANS fond ; statut (« 1re mi-temps », « Mi-temps », « Prolongations »…, `liveStatusText` dans dkUtils.js, déduit de la minute) en haut à droite de la carte (mi-temps : ambre ; pastille pleine refusée le 29/12) ; terminé : « Terminé » + score, perdant atténué ; à venir : jour + heure.

## Conventions
- Noms français partout dans l'UI
- `translateTeam(name)` pour tout nom d'équipe affiché
- Pas de `sofascore` dans les noms de hooks/variables (remplacé par apifootball)
- CSS variables : `--bg`, `--fg`, couleurs rouges `#ef4444`
- Coupe de France (12/11, vérifié) : ESPN publie le calendrier des tours régionaux (7e tour) mais jamais leurs scores (matchs restés `pre`) ; scores à partir des 32es de finale (décembre), comme la saison dernière. Résultats affiche une note dans la vue coupe vide. Copa del Rey : scores bien publiés dès le 1er tour.
- « Tous les matchs » (Live.jsx) : sans aucun match aujourd'hui, saut automatique au prochain jour de matchs (comme quand tous les matchs du jour sont finis), sauf si l'utilisateur a choisi un jour.
