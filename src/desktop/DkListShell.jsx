// Cadre des pages Résultats et Programme sur ordinateur (maquette validée le 12/12) :
// colonne de gauche « Tous » + championnats, en-tête (titre, affichage, recherche), contenu.
import { DkCompLogo } from './DkCompLogo'
import './glassFx'

export function DkSeg({ value, options, onChange, label }) {
  return (
    <div className="dk-seg" role="group" aria-label={label}>
      {options.map(o => (
        <button
          key={o.value}
          type="button"
          className={'dk-seg__btn' + (o.value === value ? ' is-on' : '')}
          aria-pressed={o.value === value}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

export function DkListShell({
  title,
  srTitle,
  subtitle,
  comps,
  pickedComp,
  allActive,
  onAll,
  onPick,
  controls,
  search,
  onSearch,
  searchPlaceholder = 'PSG, Lens, Real…',
  children,
}) {
  return (
    <div className="dk-page dk-list">
      <aside className="dk-list__side" aria-label="Compétitions">
        {onAll && (
          <button type="button" className={'dk-list__item' + (allActive ? ' is-on' : '')} onClick={onAll}>
            <span className="dk-list__logo dk-list__all" aria-hidden="true">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <rect x="4" y="4" width="6.5" height="6.5" rx="1.5" />
                <rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5" />
                <rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5" />
                <rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5" />
              </svg>
            </span>
            <span>Tous</span>
          </button>
        )}
        <p className="dk-list__lbl">Championnats</p>
        {comps.map(c => {
          return (
            <button
              key={c.id}
              type="button"
              className={'dk-list__item' + (!allActive && pickedComp === c.id ? ' is-on' : '')}
              onClick={() => onPick(c.id)}
            >
              <span className="dk-list__logo">
                <DkCompLogo src={c.emblem} opaque={c.emblemOpaque} size={20} />
              </span>
              <span>{c.name}</span>
            </button>
          )
        })}
      </aside>
      <main className="dk-list__main">
        <div className="dk-list__head">
          {!title && srTitle && <h1 className="dk-sr">{srTitle}</h1>}
          {title && (
            <span className="dk-list__title">
              <h1>{title}</h1>
              {subtitle && <span>{subtitle}</span>}
            </span>
          )}
          <span className="dk-list__ctrls">{controls}</span>
          <label className="dk-list__search">
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              aria-hidden="true"
            >
              <circle cx="11" cy="11" r="7" />
              <path d="M20 20l-3.5-3.5" />
            </svg>
            <span className="dk-sr">Rechercher une équipe</span>
            <input value={search} onChange={e => onSearch(e.target.value)} placeholder={searchPlaceholder} />
            {search && (
              <button type="button" onClick={() => onSearch('')} aria-label="Effacer la recherche">
                ✕
              </button>
            )}
          </label>
        </div>
        {children}
      </main>
    </div>
  )
}
