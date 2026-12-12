// Textes des notifications du direct (12/12, choisis avec l'utilisateur : « style commentateur »).
// Fonctions pures, partagées par le Worker Cloudflare (cf-worker/src/index.js), testées dans
// notifText.test.js. Principe :
//   titre  : court et toujours de la même forme, un cri — « ⚽ MBAPPÉ ! » ; le nombre de « ! » dit
//            l'intensité du moment (1 normal, 2 fort, 3 énorme) ;
//   texte  : ligne 1 = ce que l'action change (ouvre le score, égalise, passe devant à la 90+4',
//            remontada, doublé…) ; ligne 2 = score + compétition.
// Rien n'est inventé : une situation (remontada, doublé…) n'est annoncée que si la liste des buts
// ESPN couvre TOUS les buts du score ; sinon on retombe sur la phrase simple.
import { COMP_NAMES, isClassico, phraseName } from './morningMessage.js'

// Grands matchs : un but décisif y vaut « !! » au lieu de « ! ».
const BIG_SLUGS = new Set(['uefa.champions', 'fifa.world', 'uefa.euro', 'conmebol.america', 'caf.nations'])

const cap = s => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s)
const up = s => String(s ?? '').toLocaleUpperCase('fr-FR')

// « K. Mbappé » → « Mbappé » ; « Vinicius Júnior » reste tel quel.
export function surname(name) {
  const s = String(name ?? '').trim()
  const parts = s.split(/\s+/)
  while (parts.length > 1 && /^[A-ZÀ-ÖØ-Þ]\.?$|^[A-ZÀ-ÖØ-Þ]\.$/u.test(parts[0])) parts.shift()
  return parts.join(' ') || s
}

// « 90'+4' » → { base: 90, added: 4 } ; « 67' » → { base: 67, added: 0 }
export function minuteParts(label) {
  const m = String(label ?? '').match(/(\d+)\s*'?\s*(?:\+\s*'?\s*(\d+))?/)
  if (!m) return { base: 0, added: 0 }
  return { base: Number(m[1]) || 0, added: Number(m[2]) || 0 }
}
// Fin de match : à partir de la 85e (temps additionnel compris), ou de la 115e en prolongation.
export function isLateMinute(label) {
  const { base } = minuteParts(label)
  return (base >= 85 && base <= 90) || base >= 115
}
export function isEarlyMinute(label) {
  const { base, added } = minuteParts(label)
  return base > 0 && base <= 5 && added === 0
}
// Minute pour une phrase : « 90'+4' » → « 90+4' » ; « 67' » → « 67' »
export function minuteText(label) {
  const { base, added } = minuteParts(label)
  if (!base) return ''
  return added ? `${base}+${added}'` : `${base}'`
}

