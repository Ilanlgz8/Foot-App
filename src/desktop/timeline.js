// Frise du match (page du direct, ordinateur) : une marque par but (⚽ + minute) et par carton
// rouge, au-dessus de la ligne pour l'équipe à domicile, en dessous pour l'extérieur.
//
// Règles (demande utilisateur 12/12) :
// - le temps additionnel reste collé à la fin de sa période : 45+4 est posé sur la mi-temps,
//   90+3 au bout de la barre — jamais au-delà (sinon un but de la 1re période débordait sur la
//   2e, et un 90+3 étirait la barre à 120 min) ;
// - la barre ne va jusqu'à 120 min QUE si le match est (ou a été) en prolongation ;
// - deux marques trop proches du même côté sont regroupées en une seule marque (voir plus bas).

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
  // Marques trop proches d'un même côté (12/12, demande utilisateur : plus de marque « relevée »
  // sur une 2e ligne) : regroupées en UNE marque, toutes à la même hauteur — icônes côte à côte et
  // minutes à la suite (« 38' 41' »), posée au milieu du groupe. Deux groupes se touchent si leur
  // écart est inférieur à la moitié de leurs largeurs cumulées (une action ≈ 7 % de la barre).
  const unit = scale * 0.07
  const sorted = raw.map(x => ({ ...x, m: Math.min(x.m, scale) })).sort((a, b) => a.m - b.m)
  const marks = []
  for (const side of ['h', 'a']) {
    let groups = sorted.filter(k => k.side === side).map(x => ({ side, items: [x], m: x.m }))
    let merged = true
    while (merged) {
      merged = false
      for (let k = 0; k < groups.length - 1; k++) {
        const a = groups[k]
        const b = groups[k + 1]
        if (b.m - a.m < ((a.items.length + b.items.length) / 2) * unit) {
          const items = [...a.items, ...b.items]
          groups.splice(k, 2, { side, items, m: (items[0].m + items[items.length - 1].m) / 2 })
          merged = true
          break
        }
      }
    }
    // Ne pas sortir de la barre
    groups = groups.map(g => ({ ...g, m: Math.min(Math.max(g.m, 0), scale) }))
    marks.push(...groups)
  }
  marks.sort((a, b) => a.m - b.m)
  return { scale, marks, done: Math.max(0, Math.min(now, scale)) }
}
