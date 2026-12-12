// Textes des notifications du direct (style commentateur, 12/12) — voir notifText.js.
import { describe, it, expect } from 'vitest'
import {
  surname,
  minuteParts,
  minuteText,
  isLateMinute,
  deName,
  goalNotif,
  goalCancelledNotif,
  redCardNotif,
  kickoffNotif,
  halftimeNotif,
  resumeNotif,
  fulltimeNotif,
  reconstructedScoreReliable,
} from './notifText'

const PSG = { name: 'PSG', names: ['Paris Saint-Germain', 'PSG'] }
const OM = { name: 'OM', names: ['Marseille'] }
const REAL = { name: 'Real', names: ['Real Madrid'] }
const LENS = { name: 'Lens', names: ['Lens'] }
const ARSENAL = { name: 'Arsenal', names: ['Arsenal'] }
const g = (team, minute, name, o = {}) => ({ team, minute, name, ownGoal: false, penaltyKick: false, ...o })

describe('outils', () => {
  it('nom de famille', () => {
    expect(surname('K. Mbappé')).toBe('Mbappé')
    expect(surname('Vinicius Júnior')).toBe('Vinicius Júnior')
    expect(surname('Marquinhos')).toBe('Marquinhos')
  })
  it('minutes ESPN', () => {
    expect(minuteParts("90'+4'")).toEqual({ base: 90, added: 4 })
    expect(minuteParts("67'")).toEqual({ base: 67, added: 0 })
    expect(minuteText("90'+4'")).toBe("90+4'")
    expect(minuteText("45'+2'")).toBe("45+2'")
    expect(isLateMinute("86'")).toBe(true)
    expect(isLateMinute("90'+4'")).toBe(true)
    expect(isLateMinute("84'")).toBe(false)
    expect(isLateMinute("117'")).toBe(true)
  })
  it('« de » + article', () => {
    expect(deName(PSG)).toBe('du PSG')
    expect(deName(OM)).toBe("de l'OM")
    expect(deName(ARSENAL)).toBe("d'Arsenal")
    expect(deName(LENS)).toBe('de Lens')
  })
})

