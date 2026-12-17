// Bloc de championnat REPLIÉ par défaut (17/12, demande utilisateur, Direct et Programme sur
// ordinateur) : on voit tous les championnats du jour d'un coup d'œil, chacun avec son affiche
// (featuredFirst) ; flèche de l'en-tête + bouton visible en bas pour tout déplier.
import { useState } from 'react'
import { Cocoon } from '../hub/Cocoon'
import { featuredFirst } from '../utils/featuredMatch'

export function DkFoldCocoon({ group, count, render }) {
  const [open, setOpen] = useState(false)
  const ordered = featuredFirst(group.matches)
  const rest = ordered.length - 1
  // Déplié (17/12, demande utilisateur) : tous les matchs dans l'ordre du coup d'envoi.
  const byKickoff = [...group.matches].sort((a, b) => new Date(a.utcDate) - new Date(b.utcDate))
  return (
    <Cocoon group={group} count={count} open={open} onToggle={() => setOpen(o => !o)} alwaysBody>
      {render(open ? byKickoff : ordered.slice(0, 1))}
      {rest > 0 && (
        <button type="button" className="dk-fold" onClick={() => setOpen(o => !o)} aria-expanded={open}>
          {open ? 'Réduire' : `Voir les ${rest} autre${rest > 1 ? 's' : ''} match${rest > 1 ? 's' : ''}`}
          <span className={'dk-fold__arrow' + (open ? ' is-open' : '')} aria-hidden="true">
            ›
          </span>
        </button>
      )}
    </Cocoon>
  )
}
