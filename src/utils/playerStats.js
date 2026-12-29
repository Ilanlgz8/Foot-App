// Stats d'une fiche joueur (29/12) : chiffres ESPN (api/_players.js) → blocs affichés, en nombre ET
// en pourcentage (demande utilisateur). Tous les pourcentages sont recalculés ici à partir des
// nombres (jamais ceux d'ESPN : son « savePct » d'un gardien valait 29 % pour 29 arrêts et 15 buts
// encaissés, soit 66 % en vrai — vérifié le 29/12). Pas de barre quand il n'y a rien à diviser.

// Valeur absente chez ESPN → null → ligne / barre / case masquée (jamais un « 0 » inventé).
const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const pct = (a, b) => Math.round((a / b) * 100)
const per90 = (v, minutes) => (v != null && minutes >= 90 ? ((v / minutes) * 90).toFixed(2).replace('.', ',') : null)

// Barre seulement si les deux nombres existent et que la part ne dépasse pas le total.
const bar = (label, a, b) => (a != null && b > 0 && a <= b ? { type: 'bar', label, a, b, pct: pct(a, b) } : null)
const row = (label, v, sub = null) => (v != null ? { type: 'row', label, v, sub } : null)
const cell = (v, l) => (v != null ? { v, l } : null)

export const POSITION_FR = { G: 'Gardien', D: 'Défenseur', M: 'Milieu', F: 'Attaquant' }

/**
 * @param {{ basic?: object, detail?: object|null }} comp  stats d'une compétition (api/_players.js)
 * @param {'G'|'D'|'M'|'F'|null} pos
 * @returns {{ key: {v:number|string,l:string}[], sections: {title:string, aside?:string, items:object[]}[], detailed: boolean }}
 */
export function buildPlayerStats(comp, pos) {
  const d = comp?.detail
  const b = comp?.basic ?? {}
  // Une seule source à la fois (jamais un mélange détail / base).
  const src = d ?? b
  const g = k => num(src[k])
  const sections = []
  const clean = s => ({ ...s, items: s.items.filter(Boolean) })
  const push = s => {
    const c = clean(s)
    if (c.items.length) sections.push(c)
  }

  if (!d) {
    // Coupes nationales : ESPN ne publie que les stats de base.
    const ga = g('totalGoals') != null && g('goalAssists') != null ? g('totalGoals') + g('goalAssists') : null
    const key = [
      cell(g('totalGoals'), 'Buts'),
      cell(g('goalAssists'), 'Passes D.'),
      // « Toutes » : buts + passes décisives de la saison, toutes compétitions (demande utilisateur).
      comp?.all ? cell(ga, 'Buts + passes D.') : null,
      cell(g('starts'), 'Titulaire'),
    ].filter(Boolean)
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
    cell(apps, 'Matchs'),
    pos === 'G' ? cell(g('cleanSheet'), 'Clean sheets') : cell(g('totalGoals'), 'Buts'),
    pos === 'G' ? cell(g('saves'), 'Arrêts') : cell(g('goalAssists'), 'Passes D.'),
    cell(minutes, 'Minutes'),
  ].filter(Boolean)

  if (pos === 'G') {
    const faced = g('saves') != null && g('goalsConceded') != null ? g('saves') + g('goalsConceded') : null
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
        g('totalShots') === 0 ? row('Tirs', 0) : null,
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

// Nationalités ESPN absentes de translateTeam (relevé du 29/12 sur les 6 championnats indexés ;
// les autres sont traduites par translateTeam ou s'écrivent pareil en français).
const NATIONALITY_FR = {
  'Cape Verde Islands': 'Cap-Vert',
  'Comoros Islands': 'Comores',
  'Dominican Republic': 'République dominicaine',
  'French Guiana': 'Guyane',
  Indonesia: 'Indonésie',
  Malaysia: 'Malaisie',
  Russia: 'Russie',
  'South Korea': 'Corée du Sud',
  Thailand: 'Thaïlande',
}
/** Nationalité ESPN (anglais) → français, avec translateTeam pour le reste. */
export const nationalityFr = (nat, translate) => (nat ? NATIONALITY_FR[nat] || translate(nat) || nat : null)

/**
 * « Toutes » (29/12, demande utilisateur : le total buts / passes D. de la saison toutes compétitions
 * confondues) : somme des stats de BASE de chaque compétition — les seules publiées partout (les
 * coupes nationales n'ont pas de stats détaillées, les additionner serait incomplet). Une stat n'est
 * sommée que si TOUTES les compétitions la donnent (sinon le total serait faux) → masquée sinon.
 */
export function sumComps(comps) {
  if (!comps?.length) return null
  const keys = new Set(comps.flatMap(c => Object.keys(c.basic ?? {})))
  const basic = {}
  for (const k of keys) {
    const vals = comps.map(c => c.basic?.[k])
    if (vals.every(v => typeof v === 'number' && Number.isFinite(v))) basic[k] = vals.reduce((a, b) => a + b, 0)
  }
  return { slug: 'all', name: 'Toutes', all: true, basic, detail: null }
}
