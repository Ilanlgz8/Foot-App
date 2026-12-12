// Déroulement d'un match (version ordinateur) : buts, cartons, remplacements, mi-temps et coup
// d'envoi, dans l'ordre chronologique, le plus récent en haut. Uniquement des données déjà
// reçues (buteurs / cartons du direct, remplacements du résumé ESPN).
const sortKey = label => {
  const m = /(\d+)\s*'?\s*(?:\+\s*'?\s*(\d+))?/.exec(String(label ?? ''))
  // 45+2 doit rester avant 46 : base * 100 + temps additionnel
  return m ? Number(m[1]) * 100 + Number(m[2] ?? 0) : null
}

// Score affiché après chaque but : seulement si la liste des buteurs couvre TOUT le score actuel
// (sinon un but manquant décalerait tout — jamais de score faux).
export function buildMatchFlow({
  scorers = [],
  cards = [],
  subs = [],
  hs,
  as_,
  minute,
  isHalftime,
  pastHalf = false,
  started = true,
}) {
  const goals = scorers.filter(s => !s.shootout)
  const nHome = goals.filter(g => g.team === 'home').length
  const nAway = goals.length - nHome
  const reliable = hs != null && as_ != null && nHome === hs && nAway === as_

  const items = []
  goals.forEach((g, i) =>
    items.push({
      key: `g${i}`,
      kind: 'goal',
      side: g.team === 'home' ? 'home' : 'away',
      minute: g.minute,
      sort: sortKey(g.minute),
      title: g.name,
      ownGoal: !!g.ownGoal,
      sub: g.ownGoal ? 'But contre son camp' : g.penaltyKick ? 'But sur penalty' : 'But',
    }),
  )
  cards.forEach((c, i) =>
    items.push({
      key: `c${i}`,
      kind: c.red ? 'red' : 'yellow',
      side: c.team === 'home' ? 'home' : 'away',
      minute: c.minute,
      sort: sortKey(c.minute),
      title: c.name,
      sub: c.red ? 'Carton rouge' : 'Carton jaune',
    }),
  )
  subs.forEach((s, i) =>
    items.push({
      key: `s${i}`,
      kind: 'sub',
      side: s.side === 'home' ? 'home' : 'away',
      minute: s.minute,
      sort: sortKey(s.minute),
      inName: s.in?.shortName ?? s.in?.name ?? '?',
      outName: s.out?.shortName ?? s.out?.name ?? '?',
      sub: 'Remplacement',
    }),
  )
  const valid = items.filter(x => x.sort != null).sort((a, b) => a.sort - b.sort)

  // Score courant après chaque but (dans l'ordre chronologique)
  if (reliable) {
    let h = 0
    let a = 0
    for (const it of valid) {
      if (it.kind !== 'goal') continue
      if (it.side === 'home') h++
      else a++
      it.score = `${h}-${a}`
    }
  }

  const out = []
  if (started) out.push({ key: 'ko', kind: 'mark', minute: "0'", sort: 0, title: "Coup d'envoi" })
  // Mi-temps : quand on est à la pause ou que la 2e période est entamée (minute > 45 hors temps additionnel)
  const base = Number(/(\d+)/.exec(String(minute ?? ''))?.[1])
  if (isHalftime || pastHalf || base > 45 || valid.some(x => x.sort >= 4600)) {
    let h = 0
    let a = 0
    for (const it of valid) if (it.kind === 'goal' && it.sort < 4600) it.side === 'home' ? h++ : a++
    out.push({
      key: 'ht',
      kind: 'mark',
      minute: 'MT',
      sort: 4599.5,
      title: 'Mi-temps',
      score: reliable ? `${h}-${a}` : null,
    })
  }
  return [...valid, ...out].sort((a, b) => b.sort - a.sort)
}
