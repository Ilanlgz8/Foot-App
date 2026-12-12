// Logo de compétition, rendu comme sur mobile (12/12) : posé tel quel, hauteur fixe, largeur
// naturelle (les logos larges comme LaLiga ne sont plus écrasés dans un carré), et coins arrondis
// pour les logos à fond plein (tuiles Bundesliga, Premier League, Serie A…).
import { cleanEmblem, compEmblem, compEmblemOpaque, isLigue1Clean } from './dkUtils'

export function DkCompLogo({ match = null, src = null, opaque = null, size = 22 }) {
  const img = match ? compEmblem(match) : cleanEmblem(src)
  if (!img) return null
  const isOpaque = match ? compEmblemOpaque(match) : !!opaque && !isLigue1Clean(img)
  return (
    <img
      className="dk-clogo"
      data-opaque={isOpaque ? '1' : undefined}
      src={img}
      alt=""
      style={{ height: size, maxWidth: Math.round(size * 1.8) }}
      onError={e => (e.currentTarget.style.display = 'none')}
    />
  )
}
