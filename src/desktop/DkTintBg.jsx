// Fond « couleur du championnat » des cartes ordinateur (16/12, demande utilisateur : comme les cartes
// du mobile, identité de StatFootix). Mêmes calques que MatchPoster (classes poster…, utils/posterTint) ;
// le parent pose `matchTint(match).style` (utils/posterTint) dans son style (variables CSS) et ce calque en 1er enfant.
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
