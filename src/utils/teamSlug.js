// Adresse d'une fiche équipe (28/12, demande utilisateur : une page par équipe pour Google).
// `/equipe/{slug}`, slug = nom affiché de l'équipe (français si traduit), sans accents ni ponctuation,
// mots séparés par des tirets : « Paris SG » → paris-sg. Même normalisation que la recherche
// (teamSearch.js, teamIdentityKey) — vérifié par teamSlug.test.js. Utilisé par l'app ET par
// /sitemap.xml (api/espn.js), d'où les imports avec extension.
import { translateTeam } from '../data/teamNames.js'

const SPECIAL_LETTERS = { ø: 'o', æ: 'ae', œ: 'oe', ß: 'ss', ł: 'l', đ: 'd', ð: 'd', þ: 'th', ı: 'i' }

export function slugifyTeamName(name = '') {
  return String(name)
    .toLowerCase()
    .replace(/[øæœßłđðþı]/g, c => SPECIAL_LETTERS[c])
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

/** Slug depuis la clé d'identité de la recherche (« paris sg » → « paris-sg »). */
export const slugFromKey = key => String(key || '').replace(/ +/g, '-')

/** Clé d'identité depuis un slug d'adresse (« paris-sg » → « paris sg »). */
export const keyFromSlug = slug => slugifyTeamName(slug).replace(/-/g, ' ')

/** Slug d'une équipe ESPN brute (shortDisplayName / name / displayName). */
export function espnTeamSlug(team) {
  const raw = team?.shortDisplayName || team?.name || team?.displayName || ''
  return slugifyTeamName(translateTeam(raw) || raw)
}

// ── Fiches joueurs (29/12) : /joueur/esteban-lepaul-323850 (nom lisible + id ESPN, unique) ───────
export const playerSlug = (name, id) => `${slugifyTeamName(name) || 'joueur'}-${id}`
export const idFromPlayerSlug = slug => String(slug || '').match(/-(\d{2,10})$/)?.[1] ?? null

// ── Liens vers les fiches équipe (30/12) ─────────────────────────────────────────────────────────
// Compétitions dont les équipes ont une fiche : celles que charge la page Fiches (useTeamSearch.js,
// CLUB_FD_COMPS + CLUB_ESPN_COMPS + NATIONAL_COMP_CODES — vérifié par TeamLink.test.js). Hors de
// cette liste (Ligue 2, qualifications…) et pour les matchs de coupe nationale (`isCup`, code du
// championnat mais adversaires parfois amateurs), pas de lien : la fiche pourrait ne pas exister.
export const TEAM_PAGE_COMPS = new Set([
  'FL1',
  'PL',
  'PD',
  'BL1',
  'SA',
  'CL',
  'UEL',
  'UECL',
  'NL',
  'WC',
  'EC',
  'ECQ',
  'CAN',
  'CANQ',
  'COPA',
])
