// ── Détection d'état live ESPN/FIFA — logique PARTAGÉE ────────────────────
// ⚠️ AJOUT (retour utilisateur : "que l'app soit robuste, stable") : ce
// fichier extrait des fonctions PURES (aucun fetch, aucun Redis, aucune
// dépendance Node/Workers) qui étaient dupliquées telles quelles entre
// api/cron-goals.js et cf-worker/src/index.js depuis la migration Cloudflare
// (voir CLAUDE.md, section Stack). Deux copies identiques = risque réel de
// divergence silencieuse si l'une est corrigée sans l'autre (ex: un futur
// bug ESPN découvert et corrigé dans un seul des deux fichiers). Une seule
// source ici, importée par les deux — et, avantage direct, ces fonctions
// deviennent testables (voir liveDetection.test.js), ce qui n'était pas
// possible tant qu'elles vivaient à l'intérieur d'un handler Vercel ou d'un
// Worker sans export.
//
// Pas de duplication vers api/cron-goals.js ni cf-worker/src/index.js : les
// deux importent directement ce module (chemins relatifs différents, mais
// même fichier source — voir en tête de chacun des deux fichiers).

// ── Statuts ESPN ────────────────────────────────────────────────────────
export const LIVE_ESPN = new Set([
  'STATUS_IN_PROGRESS',
  'STATUS_HALFTIME',
  'STATUS_END_PERIOD',
  'STATUS_EXTRA_TIME',
  'STATUS_OVERTIME',
  'STATUS_SHOOTOUT',
])

// ⚠️ Un match à élimination directe décidé en prolongation ou aux tirs au
// but ne renvoie JAMAIS 'STATUS_FINAL' côté ESPN — il renvoie
// 'STATUS_FINAL_AET' ou 'STATUS_FINAL_PEN'. Sans ces 2 valeurs, un match
// dans ce cas ne serait jamais considéré "vraiment terminé".
export const FINAL_ESPN = new Set(['STATUS_FINAL', 'STATUS_FULL_TIME', 'STATUS_FINAL_AET', 'STATUS_FINAL_PEN'])

export const KNOWN_ESPN_STATUS = new Set([
  'STATUS_SCHEDULED',
  'STATUS_IN_PROGRESS',
  'STATUS_HALFTIME',
  'STATUS_END_PERIOD',
  'STATUS_EXTRA_TIME',
  'STATUS_OVERTIME',
  'STATUS_SHOOTOUT',
  'STATUS_FINAL',
  'STATUS_FULL_TIME',
  'STATUS_FINAL_AET',
  'STATUS_FINAL_PEN',
  'STATUS_POSTPONED',
  'STATUS_CANCELED',
])

// Normalise le statut brut ESPN (comp.status) vers une des valeurs connues
// ci-dessus. ESPN utilise parfois des noms non documentés (ex:
// STATUS_FIRST_HALF/STATUS_SECOND_HALF vus en direct sur un vrai match de
// Coupe du Monde, absents de la doc publique) — `type.state`
// ('pre'/'in'/'post') sert de filet générique pour ne jamais renvoyer un
// statut totalement inconnu au reste de la détection.
export function normalizeEspnStatus(st) {
  const name = st?.type?.name ?? ''
  if (KNOWN_ESPN_STATUS.has(name)) return name
  // 09/12 (bug réel : Rayo–Athletic, interrompu le 10/10 à la 24e, repris le 09/12) : un match
  // ABANDONNÉ/SUSPENDU (ESPN `state: 'post'`, `completed: false`) tombait dans le filet « post →
  // STATUS_FINAL » plus bas : le Worker le croyait fini, le classait clos (`finalDone`) et ne le
  // suivait plus du tout à sa reprise. Ce n'est jamais une fin de match : reporté tant qu'il n'est pas
  // en cours, en cours s'il l'est (interruption temporaire).
  if (name === 'STATUS_ABANDONED' || name === 'STATUS_SUSPENDED') {
    if (st?.type?.state === 'in') return 'STATUS_IN_PROGRESS'
    if (st?.type?.state === 'pre') return 'STATUS_SCHEDULED'
    return 'STATUS_POSTPONED'
  }
  if (name === 'STATUS_FIRST_HALF' || name === 'STATUS_SECOND_HALF') return 'STATUS_IN_PROGRESS'
  if (st?.type?.completed === true) return 'STATUS_FINAL'
  if (st?.type?.state === 'in') return 'STATUS_IN_PROGRESS'
  if (st?.type?.state === 'post') return 'STATUS_FINAL'
  return name || 'STATUS_SCHEDULED'
}

