// Tests de src/utils/espnSummaryParse.js — logique de compaction du summary
// ESPN partagée entre le SERVEUR (api/espn.js, ce qui est mis en cache Redis
// et renvoyé au client) et le CLIENT (repli scoreboard brut dans
// useEspnMatchDetail.js/useMatchDetail.js quand le mapping rapide échoue).
// Les payloads de test reprennent la forme réelle vérifiée en direct sur la
// finale CM 2026 (eventId=760517, Espagne 1-0 Argentine ap.) et la petite
// finale (eventId=760516, France 4-6 Angleterre) — voir les commentaires
// ⚠️ BUG CORRIGÉ dans espnSummaryParse.js pour le détail des bugs réels que
// ces tests figent.
import { describe, it, expect } from 'vitest'
import {
  extractMatchDetails,
  parseEspnRoster,
  compactEspnSummary,
  compactEspnStandings,
  normalize,
  fuzzyTeam,
  clubNameMatch,
} from './espnSummaryParse'

// Payloads de test simplifiés mais avec les VRAIS noms de champs ESPN,
// vérifiés par appel réel à site.api.espn.com/apis/v2/sports/soccer/{slug}/
// standings (eng.1 pour le cas plat, uefa.nations pour le cas multi-groupes)
// avant d'écrire compactEspnStandings — voir son commentaire pour le détail.
function espnStatEntry(teamId, name, rank, { points, wins, ties, losses, gamesPlayed, pointsFor, pointDifferential }) {
  return {
    team: {
      id: String(teamId),
      displayName: name,
      shortDisplayName: name,
      abbreviation: name.slice(0, 3).toUpperCase(),
      logos: [{ href: `https://example.com/${teamId}.png` }],
    },
    stats: [
      { name: 'gamesPlayed', value: gamesPlayed },
      { name: 'wins', value: wins },
      { name: 'losses', value: losses },
      { name: 'ties', value: ties },
      { name: 'points', value: points },
      { name: 'pointsFor', value: pointsFor },
      { name: 'pointDifferential', value: pointDifferential },
      { name: 'rank', value: rank },
    ],
  }
}

describe('compactEspnStandings', () => {
  it('renvoie table/groups vides si children est absent ou vide', () => {
    expect(compactEspnStandings({})).toEqual({ table: [], groups: [] })
    expect(compactEspnStandings({ children: [] })).toEqual({ table: [], groups: [] })
  })

  it('cas plat (1 seul enfant = la saison, pas un groupe) → table simple, groups vide', () => {
    const raw = {
      children: [
        {
          name: 'English Premier League 2025-2026',
          standings: {
            entries: [
              espnStatEntry(359, 'Arsenal', 1, {
                points: 85,
                wins: 26,
                ties: 7,
                losses: 5,
                gamesPlayed: 38,
                pointsFor: 71,
                pointDifferential: 44,
              }),
              espnStatEntry(360, 'Liverpool', 2, {
                points: 78,
                wins: 23,
                ties: 9,
                losses: 6,
                gamesPlayed: 38,
                pointsFor: 77,
                pointDifferential: 42,
              }),
            ],
          },
        },
      ],
    }
    const result = compactEspnStandings(raw)
    expect(result.groups).toEqual([])
    expect(result.table).toHaveLength(2)
    expect(result.table[0]).toEqual({
      position: 1,
      team: { id: '359', name: 'Arsenal', shortName: 'Arsenal', crest: 'https://example.com/359.png' },
      playedGames: 38,
      points: 85,
      won: 26,
      draw: 7,
      lost: 5,
      goalDifference: 44,
      goalsFor: 71,
    })
  })

  it('cas groupes (plusieurs enfants = vrais groupes) → groups peuplé + table concaténée triée', () => {
    const raw = {
      children: [
        {
          name: 'Group A1',
          standings: {
            entries: [
              espnStatEntry(1, 'Italy', 2, {
                points: 4,
                wins: 1,
                ties: 1,
                losses: 0,
                gamesPlayed: 2,
                pointsFor: 3,
                pointDifferential: 1,
              }),
            ],
          },
        },
        {
          name: 'Group A2',
          standings: {
            entries: [
              espnStatEntry(2, 'Belgium', 1, {
                points: 6,
                wins: 2,
                ties: 0,
                losses: 0,
                gamesPlayed: 2,
                pointsFor: 5,
                pointDifferential: 4,
              }),
            ],
          },
        },
      ],
    }
    const result = compactEspnStandings(raw)
    expect(result.groups).toHaveLength(2)
    expect(result.groups[0].name).toBe('Group A1')
    expect(result.groups[1].name).toBe('Group A2')
    // table = toutes les lignes concaténées dans l'ordre des groupes (chaque
    // groupe déjà trié par position EN SON SEIN — la position ESPN est
    // relative à son groupe, un tri global la mélangerait à tort avec
    // d'autres "position 1" d'autres groupes) — même logique que
    // realGroups.flatMap() côté FD.org dans useStandings.js.
    expect(result.table).toHaveLength(2)
    expect(result.table[0].team.name).toBe('Italy') // groupe A1
    expect(result.table[1].team.name).toBe('Belgium') // groupe A2
  })

  it('gère un entries manquant/malformé sans planter', () => {
    expect(compactEspnStandings({ children: [{ name: 'X' }] })).toEqual({ table: [], groups: [] })
    expect(compactEspnStandings({ children: [{ name: 'X', standings: {} }] })).toEqual({ table: [], groups: [] })
  })
})

