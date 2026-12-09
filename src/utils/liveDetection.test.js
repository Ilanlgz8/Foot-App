// Tests de src/utils/liveDetection.js — logique de détection live partagée
// entre api/cron-goals.js (Vercel) et cf-worker/src/index.js (Cloudflare
// Worker). Couvre en priorité les bugs déjà rencontrés en PRODUCTION cette
// saison (voir les commentaires ⚠️ dans liveDetection.js) : l'objectif est de
// ne jamais les réintroduire silencieusement lors d'un futur changement,
// dans AUCUN des deux fichiers qui importent ce module.
import { describe, it, expect } from 'vitest'
import {
  LIVE_ESPN,
  FINAL_ESPN,
  normalizeEspnStatus,
  fuzzyTeamFifa,
  fifaEffectiveStatus,
  fifaConfirmsShootoutOver,
  extractEspnScorers,
  extractEspnCards,
  generateRecap,
  minuteLabel,
  dateStr,
  parseMin,
  hasUsefulSummaryData,
  espnEventSide,
  pickUnsentGoalScorers,
  pickScorersForNewGoals,
  goalSignature,
  isStaleFinalDone,
} from './liveDetection'

describe('normalizeEspnStatus', () => {
  it('laisse passer les statuts connus tels quels', () => {
    expect(normalizeEspnStatus({ type: { name: 'STATUS_IN_PROGRESS' } })).toBe('STATUS_IN_PROGRESS')
    expect(normalizeEspnStatus({ type: { name: 'STATUS_FINAL_PEN' } })).toBe('STATUS_FINAL_PEN')
  })

  // Bug réel constaté en direct sur France-Maroc (quart CM 2026) : ESPN
  // renvoie STATUS_SECOND_HALF, absent de la doc publique et de LIVE_ESPN —
  // sans ce mapping, le match "disparaissait" de la détection live pendant
  // toute la 2e mi-temps (plus aucune notif but/carton/fin).
  it('mappe STATUS_FIRST_HALF/STATUS_SECOND_HALF vers STATUS_IN_PROGRESS', () => {
    expect(normalizeEspnStatus({ type: { name: 'STATUS_FIRST_HALF' } })).toBe('STATUS_IN_PROGRESS')
    expect(normalizeEspnStatus({ type: { name: 'STATUS_SECOND_HALF' } })).toBe('STATUS_IN_PROGRESS')
  })

  it('retombe sur type.state pour un statut totalement inconnu', () => {
    expect(normalizeEspnStatus({ type: { name: 'STATUS_MYSTERE', state: 'in' } })).toBe('STATUS_IN_PROGRESS')
    expect(normalizeEspnStatus({ type: { name: 'STATUS_MYSTERE', state: 'post' } })).toBe('STATUS_FINAL')
    expect(normalizeEspnStatus({ type: { name: 'STATUS_MYSTERE', state: 'pre' } })).toBe('STATUS_MYSTERE')
  })

  it("retombe sur STATUS_SCHEDULED si rien n'est exploitable", () => {
    expect(normalizeEspnStatus(undefined)).toBe('STATUS_SCHEDULED')
    expect(normalizeEspnStatus({})).toBe('STATUS_SCHEDULED')
  })
})

describe('LIVE_ESPN / FINAL_ESPN', () => {
  // Bug réel : un match décidé en prolongation/tab ne renvoie JAMAIS
  // STATUS_FINAL côté ESPN — sans STATUS_FINAL_AET/STATUS_FINAL_PEN dans
  // FINAL_ESPN, la notif "fin de match" ne partait jamais pour ces matchs,
  // et la notif "coup d'envoi" se redéclenchait des heures après la fin
  // réelle (root cause du bug "carton reçu à 3h du mat'").
  it('reconnaît les fins de match en prolongation/tab comme réellement finales', () => {
    expect(FINAL_ESPN.has('STATUS_FINAL_AET')).toBe(true)
    expect(FINAL_ESPN.has('STATUS_FINAL_PEN')).toBe(true)
  })

  it('ne considère jamais un statut FINAL comme LIVE', () => {
    for (const s of FINAL_ESPN) expect(LIVE_ESPN.has(s)).toBe(false)
  })
})