// Clôture `finalDone:{id}` du Worker devenue fausse (09/12, même bug que ci-dessus) : un match
// interrompu puis REPRIS plus tard garde le même identifiant ESPN ; s'il avait été classé clos, le
// Worker le sautait entièrement (aucune notif de but) et publiait `final: true` pendant qu'il se jouait.
// Valeur de la clé : instant de la clôture (ms, depuis le 09/12) ; '1' = ancienne valeur sans date.
// Clôture périmée seulement si ESPN donne le match EN COURS et que son coup d'envoi (ESPN met à jour
// la date d'un match repris) est POSTÉRIEUR à la clôture. Un « en cours » ESPN passager APRÈS une
// vraie fin (coup d'envoi antérieur à la clôture) ne rouvre donc jamais le match. Ancienne valeur
// sans date : impossible de comparer → clôture GARDÉE (prudence ; elle expire d'elle-même en 54 h).
export function isStaleFinalDone(value, evt) {
  if (!value) return false
  const comp = evt?.competitions?.[0]
  const state = (comp?.status ?? evt?.status)?.type?.state
  if (state !== 'in') return false
  const closedAt = Number(value)
  if (!Number.isFinite(closedAt) || closedAt < 1e12) return false
  const kickoff = Date.parse(evt?.date ?? comp?.date)
  return Number.isFinite(kickoff) && kickoff > closedAt
}

// ── FIFA live — matching flou par nom d'équipe ─────────────────────────────
export function normalizeFifa(name = '') {
  return name
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]/g, '')
}

export function fuzzyTeamFifa(a, b) {
  const na = normalizeFifa(a),
    nb = normalizeFifa(b)
  if (!na || !nb) return false
  if (na === nb) return true
  if (na.startsWith(nb.slice(0, 5)) || nb.startsWith(na.slice(0, 5))) return true
  const wa = na.match(/[a-z]{4,}/g) ?? []
  const wb = nb.match(/[a-z]{4,}/g) ?? []
  return wa.some(x => wb.some(y => x.startsWith(y.slice(0, 4)) || y.startsWith(x.slice(0, 4))))
}

export function fifaTeamNamesAll(team) {
  return (team?.TeamName ?? []).map(t => t.Description).filter(Boolean)
}

// MatchStatus : 0=pas commencé 1=en cours 3=terminé
// Period      : 0=pré-match 1=1èreMT 2=2èmeMT 3=pause MT 4=Prol MT1 5=pause Prol 6=Prol MT2 7=TAB 8=FT
// Volontairement PAS de mapping vers STATUS_FINAL ici : FIFA peut retourner
// un faux statut "terminé" lors de transitions normales (VAR, mi-temps) —
// on ne s'en sert que pour accélérer KO/mi-temps, jamais la fin (sauf
// fifaConfirmsShootoutOver ci-dessous, cas étroit et sûr).
export function fifaEffectiveStatus(m) {
  if (m.MatchStatus !== 1 || m.Period === 0) return null
  if (m.Period === 3 || m.Period === 5) return 'STATUS_HALFTIME'
  return 'STATUS_IN_PROGRESS'
}

