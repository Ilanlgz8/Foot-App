// Titre et description de chaque page pour les moteurs de recherche (21/12, référencement gratuit).
// L'app est une seule page HTML : sans ça, Google voyait le même titre partout.
import { useEffect } from 'react'
import { useLocation } from 'react-router-dom'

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
  '/mentions-legales': { title: `Mentions légales | ${SITE}`, description: 'Mentions légales de StatFootix.' },
}

function setMetaDescription(text) {
  const el = document.querySelector('meta[name="description"]')
  if (el) el.setAttribute('content', text)
}

export function useRouteMeta() {
  const { pathname } = useLocation()
  useEffect(() => {
    const page = PAGES[pathname] ?? (pathname.startsWith('/live/') || pathname.startsWith('/match/') ? null : DEFAULT)
    // Pages de match : leur titre exact (équipes) est posé par la page elle-même si elle le souhaite ;
    // ici, un titre générique.
    const meta = page ?? { title: `Match en direct et stats | ${SITE}`, description: DEFAULT.description }
    document.title = meta.title
    setMetaDescription(meta.description)
  }, [pathname])
}
