// Frise du match (page du direct, ordinateur) : une marque par but (⚽ + minute) et par carton
// rouge, au-dessus de la ligne pour l'équipe à domicile, en dessous pour l'extérieur.
//
// Règles (demande utilisateur 12/12) :
// - le temps additionnel reste collé à la fin de sa période : 45+4 est posé sur la mi-temps,
//   90+3 au bout de la barre — jamais au-delà (sinon un but de la 1re période débordait sur la
//   2e, et un 90+3 étirait la barre à 120 min) ;
// - la barre ne va jusqu'à 120 min QUE si le match est (ou a été) en prolongation ;
// - deux marques trop proches du même côté sont décalées sur une 2e (3e) ligne pour que leurs
//   minutes ne se chevauchent pas.

// Minute de base d'un libellé ESPN : « 45'+4' » → 45, « 90+3' » → 90, « 67' » → 67.
export function baseMinute(label) {
  const m = /(\d+)/.exec(String(label ?? ''))
  return m ? Number(m[1]) : null
}

// « 45'+4' » → « 45+4' » (même écriture que dans le reste de l'app)
export function cleanMinute(label) {
  const s = String(label ?? '').replace(/\s+/g, '')
  const m = /^(\d+)'?(?:\+'?(\d+))?'?$/.exec(s)
  if (!m) return s
  return m[2] ? `${m[1]}+${m[2]}'` : `${m[1]}'`
}

const MAX_LEVEL = 2

export function buildTimeline({ scorers = [], cards = [], now = 0, extra = false }) {
  const raw = [
    ...scorers.filter(s => !s.shootout).map(s => ({ ...s, red: false })),
    ...cards.filter(c => c.red).map(c => ({ ...c, red: true })),
  ]
    .map(x => ({
      m: baseMinute(x.minute),
      side: x.team === 'home' ? 'h' : 'a',
      red: x.red,
      minute: cleanMinute(x.minute),
    }))
    .filter(x => x.m != null)

  // Prolongation : signalée par la période du match, ou par une action après la 90e (match
  // terminé après prolongation, la période n'étant plus renseignée).
  const isExtra = extra || raw.some(x => x.m > 90)
  const scale = isExtra ? 120 : 90
  // Écart minimal entre deux marques d'un même côté (≈ largeur d'une minute « 45+4' »)
  const gap = scale * 0.07

  const marks = raw.map(x => ({ ...x, m: Math.min(x.m, scale) })).sort((a, b) => a.m - b.m)
  let maxLevel = 0
  for (const side of ['h', 'a']) {
    const last = new Array(MAX_LEVEL + 1).fill(-Infinity)
    for (const x of marks.filter(k => k.side === side)) {
      let level = last.findIndex(p => x.m - p >= gap)
      if (level === -1) level = last.indexOf(Math.min(...last)) // toutes prises : la plus ancienne
      last[level] = x.m
      x.level = level
      maxLevel = Math.max(maxLevel, level)
    }
  }
  return { scale, marks, maxLevel, done: Math.max(0, Math.min(now, scale)) }
}