// ⚠️ compactEspnScorers + ses tests RETIRÉS le même jour où ils ont été
// ajoutés (26/09) — voir le commentaire dans espnSummaryParse.js à
// l'emplacement d'origine de la fonction : les données de l'endpoint
// `/statistics` se sont révélées mathématiquement incompatibles avec les
// vrais totaux d'équipe une fois recoupées (ex. Portugal 1 but marqué au
// total cette saison vs João Félix seul affiché à 2 buts).

// ⚠️ extractGoalsFromSummary + ses tests RETIRÉS le 30/09 (voir le
// commentaire dans espnSummaryParse.js à l'emplacement d'origine de la
// fonction) — feature "buteurs fait maison" NL retirée à la demande explicite
// de l'utilisateur, restait bloquée vide par le quota Upstash épuisé.

// ⚠️ Tests ajoutés (audit période creuse) pour figer le comportement de
// normalize()/fuzzyTeam() — cette paire existait en 3 copies dont une avait
// divergé silencieusement (api/fifa-live.js, corrigé en important celle-ci) :
// elle supprimait les espaces AVANT de découper en mots, transformant un nom
// en 2 mots comme "Ivory Coast" en un seul bloc "ivorycoast" au lieu de deux
// mots "ivory"/"coast" comparés séparément — cassait le rapprochement pour
// tout nom d'équipe composé de plusieurs mots. Ces tests couvrent
// spécifiquement ce cas pour qu'une future modification ne puisse plus
// réintroduire cette régression sans faire échouer la suite.
describe('normalize', () => {
  it('met en minuscule et retire les accents français courants', () => {
    expect(normalize('RÉPUBLIQUE Tchèque')).toBe('republique tcheque')
  })

  it('conserve les espaces (nécessaire pour le découpage en mots de fuzzyTeam)', () => {
    expect(normalize('Ivory Coast')).toBe('ivory coast')
  })

  // ⚠️ Bug réel (02/11) : "Bodø/Glimt" (nom canonique FR) vs "Bodo/Glimt"
  // (ASCII, vu dans un vrai payload ESPN) ne matchaient jamais avant cet
  // ajout — ø n'est pas une lettre latine + accent combinant, donc aucune
  // des règles précédentes ne la touchait.
  it('translittère les lettres scandinaves ø/æ/å', () => {
    expect(normalize('Bodø/Glimt')).toBe('bodo/glimt')
    expect(normalize('Bodo/Glimt')).toBe('bodo/glimt')
    expect(normalize('København')).toBe('kobenhavn')
    expect(normalize('Æbltoft Åse')).toBe('aebltoft ase')
  })
})

