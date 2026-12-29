// Titre et description de chaque page pour les moteurs de recherche (21/12, référencement gratuit).
// L'app est une seule page HTML : sans ça, Google voyait le même titre partout.
import { useEffect } from 'react'
import { useLocation } from 'react-router-dom'
import { translateTeam } from '../data/teamNames'
import { compForMatch } from '../data/competitions'

const SITE = 'StatFootix'
const DEFAULT = {
  title: 'StatFootix — scores en direct, classements et stats foot',
  description:
    'StatFootix : scores de foot en direct, buteurs, compositions, classements, programme et résultats de la Ligue 1, Premier League, LaLiga, Serie A, Bundesliga et Ligue des champions. Gratuit, sans publicité.',
}
const PAGES = {
  '/live': {
    title: `Foot en direct — scores live et buteurs | ${SITE}`,
    description: 'Tous les matchs de foot en direct : score, minute, buteurs, cartons, compositions et statistiques.',
  },
  '/matchs': {
    title: `Programme foot — matchs du jour et à venir | ${SITE}`,
    description:
      'Le programme des matchs de foot jour par jour : Ligue 1, Premier League, LaLiga, Serie A, Bundesliga, coupes.',
  },
  '/resultats': {
    title: `Résultats foot — scores des derniers matchs | ${SITE}`,
    description: 'Les résultats des derniers matchs de foot avec les buteurs, par compétition ou jour par jour.',
  },
  '/tous-les-resultats': {
    title: `Tous les résultats foot | ${SITE}`,
    description: 'Tous les résultats récents des grands championnats et coupes de foot.',
  },
  '/classement': {
    title: `Classements foot — Ligue 1, Premier League, LaLiga… | ${SITE}`,
    description:
      'Classements à jour, forme récente et meilleurs buteurs de la Ligue 1, Premier League, LaLiga, Serie A, Bundesliga et Ligue des champions.',
  },
  '/pronos': {
    title: `Pronos foot entre amis | ${SITE}`,
    description: 'Pronostiquez les matchs avec vos amis et posez vos questions foot à l’assistant.',
  },
  '/equipe': {
    title: `Fiches équipes et joueurs — calendrier, résultats, stats | ${SITE}`,
    description:
      'Cherchez une équipe ou un joueur : matchs de la saison, résultats, classement, effectif et stats détaillées des joueurs.',
  },
  '/mentions-legales': { title: `Mentions légales | ${SITE}`, description: 'Mentions légales de StatFootix.' },
}

function setMetaDescription(text) {
  const el = document.querySelector('meta[name="description"]')
  if (el) el.setAttribute('content', text)
}

export function useRouteMeta() {
  const { pathname } = useLocation()
  useEffect(() => {
    // Page de match dont le titre précis est déjà posé par useMatchSeo (effet de la page, exécuté
    // avant celui-ci) : on n'y touche pas.
    if (
      (pathname.startsWith('/live/') ||
        pathname.startsWith('/match/') ||
        pathname.startsWith('/equipe/') ||
        pathname.startsWith('/joueur/')) &&
      document.head.querySelector('link[rel="canonical"]')
    )
      return
    const page = PAGES[pathname] ?? (pathname.startsWith('/live/') || pathname.startsWith('/match/') ? null : DEFAULT)
    // Pages de match : leur titre exact (équipes) est posé par la page elle-même si elle le souhaite ;
    // ici, un titre générique.
    const meta = page ?? { title: `Match en direct et stats | ${SITE}`, description: DEFAULT.description }
    document.title = meta.title
    setMetaDescription(meta.description)
  }, [pathname])
}

// ── Pages de match (27/12, demande utilisateur : être trouvé sur Google match par match) ──────────
// Titre, description, adresse de référence et données structurées (schema.org SportsEvent) propres
// à chaque match, posés dès que la page connaît le match. Google exécute le JavaScript des pages : il
// lit ces valeurs comme si elles étaient dans le HTML. La liste des matchs à venir lui est fournie
// par /sitemap.xml (api/espn.js, mode sitemap).
const ORIGIN = 'https://statfootix.vercel.app'
const teamName = t => translateTeam(t?.shortName || t?.name || '')

