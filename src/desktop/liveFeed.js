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
function actionTime(match, minute) {
  const ko = new Date(match.utcDate).getTime()
  if (!Number.isFinite(ko) || minute == null) return 0
  return ko + (minute + (minute > 45 ? 15 : 0)) * 60_000
}

export function buildLiveFeed(matches, espnScores, limit = 12) {
  const out = []
  for (const m of matches) {
    const e = espnScores?.[m.id]
    if (!e) continue
    for (const s of e.scorers ?? []) {
      if (s.shootout) continue
      const min = minuteNumber(s.minute)
      out.push({
        key: `${m.id}-g-${s.name}-${s.minute}`,
        match: m,
        side: s.team === 'home' ? 'home' : 'away',
        kind: 'goal',
        minute: s.minute,
        name: s.name,
        ownGoal: !!s.ownGoal,
        penalty: !!s.penaltyKick,
        t: actionTime(m, min),
      })
    }
    for (const c of e.cards ?? []) {
      if (!c.red) continue
      const min = minuteNumber(c.minute)
      out.push({
        key: `${m.id}-r-${c.name}-${c.minute}`,
        match: m,
        side: c.team === 'home' ? 'home' : 'away',
        kind: 'red',
        minute: c.minute,
        name: c.name,
        t: actionTime(m, min),
      })
    }
  }
  return out.sort((a, b) => b.t - a.t).slice(0, limit)
}
