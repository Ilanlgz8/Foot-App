// Sélecteur Programme | Résultats (04/12) : l'onglet « Matchs » de la barre du bas regroupe les
// 2 pages. Mobile uniquement (le menu du haut sur ordinateur a déjà les 2 liens). Même style que
// « En direct | Tous les matchs » de la page Direct (.hubSeg, hub.css).
import { NavLink } from 'react-router-dom'
import '../hub/hub.css'

export default function MatchsSwitch() {
  const cls = ({ isActive }) => (isActive ? 'is-on' : '')
  return (
    <nav className="hubSeg matchsSwitch" aria-label="Programme ou résultats">
      <NavLink to="/matchs" className={cls}>
        Programme
      </NavLink>
      <NavLink to="/resultats" className={cls}>
        Résultats
      </NavLink>
    </nav>
  )
}
