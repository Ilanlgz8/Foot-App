// Regroupement des matchs par JOUR LOCAL (heure du téléphone/ordinateur, pas UTC : un match à
// 0 h 30 en France est bien le lendemain) — pages Résultats et Programme sur ordinateur.

const pad = n => String(n).padStart(2, '0')
export const localDayKey = d => {
  const x = d instanceof Date ? d : new Date(d)
  return `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}`
}

// « Samedi 12 décembre » (+ « Aujourd'hui » / « Hier » / « Demain » à part)
export function dayLabel(key, now = new Date()) {
  const [y, m, d] = key.split('-').map(Number)
  const date = new Date(y, m - 1, d)
  const txt = date.toLocaleDateString('fr-FR', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    ...(y !== now.getFullYear() ? { year: 'numeric' } : {}),
  })
  const shift = n => localDayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() + n))
  const rel = key === shift(0) ? "Aujourd'hui" : key === shift(-1) ? 'Hier' : key === shift(1) ? 'Demain' : null
  return { text: txt.charAt(0).toUpperCase() + txt.slice(1), rel }
}

// order 'desc' : le jour le plus récent en premier (Résultats) ; 'asc' : le plus proche en
// premier (Programme). Dans un jour, les matchs restent dans l'ordre des coups d'envoi.
export function groupByLocalDay(matches, order = 'desc', now = new Date()) {
  const map = new Map()
  for (const m of matches ?? []) {
    const t = new Date(m.utcDate)
    if (Number.isNaN(t.getTime())) continue
    const key = localDayKey(t)
    if (!map.has(key)) map.set(key, [])
    map.get(key).push(m)
  }
  const days = [...map.entries()].map(([key, ms]) => ({
    key,
    ...dayLabel(key, now),
    matches: ms.sort((a, b) => new Date(a.utcDate) - new Date(b.utcDate)),
  }))
  days.sort((a, b) => (order === 'desc' ? b.key.localeCompare(a.key) : a.key.localeCompare(b.key)))
  return days
}

// Sélecteur de jour (DkDayPager) : index du jour à afficher. Jour retenu absent (liste rafraîchie,
// autre filtre) → jour de matchs suivant le plus proche, sinon le dernier ; aucun choix → le premier.
export function pickDay(days, key) {
  if (!days.length) return -1
  if (!key) return 0
  const exact = days.findIndex(d => d.key === key)
  if (exact >= 0) return exact
  const next = days.findIndex(d => d.key > key)
  return next >= 0 ? next : days.length - 1
}