describe('fuzzyTeam', () => {
  it("matche un nom en 2 mots identique de part et d'autre", () => {
    expect(fuzzyTeam('Ivory Coast', 'Ivory Coast')).toBe(true)
  })

  it('matche via le préfixe direct (nom court vs nom complet)', () => {
    expect(fuzzyTeam('Argentina', 'Argentine')).toBe(true)
  })

  it('matche via un mot commun de 4+ lettres même si le reste diffère', () => {
    // Cas réel qui distingue les 2 implémentations : sans le découpage par
    // mot (espaces conservés avant split), "South Korea" vs "Korea Republic"
    // ne partagerait aucun préfixe direct de 5 caractères, mais partage bien
    // le mot "korea" — doit matcher via la comparaison mot à mot.
    expect(fuzzyTeam('South Korea', 'Korea Republic')).toBe(true)
  })

  it('ne matche pas 2 équipes réellement différentes', () => {
    expect(fuzzyTeam('France', 'Germany')).toBe(false)
  })

  it('renvoie false si un des deux noms est vide/absent', () => {
    expect(fuzzyTeam('', 'Norway')).toBe(false)
    expect(fuzzyTeam('Norway', undefined)).toBe(false)
  })
})

// clubNameMatch — bug réel constaté par l'utilisateur (27/07) : match
// Manchester City - Bournemouth affichait les données de Manchester United.
// fuzzyTeam (ci-dessus, voulu pour les pays) matche à tort 2 clubs qui
// partagent juste un mot ("Manchester") ou un préfixe court — clubNameMatch
// est la variante stricte réservée aux noms de club (voir resolveFdTeamId,
// matchUtils.js).
describe('clubNameMatch', () => {
  it('matche un nom identique après normalisation', () => {
    expect(clubNameMatch('Manchester City', 'Manchester City')).toBe(true)
  })

  it('matche un nom complet et sa variante avec suffixe FC/CF', () => {
    expect(clubNameMatch('Manchester City FC', 'Manchester City')).toBe(true)
    expect(clubNameMatch('Real Madrid', 'Real Madrid CF')).toBe(true)
  })

  it('ne matche PAS 2 clubs distincts qui partagent juste un mot (bug réel)', () => {
    expect(clubNameMatch('Manchester City', 'Manchester United')).toBe(false)
    expect(clubNameMatch('Manchester City FC', 'Manchester United FC')).toBe(false)
  })

  it("ne matche pas non plus d'autres collisions de mot générique connues", () => {
    expect(clubNameMatch('Real Madrid', 'Real Sociedad')).toBe(false)
    expect(clubNameMatch('Inter Milan', 'Inter Miami')).toBe(false)
  })

  it('renvoie false si un des deux noms est vide/absent', () => {
    expect(clubNameMatch('', 'Manchester City')).toBe(false)
    expect(clubNameMatch('Manchester City', undefined)).toBe(false)
  })

  // ⚠️ Bug réel (02/11) : une source écrit "Bodø/Glimt" (ø), une autre
  // "Bodo/Glimt" (ASCII, vu dans un vrai payload ESPN) — ne matchaient
  // jamais avant le fix de normalize() ci-dessus.
  it('matche un club scandinave écrit avec ou sans le caractère ø (bug réel)', () => {
    expect(clubNameMatch('Bodø/Glimt', 'Bodo/Glimt')).toBe(true)
    expect(clubNameMatch('København', 'Kobenhavn')).toBe(true)
  })
})

