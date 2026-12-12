import { describe, expect, it } from 'vitest'
import { baseMinute, buildTimeline, cleanMinute } from './timeline'

describe('baseMinute / cleanMinute', () => {
  it('garde la minute de base du temps additionnel', () => {
    expect(baseMinute("45'+4'")).toBe(45)
    expect(baseMinute("90+3'")).toBe(90)
    expect(baseMinute("67'")).toBe(67)
    expect(baseMinute('MT')).toBe(null)
  })
  it('normalise l’écriture', () => {
    expect(cleanMinute("45'+4'")).toBe("45+4'")
    expect(cleanMinute("67'")).toBe("67'")
    expect(cleanMinute('12')).toBe("12'")
  })
})

describe('buildTimeline', () => {
  it('un but à 45+4 reste sur la mi-temps', () => {
    const t = buildTimeline({ scorers: [{ team: 'home', minute: "45'+4'" }], now: 60 })
    expect(t.scale).toBe(90)
    expect(t.marks[0].m).toBe(45)
    expect(t.marks[0].minute).toBe("45+4'")
  })
  it('90+3 ne passe pas la barre à 120 min hors prolongation', () => {
    const t = buildTimeline({ scorers: [{ team: 'away', minute: "90'+3'" }], now: 90 })
    expect(t.scale).toBe(90)
    expect(t.marks[0].m).toBe(90)
    expect(t.done).toBe(90)
  })
  it('120 min seulement en prolongation', () => {
    expect(buildTimeline({ extra: true, now: 95 }).scale).toBe(120)
    expect(buildTimeline({ scorers: [{ team: 'home', minute: "104'" }], now: 999 }).scale).toBe(120)
    expect(buildTimeline({ now: 999 }).done).toBe(90)
  })
  it('ignore les tirs au but et les cartons jaunes', () => {
    const t = buildTimeline({
      scorers: [{ team: 'home', minute: "120'", shootout: true }],
      cards: [{ team: 'away', minute: "30'", red: false }],
    })
    expect(t.marks).toHaveLength(0)
    expect(t.scale).toBe(90)
  })
  it('décale les marques trop proches du même côté', () => {
    const t = buildTimeline({
      scorers: [
        { team: 'home', minute: "45'+1'" },
        { team: 'home', minute: "45'+4'" },
        { team: 'away', minute: "45'+2'" },
        { team: 'home', minute: "70'" },
      ],
    })
    const home = t.marks.filter(x => x.side === 'h')
    expect(home.map(x => x.level)).toEqual([0, 1, 0])
    expect(t.marks.find(x => x.side === 'a').level).toBe(0)
    expect(t.maxLevel).toBe(1)
  })
})