describe('but', () => {
  it('but normal en championnat : 1 « ! », score + compétition', () => {
    const n = goalNotif({
      slug: 'fra.1',
      home: LENS,
      away: OM,
      side: 'home',
      homeScore: 1,
      awayScore: 0,
      scorer: g('home', "30'", 'F. Sotoca'),
      goals: [g('home', "30'", 'F. Sotoca')],
    })
    expect(n.title).toBe('⚽ SOTOCA ! Lens 1-0 OM')
    expect(n.body).toBe("Lens ouvre le score · 30' · Ligue 1")
  })
  it('victoire arrachée au bout du temps additionnel : 3 « ! », minute dans la phrase', () => {
    const goals = [
      g('home', "20'", 'K. Mbappé'),
      g('away', "50'", 'Vinicius Júnior'),
      g('home', "90'+4'", 'O. Dembélé'),
    ]
    const n = goalNotif({
      slug: 'uefa.champions',
      home: PSG,
      away: REAL,
      side: 'home',
      homeScore: 2,
      awayScore: 1,
      scorer: goals[2],
      goals,
    })
    expect(n.title).toBe('⚽ DEMBÉLÉ !!! PSG 2-1 Real')
    expect(n.body).toBe("Le PSG passe devant à la 90+4' ! · Ligue des champions")
  })
  it('égalisation tardive', () => {
    const goals = [g('home', "20'", 'K. Mbappé'), g('away', "90'+5'", 'Vinicius Júnior')]
    const n = goalNotif({
      slug: 'uefa.champions',
      home: PSG,
      away: REAL,
      side: 'away',
      homeScore: 1,
      awayScore: 1,
      scorer: goals[1],
      goals,
    })
    expect(n.title).toBe('⚽ VINICIUS JÚNIOR !!! PSG 1-1 Real')
    expect(n.body).toBe("Le Real égalise à la 90+5' ! · Ligue des champions")
  })
  it('remontada (mené de 2 buts puis devant)', () => {
    const goals = [
      g('away', "10'", 'Vinicius Júnior'),
      g('away', "30'", 'J. Bellingham'),
      g('home', "55'", 'O. Dembélé'),
      g('home', "70'", 'B. Barcola'),
      g('home', "78'", 'K. Mbappé'),
    ]
    const n = goalNotif({
      slug: 'uefa.champions',
      home: PSG,
      away: REAL,
      side: 'home',
      homeScore: 3,
      awayScore: 2,
      scorer: goals[4],
      goals,
    })
    expect(n.title).toBe('⚽ MBAPPÉ !!! PSG 3-2 Real')
    expect(n.body).toBe("Remontada ! Mené de 2 buts, le PSG passe devant · 78' · Ligue des champions")
  })
  it('doublé : 2 « ! »', () => {
    const goals = [g('home', "20'", 'K. Mbappé'), g('home', "60'", 'K. Mbappé')]
    const n = goalNotif({
      slug: 'fra.1',
      home: LENS,
      away: ARSENAL,
      side: 'home',
      homeScore: 2,
      awayScore: 0,
      scorer: goals[1],
      goals,
    })
    expect(n.title).toBe('⚽ MBAPPÉ !! Lens 2-0 Arsenal')
    expect(n.body).toBe("Doublé ! Lens mène 2-0 · 60' · Ligue 1")
  })
  it('penalty et contre son camp', () => {
    const pen = goalNotif({
      slug: 'fra.1',
      home: LENS,
      away: OM,
      side: 'home',
      homeScore: 2,
      awayScore: 1,
      scorer: g('home', "67'", 'F. Sotoca', { penaltyKick: true }),
      goals: [
        g('home', "10'", 'F. Sotoca'),
        g('away', "40'", 'M. Greenwood'),
        g('home', "67'", 'F. Sotoca', { penaltyKick: true }),
      ],
    })
    expect(pen.body).toBe("Sur penalty · Doublé ! Lens passe devant · 67' · Ligue 1")
    const csc = goalNotif({
      slug: 'fra.1',
      home: LENS,
      away: OM,
      side: 'away',
      homeScore: 1,
      awayScore: 1,
      scorer: g('away', "54'", 'K. Danso', { ownGoal: true }),
      goals: [g('home', "10'", 'F. Sotoca'), g('away', "54'", 'K. Danso', { ownGoal: true })],
    })
    expect(csc.title).toBe('⚽ CONTRE SON CAMP ! Lens 1-1 OM')
    expect(csc.body).toBe("Danso trompe son gardien · L'OM égalise · 54' · Ligue 1")
  })
  it('liste ESPN incomplète → pas de remontada ni de doublé inventés', () => {
    const n = goalNotif({
      slug: 'fra.1',
      home: LENS,
      away: OM,
      side: 'home',
      homeScore: 3,
      awayScore: 2,
      scorer: g('home', "78'", 'F. Sotoca'),
      goals: [g('home', "78'", 'F. Sotoca')],
    })
    expect(n.title).toBe('⚽ SOTOCA ! Lens 3-2 OM')
    expect(n.body).toBe("Lens passe devant · 78' · Ligue 1")
  })
  it('buts marqués après celui-ci dans la même passe : ignorés pour l’analyse', () => {
    const goals = [g('home', "45'+2'", 'K. Mbappé'), g('home', "46'", 'O. Dembélé')]
    const n = goalNotif({
      slug: 'fra.1',
      home: LENS,
      away: OM,
      side: 'home',
      homeScore: 1,
      awayScore: 0,
      scorer: goals[0],
      goals,
    })
    expect(n.body).toBe("Lens ouvre le score · 45+2' · Ligue 1")
  })
  it('deux buts dans la même passe (OM 10e puis PSG 12e) : score recompté sur la liste', () => {
    const goals = [g('away', "10'", 'M. Greenwood'), g('home', "12'", 'K. Mbappé')]
    // Le Worker traite le domicile d'abord : son score reconstitué (1-0) serait faux
    const n = goalNotif({
      slug: 'fra.1',
      home: LENS,
      away: OM,
      side: 'home',
      homeScore: 1,
      awayScore: 0,
      currentHome: 1,
      currentAway: 1,
      reliable: false,
      scorer: goals[1],
      goals,
    })
    expect(n).toEqual({ title: '⚽ MBAPPÉ ! Lens 1-1 OM', body: "Lens égalise · 12' · Ligue 1" })
  })
  it('score pas sûr et liste incomplète : aucune phrase inventée', () => {
    const n = goalNotif({
      slug: 'fra.1',
      home: LENS,
      away: OM,
      side: 'home',
      homeScore: 1,
      awayScore: 0,
      currentHome: 1,
      currentAway: 1,
      reliable: false,
      scorer: g('home', "12'", 'K. Mbappé'),
      goals: [],
    })
    expect(n).toEqual({ title: '⚽ MBAPPÉ ! Lens 1-1 OM', body: "But à la 12' · Ligue 1" })
  })
  it('penalty listé deux fois par ESPN : dédoublonné, doublé détecté', () => {
    const pen = g('home', "67'", 'F. Sotoca', { penaltyKick: true })
    const goals = [g('home', "10'", 'F. Sotoca'), pen, { ...pen }]
    const n = goalNotif({
      slug: 'fra.1',
      home: LENS,
      away: OM,
      side: 'home',
      homeScore: 2,
      awayScore: 0,
      currentHome: 2,
      currentAway: 0,
      scorer: pen,
      goals,
    })
    expect(n.title).toBe('⚽ SOTOCA !! Lens 2-0 OM')
    expect(n.body).toBe("Sur penalty · Doublé ! Lens mène 2-0 · 67' · Ligue 1")
  })
  it('buteur « ? » (ESPN sans joueur) = buteur inconnu', () => {
    const n = goalNotif({
      slug: 'fra.1',
      home: LENS,
      away: OM,
      side: 'home',
      homeScore: 1,
      awayScore: 0,
      scorer: g('home', "30'", '?'),
      goals: [],
    })
    expect(n.title).toBe('⚽ BUT DE LENS ! Lens 1-0 OM')
  })
  it('buteur inconnu', () => {
    const n = goalNotif({
      slug: 'fra.1',
      home: LENS,
      away: OM,
      side: 'away',
      homeScore: 0,
      awayScore: 1,
      scorer: null,
      goals: [],
    })
    expect(n.title).toBe("⚽ BUT DE L'OM ! Lens 0-1 OM")
    expect(n.body).toBe("L'OM ouvre le score · Ligue 1")
  })
})