const homeTeam = { id: '11', displayName: 'Spain', color: '1e40af', alternateColor: 'ffffff' }
const awayTeam = { id: '22', displayName: 'Argentina' }

function makeComp({ details = [], statsHome = [], statsAway = [] } = {}) {
  return {
    competitors: [
      { homeAway: 'home', team: homeTeam, statistics: statsHome },
      { homeAway: 'away', team: awayTeam, statistics: statsAway },
    ],
    details,
  }
}

describe('extractMatchDetails — buts et cartons', () => {
  it('extrait un but avec athletesInvolved (pas participants.athlete, absent en pratique)', () => {
    const comp = makeComp({
      details: [
        {
          scoringPlay: true,
          team: { id: '11' },
          clock: { displayValue: "106'" },
          athletesInvolved: [{ shortName: 'F. Torres' }],
        },
      ],
    })
    const { scorers, cards } = extractMatchDetails(comp, '11')
    expect(scorers).toEqual([
      { name: 'F. Torres', minute: "106'", team: 'home', ownGoal: false, penaltyKick: false, shootout: false },
    ])
    expect(cards).toEqual([])
  })

  it('déduit un carton (jaune ou rouge) de scoringPlay:false, via le flag redCard', () => {
    const comp = makeComp({
      details: [
        {
          scoringPlay: false,
          redCard: true,
          team: { id: '22' },
          clock: { displayValue: "90+3'" },
          athletesInvolved: [{ shortName: 'E. Fernández' }],
        },
        {
          scoringPlay: false,
          redCard: false,
          team: { id: '22' },
          clock: { displayValue: "41'" },
          athletesInvolved: [{ shortName: 'L. Martínez' }],
        },
      ],
    })
    const { cards } = extractMatchDetails(comp, '11')
    expect(cards).toEqual([
      { name: 'E. Fernández', minute: "90+3'", team: 'away', red: true },
      { name: 'L. Martínez', minute: "41'", team: 'away', red: false },
    ])
  })

  // Bug réel corrigé cette session (constat utilisateur : noms "?" dans la
  // timeline) : le champ réel est athletesInvolved[0], jamais
  // participants[0].athlete pour ce payload.
  it('retombe sur "?" si ni athletesInvolved ni participants ne sont présents', () => {
    const comp = makeComp({ details: [{ scoringPlay: true, team: { id: '11' }, clock: { displayValue: "1'" } }] })
    expect(extractMatchDetails(comp, '11').scorers[0].name).toBe('?')
  })

  it('ajoute les jaunes manquants depuis commentary sans dupliquer ceux déjà dans details', () => {
    const comp = makeComp({
      details: [
        {
          scoringPlay: false,
          redCard: false,
          team: { id: '22' },
          clock: { displayValue: "41'" },
          athletesInvolved: [{ shortName: 'L. Martínez' }],
        },
      ],
    })
    const commentary = [
      // Déjà présent dans details (même minute/nom) → ne doit pas être dupliqué
      {
        play: {
          type: { id: '94' },
          clock: { displayValue: "41'" },
          team: { displayName: 'Argentina' },
          participants: [{ athlete: { shortName: 'L. Martínez' } }],
        },
      },
      // Absent de details → doit être ajouté
      {
        play: {
          type: { id: '94' },
          clock: { displayValue: "44'" },
          team: { displayName: 'Spain' },
          participants: [{ athlete: { displayName: 'Breel Embolo' } }],
        },
      },
    ]
    const { cards } = extractMatchDetails(comp, '11', commentary)
    expect(cards).toHaveLength(2)
    expect(cards[1]).toEqual({ name: 'B. Embolo', minute: "44'", team: 'home', red: false })
  })
})

