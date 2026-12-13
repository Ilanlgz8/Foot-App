import { describe, expect, it } from 'vitest'
import { dayLabel, groupByLocalDay, localDayKey, pickDay } from './dayGroups'

const now = new Date(2026, 11, 12, 20, 0) // samedi 12 décembre 2026, 20 h (heure locale)
const at = (d, h, min = 0) => new Date(2026, 11, d, h, min).toISOString()

describe('groupByLocalDay', () => {
  it('regroupe par jour local, le plus récent en premier pour les résultats', () => {
    const days = groupByLocalDay(
      [
        { id: 1, utcDate: at(11, 21) },
        { id: 2, utcDate: at(12, 15) },
        { id: 3, utcDate: at(12, 13) },
      ],
      'desc',
      now,
    )
    expect(days.map(d => d.key)).toEqual(['2026-12-12', '2026-12-11'])
    expect(days[0].matches.map(m => m.id)).toEqual([3, 2]) // ordre des coups d'envoi
    expect(days[0].rel).toBe("Aujourd'hui")
    expect(days[1].rel).toBe('Hier')
  })
  it('ordre croissant pour le programme, et ignore les dates invalides', () => {
    const days = groupByLocalDay([{ utcDate: at(14, 21) }, { utcDate: at(13, 13) }, { utcDate: 'x' }], 'asc', now)
    expect(days.map(d => d.key)).toEqual(['2026-12-13', '2026-12-14'])
    expect(days[0].rel).toBe('Demain')
  })
  it('un match à 0 h 30 compte pour le jour local', () => {
    const d = new Date(2026, 11, 13, 0, 30)
    expect(localDayKey(d)).toBe('2026-12-13')
  })
  it('libellé en français avec majuscule', () => {
    expect(dayLabel('2026-12-10', now).text).toBe('Jeudi 10 décembre')
    expect(dayLabel('2025-05-17', now).text).toMatch(/2025$/)
  })
})

describe('pickDay', () => {
  const days = [{ key: '2026-12-13' }, { key: '2027-01-02' }, { key: '2027-01-03' }]
  it('premier jour sans choix', () => expect(pickDay(days, null)).toBe(0))
  it('jour retenu trouvé', () => expect(pickDay(days, '2027-01-02')).toBe(1))
  it('jour retenu disparu → jour suivant le plus proche', () => expect(pickDay(days, '2026-12-20')).toBe(1))
  it('jour retenu après le dernier → dernier', () => expect(pickDay(days, '2027-02-01')).toBe(2))
  it('liste vide', () => expect(pickDay([], '2027-01-02')).toBe(-1))
})