describe('fuzzyTeamFifa', () => {
  it('matche un nom identique', () => {
    expect(fuzzyTeamFifa('France', 'France')).toBe(true)
  })
  it('matche via préfixe (accents/variantes ESPN vs FIFA)', () => {
    expect(fuzzyTeamFifa('Corée du Sud', 'Coree du Sud')).toBe(true)
  })
  it('ne matche pas 2 équipes différentes', () => {
    expect(fuzzyTeamFifa('France', 'Argentine')).toBe(false)
  })
  it('renvoie false si un des deux noms est vide', () => {
    expect(fuzzyTeamFifa('', 'France')).toBe(false)
    expect(fuzzyTeamFifa('France', undefined)).toBe(false)
  })
})

describe('fifaEffectiveStatus', () => {
  it("renvoie null avant le coup d'envoi (Period 0)", () => {
    expect(fifaEffectiveStatus({ MatchStatus: 1, Period: 0 })).toBeNull()
  })
  it("renvoie null si le match n'est pas en cours (MatchStatus != 1)", () => {
    expect(fifaEffectiveStatus({ MatchStatus: 0, Period: 1 })).toBeNull()
    expect(fifaEffectiveStatus({ MatchStatus: 3, Period: 1 })).toBeNull()
  })
  it('détecte la mi-temps (Period 3 ou 5)', () => {
    expect(fifaEffectiveStatus({ MatchStatus: 1, Period: 3 })).toBe('STATUS_HALFTIME')
    expect(fifaEffectiveStatus({ MatchStatus: 1, Period: 5 })).toBe('STATUS_HALFTIME')
  })
  it('renvoie IN_PROGRESS pour toute autre période en cours', () => {
    expect(fifaEffectiveStatus({ MatchStatus: 1, Period: 1 })).toBe('STATUS_IN_PROGRESS')
    expect(fifaEffectiveStatus({ MatchStatus: 1, Period: 7 })).toBe('STATUS_IN_PROGRESS')
  })
})

describe('fifaConfirmsShootoutOver', () => {
  it('confirme uniquement MatchStatus=3 ET Period=8', () => {
    expect(fifaConfirmsShootoutOver({ MatchStatus: 3, Period: 8 })).toBe(true)
    expect(fifaConfirmsShootoutOver({ MatchStatus: 3, Period: 7 })).toBe(false)
    expect(fifaConfirmsShootoutOver({ MatchStatus: 1, Period: 8 })).toBe(false)
  })
})

describe('extractEspnScorers', () => {
  const homeId = 'h1'

  // Bug réel constaté : "les buts marqués sur penalty, le buteur ne
  // s'affiche pas" — causé par une égalité stricte `txt === 'penaltykick'`
  // alors qu'ESPN libelle ce type d'événement avec un espace/tiret réel
  // ("Penalty - Scored").
  it('détecte un but sur penalty malgré le libellé avec espace/tiret', () => {
    const comp = {
      details: [
        {
          type: { text: 'Penalty - Scored', id: '' },
          clock: { displayValue: '45:00' },
          team: { id: homeId },
          athletesInvolved: [{ shortName: 'Mbappé' }],
        },
      ],
    }
    const scorers = extractEspnScorers(comp, homeId)
    expect(scorers).toHaveLength(1)
    expect(scorers[0]).toMatchObject({ name: 'Mbappé', team: 'home', penaltyKick: true })
  })

  it('exclut un penalty raté', () => {
    const comp = {
      details: [
        {
          type: { text: 'Penalty - Missed', id: '' },
          team: { id: homeId },
        },
      ],
    }
    expect(extractEspnScorers(comp, homeId)).toHaveLength(0)
  })

  it('affecte le bon camp (home/away)', () => {
    const comp = {
      details: [
        {
          type: { text: 'Goal', id: '' },
          team: { id: homeId },
          clock: { displayValue: '10:00' },
          athletesInvolved: [{ shortName: 'A' }],
        },
        {
          type: { text: 'Goal', id: '' },
          team: { id: 'away1' },
          clock: { displayValue: '20:00' },
          athletesInvolved: [{ shortName: 'B' }],
        },
      ],
    }
    const scorers = extractEspnScorers(comp, homeId)
    expect(scorers.map(s => s.team)).toEqual(['home', 'away'])
  })
})

