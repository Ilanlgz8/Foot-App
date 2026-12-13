import { describe, expect, it } from 'vitest'
import { borrowForwardsForMidLines } from './lineupLines'

const p = (name, position) => ({ name, position })
const sided = x => /-[LR]$/.test(x.position)

describe('borrowForwardsForMidLines', () => {
  it('3-4-2-1 de la Roma (ESPN) : Soulé et Dybala descendent, Malen reste en pointe', () => {
    const mids = [p('Cristante', 'CM-L'), p('Koné', 'CM-R'), p('Molina', 'LM'), p('Lulli', 'RM')]
    const fwds = [p('Malen', 'F'), p('Soulè', 'CF-L'), p('Dybala', 'CF-R')]
    const r = borrowForwardsForMidLines(mids, fwds, 6, 1, sided)
    expect(r.fwds.map(x => x.name)).toEqual(['Malen'])
    expect(r.mids.slice(4).map(x => x.name)).toEqual(['Soulè', 'Dybala'])
  })
  it('rien à faire quand les comptes tombent juste (4-3-3)', () => {
    const mids = [p('a', 'CM'), p('b', 'CM-L'), p('c', 'CM-R')]
    const fwds = [p('d', 'LW'), p('e', 'F'), p('f', 'RW')]
    const r = borrowForwardsForMidLines(mids, fwds, 3, 3, sided)
    expect(r.mids).toBe(mids)
    expect(r.fwds).toBe(fwds)
  })
  it('sans attaquant latéralisé, un central descend quand même (pas de place vide)', () => {
    const mids = [p('a', 'CM'), p('b', 'CM'), p('c', 'CM')]
    const fwds = [p('d', 'F'), p('e', 'F')]
    const r = borrowForwardsForMidLines(mids, fwds, 4, 1, sided)
    expect(r.mids).toHaveLength(4)
    expect(r.fwds).toHaveLength(1)
  })
})
