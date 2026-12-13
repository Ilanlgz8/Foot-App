// Sélecteur de jour (ordinateur, 13/12, demande utilisateur) : « Aujourd'hui » + date et nombre de
// matchs, flèches jour précédent / jour suivant. Partagé par Programme et Direct > Tous les matchs.
// DkDayPager : un seul jour affiché à la fois parmi `days` (groupByLocalDay), flèches = jour de
// matchs précédent / suivant (jamais un jour vide).
import { useState } from 'react'
import { DkDayList } from './DkDayList'

const Chevron = ({ dir }) => (
  <svg
    width="18"
    height="18"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.4"
    aria-hidden="true"
  >
    <path d={dir === 'left' ? 'M15 5l-7 7 7 7' : 'M9 5l7 7-7 7'} strokeLinecap="round" strokeLinejoin="round" />
  </svg>
)

export function DkDayNav({ title, sub, onPrev, onNext, today = false }) {
  return (
    <div className="dk-dnav" role="group" aria-label="Choix du jour">
      <button type="button" className="dk-dnav__btn" aria-label="Jour précédent" disabled={!onPrev} onClick={onPrev}>
        <Chevron dir="left" />
      </button>
      <div className="dk-dnav__mid">
        <span className={'dk-dnav__title' + (today ? ' is-today' : '')}>{title}</span>
        {sub && <span className="dk-dnav__sub">{sub}</span>}
      </div>
      <button type="button" className="dk-dnav__btn" aria-label="Jour suivant" disabled={!onNext} onClick={onNext}>
        <Chevron dir="right" />
      </button>
    </div>
  )
}

const plural = (n, [one, many]) => `${n} ${n > 1 ? many : one}`

export function DkDayPager({ days, byComp = false, renderCard, countWord }) {
  const [key, setKey] = useState(null)
  if (!days.length) return null
  const idx = Math.max(
    0,
    days.findIndex(d => d.key === key),
  )
  const day = days[idx]
  const title = day.rel === "Aujourd'hui" || day.rel === 'Demain' ? day.rel : day.text
  const sub = [title === day.text ? null : day.text.toLowerCase(), plural(day.matches.length, countWord)]
    .filter(Boolean)
    .join(' · ')
  return (
    <>
      <DkDayNav
        title={title}
        sub={sub}
        today={day.rel === "Aujourd'hui"}
        onPrev={idx > 0 ? () => setKey(days[idx - 1].key) : undefined}
        onNext={idx < days.length - 1 ? () => setKey(days[idx + 1].key) : undefined}
      />
      <DkDayList key={day.key} days={[day]} byComp={byComp} renderCard={renderCard} countWord={countWord} hideHead />
    </>
  )
}