describe('extractEspnCards', () => {
  it('détecte un carton rouge (id 93) et le distingue du jaune (id 94)', () => {
    const comp = {
      details: [
        {
          type: { id: '93' },
          team: { id: 'h1' },
          clock: { displayValue: '60:00' },
          athletesInvolved: [{ shortName: 'X' }],
        },
        {
          type: { id: '94' },
          team: { id: 'h1' },
          clock: { displayValue: '61:00' },
          athletesInvolved: [{ shortName: 'Y' }],
        },
      ],
    }
    const cards = extractEspnCards(comp, 'h1')
    expect(cards).toHaveLength(2)
    expect(cards.find(c => c.name === 'X').red).toBe(true)
    expect(cards.find(c => c.name === 'Y').red).toBe(false)
  })
})

describe('generateRecap', () => {
  const base = { homeTeam: 'France', awayTeam: 'Argentine', scorers: [], cards: [] }

  it('renvoie null si le score est incomplet (aucune approximation inventée)', () => {
    expect(generateRecap({ ...base, home: null, away: 2 })).toBeNull()
    expect(generateRecap({ ...base, home: 1, away: undefined })).toBeNull()
  })

  it("décrit un match nul 0-0 distinctement d'un nul avec buts", () => {
    expect(generateRecap({ ...base, home: 0, away: 0 })).toContain('0-0')
    expect(generateRecap({ ...base, home: 2, away: 2 })).toContain('2-2')
  })

  it('mentionne une victoire large (écart >= 3)', () => {
    const recap = generateRecap({ ...base, home: 4, away: 0 })
    expect(recap).toContain('largement')
    expect(recap).toContain('France')
  })

  it('liste les buteurs triés par minute', () => {
    const recap = generateRecap({
      ...base,
      home: 2,
      away: 0,
      scorers: [
        { name: 'B', minute: "60'", team: 'home' },
        { name: 'A', minute: "10'", team: 'home' },
      ],
    })
    expect(recap.indexOf('A')).toBeLessThan(recap.indexOf('B'))
  })

  it('mentionne un carton rouge unique avec le nom du joueur', () => {
    const recap = generateRecap({
      ...base,
      home: 1,
      away: 0,
      cards: [{ name: 'Dupont', minute: "70'", team: 'away', red: true }],
    })
    expect(recap).toContain('Dupont')
    expect(recap).toContain('carton rouge')
  })
})

describe('formatage', () => {
  it('minuteLabel extrait les minutes depuis le format MM:SS ESPN', () => {
    expect(minuteLabel('34:00')).toBe("34'")
    expect(minuteLabel('90:00')).toBe("90'")
    expect(minuteLabel(null)).toBe('')
  })

  it("minuteLabel n'ajoute pas une 2e apostrophe si ESPN en fournit déjà une (constat utilisateur : notifs de but affichant \"45''\")", () => {
    expect(minuteLabel("36'")).toBe("36'")
    expect(minuteLabel("45'+2'")).toBe("45'+2'")
    expect(minuteLabel("93'")).toBe("93'")
  })

  it('dateStr formate en YYYYMMDD', () => {
    expect(dateStr(new Date(2026, 6, 15))).toBe('20260715') // mois JS 0-indexé (juillet=6)
  })

  it('parseMin extrait un nombre depuis un texte de minute', () => {
    expect(parseMin("45'")).toBe(45)
    // Implémentation existante (inchangée) : tous les chiffres du texte sont
    // concaténés, "90'+3'" donne donc 903, pas 90 — comportement de
    // production actuel, ce test fige juste ce qui existe déjà.
    expect(parseMin("90'+3'")).toBe(903)
    expect(parseMin(null)).toBe(0)
  })
})

describe('hasUsefulSummaryData', () => {
  it('renvoie false pour un summary vide (rien à mettre en cache)', () => {
    expect(hasUsefulSummaryData({})).toBe(false)
    expect(hasUsefulSummaryData(null)).toBe(false)
    expect(hasUsefulSummaryData({ rosters: [], boxscore: { teams: [] } })).toBe(false)
  })

  it('renvoie true si json.rosters est rempli (cas club standard)', () => {
    expect(hasUsefulSummaryData({ rosters: [{ athletes: [{}] }] })).toBe(true)
  })

  it('renvoie true si boxscore.teams est rempli (stats dispo)', () => {
    expect(hasUsefulSummaryData({ boxscore: { teams: [{ statistics: [] }] } })).toBe(true)
  })

  // Bug réel constaté en direct (Maroc-Canada, CM 2026) : ESPN met les compos
  // de Coupe du Monde dans header.competitions[0].competitors[].roster, PAS
  // dans json.rosters. Sans ce 3e check, un summary de CM avec compos déjà
  // connues était jugé "pas utile" et jamais mis en cache — l'utilisateur
  // voyait "Compos non disponibles" alors que l'app les avait déjà eues.
  it('renvoie true si les compos sont dans header.competitions (cas Coupe du Monde)', () => {
    const wcSummary = {
      rosters: [],
      boxscore: { teams: [] },
      header: {
        competitions: [{ competitors: [{ roster: [{ athlete: { displayName: 'Joueur 1' } }] }, { roster: [] }] }],
      },
    }
    expect(hasUsefulSummaryData(wcSummary)).toBe(true)
  })
})

