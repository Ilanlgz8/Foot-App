// Liste de matchs par jour (ordinateur) — Résultats et Programme. Chaque jour : titre + nombre
// de matchs ; dans un jour, `byComp` sépare les championnats dans des blocs colorés repliables
// (Cocoon, comme sur mobile et sur l'Accueil). Les cartes sont celles du mobile (renderCard).
import { useState } from 'react'
import { Cocoon } from '../hub/Cocoon'
import { groupMatchesByCompetition } from '../utils/competitionGroups'

// words = [singulier, pluriel], ex. ['match terminé', 'matchs terminés']
const plural = (n, [one, many]) => `${n} ${n > 1 ? many : one}`

export function DkDayList({ days, byComp = false, renderCard, countWord = ['match', 'matchs'], step = 4 }) {
  const [shown, setShown] = useState(step)
  // Blocs repliés (clé jour|championnat) — tout est ouvert par défaut.
  const [closed, setClosed] = useState(() => new Set())
  const toggle = key =>
    setClosed(prev => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })

  return (
    <div className="dk-days">
      {days.slice(0, shown).map(day => (
        <section key={day.key} className="dk-day">
          <header className="dk-day__head">
            <h2>{day.text}</h2>
            {/* « Aujourd'hui » retiré à côté de la date (13/12, demande utilisateur) : déjà sur chaque carte. */}
            {day.rel && day.rel !== "Aujourd'hui" && <span className="dk-day__rel">{day.rel}</span>}
            <span className="dk-day__count">{plural(day.matches.length, countWord)}</span>
          </header>
          {byComp ? (
            groupMatchesByCompetition(day.matches).map(g => {
              const key = `${day.key}|${g.key}`
              return (
                <Cocoon
                  key={key}
                  group={g}
                  count={plural(g.matches.length, ['match', 'matchs'])}
                  open={!closed.has(key)}
                  onToggle={() => toggle(key)}
                >
                  <div className="dk-cards">{g.matches.map(renderCard)}</div>
                </Cocoon>
              )
            })
          ) : (
            <div className="dk-cards">{day.matches.map(renderCard)}</div>
          )}
        </section>
      ))}
      {days.length > shown && (
        <button type="button" className="dk-more" onClick={() => setShown(s => s + step)}>
          Afficher plus de jours
        </button>
      )}
    </div>
  )
}
