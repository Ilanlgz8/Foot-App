import { describe, expect, it } from 'vitest'
import { isFinalSummary, isFinishedFdSnapshot } from './useMatchDetail'

const match = { utcDate: '2026-12-15T20:00:00Z' }
const KO = Date.parse(match.utcDate)
const q = (data, at) => ({ state: { data, dataUpdatedAt: at } })
const full = { eventId: '401938080', summary: { stats: {} } }

describe('isFinalSummary (résumé ESPN définitif ou non)', () => {
  it('résumé chargé pendant le direct (5e minute) : jamais définitif', () => {
    expect(isFinalSummary(match, q({ ...full, final: false }, KO + 5 * 60_000))).toBe(false)
  })
  it('ancien résumé persisté sans drapeau final : redemandé', () => {
    expect(isFinalSummary(match, q(full, KO + 6 * 3600_000))).toBe(false)
  })
  it('marqué final mais chargé avant la fin plausible : pas définitif', () => {
    expect(isFinalSummary(match, q({ ...full, final: true }, KO + 100 * 60_000))).toBe(false)
  })
  it('chargé match terminé, après la fin plausible : définitif', () => {
    expect(isFinalSummary(match, q({ ...full, final: true }, KO + 3 * 3600_000))).toBe(true)
  })
  it('résumé vide : jamais définitif', () => {
    expect(isFinalSummary(match, q({ eventId: null, summary: null, final: true }, KO + 3 * 3600_000))).toBe(false)
  })
})

describe('isFinishedFdSnapshot (détail football-data.org figé une fois le match fini)', () => {
  const fd = status => ({ status, utcDate: match.utcDate })
  it('FINISHED chargé après la fin plausible : figé', () => {
    expect(isFinishedFdSnapshot(q(fd('FINISHED'), KO + 3 * 3600_000))).toBe(true)
  })
  it('FINISHED mais chargé trop tôt : pas figé', () => {
    expect(isFinishedFdSnapshot(q(fd('FINISHED'), KO + 110 * 60_000))).toBe(false)
  })
  it('match en cours : pas figé', () => {
    expect(isFinishedFdSnapshot(q(fd('IN_PLAY'), KO + 3 * 3600_000))).toBe(false)
  })
})