// ── espnEventSide ────────────────────────────────────────────────────────────
// Betis (domicile, id 244) - Real Madrid (extérieur, id 86), 04/09 : l'app
// affichait les 9 événements du côté de Betis, cartons du Real compris.
describe('espnEventSide — attribution d’un événement ESPN', () => {
  it('attribue par identifiant', () => {
    expect(espnEventSide({ team: { id: '244' } }, '244', '86')).toBe('home')
    expect(espnEventSide({ team: { id: '86' } }, '244', '86')).toBe('away')
  })

  it('tolère un identifiant numérique face à une chaîne', () => {
    expect(espnEventSide({ team: { id: 86 } }, '244', '86')).toBe('away')
  })

  it('AUCUN identifiant : ne devine pas — c’est la cause du bug', () => {
    // Avant : `undefined === undefined` était vrai, donc TOUT partait à domicile.
    expect(espnEventSide({}, undefined, undefined)).toBeNull()
    expect(espnEventSide({ team: {} }, '244', '86')).toBeNull()
    expect(espnEventSide(undefined, '244', '86')).toBeNull()
  })

  it('événement d’une équipe étrangère au match : écarté', () => {
    expect(espnEventSide({ team: { id: '999' } }, '244', '86')).toBeNull()
  })

  it('sans identifiant extérieur, garde l’ancien raisonnement', () => {
    // Reste juste dès lors que d.team existe : le cas dangereux (identifiant
    // absent) est déjà écarté plus haut.
    expect(espnEventSide({ team: { id: '86' } }, '244')).toBe('away')
    expect(espnEventSide({ team: { id: '244' } }, '244')).toBe('home')
  })
})

describe('extractEspnCards — bout en bout sur Betis - Real Madrid', () => {
  const comp = {
    details: [
      {
        type: { id: '94' },
        team: { id: '86' },
        athletesInvolved: [{ shortName: 'A. Güler' }],
        clock: { displayValue: "45'+3'" },
      },
      {
        type: { id: '94' },
        team: { id: '244' },
        athletesInvolved: [{ shortName: 'F. Bernal' }],
        clock: { displayValue: "64'" },
      },
      { type: { id: '94' }, athletesInvolved: [{ shortName: 'Sans équipe' }], clock: { displayValue: "70'" } },
    ],
  }
  it('rend chaque carton à son équipe et écarte l’inattribuable', () => {
    const cards = extractEspnCards(comp, '244', '86')
    expect(cards.map(c => [c.name, c.team])).toEqual([
      ['A. Güler', 'away'], // Real Madrid, extérieur
      ['F. Bernal', 'home'], // Betis, domicile
    ])
  })
})

// ── pickUnsentGoalScorers — bug réel du 18/10 (constat utilisateur : une
// notif de but affichait le même buteur/la même minute qu'un but PRÉCÉDENT
// du même camp, ex. "but de Doué 45'" envoyé au lieu de "but de Dembélé 45'")
// — l'ancien code indexait goalScorers[track[side]] par POSITION dans une
// liste retriée à chaque poll ; si ESPN réordonne cette liste entre 2 polls
// (minute d'un but déjà notifié corrigée après coup), tous les index suivants
// pointent vers le mauvais buteur. pickUnsentGoalScorers identifie les buts
// déjà envoyés par SIGNATURE (nom+minute) plutôt que par position.
describe('pickScorersForNewGoals — but générique puis but suivant (04/11)', () => {
  const enzo = { name: 'Enzo Fernandez', minute: "58'", team: 'home' }
  const haal = { name: 'Erling Haaland', minute: "80'", team: 'home' }
  it("n'attribue PAS le buteur du but précédent (notifié en générique) au nouveau but", () => {
    // But 2 notifié "But marqué" (aucune signature), ESPN publie ensuite Enzo 58', puis 3e but sans buteur publié.
    expect(pickScorersForNewGoals([enzo], [], 2, 1)).toEqual([])
    // Même cas, buteur du 3e but déjà publié : on prend Haaland, pas Enzo.
    expect(pickScorersForNewGoals([enzo, haal], [], 2, 1)).toEqual([haal])
  })
  it('sans but générique, se comporte comme pickUnsentGoalScorers', () => {
    expect(pickScorersForNewGoals([enzo, haal], ["Enzo Fernandez|58'"], 2, 0)).toEqual([haal])
  })
})

