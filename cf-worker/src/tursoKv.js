// cf-worker/src/tursoKv.js
//
// Adaptateur Turso (SQLite distribué, libsql) qui réimplémente le SOUS-ENSEMBLE
// exact de l'API @upstash/redis réellement utilisé dans src/index.js (get, set,
// mget, del, expire, sadd, srem, scard, rpush, lpop, ltrim, pipeline) — vérifié
// par grep exhaustif avant d'écrire ce fichier (aucune autre méthode Redis
// appelée nulle part dans index.js).
//
// Pourquoi (01/10, demande explicite utilisateur : "un max de truc sur turso
// pour alleger upstach") : ce Worker tourne 1x/minute, 24h/24, 365j/an — c'est
// le plus gros poste FIXE de commandes Upstash de toute l'app (bien avant le
// trafic des visiteurs), documenté plusieurs fois dans CLAUDE.md (incidents
// de quota des 10/09, 26/09, 30/09). Turso facture par LIGNE (500M lectures +
// 10M écritures/mois gratuit) au lieu de par COMMANDE (500K/mois chez Upstash,
// déjà épuisé plusieurs fois) — même raisonnement déjà appliqué au cache
// scoreboard ESPN côté Vercel, voir src/utils/tursoCache.js.
//
// Portée : TOUT l'état de ce Worker (y compris les verrous anti-doublon
// but/carton/KO/FT — demande explicite de l'utilisateur après qu'on lui ait
// signalé le risque : ces verrous reposent normalement sur l'atomicité native
// SET NX de Redis). Émulation de l'atomicité via SQL standard :
// `INSERT ... ON CONFLICT(key) DO UPDATE ... WHERE expires_at <= ?` — si la
// clé n'existe pas OU est expirée, l'UPDATE s'exécute (rowsAffected=1 → "OK",
// verrou acquis) ; si une entrée encore valide existe, la clause WHERE bloque
// l'UPDATE (rowsAffected=0 → null, verrou refusé) — comportement documenté de
// SQLite (upsert-clause), et une base libSQL/Turso traite les écritures sur
// UNE MÊME ligne de façon sérialisée côté serveur (pas de fenêtre de course
// entre 2 requêtes HTTP concurrentes sur la même clé), donc cette émulation
// est atomique dans les faits, pas seulement en apparence.
//
// Honnêteté : contrairement au cache scoreboard ESPN (purement en lecture,
// risque faible), ce fichier n'a PU ÊTRE TESTÉ CONTRE UNE VRAIE BASE TURSO —
// le sandbox de développement n'a aucun accès réseau sortant (voir l'historique
// du 01/10 dans CLAUDE.md, déjà rencontré pour tursoCache.js). Le code est
// relu attentivement (SQL standard, API @libsql/client conforme à sa doc
// publique) mais la vérification réelle ne pourra se faire qu'après déploiement
// (`npm run deploy` depuis cf-worker/, voir CLAUDE.md) — à surveiller de près
// sur les premières minutes (notifs reçues normalement ? doublons ? absence ?).
//
// Cloudflare Workers n'a pas d'API réseau Node (pas de net/tls) — import
// obligatoire de la variante edge-safe du client, basée sur fetch/HTTP.
// ⚠️ (08/11) Client Turso léger maison au lieu de @libsql/client/web : paquet
// du Worker 456 → 342 Ko, ~20 % de CPU en moins mesuré en local (workerd),
// même nombre d'appels HTTP (requêtes simultanées regroupées). Validé contre
// la VRAIE base par scripts/test-turso-http.mjs (14/14, résultats identiques
// au client officiel). @libsql/client reste en dépendance pour ce script.
import { createTursoHttpClient } from './tursoHttp.js'

function nowSec() {
  return Math.floor(Date.now() / 1000)
}

// opts attendues : { ex: secondes } ou { px: millisecondes }, { nx: true }
// optionnel sur les deux — même forme que l'API @upstash/redis déjà utilisée
// partout dans index.js, aucun changement d'appel nécessaire côté appelants.
function ttlSecFromOpts(opts) {
  if (opts?.px != null) return Math.max(1, Math.ceil(opts.px / 1000))
  if (opts?.ex != null) return Math.max(1, opts.ex)
  // Repli défensif — en pratique TOUS les appels de index.js passent ex ou px
  // (vérifié par grep), jamais exercé réellement.
  return 24 * 3600
}