function frDay(utcDate) {
  const d = new Date(utcDate)
  if (Number.isNaN(d.getTime())) return ''
  const day = d.toLocaleDateString('fr-FR', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    timeZone: 'Europe/Paris',
  })
  const hour = d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Paris' })
  return `${day} à ${hour}`
}

// En quittant une page de match/équipe : plus d'adresse de référence, et titre/adresse de partage
// remis à ceux de l'accueil (index.html).
function resetShareTags() {
  document.head.querySelector('link[rel="canonical"]')?.remove()
  document.head.querySelector('meta[property="og:title"]')?.setAttribute('content', DEFAULT.title)
  document.head.querySelector('meta[property="og:url"]')?.setAttribute('content', ORIGIN + '/')
}

function setTag(selector, create, attrs) {
  let el = document.head.querySelector(selector)
  if (!el) {
    el = create()
    document.head.appendChild(el)
  }
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v)
  return el
}

/** Textes de référencement d'un match (pure, testée). `live` : la page de direct. */
export function matchSeo(match, { live = false } = {}) {
  const home = teamName(match?.homeTeam)
  const away = teamName(match?.awayTeam)
  if (!home || !away) return null
  const comp = compForMatch(match)?.name || match?.competition?.name || ''
  const when = frDay(match?.utcDate)
  const sh = match?.score?.fullTime?.home
  const sa = match?.score?.fullTime?.away
  const hasScore = Number.isInteger(sh) && Number.isInteger(sa)
  const finished = match?.status === 'FINISHED' && hasScore
  const inComp = comp ? ` (${comp})` : ''
  if (finished) {
    return {
      title: `${home} ${sh}-${sa} ${away} : résumé, buteurs et stats | ${SITE}`,
      description: `${home} – ${away}${inComp}, ${when} : score final ${sh}-${sa}, buteurs, cartons, compositions et statistiques du match.`,
    }
  }
  if (live) {
    return {
      title: `${home} – ${away} en direct : score live, buteurs | ${SITE}`,
      description: `Suivez ${home} – ${away}${inComp} en direct : score, minute, buteurs, cartons, compositions et statistiques.`,
    }
  }
  return {
    title: `${home} – ${away} : compos, cotes et score en direct | ${SITE}`,
    description: `${home} – ${away}${inComp}, ${when} : compositions probables, forme des équipes, classement, cotes et score en direct.`,
  }
}

export function useMatchSeo(match, { live = false } = {}) {
  const key = match ? `${match.id}|${match.status}|${match.score?.fullTime?.home}|${match.score?.fullTime?.away}` : ''
  useEffect(() => {
    if (!match) return
    const seo = matchSeo(match, { live })
    if (!seo) return
    document.title = seo.title
    setMetaDescription(seo.description)
    const url = ORIGIN + window.location.pathname
    setTag('link[rel="canonical"]', () => document.createElement('link'), { rel: 'canonical', href: url })
    setTag('meta[property="og:title"]', () => document.createElement('meta'), {
      property: 'og:title',
      content: seo.title,
    })
    setTag('meta[property="og:url"]', () => document.createElement('meta'), { property: 'og:url', content: url })
    const ld = {
      '@context': 'https://schema.org',
      '@type': 'SportsEvent',
      name: `${teamName(match.homeTeam)} – ${teamName(match.awayTeam)}`,
      sport: 'Football',
      startDate: match.utcDate,
      url,
      homeTeam: { '@type': 'SportsTeam', name: teamName(match.homeTeam) },
      awayTeam: { '@type': 'SportsTeam', name: teamName(match.awayTeam) },
      competitor: [
        { '@type': 'SportsTeam', name: teamName(match.homeTeam) },
        { '@type': 'SportsTeam', name: teamName(match.awayTeam) },
      ],
      eventStatus: 'https://schema.org/EventScheduled',
    }
    // Lieu seulement s'il est connu (jamais inventé).
    const venue = typeof match.venue === 'string' ? match.venue : match.venue?.name
    if (venue) ld.location = { '@type': 'Place', name: venue }
    const el = setTag(
      'script#sf-match-ld',
      () => {
        const s = document.createElement('script')
        s.id = 'sf-match-ld'
        return s
      },
      { type: 'application/ld+json' },
    )
    el.textContent = JSON.stringify(ld)
    return () => {
      // En quittant la page de match : plus de données de match ni d'adresse de référence périmées.
      document.getElementById('sf-match-ld')?.remove()
      resetShareTags()
    }
  }, [key, live]) // eslint-disable-line react-hooks/exhaustive-deps
}