describe('goalSignature / pickUnsentGoalScorers', () => {
  it('construit une signature stable nom+minute', () => {
    expect(goalSignature({ name: 'Doué', minute: "11'" })).toBe("Doué|11'")
  })

  it('ne renvoie que les buts dont la signature n’a pas déjà été envoyée', () => {
    const goalScorers = [
      { name: 'Doué', minute: "11'" },
      { name: 'Dembélé', minute: "45'" },
    ]
    const pending = pickUnsentGoalScorers(goalScorers, ["Doué|11'"])
    expect(pending).toEqual([{ name: 'Dembélé', minute: "45'" }])
  })

  it('reste correct même si ESPN réordonne/corrige la minute d’un but déjà envoyé', () => {
    // 1er poll : Doué marque à la 11e, notifié, signature "Doué|11'" mémorisée.
    // 2e poll : ESPN corrige la minute de CE MÊME but à "12'" (réordonnancement
    // interne) ET un vrai nouveau but de Dembélé apparaît à la 45e. L'ancien
    // code indexé par position aurait pu confondre les deux ; ici, Dembélé
    // reste identifié correctement par sa propre signature.
    const goalScorersAprèsCorrection = [
      { name: 'Doué', minute: "12'" }, // même but, minute corrigée par ESPN
      { name: 'Dembélé', minute: "45'" }, // vrai nouveau but
    ]
    const pending = pickUnsentGoalScorers(goalScorersAprèsCorrection, ["Doué|11'"])
    // Doué|12' ne matche plus Doué|11' (signature différente) → il remonte
    // aussi comme "non envoyé", mais Dembélé est bien présent et distinct —
    // le point clé du fix : pas de collision entre les deux noms.
    expect(pending.map(g => g.name)).toContain('Dembélé')
    expect(pending.find(g => g.name === 'Dembélé').minute).toBe("45'")
  })

  it('gère 2 buts du même joueur à la même minute affichée (doublé) sans les fusionner', () => {
    const goalScorers = [
      { name: 'Mbappé', minute: "60'" },
      { name: 'Mbappé', minute: "60'" },
    ]
    // Seule 1 occurrence déjà envoyée → il doit en rester exactement 1 à traiter.
    const pending = pickUnsentGoalScorers(goalScorers, ["Mbappé|60'"])
    expect(pending).toHaveLength(1)
  })

  it('renvoie la liste complète si rien n’a encore été envoyé', () => {
    const goalScorers = [{ name: 'Nkada', minute: "26'" }]
    expect(pickUnsentGoalScorers(goalScorers, [])).toEqual(goalScorers)
  })

  // ⚠️ BUG CORRIGÉ (22/10, constat utilisateur répété : "PSG 2-0 Barcelone,
  // but de Lamine Yamal, 3-0 — mais la notif dit but de Dembélé à la 40e,
  // alors qu'on est à la 70e et que Dembélé c'était le but d'AVANT") — ESPN
  // liste parfois un but déjà réellement envoyé EN DOUBLE dans ses détails
  // (penalty compté 2 fois, correction ajoutée en plus de l'originale...).
  // Sans targetCount, l'ancienne diff en multi-set ne retire qu'1 occurrence
  // par signature déjà envoyée — le doublon en trop remontait comme "non
  // envoyé" et, trié par minute (plus ancien que le vrai 3e but), était
  // choisi EN PREMIER à la place du vrai nouveau but.
  it('ignore un but ESPN listé en double (en trop vs. le vrai nombre de buts) au lieu de le reprendre à tort pour le nouveau but', () => {
    const goalScorers = [
      { name: 'Yamal', minute: "10'" },
      { name: 'Dembélé', minute: "40'" },
      { name: 'Dembélé', minute: "40'" }, // doublon ESPN du but déjà envoyé
      { name: 'Mbappé', minute: "70'" }, // le vrai nouveau (3e) but
    ]
    const sentSigs = ["Yamal|10'", "Dembélé|40'"]
    // targetCount=3 : 3 vrais buts réels pour ce camp, mais la liste ESPN en
    // contient 4 (1 doublon) → le dédoublonnage par signature se déclenche.
    const pending = pickUnsentGoalScorers(goalScorers, sentSigs, 3)
    expect(pending).toEqual([{ name: 'Mbappé', minute: "70'" }])
  })

  it('ne touche pas au cas légitime du doublé à la même minute quand targetCount correspond exactement (pas de doublon ESPN)', () => {
    const goalScorers = [
      { name: 'Mbappé', minute: "60'" },
      { name: 'Mbappé', minute: "60'" },
    ]
    // targetCount=2 : 2 vrais buts, 2 entrées ESPN → pas de trim, comme sans
    // targetCount (voir le test "doublé" juste au-dessus).
    const pending = pickUnsentGoalScorers(goalScorers, ["Mbappé|60'"], 2)
    expect(pending).toHaveLength(1)
  })
})