describe('extractMatchDetails — stats', () => {
  it('accepte les deux noms de champ possibles pour les corners (wonCorners scoreboard vs corners summary)', () => {
    const withWonCorners = makeComp({ statsHome: [{ name: 'wonCorners', displayValue: '7' }], statsAway: [] })
    const withCorners = makeComp({ statsHome: [{ name: 'corners', displayValue: '7' }], statsAway: [] })
    expect(extractMatchDetails(withWonCorners, '11').stats.home.corners).toBe(7)
    expect(extractMatchDetails(withCorners, '11').stats.home.corners).toBe(7)
  })

  it('calcule passPct/tacklePct/etc à partir des compteurs bruts (pas depuis un champ *Pct ESPN)', () => {
    const comp = makeComp({
      statsHome: [
        { name: 'totalPasses', displayValue: '853' },
        { name: 'accuratePasses', displayValue: '768' },
      ],
    })
    expect(extractMatchDetails(comp, '11').stats.home.passPct).toBe(Math.round((768 / 853) * 100))
  })

  // Bug réel corrigé (fifaStatsToRows lit `offsides`, pluriel) — un champ
  // singulier serait silencieusement ignoré à l'affichage.
  it('renvoie offsides (pluriel), pas offside', () => {
    const comp = makeComp({ statsHome: [{ name: 'offsides', displayValue: '2' }] })
    const stats = extractMatchDetails(comp, '11').stats
    expect(stats.home.offsides).toBe(2)
    expect(stats.home).not.toHaveProperty('offside')
  })

  it('renvoie stats: null si aucune statistique exploitable des deux côtés', () => {
    const comp = makeComp({ statsHome: [], statsAway: [] })
    expect(extractMatchDetails(comp, '11').stats).toBeNull()
  })
})

describe('parseEspnRoster', () => {
  it('sépare titulaires/remplaçants via le flag starter explicite', () => {
    const roster = {
      team: { displayName: 'Spain', abbreviation: 'ESP', color: '1e40af', alternateColor: 'ffffff' },
      formation: '4-3-3',
      athletes: [
        {
          starter: true,
          order: 1,
          athlete: {
            displayName: 'Unai Simón',
            shortName: 'U. Simón',
            jersey: '1',
            position: { abbreviation: 'G', name: 'Goalkeeper' },
          },
        },
        {
          starter: false,
          order: 12,
          athlete: {
            displayName: 'Ferran Torres',
            shortName: 'F. Torres',
            jersey: '11',
            position: { abbreviation: 'F', name: 'Forward' },
          },
        },
      ],
    }
    const parsed = parseEspnRoster(roster)
    expect(parsed.starters).toHaveLength(1)
    expect(parsed.subs).toHaveLength(1)
    expect(parsed.starters[0].shortName).toBe('U. Simón')
    expect(parsed.color).toBe('#1e40af')
  })

  it('retombe sur les 11 premiers par order si aucun starter explicite (tournoi sans ce flag)', () => {
    const athletes = Array.from({ length: 14 }, (_, i) => ({
      order: i,
      athlete: { displayName: `Joueur ${i}`, shortName: `J${i}` },
    }))
    const roster = { team: { displayName: 'X' }, athletes }
    const parsed = parseEspnRoster(roster)
    expect(parsed.starters).toHaveLength(11)
    expect(parsed.subs).toHaveLength(3)
  })

  it('renvoie null si le roster est absent', () => {
    expect(parseEspnRoster(null)).toBeNull()
  })
})