describe('autres notifs', () => {
  it('but refusé : nom de joueur sans article', () => {
    expect(
      goalCancelledNotif({
        slug: 'esp.1',
        home: LENS,
        away: OM,
        side: 'home',
        homeScore: 0,
        awayScore: 0,
        scorerName: 'R. Le Normand',
        minute: "20'",
      }).body.split('\n')[0],
    ).toBe("Le but de Le Normand ne compte pas · 20'")
    expect(
      goalCancelledNotif({
        slug: 'fra.1',
        home: LENS,
        away: OM,
        side: 'home',
        homeScore: 0,
        awayScore: 0,
        scorerName: 'M. Ugarte',
        minute: "20'",
      }).body.split('\n')[0],
    ).toBe("Le but d'Ugarte ne compte pas · 20'")
  })
  it('but refusé', () => {
    const n = goalCancelledNotif({
      slug: 'fra.1',
      home: LENS,
      away: OM,
      side: 'home',
      homeScore: 1,
      awayScore: 1,
      scorerName: 'F. Sotoca',
      minute: "67'",
    })
    expect(n).toEqual({ title: '❌ BUT REFUSÉ', body: "Le but de Sotoca ne compte pas · 67'\nLens 1-1 OM · Ligue 1" })
    expect(
      goalCancelledNotif({ slug: 'fra.1', home: PSG, away: OM, side: 'home', homeScore: 1, awayScore: 1 }).body.split(
        '\n',
      )[0],
    ).toBe('Le but du PSG ne compte pas')
  })
  it('carton rouge (2e rouge → à 9)', () => {
    const n = redCardNotif({
      slug: 'fra.1',
      home: PSG,
      away: OM,
      side: 'home',
      homeScore: 1,
      awayScore: 0,
      playerName: 'Marquinhos',
      minute: "54'",
    })
    expect(n).toEqual({ title: '🟥 MARQUINHOS EXPULSÉ !', body: "Le PSG va finir à 10 · 54'\nPSG 1-0 OM · Ligue 1" })
    expect(
      redCardNotif({
        slug: 'fra.1',
        home: PSG,
        away: OM,
        side: 'away',
        homeScore: 1,
        awayScore: 0,
        playerName: 'L. Balerdi',
        minute: "80'",
        redsForSide: 2,
      }).body.split('\n')[0],
    ).toBe("L'OM va finir à 9 · 80'")
  })
  it('coup d’envoi avec et sans chaîne', () => {
    expect(kickoffNotif({ slug: 'uefa.champions', home: PSG, away: REAL, channel: 'CANAL+' })).toEqual({
      title: "🔴 C'EST PARTI !",
      body: 'PSG – Real · Ligue des champions\nÀ suivre sur CANAL+',
    })
    expect(kickoffNotif({ slug: 'fra.1', home: LENS, away: OM, channel: null }).body).toBe('Lens – OM · Ligue 1')
  })
  it('mi-temps et reprise', () => {
    expect(
      halftimeNotif({
        slug: 'fra.1',
        home: PSG,
        away: OM,
        homeScore: 1,
        awayScore: 0,
        goals: [g('home', "23'", 'K. Mbappé')],
      }).body,
    ).toBe("PSG 1-0 OM · Mbappé 23'")
    expect(halftimeNotif({ slug: 'fra.1', home: PSG, away: OM, homeScore: 0, awayScore: 0, goals: [] }).body).toBe(
      'PSG 0-0 OM · Ligue 1',
    )
    expect(resumeNotif({ home: PSG, away: OM, homeScore: 1, awayScore: 0 })).toEqual({
      title: '⚡ REPRISE',
      body: 'PSG 1-0 OM · 2e période',
    })
  })
  it('fin de match : une seule ligne, score dans le titre', () => {
    const late = [g('home', "20'", 'K. Mbappé'), g('away', "50'", 'Vinicius Júnior'), g('home', "90'+4'", 'O. Dembélé')]
    expect(
      fulltimeNotif({ slug: 'uefa.champions', home: PSG, away: REAL, homeScore: 2, awayScore: 1, goals: late }),
    ).toEqual({
      title: '🏁 PSG 2-1 REAL',
      body: "Victoire arrachée à la 90+4' ! · Ligue des champions",
    })
    const rem = [
      g('away', "10'", 'A'),
      g('away', "30'", 'B'),
      g('home', "55'", 'C'),
      g('home', "70'", 'D'),
      g('home', "78'", 'E'),
    ]
    expect(
      fulltimeNotif({ slug: 'uefa.champions', home: PSG, away: REAL, homeScore: 3, awayScore: 2, goals: rem }).body,
    ).toBe('Remontada ! Le PSG gagne après avoir été mené de 2 buts · Ligue des champions')
    const hat = [g('home', "10'", 'F. Sotoca'), g('home', "20'", 'F. Sotoca'), g('home', "30'", 'F. Sotoca')]
    expect(fulltimeNotif({ slug: 'fra.1', home: LENS, away: OM, homeScore: 3, awayScore: 0, goals: hat }).body).toBe(
      'Triplé de Sotoca · Ligue 1',
    )
    const big = [g('home', "10'", 'A'), g('home', "20'", 'B'), g('home', "30'", 'C')]
    expect(
      fulltimeNotif({ slug: 'fra.1', home: LENS, away: ARSENAL, homeScore: 3, awayScore: 0, goals: big }).body,
    ).toBe('Large victoire de Lens · Ligue 1')
    expect(fulltimeNotif({ slug: 'fra.1', home: LENS, away: OM, homeScore: 2, awayScore: 1, goals: [] }).body).toBe(
      'Victoire de Lens · Ligue 1',
    )
    expect(fulltimeNotif({ slug: 'fra.1', home: PSG, away: OM, homeScore: 1, awayScore: 1, goals: [] }).body).toBe(
      'Match nul · Ligue 1',
    )
    expect(fulltimeNotif({ slug: 'fra.1', home: PSG, away: OM, homeScore: 0, awayScore: 0, goals: [] }).body).toBe(
      'Match nul, sans but · Ligue 1',
    )
    expect(
      fulltimeNotif({
        slug: 'fra.coupe_de_france',
        home: LENS,
        away: OM,
        homeScore: 1,
        awayScore: 1,
        goals: [],
        homeShootout: 4,
        awayShootout: 3,
      }).body,
    ).toBe('Lens se qualifie aux tirs au but (4-3) ! · Coupe de France')
  })
})