// ── Fiches équipe (28/12, demande utilisateur : une page par équipe pour Google) ─────────────────
/** Textes de référencement d'une fiche équipe (pure, testée). */
export function teamSeo(team) {
  const name = team?.displayName
  if (!name) return null
  return {
    title: `${name} : calendrier, résultats et classement | ${SITE}`,
    description: `${name} : prochains matchs, résultats de la saison, forme récente, classement et buteurs, toutes compétitions confondues.`,
  }
}

export function useTeamSeo(team) {
  const name = team?.displayName ?? ''
  useEffect(() => {
    const seo = teamSeo(team)
    if (!seo) return
    document.title = seo.title
    setMetaDescription(seo.description)
    const url = ORIGIN + window.location.pathname
    setTag('link[rel="canonical"]', () => document.createElement('link'), { rel: 'canonical', href: url })
    setTag('meta[property="og:title"]', () => document.createElement('meta'), {
      property: 'og:title',
      content: seo.title,
    })
    setTag('meta[property="og:url"]', () => document.createElement('meta'), { property: 'og:url', content: url })
    const ld = { '@context': 'https://schema.org', '@type': 'SportsTeam', name, sport: 'Football', url }
    // Blason seulement si c'est une vraie adresse web.
    if (typeof team.crest === 'string' && /^https:\/\//.test(team.crest)) ld.logo = team.crest
    const el = setTag(
      'script#sf-team-ld',
      () => {
        const s = document.createElement('script')
        s.id = 'sf-team-ld'
        return s
      },
      { type: 'application/ld+json' },
    )
    el.textContent = JSON.stringify(ld)
    return () => {
      document.getElementById('sf-team-ld')?.remove()
      resetShareTags()
    }
  }, [name]) // eslint-disable-line react-hooks/exhaustive-deps
}

// ── Fiches joueurs (29/12) ───────────────────────────────────────────────────────────────────────
const POS_SEO = { G: 'gardien', D: 'défenseur', M: 'milieu', F: 'attaquant' }
/** Textes de référencement d'une fiche joueur (pure, testée). */
export function playerSeo(p) {
  if (!p?.name) return null
  const club = p.team?.name ? ` (${p.team.name})` : ''
  const season = p.season ? ` ${p.season}` : ''
  return {
    title: `${p.name} : stats${season}, buts et passes | ${SITE}`,
    description: `${p.name}${club}${p.pos ? `, ${POS_SEO[p.pos]}` : ''} : matchs, buts, passes décisives, pourcentage de passes réussies, duels et stats détaillées de la saison${season}.`,
  }
}

export function usePlayerSeo(p) {
  const key = p ? `${p.id}|${p.name}` : ''
  useEffect(() => {
    const seo = playerSeo(p)
    if (!seo) return
    document.title = seo.title
    setMetaDescription(seo.description)
    const url = ORIGIN + window.location.pathname
    setTag('link[rel="canonical"]', () => document.createElement('link'), { rel: 'canonical', href: url })
    setTag('meta[property="og:title"]', () => document.createElement('meta'), {
      property: 'og:title',
      content: seo.title,
    })
    setTag('meta[property="og:url"]', () => document.createElement('meta'), { property: 'og:url', content: url })
    const ld = { '@context': 'https://schema.org', '@type': 'Person', name: p.name, url }
    if (p.team?.name) ld.affiliation = { '@type': 'SportsTeam', name: p.team.name }
    if (p.nat) ld.nationality = p.nat
    const el = setTag(
      'script#sf-player-ld',
      () => {
        const s = document.createElement('script')
        s.id = 'sf-player-ld'
        return s
      },
      { type: 'application/ld+json' },
    )
    el.textContent = JSON.stringify(ld)
    return () => {
      document.getElementById('sf-player-ld')?.remove()
      resetShareTags()
    }
  }, [key]) // eslint-disable-line react-hooks/exhaustive-deps
}
