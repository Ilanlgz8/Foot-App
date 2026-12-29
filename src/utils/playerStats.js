// Stats d'une fiche joueur (29/12) : chiffres ESPN (api/_players.js) → blocs affichés, en nombre ET
// en pourcentage (demande utilisateur). Tous les pourcentages sont recalculés ici à partir des
// nombres (jamais ceux d'ESPN : son « savePct » d'un gardien valait 29 % pour 29 arrêts et 15 buts
// encaissés, soit 66 % en vrai — vérifié le 29/12). Pas de barre quand il n'y a rien à diviser.

const n = v => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
const pct = (a, b) => (b > 0 ? Math.round((a / b) * 100) : null)
const per90 = (v, minutes) => (minutes >= 90 ? ((v / minutes) * 90).toFixed(2).replace('.', ',') : null)

const bar = (label, a, b) => (b > 0 ? { type: 'bar', label, a, b, pct: pct(a, b) } : null)
const row = (label, v, sub = null) => ({ type: 'row', label, v, sub })

export const POSITION_FR = { G: 'Gardien', D: 'Défenseur', M: 'Milieu', F: 'Attaquant' }

/**
 * @param {{ basic?: object, detail?: object|null }} comp  stats d'une compétition (api/_players.js)
 * @param {'G'|'D'|'M'|'F'|null} pos
 * @returns {{ key: {v:number|string,l:string}[], sections: {title:string, aside?:string, items:object[]}[], detailed: boolean }}
 */
export function buildPlayerStats(comp, pos) {
  const d = comp?.detail
  const b = comp?.basic ?? {}
  const g = k => n(d?.[k] ?? b[k])
  const sections = []
  const clean = s => ({ ...s, items: s.items.filter(Boolean) })
  const push = s => {
    const c = clean(s)
    if (c.items.length) sections.push(c)
  }

  if (!d) {
    // Coupes nationales : ESPN ne publie que les stats de base.
    const key = [
      { v: g('totalGoals'), l: 'Buts' },
      { v: g('goalAssists'), l: 'Passes D.' },
      { v: g('starts'), l: 'Titulaire' },
    ]
    push({
      title: 'Attaque',
      items: [
        bar('Tirs cadrés', g('shotsOnTarget'), g('totalShots')),
        g('totalShots') ? row('Tirs', g('totalShots')) : null,
      ],
    })
    push({
      title: 'Discipline',
      items: [
        row('Fautes commises', g('foulsCommitted')),
        row('Fautes subies', g('foulsSuffered')),
        row('Cartons jaunes', g('yellowCards')),
        g('redCards') ? row('Cartons rouges', g('redCards')) : null,
      ],
    })
    return { key, sections, detailed: false }
  }

  const minutes = g('minutes')
  const apps = g('appearances')
  const key = [
    { v: apps, l: 'Matchs' },
    pos === 'G' ? { v: g('cleanSheet'), l: 'Clean sheets' } : { v: g('totalGoals'), l: 'Buts' },
    pos === 'G' ? { v: g('saves'), l: 'Arrêts' } : { v: g('goalAssists'), l: 'Passes D.' },
    { v: minutes, l: 'Minutes' },
  ]

  if (pos === 'G') {
    const faced = g('saves') + g('goalsConceded')
    const conc90 = per90(g('goalsConceded'), minutes)
    push({
      title: 'Gardien',
      items: [
        bar('Tirs arrêtés', g('saves'), faced),
        row('Buts encaissés', g('goalsConceded'), conc90 ? `${conc90} / 90 min` : null),
        row('Matchs sans encaisser', g('cleanSheet'), apps ? `sur ${apps} matchs` : null),
        g('crossesCaught') ? row('Centres captés', g('crossesCaught')) : null,
        g('punches') ? row('Ballons repoussés des poings', g('punches')) : null,
      ],
    })
  } else {
    const g90 = per90(g('totalGoals'), minutes)
    push({
      title: 'Attaque',
      aside: g90 ? `${g90} but${g('totalGoals') > 1 ? 's' : ''} / 90 min` : null,
      items: [
        bar('Tirs cadrés', g('shotsOnTarget'), g('totalShots')),
        bar('Tirs transformés en but', g('totalGoals'), g('totalShots')),
        bar('Penaltys marqués', g('penaltyKickGoals'), g('penaltyKickShots')),
        g('touchesInOppBox') ? row('Ballons touchés dans la surface', g('touchesInOppBox')) : null,
        !g('totalShots') ? row('Tirs', 0) : null,
      ],
    })
  }

  const sa90 = per90(g('shotAssists'), minutes)
  push({
    title: 'Passes',
    items: [
      bar('Passes réussies', g('accuratePasses'), g('totalPasses')),
      bar('Longs ballons réussis', g('accurateLongBalls'), g('totalLongBalls')),
      bar('Centres réussis', g('accurateCrosses'), g('totalCrosses')),
      pos !== 'G' ? row('Passes menant à un tir', g('shotAssists'), sa90 ? `${sa90} / 90 min` : null) : null,
      g('bigChanceCreated') ? row('Grosses occasions créées', g('bigChanceCreated')) : null,
    ],
  })

  if (pos !== 'G') {
    push({
      title: 'Duels & défense',
      items: [
        bar('Duels gagnés', g('duelsWon'), g('duels')),
        bar('Tacles réussis', g('effectiveTackles'), g('totalTackles')),
        row('Ballons récupérés', g('recoveries')),
        row('Interceptions', g('interceptions')),
      ],
    })
  }

  push({
    title: 'Discipline',
    items: [
      row('Fautes commises', g('foulsCommitted')),
      row('Fautes subies', g('foulsSuffered')),
      row('Cartons jaunes', g('yellowCards')),
      g('redCards') ? row('Cartons rouges', g('redCards')) : null,
      apps ? row('Titularisations', g('starts'), `sur ${apps} match${apps > 1 ? 's' : ''}`) : null,
    ],
  })

  return { key, sections, detailed: true }
}
