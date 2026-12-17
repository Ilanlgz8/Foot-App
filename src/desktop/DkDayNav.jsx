// Sélecteur de jour (ordinateur, 13/12, demande utilisateur) : « Aujourd'hui » + date et nombre de
// matchs, flèches jour précédent / jour suivant. Partagé par Programme et Direct > Tous les matchs.
// DkDayPager : un seul jour affiché à la fois parmi `days` (groupByLocalDay), flèches = jour de
// matchs précédent / suivant (jamais un jour vide).
import { useState } from 'react'
import { DkDayList } from './DkDayList'
import { pickDay } from './dayGroups'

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
      <div className="dk-dnav__mid" aria-live="polite">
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

// Jour retenu : `value`/`onChange` si le parent garde le choix (Programme : survit à une recherche),
// sinon état local. Si le jour retenu n'a plus de match (liste rafraîchie, autre filtre), on prend
// le jour de matchs suivant le plus proche — jamais un saut silencieux au premier jour (relecture 13/12).
export function DkDayPager({ days, byComp = false, fold = false, renderCard, countWord, value, onChange }) {
  const [localKey, setLocalKey] = useState(null)
  const key = value !== undefined ? value : localKey
  const setKey = onChange ?? setLocalKey
  if (!days.length) return null
  const idx = pickDay(days, key)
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
      <DkDayList
        key={day.key}
        days={[day]}
        byComp={byComp}
        fold={fold}
        renderCard={renderCard}
        countWord={countWord}
        hideHead
      />
    </>
  )
}
