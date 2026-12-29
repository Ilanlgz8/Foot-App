import { describe, it, expect } from 'vitest'
import { searchPlayers } from './playerSearch'

const P = names => names.map((name, i) => ({ id: String(i), name }))

describe('searchPlayers', () => {
  it('début de mot, sans accents, nom exact en premier', () => {
    const list = P(['Kylian Mbappé', 'Ousmane Dembélé', 'Mbappe Junior', 'Mahdi Camara', 'Samba'])
    expect(searchPlayers(list, 'mbap').map(p => p.name)).toEqual(['Mbappe Junior', 'Kylian Mbappé'])
    expect(searchPlayers(list, 'dembele').map(p => p.name)).toEqual(['Ousmane Dembélé'])
    expect(searchPlayers(list, 'amba')).toEqual([]) // pas au milieu d'un mot
    expect(searchPlayers(list, 'm')).toEqual([])
  })
})