// Fenêtre sûre pour déclarer la fin des tirs au but via FIFA : n'est appelée
// QUE quand ESPN a déjà confirmé lui-même qu'on est en tab (STATUS_SHOOTOUT),
// donc après 120min+ confirmées par ESPN — aucune transition de jeu normal
// ne peut ressembler à "MatchStatus=3 Period=8" dans cette fenêtre précise.
export function fifaConfirmsShootoutOver(m) {
  return m.MatchStatus === 3 && m.Period === 8
}

// ── Côté (domicile/extérieur) d'un événement ESPN ────────────────────────────
// ⚠️ AJOUT (05/09, même classe de bug que celle corrigée dans
// espnSummaryParse.js le 04/09) : ces deux extracteurs écrivaient
// `d.team?.id === homeTeamId ? 'home' : 'away'`. Deux façons de se tromper :
//   • `d.team` absent et homeTeamId absent → `undefined === undefined` est
//     VRAI, donc TOUS les événements du match partaient côté domicile. C'est
//     exactement ce qu'affichait Betis-Real Madrid : les 9 événements du
//     côté de Betis, cartons du Real compris.
//   • `d.team` absent mais homeTeamId présent → tout part côté extérieur.
// Dans les deux cas l'attribution est inventée. On compare désormais aux DEUX
// identifiants, et on renvoie null quand aucun ne correspond : l'appelant
// écarte alors l'événement plutôt que de l'attribuer au hasard.
export function espnEventSide(detail, homeTeamId, awayTeamId) {
  const id = detail?.team?.id
  if (id == null) return null
  if (homeTeamId != null && String(id) === String(homeTeamId)) return 'home'
  if (awayTeamId != null && String(id) === String(awayTeamId)) return 'away'
  // Identifiant extérieur non fourni par l'appelant : on garde l'ancien
  // raisonnement (tout ce qui n'est pas domicile est extérieur), qui reste
  // juste dès lors que `d.team` existe — le seul cas réellement dangereux
  // était l'absence d'identifiant, désormais écartée plus haut.
  if (awayTeamId == null && homeTeamId != null) return 'away'
  return null
}

// ── Extraction buteurs/cartons depuis comp.details (scoreboard ESPN) ──────
export function extractEspnScorers(comp, homeTeamId, awayTeamId) {
  return (
    (comp.details ?? [])
      // 18/11 : tirs de la séance de tirs au but (ESPN `shootout: true`) exclus — ce ne sont pas des
      // buts du match (sinon : notification « BUT » à chaque tir réussi et score gonflé).
      .filter(d => d.shootout !== true)
      .filter(d => {
        const txt = (d.type?.text ?? '').toLowerCase()
        const id = String(d.type?.id ?? '')
        // "Penalty - Scored" (avec espace/tiret) — txt==='penaltykick' strict
        // ne matchait quasiment jamais, voir generateRecap ci-dessous.
        return (
          txt.includes('goal') ||
          (txt.includes('penalty') && !txt.includes('miss')) ||
          id === '57' ||
          id === '58' ||
          id === '72'
        )
      })
      .map(d => {
        const ath = d.athletesInvolved?.[0]
        const txt = (d.type?.text ?? '').toLowerCase()
        const side = espnEventSide(d, homeTeamId, awayTeamId)
        if (!side) return null
        return {
          name: ath?.shortName ?? ath?.displayName ?? '?',
          minute: d.clock?.displayValue ?? '',
          team: side,
          ownGoal: d.ownGoal ?? txt.includes('own') ?? false,
          penaltyKick: d.penaltyKick ?? txt.includes('penalty') ?? false,
        }
      })
      .filter(Boolean)
  )
}

export function extractEspnCards(comp, homeTeamId, awayTeamId) {
  return (comp.details ?? [])
    .filter(d => {
      const id = String(d.type?.id ?? '')
      return id === '93' || id === '94'
    })
    .map(d => {
      const ath = d.athletesInvolved?.[0]
      const side = espnEventSide(d, homeTeamId, awayTeamId)
      if (!side) return null
      return {
        name: ath?.shortName ?? ath?.displayName ?? '?',
        minute: d.clock?.displayValue ?? '',
        team: side,
        red: d.redCard === true || String(d.type?.id) === '93',
      }
    })
    .filter(Boolean)
}

