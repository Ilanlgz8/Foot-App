// Fond « couleur du championnat » des cartes ordinateur (16/12, demande utilisateur : « le même truc
// que sur mobile », doux en thème Sobre, vif en thème Néon). Mêmes calques que MatchPoster (classes
// poster…, utils/posterTint) : les réglages Sobre/Néon de theme-sobre.css s'appliquent donc tels quels.
// Le parent pose `matchTint(match).style` (variables CSS) dans son style et ce calque en 1er enfant.
// Styles des calques (accueil.css) : importés ici, sinon une page de match ouverte directement (sans
// passer par l'Accueil) n'aurait pas de couleur.
import '../accueil.css'

export function DkTintBg({ tint, className = '' }) {
  return (
    <span className={`dk-tintBg ${className} ${tint.cls}`} aria-hidden="true">
      <span className="poster__bg poster__bg--gradient" />
      <span className="poster__bg poster__bg--gradientAlt" />
      <span className="poster__bg poster__bg--gradientTri" />
      <span className="poster__overlay" />
    </span>
  )
}
