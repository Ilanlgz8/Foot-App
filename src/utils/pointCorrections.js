// Sanctions officielles (retraits de points) que les sources gratuites n'appliquent pas
// (27/12, demande utilisateur : « faut que ce soit à jour », afficher directement 26 et pas
// 27 avec une mention « −1 »).
//
// Constat du 27/12 : la DNCG a retiré 1 point à l'OM le 17/12/2026 (effet immédiat), mais
// football-data.org ET ESPN affichaient encore 27 dix jours plus tard (ESPN : stat
// `deductions` à 0). Aucune source gratuite ne publie les sanctions sous forme de données :
// chaque entrée ci-dessous est ajoutée à la main, UNIQUEMENT après une décision officielle
// confirmée (DNCG, LFP, commission de discipline…), avec la source en commentaire.
//
// Sécurité anti double retrait : la correction ne s'applique que si le total de la source
// vaut exactement 3 × victoires + nuls (= sanction pas encore prise en compte). Si la source
// l'intègre un jour (total déjà diminué), ou si son total ne colle pas pour une autre raison,
// on ne touche à rien. La correction disparaît donc d'elle-même quand la source se met à jour.
// `until` : fin de saison, après quoi l'entrée est ignorée (à retirer en août).

export const POINT_DEDUCTIONS = [
  {
    // DNCG, 17/12/2026 : retrait d'un point ferme, effet immédiat (objectifs financiers de l'été
    // non atteints). Sources : AFP via La Libre / DH, AP, 17-18/12/2026.
    comps: ['FL1', 'fra.1'],
    team: 'marseille',
    points: 1,
    from: '2026-12-17',
    until: '2027-07-01',
  },
]

const norm = s =>
  String(s ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()

const rowMatches = (row, needle) =>
  [row.team?.name, row.team?.shortName, row.team?.tla].some(n => norm(n).includes(needle))

function correctTable(table, rules) {
  if (!Array.isArray(table) || !table.length || !rules.length) return table
  let changed = false
  const out = table.map(row => {
    const rule = rules.find(r => rowMatches(row, r.team))
    if (!rule) return row
    const { won, draw, points } = row
    if (![won, draw, points].every(Number.isFinite)) return row
    if (points !== 3 * won + draw) return row // déjà appliquée par la source, ou total inattendu
    changed = true
    return { ...row, points: points - rule.points, _corrected: true }
  })
  if (!changed) return table
  // Retri par points. À égalité : ordre de la source (ses critères de départage, ex. confrontations
  // directes), sauf si une équipe corrigée est concernée → différence de buts puis buts marqués.
  const gd = r => r.goalDifference ?? (r.goalsFor ?? 0) - (r.goalsAgainst ?? 0)
  const sorted = out
    .map((row, i) => ({ row, i }))
    .sort((a, b) => {
      const byPts = b.row.points - a.row.points
      if (byPts) return byPts
      if (a.row._corrected || b.row._corrected) {
        const byGd = gd(b.row) - gd(a.row)
        if (byGd) return byGd
        const byGf = (b.row.goalsFor ?? 0) - (a.row.goalsFor ?? 0)
        if (byGf) return byGf
      }
      return a.i - b.i
    })
  return sorted.map(({ row }, idx) => {
    const { _corrected, ...clean } = row // eslint-disable-line no-unused-vars
    return clean.position != null ? { ...clean, position: idx + 1 } : clean
  })
}

/** Applique les sanctions connues à un classement {table, groups} (football-data.org ou ESPN compacté). */
export function applyPointCorrections(comp, data, now = Date.now()) {
  if (!data || !comp) return data
  const day = new Date(now).toISOString().slice(0, 10)
  const rules = POINT_DEDUCTIONS.filter(r => r.comps.includes(comp) && day >= r.from && day < r.until)
  if (!rules.length) return data
  return {
    ...data,
    table: correctTable(data.table, rules),
    groups: Array.isArray(data.groups)
      ? data.groups.map(g => ({ ...g, table: correctTable(g.table, rules) }))
      : data.groups,
  }
}

/** Points retirés à une ligne de classement par une sanction connue et en cours (0 sinon). */
export function deductionFor(comp, row, now = Date.now()) {
  if (!comp || !row) return 0
  const day = new Date(now).toISOString().slice(0, 10)
  return POINT_DEDUCTIONS.filter(
    r => r.comps.includes(comp) && day >= r.from && day < r.until && rowMatches(row, r.team),
  ).reduce((sum, r) => sum + r.points, 0)
}
