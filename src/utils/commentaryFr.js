// Texte du match en direct (27/12, demande utilisateur) : traduction en français du commentaire
// écrit d'ESPN (`summary.commentary`, ~120 lignes par match, en anglais).
//
// ESPN (données Opta) écrit toujours avec les mêmes tournures : on les reconnaît une par une et on
// les remet en français, SANS IA (rien d'inventé, rien de reformulé au hasard). Une phrase dont un
// morceau n'est pas reconnu n'est pas « à moitié traduite » : `translateCommentary` renvoie null et
// l'affichage garde le texte d'origine (voir CommentaryTab). Tests : commentaryFr.test.js, sur de
// vraies phrases (Lyon – Marseille, 13/12/2026).

const NAME = '([^()]+?)' // joueur
const TEAM = '\\(([^()]+)\\)' // (équipe)

const SHOT = {
  'right footed shot': 'frappe du pied droit',
  'left footed shot': 'frappe du pied gauche',
  header: 'tête',
  shot: 'frappe',
}
const ORIGIN = {
  'from the centre of the box': "dans l'axe de la surface",
  'from outside the box': "de l'extérieur de la surface",
  'from the right side of the box': 'du côté droit de la surface',
  'from the left side of the box': 'du côté gauche de la surface',
  'from very close range': 'à bout portant',
  'from long range': 'de loin',
  'from the right side of the six yard box': 'du côté droit des 6 mètres',
  'from the left side of the six yard box': 'du côté gauche des 6 mètres',
  'from the centre of the six yard box': 'dans les 6 mètres',
  'from a difficult angle on the right': 'dans un angle fermé, à droite',
  'from a difficult angle on the left': 'dans un angle fermé, à gauche',
  'from a difficult angle and long range on the right': 'de loin et dans un angle fermé, à droite',
  'from a difficult angle and long range on the left': 'de loin et dans un angle fermé, à gauche',
  'from more than 35 yards': 'de plus de 30 mètres',
  'from the right side of the box from a direct free kick': 'sur coup franc direct, côté droit de la surface',
  'from outside the box from a direct free kick': "sur coup franc direct, de l'extérieur de la surface",
}
const CORNER = {
  'bottom left corner': 'en bas à gauche',
  'bottom right corner': 'en bas à droite',
  'top left corner': 'en lucarne gauche',
  'top right corner': 'en lucarne droite',
  'centre of the goal': 'au centre',
  'high centre of the goal': 'en haut, au centre',
  'top centre of the goal': 'en haut, au centre',
}
const MISS = {
  'misses to the left': 'passe à gauche',
  'misses to the right': 'passe à droite',
  'is close, but misses to the left': 'frôle le poteau gauche',
  'is close, but misses to the right': 'frôle le poteau droit',
  'is too high': 'passe au-dessus',
  'is close, but misses the top left corner': 'frôle la lucarne gauche',
  'is close, but misses the top right corner': 'frôle la lucarne droite',
  'is high and wide to the left': 'passe au-dessus, à gauche',
  'is high and wide to the right': 'passe au-dessus, à droite',
  'is just a bit too high': 'passe juste au-dessus',
}
const ASSIST_KIND = {
  'with a cross': 'sur un centre',
  'with a through ball': 'sur une passe en profondeur',
  'with a headed pass': "d'une remise de la tête",
  'with a cross after a corner': 'sur un centre après un corner',
}
const SITUATION = {
  'following a corner': 'après un corner',
  'following a set piece situation': 'sur coup de pied arrêté',
  'following a fast break': 'en contre-attaque',
}
const ZONE = {
  'in the defensive half': 'dans sa moitié de terrain',
  'in the attacking half': 'dans le camp adverse',
  'on the right wing': "sur l'aile droite",
  'on the left wing': "sur l'aile gauche",
}
const CARD_REASON = {
  'for a bad foul': 'pour une faute',
  'for hand ball': 'pour une main',
  'for a bad foul.': 'pour une faute',
  'for dangerous play': 'pour jeu dangereux',
  'for time wasting': 'pour gain de temps',
  'for excessive celebration': 'pour célébration excessive',
  'for persistent infringement': 'pour fautes répétées',
  'for unsporting behaviour': 'pour comportement antisportif',
  'for violent conduct': 'pour conduite violente',
}

// « de Igor » → « d'Igor » (élision devant une voyelle).
const de = name => (/^[AEIOUYÂÉÈÊÎÏÔÛaeiouy]/.test(name) ? `d'${name}` : `de ${name}`)