describe('reconstructedScoreReliable — score reconstitué par le Worker', () => {
  const base = { side: 'away', pendingSides: 1, goalIndex: 0, targetCount: 1 }
  it('deux équipes avec des buts en attente dans la même passe → pas sûr', () => {
    expect(
      reconstructedScoreReliable({
        ...base,
        pendingSides: 2,
        scorer: g('away', "10'", 'X'),
        goals: [],
        home: 1,
        away: 1,
      }),
    ).toBe(false)
  })
  it('pas le dernier but en attente de ce côté → pas sûr', () => {
    expect(
      reconstructedScoreReliable({
        ...base,
        targetCount: 2,
        scorer: g('away', "10'", 'X'),
        goals: [],
        home: 0,
        away: 2,
      }),
    ).toBe(false)
  })
  it('adversaire sans but → sûr, même buteur inconnu', () => {
    expect(reconstructedScoreReliable({ ...base, scorer: null, goals: [], home: 0, away: 1 })).toBe(true)
  })
  it('rejeu après échec : but adverse plus récent dans la liste → pas sûr', () => {
    const goals = [g('away', "10'", 'X'), g('home', "12'", 'Y')]
    expect(reconstructedScoreReliable({ ...base, scorer: goals[0], goals, home: 1, away: 1 })).toBe(false)
  })
  it('buts adverses tous antérieurs et liste complète → sûr', () => {
    const goals = [g('home', "5'", 'Y'), g('away', "10'", 'X')]
    expect(reconstructedScoreReliable({ ...base, scorer: goals[1], goals, home: 1, away: 1 })).toBe(true)
  })
  it('but adverse à la même minute affichée → pas sûr', () => {
    const goals = [g('home', "23'", 'Y'), g('away', "23'", 'X')]
    expect(reconstructedScoreReliable({ ...base, scorer: goals[1], goals, home: 1, away: 1 })).toBe(false)
  })
  it('liste incomplète pour l’adversaire ou buteur inconnu → pas sûr', () => {
    expect(
      reconstructedScoreReliable({
        ...base,
        scorer: g('away', "10'", 'X'),
        goals: [g('away', "10'", 'X')],
        home: 1,
        away: 1,
      }),
    ).toBe(false)
    expect(reconstructedScoreReliable({ ...base, scorer: null, goals: [], home: 1, away: 1 })).toBe(false)
  })
})