// « de » + nom de phrase : du PSG, de l'OM, de la Juventus, d'Arsenal, de Lens.
export function deName(t) {
  const n = phraseName(team(t))
  if (/^le /i.test(n)) return `du ${n.slice(3)}`
  if (/^les /i.test(n)) return `des ${n.slice(4)}`
  if (/^(la |l')/i.test(n)) return `de ${n}`
  return /^[aeiouyàâéèêëîïôöûüh]/i.test(n) ? `d'${n}` : `de ${n}`
}

const team = t => ({ name: t?.name ?? '?', names: [...(t?.names ?? []), t?.name].filter(Boolean) })
const compLabel = slug => COMP_NAMES[slug] ?? null
const scoreLine = (home, away, h, a, slug) =>
  [`${home.name} ${h}-${a} ${away.name}`, compLabel(slug)].filter(Boolean).join(' · ')
const isBig = (slug, home, away) => BIG_SLUGS.has(slug) || isClassico(team(home), team(away))

// Buts dans l'ordre : [{ team: 'home'|'away', minute, name, ownGoal, penaltyKick }]
// Clé de tri : « 45'+2' » = 45,02 (avant 46') — parseMin (liveDetection.js) donnerait 452.
export const minuteKey = label => {
  const { base, added } = minuteParts(label)
  return base + added / 100
}
const sortGoals = goals => [...(goals ?? [])].sort((x, y) => minuteKey(x.minute) - minuteKey(y.minute))

// Plus gros retard (en buts) d'un côté avant le n-ième but de la liste (exclu).
function maxDeficitBefore(goals, side, uptoIdx) {
  let h = 0,
    a = 0,
    worst = 0
  for (let i = 0; i < uptoIdx; i++) {
    if (goals[i].team === 'home') h++
    else a++
    const d = side === 'home' ? a - h : h - a
    if (d > worst) worst = d
  }
  return worst
}

// ESPN liste parfois un même but deux fois (ex. « Goal » + « Penalty - Scored ») : un but par
// équipe + joueur + minute.
function dedupeGoals(goals) {
  const seen = new Set()
  return goals.filter(g => {
    const k = `${g.team}|${g.name}|${g.minute}`
    if (seen.has(k)) return false
    seen.add(k)
    return true
  })
}

/**
 * Le score « juste après ce but » reconstitué par le Worker (goalIndex+1 pour l'équipe qui marque,
 * compteur déjà traité pour l'autre) est-il sûr ? Seulement si :
 *  - c'est le seul côté avec des buts en attente dans la passe, et le dernier de ses buts en attente ;
 *  - l'autre équipe n'a encore rien marqué (aucun ordre à deviner), OU la liste ESPN couvre tous ses
 *    buts et aucun n'est postérieur à celui-ci (un envoi précédent en échec peut être rejoué après
 *    un but adverse plus récent).
 * Sinon goalNotif recompte sur la liste ESPN, ou n'affiche que la minute et le score actuel.
 */
export function reconstructedScoreReliable({ side, pendingSides, goalIndex, targetCount, scorer, goals, home, away }) {
  if (pendingSides !== 1 || goalIndex + 1 !== targetCount) return false
  const other = side === 'home' ? 'away' : 'home'
  const otherCount = other === 'home' ? home : away
  if (otherCount === 0) return true
  const known = scorer?.name && scorer.name !== '?' ? scorer : null
  if (!known) return false
  const otherGoals = dedupeGoals(sortGoals(goals)).filter(g => g.team === other)
  if (otherGoals.length !== otherCount) return false
  // Strictement antérieurs : à la même minute affichée, l'ordre est inconnu → pas sûr.
  return otherGoals.every(g => minuteKey(g.minute) < minuteKey(known.minute))
}

// 12/12 (demande utilisateur) : le score est dans le titre — « ⚽ MBAPPÉ !!! PSG 2-1 Real ».
function titleFor(scorer, S, level, score) {
  const bang = '!'.repeat(level)
  const cry = scorer?.ownGoal ? 'CONTRE SON CAMP' : scorer ? up(surname(scorer.name)) : `BUT ${up(deName(S))}`
  return `⚽ ${cry} ${bang} ${score}`
}
const scoreOnly = (home, away, h, a) => `${home.name} ${h}-${a} ${away.name}`
// Compétition sur sa propre ligne, en bas (12/12, choix utilisateur « A »).
const withComp = (text, slug) => [text, compLabel(slug)].filter(Boolean).join('\n')

// « de » + nom de joueur, sans article : de Sotoca, d'Ugarte, de Le Normand.
const dePlayer = n => (/^[aeiouyàâéèêëîïôöûüh]/i.test(n) ? `d'${n}` : `de ${n}`)

/**
 * Notif de but.
 * @param p.slug     compétition ESPN
 * @param p.home / p.away  { name (affiché, FR), names (noms bruts ESPN) }
 * @param p.side     'home' | 'away' (équipe qui marque)
 * @param p.homeScore / p.awayScore  score juste après ce but, tel que le Worker le reconstitue
 * @param p.currentHome / p.currentAway  score ESPN actuel (peut déjà inclure d'autres buts)
 * @param p.reliable  false si le score reconstitué peut être faux (but de l'autre équipe pas encore
 *                    traité dans la même passe, envoi précédent en échec…)
 * @param p.scorer   { name, minute, ownGoal, penaltyKick } ou null (buteur inconnu)
 * @param p.goals    tous les buts connus du match (les 2 équipes), pour remontada / doublé
 */
export function goalNotif(p) {
  const { slug, home, away, side } = p
  const scorer = p.scorer?.name && p.scorer.name !== '?' ? p.scorer : null
  const S = side === 'home' ? home : away
  const sName = cap(phraseName(team(S)))
  const curH = p.currentHome ?? p.homeScore
  const curA = p.currentAway ?? p.awayScore

  // Score juste après CE but : 1) recompté sur la liste ESPN si elle couvre tous les buts du score
  // actuel (exact, même si plusieurs buts sont arrivés d'un coup) ; 2) sinon le score reconstitué
  // par le Worker s'il est sûr ; 3) sinon on ne raconte rien (score actuel + minute).
  const all = dedupeGoals(sortGoals(p.goals))
  const idx =
    scorer && all.length === curH + curA
      ? all.findIndex(g => g.team === side && g.name === scorer.name && g.minute === scorer.minute)
      : -1
  let h, a
  if (idx >= 0) {
    const upto = all.slice(0, idx + 1)
    h = upto.filter(g => g.team === 'home').length
    a = upto.length - h
  } else if (p.reliable !== false) {
    h = p.homeScore
    a = p.awayScore
  } else {
    const min0 = scorer ? minuteText(scorer.minute) : ''
    const first = [scorer?.penaltyKick ? 'Sur penalty' : null, min0 ? `But à la ${min0}` : 'But']
      .filter(Boolean)
      .join(' · ')
    return { title: titleFor(scorer, S, 1, scoreOnly(home, away, curH, curA)), body: withComp(first, slug) }
  }

  const s = side === 'home' ? h : a
  const o = side === 'home' ? a : h
  const before = s - 1
  const min = scorer ? minuteText(scorer.minute) : ''
  const late = scorer ? isLateMinute(scorer.minute) : false
  const early = scorer ? isEarlyMinute(scorer.minute) && h + a === 1 : false
  // Remontada / doublé seulement avec la liste complète (idx trouvé) — jamais devinés.
  const deficit = idx >= 0 ? maxDeficitBefore(all, side, idx) : 0
  const tally =
    idx >= 0 && !scorer.ownGoal
      ? all.slice(0, idx + 1).filter(g => g.team === side && !g.ownGoal && g.name === scorer.name).length
      : 1

  const takesLead = before === o && s > o
  const equalizes = s === o
  const remontada = deficit >= 2 && (takesLead || equalizes)

  // Phrase de ce que le but change
  let story
  if (remontada && takesLead) story = `Remontada ! Mené de ${deficit} buts, ${phraseName(team(S))} passe devant`
  else if (remontada) story = `Mené de ${deficit} buts, ${phraseName(team(S))} revient à ${s}-${o} !`
  else if (late && takesLead && min) story = `${sName} passe devant à la ${min} !`
  else if (late && equalizes && min) story = `${sName} égalise à la ${min} !`
  else if (before === 0 && o === 0) story = `${sName} ouvre le score`
  else if (equalizes) story = `${sName} égalise`
  else if (takesLead) story = `${sName} passe devant`
  else if (s < o) story = `${sName} réduit l'écart`
  else story = `${sName} mène ${s}-${o}`

  if (tally === 2) story = `Doublé ! ${story}`
  else if (tally === 3) story = `Triplé ! ${story}`
  else if (tally >= 4) story = `Quadruplé ! ${story}`
  if (scorer?.penaltyKick) story = `Sur penalty · ${story}`
  if (scorer?.ownGoal) story = `${surname(scorer.name)} trompe son gardien · ${story}`
  const minuteInStory = /à la \d/.test(story)
  const line1 = minuteInStory || !min ? story : `${story} · ${min}`

  let level = 1
  if ((late && (takesLead || equalizes)) || remontada || tally >= 3) level = 3
  else if (tally === 2 || early || (isBig(slug, home, away) && (takesLead || equalizes))) level = 2

  return { title: titleFor(scorer, S, level, scoreOnly(home, away, h, a)), body: withComp(line1, slug) }
}

export function goalCancelledNotif({ slug, home, away, side, homeScore, awayScore, scorerName, minute }) {
  const S = side === 'home' ? home : away
  const min = minuteText(minute)
  const who = scorerName ? `Le but ${dePlayer(surname(scorerName))}` : `Le but ${deName(S)}`
  const line1 = `${who} ne compte pas${min ? ` · ${min}` : ''}`
  return { title: '❌ BUT REFUSÉ', body: `${line1}\n${scoreLine(home, away, homeScore, awayScore, slug)}` }
}

export function redCardNotif({ slug, home, away, side, homeScore, awayScore, playerName, minute, redsForSide = 1 }) {
  const S = side === 'home' ? home : away
  const left = Math.max(7, 11 - redsForSide)
  const min = minuteText(minute)
  const line1 = `${cap(phraseName(team(S)))} va finir à ${left}${min ? ` · ${min}` : ''}`
  return {
    title: `🟥 ${up(surname(playerName))} EXPULSÉ !`,
    body: `${line1}\n${scoreLine(home, away, homeScore, awayScore, slug)}`,
  }
}

export function kickoffNotif({ slug, home, away, channel }) {
  const line1 = [`${home.name} – ${away.name}`, compLabel(slug)].filter(Boolean).join(' · ')
  return { title: "🔴 C'EST PARTI !", body: channel ? `${line1}\nÀ suivre sur ${channel}` : line1 }
}

const scorersList = goals =>
  sortGoals(goals)
    .map(g => `${surname(g.name)}${g.ownGoal ? ' (csc)' : ''} ${minuteText(g.minute)}`.trim())
    .join(', ')

export function halftimeNotif({ slug, home, away, homeScore, awayScore, goals }) {
  const list = (goals ?? []).length === homeScore + awayScore ? scorersList(goals) : ''
  const line = `${home.name} ${homeScore}-${awayScore} ${away.name}`
  return {
    title: '⏸️ MI-TEMPS',
    body: list ? `${line} · ${list}` : [line, compLabel(slug)].filter(Boolean).join(' · '),
  }
}

export function resumeNotif({ home, away, homeScore, awayScore }) {
  return { title: '⚡ REPRISE', body: `${home.name} ${homeScore}-${awayScore} ${away.name} · 2e période` }
}

export function fulltimeNotif({ slug, home, away, homeScore: h, awayScore: a, goals, homeShootout, awayShootout }) {
  const title = `🏁 ${up(home.name)} ${h}-${a} ${up(away.name)}`
  const list = dedupeGoals(sortGoals(goals))
  const complete = list.length === h + a
  let story
  const pens = homeShootout != null && awayShootout != null && homeShootout !== awayShootout
  if (pens) {
    const w = homeShootout > awayShootout ? home : away
    story = `${cap(phraseName(team(w)))} se qualifie aux tirs au but (${homeShootout}-${awayShootout}) !`
  } else if (h === a) {
    story = h === 0 ? 'Match nul, sans but' : 'Match nul'
  } else {
    const wSide = h > a ? 'home' : 'away'
    const W = wSide === 'home' ? home : away
    const wName = phraseName(team(W))
    const deficit = complete ? maxDeficitBefore(list, wSide, list.length) : 0
    const last = complete ? list[list.length - 1] : null
    const lastBrokeTie = last && last.team === wSide && Math.abs(h - a) === 1
    // Doublé / triplé d'un joueur du vainqueur (liste complète seulement) : cité à la place de la
    // phrase simple — le score est déjà dans le titre, pas de liste des buteurs (12/12).
    let star = null
    if (complete) {
      const n = new Map()
      for (const x of list)
        if (x.team === wSide && !x.ownGoal && x.name !== '?') n.set(x.name, (n.get(x.name) ?? 0) + 1)
      const [name, count] = [...n.entries()].sort((x, y) => y[1] - x[1])[0] ?? []
      if (count >= 2)
        star = `${count === 2 ? 'Doublé' : count === 3 ? 'Triplé' : 'Quadruplé'} ${dePlayer(surname(name))}`
    }
    if (deficit >= 2) story = `Remontada ! ${cap(wName)} gagne après avoir été mené de ${deficit} buts`
    else if (lastBrokeTie && isLateMinute(last.minute)) story = `Victoire arrachée à la ${minuteText(last.minute)} !`
    else if (star) story = star
    else if (Math.abs(h - a) >= 3) story = `Large victoire ${deName(W)}`
    else story = `Victoire ${deName(W)}`
  }
  return { title, body: withComp(story, slug) }
}