const keysRe = obj =>
  Object.keys(obj)
    .sort((a, b) => b.length - a.length)
    .map(k => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|')

// « Assisted by X with a cross following a corner. » / « following a corner. » seul
function tail(rest) {
  if (rest == null) return ''
  let s = rest.trim().replace(/\.$/, '').trim()
  if (!s) return ''
  const parts = []
  let sit = ''
  for (const [en, fr] of Object.entries(SITUATION)) {
    if (s.endsWith(en)) {
      sit = fr
      s = s.slice(0, -en.length).trim()
      break
    }
  }
  if (s) {
    const m = new RegExp(`^Assisted by ${NAME}(?: (${keysRe(ASSIST_KIND)}))?$`).exec(s)
    if (!m) return null
    parts.push(`Passe ${de(m[1].trim())}${m[2] ? ` ${ASSIST_KIND[m[2]]}` : ''}`)
  }
  if (sit) parts.push(parts.length ? sit : sit.charAt(0).toUpperCase() + sit.slice(1))
  return parts.length ? ` ${parts.join(', ')}.` : ''
}

function shotPart(shot, origin) {
  const s = SHOT[shot]
  const o = ORIGIN[origin]
  if (!s || !o) return null
  return `${s} ${o}`
}

// Mots qui signalent une variante de phrase VAR non prévue (« cancelled », « after review »…).
const VAR_UNSURE = /\b(cancelled|canceled|after|review|awarded|overturned|for|by|no)\b/i

const RULES = [
  [
    /^Lineups are announced and players are warming up\.$/,
    () => "Les compositions sont connues, les joueurs s'échauffent.",
  ],
  [/^First Half begins\.$/, () => 'Coup d’envoi de la première période.'],
  [/^Second Half begins (.+)\.$/, m => `Début de la seconde période (${m[1]}).`],
  [/^First Half ends, (.+)\.$/, m => `Mi-temps : ${m[1]}.`],
  [/^Second Half ends, (.+)\.$/, m => `Fin du temps réglementaire : ${m[1]}.`],
  [/^First Half Extra Time begins (.+)\.$/, m => `Début de la prolongation (${m[1]}).`],
  [/^First Half Extra Time ends, (.+)\.$/, m => `Fin de la première période de prolongation : ${m[1]}.`],
  [/^Second Half Extra Time begins (.+)\.$/, m => `Début de la seconde période de prolongation (${m[1]}).`],
  [/^Second Half Extra Time ends, (.+)\.$/, m => `Fin de la prolongation : ${m[1]}.`],
  [/^Penalty Shootout begins (.+)\.$/, m => `Début de la séance de tirs au but (${m[1]}).`],
  [/^Penalty Shootout ends, (.+)\.$/, m => `Fin de la séance de tirs au but : ${m[1]}.`],
  [/^Match ends, (.+)\.$/, m => `Fin du match : ${m[1]}.`],
  [
    /^Fourth official has announced (\d+) minutes? of added time\.$/,
    m => `Le quatrième arbitre annonce ${m[1]} minute${m[1] === '1' ? '' : 's'} de temps additionnel.`,
  ],
  [new RegExp(`^Foul by ${NAME} ${TEAM}\\.$`), m => `Faute ${de(m[1])} (${m[2]}).`],
  [new RegExp(`^Handball by ${NAME} ${TEAM}\\.$`), m => `Main ${de(m[1])} (${m[2]}).`],
  [new RegExp(`^Dangerous play by ${NAME} ${TEAM}\\.$`), m => `Jeu dangereux ${de(m[1])} (${m[2]}).`],
  [
    new RegExp(`^${NAME} ${TEAM} wins a free kick (${keysRe(ZONE)})\\.$`),
    m => `${m[1]} (${m[2]}) obtient un coup franc ${ZONE[m[3]]}.`,
  ],
  [/^Corner,\s+([^.]+)\. Conceded by ([^.]+)\.$/, m => `Corner pour ${m[1]}, concédé par ${m[2]}.`],
  [/^Offside, ([^.]+)\. ([^.,]+) is caught offside\.$/, m => `Hors-jeu ${de(m[2])} (${m[1]}).`],
  [
    /^Offside, ([^.]+)\. ([^.,]+?) tries a through ball, but ([^.,]+?) is caught offside\.$/,
    m => `Hors-jeu ${de(m[3])} (${m[1]}), lancé en profondeur par ${m[2]}.`,
  ],
  [
    /^Substitution, ([^.]+)\. (.+?) replaces (.+?)( because of an injury)?\.$/,
    m => `Changement pour ${m[1]} : ${m[2]} remplace ${m[3]}${m[4] ? ', blessé' : ''}.`,
  ],
  [
    new RegExp(`^${NAME} ${TEAM} is shown the yellow card(?: (${keysRe(CARD_REASON)}))?\\.$`),
    m => `Carton jaune pour ${m[1]} (${m[2]})${m[3] ? ` ${CARD_REASON[m[3]]}` : ''}.`,
  ],
  [
    new RegExp(`^${NAME} ${TEAM} is shown the red card(?: (${keysRe(CARD_REASON)}))?\\.$`),
    m => `Carton rouge pour ${m[1]} (${m[2]})${m[3] ? ` ${CARD_REASON[m[3]]}` : ''} !`,
  ],
  [
    new RegExp(`^Second yellow card to ${NAME} ${TEAM}(?: (${keysRe(CARD_REASON)}))?\\.$`),
    m => `Deuxième carton jaune pour ${m[1]} (${m[2]})${m[3] ? ` ${CARD_REASON[m[3]]}` : ''} : expulsé !`,
  ],
  [
    /^Penalty ([^.]+)\. (.+?) draws a foul in the penalty area\.$/,
    m => `Penalty pour ${m[1]} ! Faute sur ${m[2]} dans la surface.`,
  ],
  [
    new RegExp(`^Penalty conceded by ${NAME} ${TEAM} after a foul in the penalty area\\.$`),
    m => `Penalty concédé par ${m[1]} (${m[2]}).`,
  ],
  [
    new RegExp(`^Penalty conceded by ${NAME} ${TEAM} with a hand ball in the penalty area\\.$`),
    m => `Penalty concédé par ${m[1]} (${m[2]}) pour une main.`,
  ],
  [/^Delay in match because of an injury (.+?) \(([^()]+)\)\.$/, m => `Arrêt de jeu : ${m[1]} (${m[2]}) est blessé.`],
  [/^Delay in match because of an injury\.$/, () => 'Arrêt de jeu pour une blessure.'],
  [/^Delay over\. They are ready to continue\.$/, () => 'Reprise du jeu.'],
  // VAR : seulement les formes sûres (équipe, ou score « A 1-0 B ») — sinon null.
  [/^VAR Decision: Goal ([^.]+ \d+-\d+ [^.]+)\.$/, m => `Décision de la VAR : but validé (${m[1]}).`],
  [/^VAR Decision: No Goal ([^.]+ \d+-\d+ [^.]+)\.$/, m => `Décision de la VAR : but refusé (${m[1]}).`],
  [
    /^VAR Decision: Penalty ([^.]+)\.$/,
    m => (VAR_UNSURE.test(m[1]) ? null : `Décision de la VAR : penalty pour ${m[1]}.`),
  ],
  [
    /^VAR Decision: No Penalty ([^.]+)\.$/,
    m => (VAR_UNSURE.test(m[1]) ? null : `Décision de la VAR : pas de penalty (${m[1]}).`),
  ],
  [/^Own Goal by (.+?), ([^.]+)\. (.+)\.$/, m => `But contre son camp ${de(m[1])} (${m[2]}). ${m[3]}.`],
  // Buts
  [
    new RegExp(
      `^Goal! ([^.]+)\\. ${NAME} ${TEAM} converts the penalty with a (right footed shot|left footed shot) to the (${keysRe(CORNER)})\\.$`,
    ),
    m =>
      `BUT ! ${m[1]}. ${m[2]} (${m[3]}) transforme le penalty, ${SHOT[m[4]].replace('frappe ', '')}, ${CORNER[m[5]]}.`,
  ],
  [
    new RegExp(
      `^Goal! ([^.]+)\\. ${NAME} ${TEAM} (${keysRe(SHOT)}) (${keysRe(ORIGIN)}) to the (${keysRe(CORNER)})(.*)$`,
    ),
    m => {
      const s = shotPart(m[4], m[5])
      const t = tail(m[7].replace(/^\s*(following)/, '$1').replace(/^\.\s*/, ''))
      if (!s || t == null) return null
      return `BUT ! ${m[1]}. ${m[2]} (${m[3]}), ${s}, ${CORNER[m[6]]}.${t}`
    },
  ],
  // Tirs
  [
    new RegExp(
      `^Attempt saved\\. ${NAME} ${TEAM} (${keysRe(SHOT)}) (${keysRe(ORIGIN)}) is saved in the (${keysRe(CORNER)})(?: by ${NAME} ${TEAM})?(.*)$`,
    ),
    m => {
      const s = shotPart(m[3], m[4])
      const t = tail(m[8].replace(/^\.\s*/, ''))
      if (!s || t == null) return null
      return `Arrêt${m[6] ? ` ${de(m[6])}` : ''} ! ${m[1]} (${m[2]}), ${s}, ${CORNER[m[5]]}.${t}`
    },
  ],
  [
    new RegExp(`^Attempt missed\\. ${NAME} ${TEAM} (${keysRe(SHOT)}) (${keysRe(ORIGIN)}) (${keysRe(MISS)})(.*)$`),
    m => {
      const s = shotPart(m[3], m[4])
      const t = tail(m[6].replace(/^\.\s*/, ''))
      if (!s || t == null) return null
      return `Tir manqué : ${m[1]} (${m[2]}), ${s}, ${MISS[m[5]]}.${t}`
    },
  ],
  [
    new RegExp(`^Attempt blocked\\. ${NAME} ${TEAM} (${keysRe(SHOT)}) (${keysRe(ORIGIN)}) is blocked(.*)$`),
    m => {
      const s = shotPart(m[3], m[4])
      const t = tail(m[5].replace(/^\.\s*/, ''))
      if (!s || t == null) return null
      return `Tir contré : ${m[1]} (${m[2]}), ${s}.${t}`
    },
  ],
  [
    new RegExp(
      `^${NAME} ${TEAM} hits the (left post|right post|bar) with a (${keysRe(SHOT)}) (${keysRe(ORIGIN)})(.*)$`,
    ),
    m => {
      const s = shotPart(m[4], m[5])
      const t = tail(m[6].replace(/^\.\s*/, ''))
      if (!s || t == null) return null
      const where = { 'left post': 'le poteau gauche', 'right post': 'le poteau droit', bar: 'la barre' }[m[3]]
      return `Sur ${where} ! ${m[1]} (${m[2]}), ${s}.${t}`
    },
  ],
  [
    new RegExp(
      `^Penalty saved! ${NAME} ${TEAM} fails to capitalise on this great opportunity, (right footed shot|left footed shot) saved in the (${keysRe(CORNER)})\\.$`,
    ),
    m => `Penalty arrêté ! ${m[1]} (${m[2]}) voit sa frappe repoussée ${CORNER[m[4]]}.`,
  ],
  [
    new RegExp(`^Penalty missed! Bad penalty by ${NAME} ${TEAM} (right footed shot|left footed shot) (.+)\\.$`),
    m => (MISS[m[4]] ? `Penalty manqué ! ${m[1]} (${m[2]}), la frappe ${MISS[m[4]]}.` : null),
  ],
]

/** Phrase ESPN → phrase en français, ou null si elle n'est pas entièrement reconnue. */
// Points qui font partie d'un nom d'équipe (« Paris St. Germain », « 1. FC Köln ») : remplacés le
// temps de la reconnaissance par un caractère neutre, puis remis, pour que les règles qui coupent
// « Équipe. Suite » ne coupent pas au milieu du nom.
const DOT = '\u2024'
const protect = t => t.replace(/\bSt\.(?= )/g, `St${DOT}`).replace(/\b(\d)\.(?= (?:FC|FSV|SC|SV|FFC)\b)/g, `$1${DOT}`)
const restore = t => t.replaceAll(DOT, '.')

export function translateCommentary(text) {
  const t = protect(String(text ?? '').trim())
  if (!t) return null
  for (const [re, fn] of RULES) {
    const m = re.exec(t)
    if (m) {
      const out = fn(m)
      if (out) return restore(out.replace(/\s+/g, ' ').replace(/\.\.$/, '.'))
    }
  }
  return null
}

// Types ESPN (`play.type.type`) → catégorie d'affichage (icône, mise en avant).
const KIND = {
  goal: 'goal',
  'penalty---scored': 'goal',
  'own-goal': 'goal',
  'yellow-card': 'yellow',
  'red-card': 'red',
  'second-yellow-card': 'red',
  substitution: 'sub',
  'shot-on-target': 'shot',
  'shot-off-target': 'shot',
  'shot-blocked': 'shot',
  'shot-hit-woodwork': 'post',
  'corner-awarded': 'corner',
  offside: 'offside',
  foul: 'foul',
  handball: 'foul',
  kickoff: 'period',
  'start-2nd-half': 'period',
  'end-regular-time': 'period',
  halftime: 'period',
  'start-delay': 'info',
  'end-delay': 'info',
}

/**
 * Lignes ESPN compactées (`{ m, type, text }`, voir api/espn.js mode commentary) → lignes
 * affichables, de la plus récente à la plus ancienne.
 */
export function buildCommentary(rows) {
  return (rows ?? [])
    .filter(r => r?.text)
    .map((r, i) => {
      const fr = translateCommentary(r.text)
      let kind = KIND[r.type] ?? 'info'
      if (/^Match ends|Half ends|Half begins/.test(r.text)) kind = 'period'
      if (/^Goal!|^Own Goal/.test(r.text)) kind = 'goal'
      return { key: `${i}-${r.m ?? ''}`, minute: r.m ?? '', kind, text: fr ?? r.text, translated: fr != null }
    })
    .reverse()
}
