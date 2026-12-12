// Fil du direct (version ordinateur) : buts et cartons rouges de tous les matchs en cours, le
// plus récent en haut. Construit uniquement à partir des données déjà reçues (espnScores :
// buteurs + cartons), aucune requête.

// « 45'+2' », « 90+4' », « 71' » → 47, 94, 71 (null si illisible).
export function minuteNumber(label) {
  const m = /(\d+)\s*'?\s*(?:\+\s*'?\s*(\d+))?/.exec(String(label ?? ''))
  return m ? Number(m[1]) + Number(m[2] ?? 0) : null
}

// Heure approximative de l'action (coup d'envoi + minute, + 15 min de pause en 2e période),
// seulement pour trier des actions venant de matchs commencés à des heures différentes.
// La pause ne compte qu'à partir de la 2e période : « 45+2' » est encore avant la pause.
function actionTime(match, label) {
  const ko = new Date(match.utcDate).getTime()
  const minute = minuteNumber(label)
  const base = /(\d+)/.exec(String(label ?? ''))
  if (!Number.isFinite(ko) || minute == null) return 0
  return ko + (minute + (Number(base?.[1]) > 45 ? 15 : 0)) * 60_000
}

export function buildLiveFeed(matches, espnScores, limit = 12) {
  const out = []
  for (const m of matches) {
    const e = espnScores?.[m.id]
    if (!e) continue
    ;(e.scorers ?? []).forEach((s, i) => {
      if (s.shootout) return
      out.push({
        key: `${m.id}-g-${i}`,
        match: m,
        side: s.team === 'home' ? 'home' : 'away',
        kind: 'goal',
        minute: s.minute,
        name: s.name,
        ownGoal: !!s.ownGoal,
        penalty: !!s.penaltyKick,
        t: actionTime(m, s.minute),
      })
    })
    ;(e.cards ?? []).forEach((c, i) => {
      if (!c.red) return
      out.push({
        key: `${m.id}-r-${i}`,
        match: m,
        side: c.team === 'home' ? 'home' : 'away',
        kind: 'red',
        minute: c.minute,
        name: c.name,
        t: actionTime(m, c.minute),
      })
    })
  }
  return out.sort((a, b) => b.t - a.t).slice(0, limit)
}