// ── Formatage ───────────────────────────────────────────────────────────
// ⚠️ BUG CORRIGÉ (constat utilisateur : minute des notifs de but/carton
// affichée avec 2 apostrophes, ex. "45''") : supposait que `raw` (clock
// brut ESPN) était toujours au format "45:00" sans apostrophe — mais ESPN
// renvoie en pratique déjà la minute pré-formatée AVEC son apostrophe
// ("36'", "45'+2'", voir espnSummaryParse.test.js). Comme il n'y a pas de
// ":" dans ce format, split(':')[0] renvoyait la string déjà terminée par
// une apostrophe, à laquelle on en rajoutait une 2e derrière. Même correctif
// idempotent déjà appliqué côté client pour ce cas précis (voir
// espnMinuteLabel, MatchModal.jsx) — n'ajoute une apostrophe que si elle
// n'y est pas déjà.
export function minuteLabel(raw) {
  const base = String(raw ?? '').split(':')[0]
  if (!base) return ''
  return base.endsWith("'") ? base : `${base}'`
}

export function dateStr(d) {
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`
}

export function parseMin(m) {
  return parseInt(String(m ?? '').replace(/[^\d]/g, ''), 10) || 0
}

// ── Appariement but→buteur robuste aux réordonnancements ESPN ────────────
// ⚠️ BUG TROUVÉ (constat utilisateur, 18/10 : une notif de but affiche parfois
// le MÊME buteur/la MÊME minute qu'un but PRÉCÉDENT du même camp au lieu du
// nouveau — ex. "but de Doué 11'" envoyé, puis le but suivant de ce camp à la
// 45e envoie "but de Doué 45'" au lieu de "but de Dembélé 45'") — root cause
// trouvée en lisant `goalScorers[track[side]]` (api/cron-goals.js,
// cf-worker/src/index.js) : la liste des buteurs d'un camp est RECALCULÉE et
// RETRIÉE PAR MINUTE à chaque poll depuis `comp.details` (ESPN), puis indexée
// par POSITION via un compteur persisté (track[side]). Ça suppose que la
// position d'un but DÉJÀ notifié ne change jamais — faux si ESPN publie ou
// corrige un détail de but entre 2 polls (minute affinée après coup, buteur
// ajouté en retard) : la liste retriée peut alors changer d'ordre, décalant
// l'index de TOUS les buts suivants vers le mauvais buteur.
// Corrigé : on identifie les buts déjà notifiés par leur SIGNATURE
// (nom+minute brute, `goalSignature`) plutôt que par leur position — un
// nouveau but est celui qui n'a pas (encore) de signature correspondante
// parmi les buts déjà envoyés pour ce camp, peu importe sa position dans la
// liste retriée. `pickUnsentGoalScorers` fait une différence de MULTI-SET
// (chaque signature déjà envoyée n'annule qu'UNE SEULE occurrence
// correspondante) pour rester correct même si 2 buts partagent exactement le
// même nom+minute (très rare, ex. doublé à la même minute affichée).
export function goalSignature(scorer) {
  return `${scorer?.name ?? '?'}|${scorer?.minute ?? ''}`
}

export function pickUnsentGoalScorers(goalScorers, sentSignatures, targetCount) {
  // ⚠️ BUG CORRIGÉ (22/10, constat utilisateur répété : score à jour (3-0)
  // mais le but notifié porte le MÊME buteur ET LA MÊME minute que le but
  // PRÉCÉDENT — impossible à expliquer par une coïncidence ("ça peut pas
  // être la même minute, 30-70min plus tard") ni par le bug de position déjà
  // corrigé le 18/10 (celui-là ne pouvait produire qu'un AUTRE nom erroné,
  // pas une répétition exacte nom+minute). Root cause : ESPN peut lister en
  // DOUBLE le détail d'un même but déjà réellement envoyé — ex. un but sur
  // penalty parfois enregistré à la fois comme "Goal" ET comme "Penalty -
  // Scored" dans `comp.details` (voir extractEspnScorers), ou une correction
  // tardive ajoutée en PLUS de l'entrée d'origine plutôt qu'à sa place.
  // L'ancienne diff en multi-set ne retire qu'UNE SEULE occurrence par
  // signature déjà envoyée — un doublon ESPN en trop restait alors
  // "non envoyé" et, trié par minute (plus ancien que le vrai nouveau but),
  // se retrouvait choisi EN PREMIER à la place du vrai nouveau but.
  // Corrigé SANS casser le cas légitime d'un vrai doublé à la même minute
  // affichée (déjà testé/documenté juste au-dessus) : on ne dédoublonne QUE
  // si `goalScorers` contient visiblement PLUS d'entrées que de buts réels
  // pour ce camp (`targetCount`, le score ESPN/FD.org — la seule source
  // fiable du nombre RÉEL de buts) — un vrai doublé a exactement autant
  // d'entrées que de buts (condition jamais déclenchée), un doublon ESPN en
  // a plus (condition déclenchée, dédoublonnage par signature). `targetCount`
  // reste optionnel (si omis, aucun trim — comportement d'avant inchangé).
  const scorers = goalScorers ?? []
  const effective =
    targetCount != null && scorers.length > targetCount
      ? (() => {
          const seen = new Set()
          return scorers.filter(g => {
            const sig = goalSignature(g)
            if (seen.has(sig)) return false
            seen.add(sig)
            return true
          })
        })()
      : scorers
  const remaining = [...(sentSignatures ?? [])]
  return effective.filter(g => {
    const sig = goalSignature(g)
    const idx = remaining.indexOf(sig)
    if (idx === -1) return true
    remaining.splice(idx, 1)
    return false
  })
}

// ⚠️ BUG CORRIGÉ (04/11, constat utilisateur répété : un but notifié "But marqué"
// (buteur pas encore publié par ESPN), puis le but SUIVANT part avec le buteur ET la
// minute du but précédent — ex. City 3-2 (Haaland 80') notifié "Enzo Fernandez 58'").
// Root cause : un but notifié en générique n'enregistre AUCUNE signature (pas de
// buteur à signer). Quand ESPN publie ensuite son buteur, il reste "non envoyé" dans
// pickUnsentGoalScorers et, étant le plus ancien, il était choisi pour le but suivant.
// `genericCount` = nombre de buts déjà notifiés SANS buteur pour ce camp : ils
// correspondent aux `genericCount` plus anciens buteurs non envoyés, qu'on écarte avant
// d'attribuer un buteur aux nouveaux buts. Si le buteur du nouveau but n'est pas encore
// publié, la liste est vide → notif générique, jamais un mauvais nom.
export function pickScorersForNewGoals(goalScorers, sentSignatures, targetCount, genericCount = 0) {
  return pickUnsentGoalScorers(goalScorers, sentSignatures, targetCount).slice(Math.max(0, genericCount || 0))
}

// ── Résumé auto de match (recap) ────────────────────────────────────────
// Moteur de phrases déterministe (pas de LLM) : gratuit, ne peut jamais
// échouer/timeout, toujours cohérent avec les vraies données du match.
// Retourne null si les données sont trop incomplètes pour être fiables
// (aucun scénario inventé, aucune approximation présentée comme un fait).
export function generateRecap({ homeTeam, awayTeam, home, away, scorers, cards }) {
  if (home == null || away == null) return null

  const diff = Math.abs(home - away)
  const total = home + away
  const winner = home > away ? 'home' : away > home ? 'away' : null
  const winnerName = winner === 'home' ? homeTeam : winner === 'away' ? awayTeam : null
  const loserName = winner === 'home' ? awayTeam : winner === 'away' ? homeTeam : null

  let intro
  if (winner === null) {
    intro =
      total === 0
        ? `${homeTeam} et ${awayTeam} n'ont pas réussi à se départager (0-0).`
        : `${homeTeam} et ${awayTeam} se quittent sur un match nul (${home}-${away}).`
  } else if (diff >= 3) {
    intro = `${winnerName} s'impose largement face à ${loserName} (${home}-${away}).`
  } else if (diff === 2) {
    intro = `${winnerName} prend le dessus sur ${loserName} (${home}-${away}).`
  } else {
    intro = `${winnerName} s'impose de justesse face à ${loserName} (${home}-${away}).`
  }

  const sortedGoals = [...(scorers ?? [])].sort((a, b) => parseMin(a.minute) - parseMin(b.minute))

  const lastGoal = sortedGoals[sortedGoals.length - 1]
  if (winner && diff === 1 && lastGoal && parseMin(lastGoal.minute) >= 80 && lastGoal.team === winner) {
    intro += ` Le but décisif est tombé tardivement, à la ${lastGoal.minute}.`
  }

  if (winner && sortedGoals.length >= 2 && sortedGoals[0].team !== winner) {
    intro += ` ${winnerName} a renversé la situation après avoir été mené.`
  }

  if (total >= 5) {
    intro += ' Un match spectaculaire, riche en buts.'
  }

  let scorersLine = ''
  if (sortedGoals.length) {
    const label = g => `${g.name} (${g.minute}${g.ownGoal ? ', csc' : g.penaltyKick ? ', pen' : ''})`
    scorersLine = `Buteurs : ${sortedGoals.map(label).join(', ')}.`
  }

  const reds = (cards ?? []).filter(c => c.red)
  let cardsLine = ''
  if (reds.length === 1) {
    const teamName = reds[0].team === 'home' ? homeTeam : awayTeam
    cardsLine = `${teamName} a terminé la rencontre à 10 après le carton rouge de ${reds[0].name} (${reds[0].minute}).`
  } else if (reds.length > 1) {
    cardsLine = `La rencontre a été marquée par ${reds.length} exclusions.`
  }

  return [intro, scorersLine, cardsLine].filter(Boolean).join(' ')
}

