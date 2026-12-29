import { describe, it, expect } from 'vitest'
import { liveStatusText } from './dkUtils'

describe('liveStatusText', () => {
  it('déduit la période de la minute', () => {
    expect(liveStatusText({ minute: "12'" })).toBe('1re mi-temps')
    expect(liveStatusText({ minute: "45+2'" })).toBe('1re mi-temps')
    expect(liveStatusText({ minute: "46'" })).toBe('2e mi-temps')
    expect(liveStatusText({ minute: "90+4'" })).toBe('2e mi-temps')
    expect(liveStatusText({ minute: "105'" })).toBe('Prolongations')
    expect(liveStatusText({ minute: "120+1'" })).toBe('Prolongations')
  })
  it('cas particuliers', () => {
    expect(liveStatusText({ isHalftime: true, minute: null })).toBe('Mi-temps')
    expect(liveStatusText({ minute: 'Débute' })).toBe("Coup d'envoi")
    expect(liveStatusText({ minute: 'Retardé' })).toBe('Retardé')
    expect(liveStatusText({ minute: 'Pause' })).toBe('Pause')
    expect(liveStatusText({ minute: null })).toBe('En direct')
  })
})
