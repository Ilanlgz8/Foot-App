import { beforeEach, describe, expect, it } from 'vitest'
import { _resetOfficialFinished, isOfficiallyFinished, noteDayList } from './officialFinished'

const KO = Date.parse('2026-12-13T11:30:00Z')
const NOW = KO + 2 * 3600_000 // 2 h après le coup d'envoi
const m = (id, status, { home = 'Lazio', away = 'AS Roma', score = [2, 1] } = {}) => ({
  id,
  status,
  utcDate: new Date(KO).toISOString(),
  competition: { code: 'SA' },
  homeTeam: { name: home },
  awayTeam: { name: away },
  score: { fullTime: { home: score[0], away: score[1] } },
})

describe('officialFinished', () => {
  beforeEach(() => _resetOfficialFinished())
  it('terminé dans la liste du jour (score non nul) : reconnu aussitôt, même sous un autre id', () => {
    noteDayList([m(123, 'FINISHED')], NOW)
    expect(isOfficiallyFinished(m(123, 'IN_PLAY'))).toBe(true)
    expect(isOfficiallyFinished(m('espn-SA-1', 'IN_PLAY'))).toBe(true)
  })
  it('noms différents selon la source (SS Lazio / Lazio) : même match', () => {
    noteDayList([m(123, 'FINISHED', { home: 'SS Lazio' })], NOW)
    expect(isOfficiallyFinished(m('espn-SA-1', 'IN_PLAY'))).toBe(true)
  })
  it('Manchester United terminé ≠ Manchester City en cours', () => {
    noteDayList([m(1, 'FINISHED', { home: 'Manchester United', away: 'Arsenal' })], NOW)
    expect(isOfficiallyFinished(m(2, 'IN_PLAY', { home: 'Manchester City', away: 'Arsenal' }))).toBe(false)
  })
  it('jamais avant 105 min après le coup d’envoi (faux « final » ESPN en plein match)', () => {
    noteDayList([m(123, 'FINISHED')], KO + 60 * 60_000)
    expect(isOfficiallyFinished(m(123, 'IN_PLAY'))).toBe(false)
  })
  it('égalité (possible prolongation / tirs au but) : il faut 2 listes de suite', () => {
    noteDayList([m(123, 'FINISHED', { score: [1, 1] })], NOW)
    expect(isOfficiallyFinished(m(123, 'IN_PLAY'))).toBe(false)
    noteDayList([m(123, 'FINISHED', { score: [1, 1] })], NOW + 120_000)
    expect(isOfficiallyFinished(m(123, 'IN_PLAY'))).toBe(true)
  })
  it('entrée provisoire effacée si la liste suivante redonne le match en cours', () => {
    noteDayList([m(123, 'FINISHED', { score: [1, 1] })], NOW)
    noteDayList([m(123, 'IN_PLAY', { score: [1, 1] })], NOW + 120_000)
    noteDayList([m(123, 'FINISHED', { score: [1, 1] })], NOW + 240_000)
    expect(isOfficiallyFinished(m(123, 'IN_PLAY'))).toBe(false)
  })
  it('entrée confirmée : une liste en retard ne la fait pas clignoter', () => {
    noteDayList([m(123, 'FINISHED')], NOW)
    noteDayList([m(123, 'IN_PLAY')], NOW + 60_000)
    expect(isOfficiallyFinished(m(123, 'IN_PLAY'))).toBe(true)
  })
})