// ⚠️ AJOUT (audit robustesse) : encore une fonction pure identique dupliquée
// entre api/cron-goals.js et cf-worker/src/index.js (constaté en auditant le
// fichier après un premier lot de bugs trouvés) — même risque de divergence
// silencieuse que celui qui avait justifié la création de ce module. `json`
// est un summary ESPN brut ; sert à décider si ça vaut le coup de le mettre
// en cache Redis (évite de sauvegarder un summary "vide" qui écraserait un
// summary utile déjà en cache).
// ⚠️ Pour la Coupe du Monde, ESPN met les compositions dans
// header.competitions[0].competitors[].roster, PAS dans json.rosters (déjà
// géré côté client dans useLineups/useEspnMatchStats) — sans le 3e check
// (hasHeaderRoster), un summary de Coupe du Monde avec compos déjà connues
// était jugé "pas utile" et jamais caché (constat concret : Maroc-Canada
// affichait "Compos non disponibles" alors que l'app avait déjà les 2
// compositions à un moment donné, jamais sauvegardées faute de ce check).
export function hasUsefulSummaryData(json) {
  const hasRosters = Array.isArray(json?.rosters) && json.rosters.length > 0
  const hasBoxscore = Array.isArray(json?.boxscore?.teams) && json.boxscore.teams.length > 0
  const competitors = json?.header?.competitions?.[0]?.competitors ?? []
  const hasHeaderRoster = competitors.some(c => Array.isArray(c?.roster) && c.roster.length > 0)
  return hasRosters || hasBoxscore || hasHeaderRoster
}