export function createTursoKv({ url, authToken }) {
  if (!url || !authToken) return null
  const rawClient = createTursoHttpClient({ url, authToken })

  // ⚠️ ALLÈGEMENT (07/11, plan gratuit Cloudflare — 10 ms CPU/passe, 50
  // sous-requêtes) : avant, CHAQUE passe (1/minute, un nouveau client par
  // passe) commençait par un batch de 5 `CREATE ... IF NOT EXISTS` — 1
  // sous-requête + 1 transaction d'écriture Turso par minute pour des tables
  // qui existent depuis le 01/10. Désormais le schéma n'est créé QUE si Turso
  // répond "no such table" (base neuve/réinitialisée) : on crée alors les
  // tables puis on rejoue UNE fois la même requête. Sûr : une requête qui
  // échoue sur une table absente n'a rien écrit (batch 'write' = transaction
  // annulée), la rejouer ne peut pas doubler un effet. Toute autre erreur est
  // propagée exactement comme avant.
  const isMissingTable = e => /no such table/i.test(String(e?.message ?? e))
  const client = {
    async execute(stmt) {
      try {
        return await rawClient.execute(stmt)
      } catch (e) {
        if (!isMissingTable(e)) throw e
        await ensureSchema()
        return rawClient.execute(stmt)
      }
    },
    async batch(stmts, mode) {
      try {
        return await rawClient.batch(stmts, mode)
      } catch (e) {
        if (!isMissingTable(e)) throw e
        await ensureSchema()
        return rawClient.batch(stmts, mode)
      }
    },
  }

  let schemaReady = null
  async function ensureSchema() {
    if (schemaReady) return schemaReady
    schemaReady = rawClient.batch(
      [
        `CREATE TABLE IF NOT EXISTS worker_kv (
         key TEXT PRIMARY KEY, value TEXT NOT NULL, expires_at INTEGER NOT NULL
       )`,
        `CREATE TABLE IF NOT EXISTS worker_set (
         set_name TEXT NOT NULL, member TEXT NOT NULL, PRIMARY KEY (set_name, member)
       )`,
        `CREATE TABLE IF NOT EXISTS worker_queue (
         id INTEGER PRIMARY KEY AUTOINCREMENT, queue_name TEXT NOT NULL,
         value TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER
       )`,
        // ⚠️ AJOUT (02/11, confirmé via "Top Queries" du dashboard Turso, trié par
        // rows read : la requête n°1 de la journée — le DELETE de ltrim — lisait
        // 2,39M lignes pour seulement 876 appels, ~2730 lignes/appel en moyenne) —
        // `worker_queue` n'avait AUCUN index hors de la clé primaire `id` : chaque
        // requête filtrant sur `queue_name=?` (ltrim, expire, lpop — TOUTES les
        // opérations de ce fichier sur cette table) forçait SQLite à parcourir la
        // table ENTIÈRE pour trouver les lignes de cette file précise, coût
        // proportionnel à la taille de la partition à chaque appel, pas à ce qui
        // est réellement lu/modifié. Corrigé : index composite (queue_name, id) —
        // couvre directement le filtre `queue_name=?` ET l'ordre `ORDER BY id
        // ASC/DESC` déjà utilisé par lpop/ltrim, SQLite peut alors chercher
        // directement les lignes de cette file sans scanner les autres. Sûr à
        // 100% : `CREATE INDEX IF NOT EXISTS`, aucune migration de données,
        // construit automatiquement par SQLite sur les lignes déjà présentes.
        `CREATE INDEX IF NOT EXISTS idx_worker_queue_qn_id ON worker_queue(queue_name, id)`,
        // ⚠️ AJOUT (02/11, même jour — après déploiement de l'index ci-dessus,
        // "Top Queries" montrait toujours ~2870 lignes lues/appel sur `expire()`
        // (UPDATE ... WHERE queue_name=? AND expires_at IS NULL), quasi identique
        // à avant l'index. Cause : `expires_at IS NULL` n'est PAS une colonne de
        // l'index (queue_name, id) — SQLite peut bien sauter direct aux lignes de
        // la bonne file grâce à l'index, mais doit ENSUITE les lire TOUTES pour
        // vérifier lesquelles ont `expires_at IS NULL` (en général seulement les
        // quelques lignes tout juste insérées par le rpush qui précède), coût
        // proportionnel à la taille de la partition peu importe l'index posé
        // dessus. Corrigé par un INDEX PARTIEL : ne contient QUE les lignes avec
        // `expires_at IS NULL` (donc minuscule en régime stable, quasi toujours
        // juste les quelques lignes tout juste insérées) — le WHERE de `expire()`
        // correspond exactement à ce prédicat, SQLite peut alors sauter direct
        // aux lignes à mettre à jour sans toucher aux milliers d'autres déjà
        // timestampées. Sûr à 100% : ajout pur, aucune migration, construit
        // automatiquement par SQLite.
        `CREATE INDEX IF NOT EXISTS idx_worker_queue_pending_expiry ON worker_queue(queue_name) WHERE expires_at IS NULL`,
      ],
      'write',
    )
    try {
      await schemaReady
    } catch (e) {
      schemaReady = null // un échec ne doit pas rester "en cache" pour toujours
      throw e
    }
    return schemaReady
  }

  async function get(key) {
    const res = await client.execute({
      sql: `SELECT value FROM worker_kv WHERE key=? AND expires_at>?`,
      args: [key, nowSec()],
    })
    return res.rows[0]?.value ?? null
  }

  async function mget(...keys) {
    if (keys.length === 0) return []
    const placeholders = keys.map(() => '?').join(',')
    const res = await client.execute({
      sql: `SELECT key,value FROM worker_kv WHERE key IN (${placeholders}) AND expires_at>?`,
      args: [...keys, nowSec()],
    })
    const found = new Map(res.rows.map(r => [r.key, r.value]))
    return keys.map(k => found.get(k) ?? null)
  }

  async function set(key, value, opts = {}) {
    const val = typeof value === 'string' ? value : String(value)
    const now = nowSec()
    const expiresAt = now + ttlSecFromOpts(opts)
    if (opts.nx) {
      const res = await client.execute({
        sql: `INSERT INTO worker_kv (key, value, expires_at) VALUES (?, ?, ?)
              ON CONFLICT(key) DO UPDATE SET value=excluded.value, expires_at=excluded.expires_at
              WHERE worker_kv.expires_at <= ?`,
        args: [key, val, expiresAt, now],
      })
      return res.rowsAffected > 0 ? 'OK' : null
    }
    await client.execute({
      sql: `INSERT INTO worker_kv (key, value, expires_at) VALUES (?, ?, ?)
            ON CONFLICT(key) DO UPDATE SET value=excluded.value, expires_at=excluded.expires_at`,
      args: [key, val, expiresAt],
    })
    return 'OK'
  }

  async function del(key) {
    const res = await client.execute({ sql: `DELETE FROM worker_kv WHERE key=?`, args: [key] })
    return res.rowsAffected
  }

  // Seuls 2 appelants dans index.js (cron:goals:logHistory, fd:warmPriority),
  // tous deux des files (worker_queue) — jamais une clé worker_kv/worker_set.
  // Vérifié par grep avant implémentation, pas de généralité supposée à tort.
  //
  // ⚠️ BUG CRITIQUE TROUVÉ ET CORRIGÉ (02/11, confirmé via "Top Queries" du
  // dashboard Turso — pas une théorie, LA requête n°1 par lignes écrites :
  // 306,63K sur ~300K au total pour la journée, 545 appels) : la version
  // d'origine faisait `UPDATE worker_queue SET expires_at=? WHERE
  // queue_name=?` — SANS filtrer sur quelles lignes, donc réécrivant TOUTES
  // les lignes déjà présentes dans la file à CHAQUE appel, pas seulement les
  // nouvelles. Appelée juste après CHAQUE `rpush` (voir les 2 call-sites dans
  // index.js, `cron:goals:logHistory` et `fd:warmPriority`) — c'est-à-dire à
  // chaque fois qu'un KO/but/carton/mi-temps/reprise/FT est loggé, sur
  // N'IMPORTE quel match. Une file qui grossit au fil d'une soirée (plusieurs
  // centaines à quelques milliers de lignes avant trim à 30 000) voyait donc
  // CHAQUE nouvel événement réécrire la file ENTIÈRE au lieu de juste la
  // ligne qu'il venait d'ajouter — exactement le profil "quota épuisé en
  // moins de 24h sur un compte flambant neuf" constaté par l'utilisateur,
  // malgré un Worker par ailleurs déjà bien optimisé (stateKey conditionnel,
  // sadd/srem groupés — voir leurs historiques respectifs plus haut).
  // Root cause du bug lui-même : `rpush` n'assigne JAMAIS `expires_at` à
  // l'insertion (laissé NULL, colonne nullable contrairement à worker_kv) —
  // `expire()` est le SEUL endroit qui le pose, après coup, pour toute la
  // file d'un coup. Corrigé en restreignant l'UPDATE aux lignes PAS ENCORE
  // timestampées (`AND expires_at IS NULL`) : une ligne déjà posée par un
  // appel précédent n'est plus jamais retouchée, seules les lignes tout
  // juste insérées par le `rpush` qui précède reçoivent leur TTL — même
  // résultat final (toute la file finit par avoir un `expires_at`), coût
  // désormais proportionnel au nombre de NOUVELLES lignes à chaque appel
  // (quelques-unes, pas toute la file), pas à sa taille totale.
  async function expire(queueName, seconds) {
    await client.execute({
      sql: `UPDATE worker_queue SET expires_at=? WHERE queue_name=? AND expires_at IS NULL`,
      args: [nowSec() + seconds, queueName],
    })
  }

  // ⚠️ VARIADIQUE (15/10, incident "notifs coupées après ~20min de jeu un
  // soir à 10-15 matchs simultanés" — confirmé par log réel : silence total
  // de 2h+ sur 10 matchs, sans la moindre erreur, après les KO). Root cause
  // trouvée par lecture directe du code : index.js appelait `kv.sadd`/
  // `kv.srem` sur `cron:liveIds` UNE FOIS PAR MATCH dans la boucle principale
  // (1 sous-requête Turso chacun) — en PLUS du writePipe déjà fusionné par
  // match (1 sous-requête). Avec 15 matchs live, le seul bookkeeping "rien de
  // spécial ce match cette minute" coûte déjà ~30 sous-requêtes (15×2),
  // laissant une marge dérisoire avant le plafond de 50/exécution de
  // Cloudflare (déjà documenté ailleurs dans ce fichier, voir
  // SUBREQUEST_SAFE_LIVE_THRESHOLD dans index.js) — quelques buts/cartons
  // dans la même passe (chacun +2-3 sous-requêtes via notifyVercel) suffisent
  // alors à dépasser le plafond, et Cloudflare tue l'exécution NET, sans
  // lever d'exception JS récupérable : aucun try/catch de ce fichier ne peut
  // l'intercepter, d'où le silence total (ni erreur, ni notif) tant que le
  // nombre de matchs live reste élevé — exactement le symptôme observé.
  // Corrigé ici : sadd/srem acceptent désormais PLUSIEURS membres en un seul
  // appel (`INSERT OR IGNORE ... VALUES (?,?),(?,?),...` / `DELETE ... WHERE
  // member IN (...)`), permettant à index.js de regrouper TOUS les ids de
  // TOUTE la passe en 1 seul sadd + 1 seul srem au lieu d'1 par match — même
  // principe déjà éprouvé pour les lectures (mget) et pour writePipe
  // (execSetBatch) ailleurs dans ce fichier/index.js.
  async function sadd(setName, ...members) {
    if (members.length === 0) return 0
    const valuesSql = members.map(() => '(?,?)').join(',')
    const args = members.flatMap(m => [setName, String(m)])
    const res = await client.execute({
      sql: `INSERT OR IGNORE INTO worker_set (set_name, member) VALUES ${valuesSql}`,
      args,
    })
    return res.rowsAffected
  }

  async function srem(setName, ...members) {
    if (members.length === 0) return 0
    const placeholders = members.map(() => '?').join(',')
    const res = await client.execute({
      sql: `DELETE FROM worker_set WHERE set_name=? AND member IN (${placeholders})`,
      args: [setName, ...members.map(String)],
    })
    return res.rowsAffected
  }

  async function scard(setName) {
    const res = await client.execute({
      sql: `SELECT COUNT(*) as c FROM worker_set WHERE set_name=?`,
      args: [setName],
    })
    return Number(res.rows[0]?.c ?? 0)
  }

  async function rpush(queueName, ...values) {
    const now = nowSec()
    const stmts = values.map(v => ({
      sql: `INSERT INTO worker_queue (queue_name, value, created_at) VALUES (?,?,?)`,
      args: [queueName, String(v), now],
    }))
    if (stmts.length === 1) await client.execute(stmts[0])
    else if (stmts.length > 1) await client.batch(stmts, 'write')
    return values.length
  }

  async function lpop(queueName) {
    // DELETE...RETURNING : pop atomique en 1 aller-retour (supporté par
    // SQLite ≥3.35 / libSQL), évite une fenêtre de course SELECT puis DELETE.
    const res = await client.execute({
      sql: `DELETE FROM worker_queue WHERE id = (
              SELECT id FROM worker_queue
              WHERE queue_name=? AND (expires_at IS NULL OR expires_at>?)
              ORDER BY id ASC LIMIT 1
            ) RETURNING value`,
      args: [queueName, nowSec()],
    })
    return res.rows[0]?.value ?? null
  }

  // index.js n'appelle JAMAIS ltrim autrement qu'avec (-N, -1) — "garder les
  // N derniers éléments" (2 call-sites, vérifiés par grep). Pas d'implémentation
  // générique des index négatifs arbitraires de Redis.
  async function ltrim(queueName, start, stop) {
    if (stop !== -1 || start >= 0) {
      throw new Error('tursoKv.ltrim: seul le motif (-N, -1) est supporté')
    }
    const keepLast = -start
    await client.execute({
      sql: `DELETE FROM worker_queue WHERE queue_name=? AND id NOT IN (
              SELECT id FROM worker_queue WHERE queue_name=? ORDER BY id DESC LIMIT ?
            )`,
      args: [queueName, queueName, keepLast],
    })
  }

  function buildStatement(op, now) {
    if (op.type === 'set') {
      const val = typeof op.value === 'string' ? op.value : String(op.value)
      const expiresAt = now + ttlSecFromOpts(op.opts)
      if (op.opts?.nx) {
        return {
          sql: `INSERT INTO worker_kv (key, value, expires_at) VALUES (?, ?, ?)
                ON CONFLICT(key) DO UPDATE SET value=excluded.value, expires_at=excluded.expires_at
                WHERE worker_kv.expires_at <= ?`,
          args: [op.key, val, expiresAt, now],
        }
      }
      return {
        sql: `INSERT INTO worker_kv (key, value, expires_at) VALUES (?, ?, ?)
              ON CONFLICT(key) DO UPDATE SET value=excluded.value, expires_at=excluded.expires_at`,
        args: [op.key, val, expiresAt],
      }
    }
    if (op.type === 'get') {
      return { sql: `SELECT value FROM worker_kv WHERE key=? AND expires_at>?`, args: [op.key, now] }
    }
    if (op.type === 'del') {
      return { sql: `DELETE FROM worker_kv WHERE key=?`, args: [op.key] }
    }
    if (op.type === 'srem') {
      return { sql: `DELETE FROM worker_set WHERE set_name=? AND member=?`, args: [op.setName, String(op.member)] }
    }
    throw new Error(`tursoKv.pipeline: type non supporté: ${op.type}`)
  }

  function interpretResult(op, rs) {
    if (op.type === 'set') return op.opts?.nx ? (rs.rowsAffected > 0 ? 'OK' : null) : 'OK'
    if (op.type === 'get') return rs.rows[0]?.value ?? null
    if (op.type === 'del' || op.type === 'srem') return rs.rowsAffected
    return null
  }

  // Émule kv.pipeline().set(...).get(...).del(...).srem(...).exec({keepErrors})
  // de @upstash/redis.
  //
  // ⚠️ RÉÉCRIT (01/10, bug prod : notifs buts/cartons jamais envoyées une fois
  // basculé sur Turso — "j'ai reçu que fin de match du premier match, sinon
  // rien du tout même pas les buts", voir CLAUDE.md). Root cause la plus
  // probable trouvée en comparant les 2 chemins NX du fichier : `acquireDedup`
  // (index.js, dédup des notifs individuelles) appelle le `set()` STANDALONE
  // ci-dessus — 1 seul `client.execute()` isolé — et fonctionne bien (c'est
  // LUI qui a laissé passer la notif "Fin de match"). Le verrou anti-doublon
  // but/carton (`lockKey`, `writePipe` dans index.js ~ligne 1000), lui, est
  // batché avec le SET normal de `stateKey` dans UN SEUL `client.batch(stmts,
  // 'write')` — un batch libSQL est UNE SEULE transaction : si une des
  // opérations lève une erreur (contention, erreur transitoire...), TOUT le
  // batch échoue d'un coup, et l'ancien code ci-dessous renvoyait alors
  // `{result:null, error}` pour TOUTES les opérations du pipeline, y compris
  // celles sans rapport avec l'échec — contrairement à Redis, où
  // `pipeline().exec({keepErrors:true})` isole VRAIMENT chaque commande les
  // unes des autres. Un seul échec ponctuel sur `stateKey` (ou l'inverse)
  // suffisait donc à rendre `lockAcquired` systématiquement faux, bloquant
  // TOUTE notif de but/carton — alors que la notif "Fin de match" elle-même,
  // qui ne dépend pas de ce verrou, continuait de passer : exactement le
  // symptôme observé.
  // Corrigé une 1ère fois (01-02/10) : chaque opération du pipeline
  // s'exécutait en SÉQUENCE, comme un `client.execute()` INDÉPENDANT avec son
  // propre try/catch — un échec sur une opération ne peut plus jamais
  // affecter le résultat d'une autre. Coût accepté à l'époque : N allers-
  // retours HTTP au lieu d'1 seul par pipeline.
  //
  // ⚠️ BUG CRITIQUE TROUVÉ ET CORRIGÉ (05/10, constat utilisateur : "3 notifs
  // reçues sur 7 matchs, et 10min après le coup d'envoi" — un soir où 7
  // matchs de Ligue des Nations démarraient EXACTEMENT à la même minute) :
  // le coût ci-dessus ("N allers-retours au lieu d'1") avait été jugé
  // négligeable en pensant au TEMPS (l'attente réseau ne compte pas dans le
  // budget CPU Cloudflare) — mais c'est le NOMBRE de sous-requêtes qui est
  // plafonné (50/exécution, voir SUBREQUEST_SAFE_LIVE_THRESHOLD dans
  // index.js), pas leur durée. Le writePipe par-match dans index.js
  // (stateKey + lockKey + koKey/finalConfirmKey) coûtait donc 2-3 allers-
  // retours Turso à LUI SEUL, par match, à CHAQUE passe — avec 7 matchs qui
  // passent LIVE à la même minute (+ mget(1) + sadd/srem(1) par match, déjà
  // ~5-6 sous-requêtes/match), le budget de 50 sous-requêtes/exécution a très
  // probablement été dépassé en plein milieu de la boucle — Cloudflare tue
  // alors l'exécution d'un coup, sans erreur récupérable, abandonnant TOUS
  // les matchs pas encore atteints dans cette passe (aucune notif, même pas
  // un KO). Collant exactement au symptôme : certains matchs (traités avant
  // la coupure) reçoivent leur notif, d'autres (après la coupure) rien du
  // tout — et la rotation déterministe de l'ordre de traitement (voir
  // `allEvents.push(...allEvents.splice(0, offset))` dans index.js) explique
  // le délai de ~10min pour les matchs qui finissent par être traités assez
  // tôt dans une passe suivante pour s'en sortir.
  // Corrigé SANS rouvrir le bug du 01-02/10 : quand TOUTES les opérations
  // d'un pipeline sont des `set()` (le cas chaud exact de ce writePipe), elles
  // sont fusionnées en UN SEUL `INSERT ... VALUES (...), (...), (...)
  // ON CONFLICT DO UPDATE ... WHERE ... RETURNING key` — UNE SEULE requête
  // SQL, mais chaque ligne de l'upsert reste résolue INDÉPENDAMMENT par
  // SQLite (comportement documenté du multi-row upsert, pas une transaction
  // multi-statements comme `client.batch()`) : le refus d'une clé nx (verrou
  // déjà pris) n'affecte jamais le résultat d'une autre clé dans le même
  // appel, même garantie d'isolation que la version séquentielle, pour 1
  // seule sous-requête au lieu de 2-3. Les entrées sans `nx` (stateKey) sont
  // forcées via `excluded.key IN (...)` dans le WHERE — toujours écrites,
  // comme un set() normal. Si le pipeline mélange d'autres types d'opérations
  // (get/del/srem — seul `recheckFinalMatch` dans index.js, appelé une fois
  // par match qui se termine, jamais à ce rythme) : repli INCHANGÉ sur
  // l'exécution séquentielle déjà en place, pas optimisé ici (coût bien
  // moindre, pas le point chaud).
  function pipeline() {
    const ops = []
    const builder = {
      set(key, value, opts) {
        ops.push({ type: 'set', key, value, opts })
        return builder
      },
      get(key) {
        ops.push({ type: 'get', key })
        return builder
      },
      del(key) {
        ops.push({ type: 'del', key })
        return builder
      },
      srem(setName, member) {
        ops.push({ type: 'srem', setName, member })
        return builder
      },
      async exec(options = {}) {
        const allSets = ops.length > 0 && ops.every(op => op.type === 'set')
        if (allSets) {
          try {
            const results = await execSetBatch(ops)
            return options.keepErrors ? results.map(r => ({ result: r, error: null })) : results
          } catch (e) {
            if (options.keepErrors) return ops.map(() => ({ result: null, error: e.message }))
            throw e
          }
        }
        const results = []
        for (const op of ops) {
          const now = nowSec()
          const stmt = buildStatement(op, now)
          try {
            const rs = await client.execute(stmt)
            const result = interpretResult(op, rs)
            results.push(options.keepErrors ? { result, error: null } : result)
          } catch (e) {
            if (options.keepErrors) results.push({ result: null, error: e.message })
            else throw e
          }
        }
        return results
      },
    }
    return builder
  }

  // Fusionne N opérations `set()` en UN SEUL aller-retour HTTP — voir le
  // commentaire de pipeline() ci-dessus pour le bug qu'évite cette fonction.
  // Renvoie un tableau de résultats DANS L'ORDRE des `ops` reçues ('OK' ou
  // null pour un nx refusé) — même contrat que l'exécution séquentielle.
  async function execSetBatch(ops) {
    const now = nowSec()
    const valuesSql = ops.map(() => '(?,?,?)').join(',')
    const args = []
    for (const op of ops) {
      const val = typeof op.value === 'string' ? op.value : String(op.value)
      args.push(op.key, val, now + ttlSecFromOpts(op.opts))
    }
    // Clés SANS nx : toujours écrites, quel que soit l'état existant — même
    // sémantique qu'un set() normal. Encodées comme des clés "forcées" dans
    // le WHERE du ON CONFLICT (`excluded.key IN (...)`), en PLUS de la
    // condition nx normale (expires_at déjà expiré) — l'une OU l'autre suffit
    // à déclencher l'update pour une ligne donnée, chaque ligne restant
    // évaluée indépendamment par SQLite (upsert multi-row documenté, pas une
    // transaction multi-statements).
    const forceKeys = ops.filter(op => !op.opts?.nx).map(op => op.key)
    args.push(now)
    let whereClause = `worker_kv.expires_at <= ?`
    if (forceKeys.length > 0) {
      whereClause += ` OR excluded.key IN (${forceKeys.map(() => '?').join(',')})`
      args.push(...forceKeys)
    }
    const res = await client.execute({
      sql: `INSERT INTO worker_kv (key, value, expires_at) VALUES ${valuesSql}
            ON CONFLICT(key) DO UPDATE SET value=excluded.value, expires_at=excluded.expires_at
            WHERE ${whereClause}
            RETURNING key`,
      args,
    })
    const written = new Set(res.rows.map(r => r.key))
    return ops.map(op => (written.has(op.key) ? 'OK' : null))
  }

  return { get, mget, set, del, expire, sadd, srem, scard, rpush, lpop, ltrim, pipeline }
}
