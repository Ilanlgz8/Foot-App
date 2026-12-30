// Nom d'équipe cliquable vers sa fiche (30/12, demande utilisateur) : classements et en-têtes des
// pages de match. Adresse = même clé que la page Fiches (teamIdentityKey) → fiche trouvée du
// premier coup. Sans lien (rendu tel quel) si la compétition n'a pas de fiches (TEAM_PAGE_COMPS).
// `className` : posée sur le lien (ou sur un <span> sans lien) quand l'élément est une cellule de grille.
// stopPropagation : une ligne ou un bloc cliquable autour ne doit pas réagir en plus.
import { Link } from 'react-router-dom'
import { teamIdentityKey } from '../utils/teamSearch'
import { slugFromKey, TEAM_PAGE_COMPS } from '../utils/teamSlug'

export function teamHref(team) {
  const key = team ? teamIdentityKey(team) : ''
  return key ? `/equipe/${slugFromKey(key)}` : null
}

export default function TeamLink({ team, comp, className = '', children }) {
  const href = comp && TEAM_PAGE_COMPS.has(comp) ? teamHref(team) : null
  // Sans fiche : même élément sans lien (className gardée pour les grilles qui en dépendent).
  if (!href) return className ? <span className={className}>{children}</span> : children
  return (
    <Link to={href} className={`teamLink ${className}`.trim()} onClick={e => e.stopPropagation()}>
      {children}
    </Link>
  )
}
