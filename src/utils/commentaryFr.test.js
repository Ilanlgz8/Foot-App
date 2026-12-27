import { describe, it, expect } from 'vitest'
import { translateCommentary, buildCommentary } from './commentaryFr'
import rowsL1 from './__fixtures__/commentary-lyon-om.json'
import rowsPL from './__fixtures__/commentary-pl.json'

const rows = [...rowsL1, ...rowsPL]

describe('translateCommentary (vraies phrases ESPN, Lyon – Marseille 13/12/2026)', () => {
  it('traduit toutes les phrases du match', () => {
    const missing = rows.filter(r => translateCommentary(r.text) == null).map(r => r.text)
    expect(missing).toEqual([])
  })

  it('aucun mot anglais ne reste dans les traductions', () => {
    const en = /\b(the|shot|box|by|is|with|following|Assisted|Attempt|misses|saved|blocked|wins|replaces)\b/
    for (const r of rows) expect(translateCommentary(r.text)).not.toMatch(en)
  })

  it('phrases clés', () => {
    expect(translateCommentary(rows.find(r => r.text.startsWith('Goal! Lyon 0')).text)).toBe(
      "BUT ! Lyon 0, Marseille 1. Amine Gouiri (Marseille), frappe du pied droit de l'extérieur de la surface, en bas à gauche. Passe de Pierre-Emile Højbjerg.",
    )
    expect(
      translateCommentary(
        'Goal! Lyon 1, Marseille 2. Amine Gouiri (Marseille) converts the penalty with a right footed shot to the bottom left corner.',
      ),
    ).toBe('BUT ! Lyon 1, Marseille 2. Amine Gouiri (Marseille) transforme le penalty, du pied droit, en bas à gauche.')
    expect(
      translateCommentary('Substitution, Marseille. Alexi Koum replaces Ulisses Garcia because of an injury.'),
    ).toBe('Changement pour Marseille : Alexi Koum remplace Ulisses Garcia, blessé.')
    expect(translateCommentary('Offside, Marseille. Igor Paixão is caught offside.')).toBe(
      "Hors-jeu d'Igor Paixão (Marseille).",
    )
    expect(
      translateCommentary(
        'Attempt missed. Corentin Tolisso (Lyon) header from very close range misses to the right. Assisted by Keito Nakamura with a cross following a corner.',
      ),
    ).toBe(
      'Tir manqué : Corentin Tolisso (Lyon), tête à bout portant, passe à droite. Passe de Keito Nakamura sur un centre, après un corner.',
    )
  })

  it('phrase inconnue → null (jamais à moitié traduite)', () => {
    expect(translateCommentary('Something totally new happens.')).toBeNull()
  })

  it('buildCommentary : plus récent en premier, buts repérés', () => {
    const out = buildCommentary(rowsL1.map((r, i) => ({ ...r, m: `${i}'` })))
    expect(out[0].text).toBe('Fin du match : Lyon 1, Marseille 2.')
    expect(out.filter(r => r.kind === 'goal')).toHaveLength(3)
  })
})