describe('extractEspnScorers — tirs au but (18/11)', () => {
  it('ignore les tirs de la séance de tirs au but (shootout: true)', () => {
    const comp = {
      details: [
        {
          type: { id: '57', text: 'Goal' },
          clock: { displayValue: "34'" },
          team: { id: 'h' },
          shootout: false,
          athletesInvolved: [{ shortName: 'A. Buteur' }],
        },
        {
          type: { id: '104', text: 'Penalty - Scored' },
          clock: { displayValue: "120'" },
          team: { id: 'h' },
          shootout: true,
          athletesInvolved: [{ shortName: 'B. Tireur' }],
        },
      ],
    }
    const scorers = extractEspnScorers(comp, 'h', 'a')
    expect(scorers).toHaveLength(1)
    expect(scorers[0].name).toBe('A. Buteur')
  })
})

// 09/12 — bug réel : Rayo–Athletic, interrompu le 10/10 à la 24e, repris le 09/12 (même id ESPN).
describe('match interrompu puis repris', () => {
  it('abandonné / suspendu (post, non terminé) → jamais STATUS_FINAL', () => {
    const post = { state: 'post', completed: false }
    expect(normalizeEspnStatus({ type: { name: 'STATUS_ABANDONED', ...post } })).toBe('STATUS_POSTPONED')
    expect(normalizeEspnStatus({ type: { name: 'STATUS_SUSPENDED', ...post } })).toBe('STATUS_POSTPONED')
    expect(FINAL_ESPN.has(normalizeEspnStatus({ type: { name: 'STATUS_ABANDONED', ...post } }))).toBe(false)
  })
  it('suspendu en cours de match → reste en cours ; programmé → programmé', () => {
    expect(normalizeEspnStatus({ type: { name: 'STATUS_SUSPENDED', state: 'in' } })).toBe('STATUS_IN_PROGRESS')
    expect(normalizeEspnStatus({ type: { name: 'STATUS_ABANDONED', state: 'pre' } })).toBe('STATUS_SCHEDULED')
  })

  const evt = (state, date) => ({ id: '401882849', date, competitions: [{ status: { type: { state } } }] })
  const closedAt = Date.parse('2026-12-09T10:00:00Z')
  it('clôture antérieure au coup d’envoi de la reprise + en cours → périmée', () =>
    expect(isStaleFinalDone(String(closedAt), evt('in', '2026-12-09T19:00Z'))).toBe(true))
  it('« en cours » ESPN passager APRÈS une vraie fin (coup d’envoi antérieur) → clôture gardée', () =>
    expect(isStaleFinalDone(String(closedAt), evt('in', '2026-12-09T08:00Z'))).toBe(false))
  it('match pas en cours → clôture gardée', () => {
    expect(isStaleFinalDone(String(closedAt), evt('post', '2026-12-09T19:00Z'))).toBe(false)
    expect(isStaleFinalDone(String(closedAt), evt('pre', '2026-12-09T19:00Z'))).toBe(false)
  })
  it('ancienne valeur sans date (« 1 ») + en cours → clôture gardée (prudence)', () =>
    expect(isStaleFinalDone('1', evt('in', '2026-12-09T19:00Z'))).toBe(false))
  it('pas de clôture → rien', () => expect(isStaleFinalDone(null, evt('in', '2026-12-09T19:00Z'))).toBe(false))
})