describe('compactEspnSummary', () => {
  it('compacte un summary complet (header.competitions) en { scorers, cards, stats, lineups }', () => {
    const json = {
      header: {
        competitions: [
          makeComp({
            details: [
              {
                scoringPlay: true,
                team: { id: '11' },
                clock: { displayValue: "106'" },
                athletesInvolved: [{ shortName: 'F. Torres' }],
              },
            ],
            statsHome: [{ name: 'possessionPct', displayValue: '64' }],
            statsAway: [{ name: 'possessionPct', displayValue: '36' }],
          }),
        ],
      },
      rosters: [
        {
          team: homeTeam,
          formation: '4-3-3',
          athletes: [{ starter: true, order: 1, athlete: { displayName: 'Unai Simón', shortName: 'U. Simón' } }],
        },
        {
          team: awayTeam,
          formation: '4-4-2',
          athletes: [{ starter: true, order: 1, athlete: { displayName: 'E. Martínez', shortName: 'E. Martínez' } }],
        },
      ],
    }
    const result = compactEspnSummary(json)
    expect(result.scorers).toHaveLength(1)
    expect(result.stats.home.poss).toBe(64)
    // home résolu par ID (homeTeamId='11'), pas par position dans le tableau
    expect(result.lineups.home.name).toBe('Spain')
    expect(result.lineups.away.name).toBe('Argentina')
  })

  // Bug réel CM 2026 : summary.rosters absent, rosters dans
  // header.competitions[0].competitors[].roster à la place.
  it('retombe sur competitors[].roster quand summary.rosters est vide (cas CM)', () => {
    const comp = {
      competitors: [
        {
          homeAway: 'home',
          team: homeTeam,
          statistics: [],
          roster: [{ starter: true, order: 1, athlete: { displayName: 'Unai Simón', shortName: 'U. Simón' } }],
        },
        {
          homeAway: 'away',
          team: awayTeam,
          statistics: [],
          roster: [{ starter: true, order: 1, athlete: { displayName: 'E. Martínez', shortName: 'E. Martínez' } }],
        },
      ],
      details: [],
    }
    const result = compactEspnSummary({ header: { competitions: [comp] } })
    expect(result.lineups.home.starters[0].shortName).toBe('U. Simón')
    expect(result.lineups.away.starters[0].shortName).toBe('E. Martínez')
  })

  it('renvoie une structure vide sûre si competitions est absent', () => {
    expect(compactEspnSummary({})).toEqual({ scorers: [], cards: [], stats: null, lineups: null })
    expect(compactEspnSummary(null)).toEqual({ scorers: [], cards: [], stats: null, lineups: null })
  })

  // ⚠️ Régression corrigée juste après le déploiement de la compaction
  // (constat utilisateur : "pas toutes les stats en live") : json.boxscore.
  // teams est la source PRINCIPALE historique pour les stats live club
  // (ancien useEspnSummaryStats dans MatchModal.jsx la lisait exclusivement,
  // sans jamais regarder header.competitions) — compactEspnSummary doit la
  // préférer à header.competitions[].competitors[].statistics quand les
  // deux existent, et retomber sur header seulement si boxscore est vide
  // (cas CM, voir extractMatchDetails).
  it('préfère json.boxscore.teams à header.competitors quand les deux ont des stats', () => {
    const json = {
      header: { competitions: [makeComp({ statsHome: [{ name: 'possessionPct', displayValue: '40' }] })] },
      boxscore: {
        teams: [
          { homeAway: 'home', team: homeTeam, statistics: [{ name: 'possessionPct', displayValue: '64' }] },
          { homeAway: 'away', team: awayTeam, statistics: [{ name: 'possessionPct', displayValue: '36' }] },
        ],
      },
    }
    expect(compactEspnSummary(json).stats.home.poss).toBe(64)
  })

  it('retombe sur header.competitors si boxscore.teams est vide/absent', () => {
    const json = {
      header: { competitions: [makeComp({ statsHome: [{ name: 'possessionPct', displayValue: '64' }] })] },
    }
    expect(compactEspnSummary(json).stats.home.poss).toBe(64)
  })
})

