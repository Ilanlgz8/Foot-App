import { beforeEach, describe, expect, it } from 'vitest'
import { _resetOfficialFinished, isOfficiallyFinished, noteDayList } from './officialFinished'

const m = (id, status, home = 'Lazio', away = 'AS Roma') => ({
  id,
  status,
  utcDate: '2026-12-13T11:30:00Z',
  homeTeam: { name: home },
  awayTeam: { name: away },
})

describe('officialFinished', () => {
  beforeEach(() => _resetOfficialFinished())
  it('un match FINISHED dans la liste du jour est reconnu, même sous un autre id', () => {
    noteDayList([m(123, 'FINISHED')])
    expect(isOfficiallyFinished(m(123, 'IN_PLAY'))).toBe(true)
    expect(isOfficiallyFinished(m('espn-SA-401875007', 'IN_PLAY'))).toBe(true)
  })
  it('noms différents selon la source (SS Lazio / Lazio) : même match', () => {
    noteDayList([m(123, 'FINISHED', 'SS Lazio', 'AS Roma')])
    expect(isOfficiallyFinished(m('espn-SA-1', 'IN_PLAY', 'Lazio', 'AS Roma'))).toBe(true)
  })
  it('Manchester United terminé ≠ Manchester City en cours', () => {
    noteDayList([m(1, 'FINISHED', 'Manchester United', 'Arsenal')])
    expect(isOfficiallyFinished(m(2, 'IN_PLAY', 'Manchester City', 'Arsenal'))).toBe(false)
  })
  it('un autre match n est pas concerné', () => {
    noteDayList([m(123, 'FINISHED')])
    expect(isOfficiallyFinished(m(456, 'IN_PLAY', 'Atlético', 'Valence'))).toBe(false)
  })
  it('faux « final » corrigé par la liste suivante : le match redevient affichable', () => {
    noteDayList([m(123, 'FINISHED')])
    noteDayList([m(123, 'IN_PLAY')])
    expect(isOfficiallyFinished(m(123, 'IN_PLAY'))).toBe(false)
  })
})