// ── Remplacements (20/11) — structure réelle ESPN (Rennes-Lille 08/11) ──────────
import { compactEspnSummary as compactForSubs } from './espnSummaryParse'
describe('remplacements ESPN', () => {
  const ath = (id, name, starter, extra = {}) => ({
    starter,
    jersey: String(id),
    athlete: { id: String(id), displayName: name, shortName: name },
    position: { abbreviation: starter ? 'CM' : 'SUB' },
    ...extra,
  })
  const json = {
    header: {
      competitions: [
        {
          competitors: [
            { homeAway: 'home', team: { id: '10' } },
            { homeAway: 'away', team: { id: '20' } },
          ],
        },
      ],
    },
    rosters: [
      {
        team: { id: '10', displayName: 'Home' },
        roster: [ath(1, 'A1', true), ath(2, 'A2', true), ath(3, 'B3', false)],
      },
      {
        team: { id: '20', displayName: 'Away' },
        roster: [
          ath(11, 'Verdonk', true, {
            subbedOut: true,
            plays: [
              { substitution: false, clock: { displayValue: "55'" } },
              { substitution: true, clock: { displayValue: "62'" } },
            ],
          }),
          ath(12, 'Haraldsson', true, {
            subbedOut: true,
            plays: [{ substitution: true, clock: { displayValue: "60'" } }],
          }),
          ath(13, 'Perraud', false, {
            subbedIn: true,
            plays: [{ substitution: true, clock: { displayValue: "62'" } }],
          }),
          ath(14, 'Bakwa', false, {
            subbedIn: true,
            subbedOut: true,
            plays: [
              { substitution: true, clock: { displayValue: "60'" } },
              { substitution: true, clock: { displayValue: "85'" } },
            ],
          }),
          ath(15, 'Giroud', false, { subbedIn: true, plays: [{ substitution: true, clock: { displayValue: "85'" } }] }),
          ath(16, 'Gill', false),
        ],
      },
    ],
    keyEvents: [
      {
        type: { type: 'substitution', text: 'Substitution' },
        clock: { displayValue: "60'" },
        team: { id: '20' },
        participants: [
          { athlete: { id: '14', displayName: 'Bakwa' } },
          { athlete: { id: '12', displayName: 'Haraldsson' } },
        ],
      },
      {
        type: { type: 'substitution', text: 'Substitution' },
        clock: { displayValue: "62'" },
        team: { id: '20' },
        participants: [
          { athlete: { id: '13', displayName: 'Perraud' } },
          { athlete: { id: '11', displayName: 'Verdonk' } },
        ],
      },
      {
        type: { type: 'substitution', text: 'Substitution' },
        clock: { displayValue: "85'" },
        team: { id: '20' },
        participants: [
          { athlete: { id: '15', displayName: 'Giroud' } },
          { athlete: { id: '14', displayName: 'Bakwa' } },
        ],
      },
    ],
  }
  const { lineups } = compactForSubs(json)
  it("liste les changements de chaque équipe, dans l'ordre", () => {
    expect(lineups.home.changes).toEqual([])
    expect(lineups.away.changes.map(c => `${c.minute} ${c.in.name}>${c.out.name}`)).toEqual([
      "60' Bakwa>Haraldsson",
      "62' Perraud>Verdonk",
      "85' Giroud>Bakwa",
    ])
  })
  it('remplacé par le joueur qui a fini le match (chaîne suivie), minute du 1er changement', () => {
    const h = lineups.away.starters.find(p => p.name === 'Haraldsson')
    expect(h.replacedBy).toMatchObject({ name: 'Giroud', number: '15', minute: "60'" })
    expect(lineups.away.starters.find(p => p.name === 'Verdonk').replacedBy).toMatchObject({
      name: 'Perraud',
      minute: "62'",
    })
  })
  it("minutes d'entrée et de sortie sur chaque joueur", () => {
    const bakwa = lineups.away.subs.find(p => p.name === 'Bakwa')
    expect([bakwa.subOn, bakwa.subOff]).toEqual(["60'", "85'"])
    expect(lineups.away.starters.find(p => p.name === 'Verdonk').subOff).toBe("62'")
    expect(lineups.away.subs.find(p => p.name === 'Gill').subOn).toBeNull()
  })
})
