// Page Programme — version ORDINATEUR (≥ 1025 px), même cadre que Résultats (maquette validée
// le 12/12) : « Tous » = les matchs à venir de toutes les compétitions, le jour le plus proche en
// haut, un bloc repliable par championnat ; un championnat = « Par jour » ou « Par journée ».
// Poules (CdM/Euro) et Tableau (phase finale, coupes) gardent la vue existante de Match.jsx.
// Toute la logique (données, filtres « à venir », journées, recherche) reste dans Match.jsx.
import { useMemo, useState } from 'react'
import CompFamilyMenu from '../components/CompFamilyMenu'
import { COMPETITIONS } from '../data/competitions'
import { useUpcomingMatchesAllComps, useUpcomingCupMatches } from '../hooks/useMatchs'
import { DkDayList } from './DkDayList'
import { DkDayPager } from './DkDayNav'
import { DkListShell, DkSeg } from './DkListShell'
import { groupByLocalDay } from './dayGroups'
import './desktop.css'

// Même liste (et donc même cache, aucune requête en plus) que l'Accueil.
const ALL_COMP_IDS = COMPETITIONS.map(c => c.id)
const WORDS = ['match à venir', 'matchs à venir']

function TousDays({ keep, renderCard, searching, dayKey, setDayKey }) {
  const { matches, loading } = useUpcomingMatchesAllComps(ALL_COMP_IDS, 30)
  // + coupes nationales (Copa del Rey…), absentes des championnats (17/12).
  const { matches: cups } = useUpcomingCupMatches()
  const days = useMemo(() => {
    const seen = new Set()
    const all = [...(matches ?? []), ...cups].filter(m => (seen.has(m.id) ? false : seen.add(m.id)))
    return groupByLocalDay(all.filter(keep), 'asc')
  }, [matches, cups, keep])
  if (loading && days.length === 0) return <p className="dk-list__state">Chargement…</p>
  if (days.length === 0)
    return (
      <p className="dk-list__state">
        {searching ? 'Aucun match à venir ne correspond à cette recherche.' : 'Aucun match à venir pour le moment.'}
      </p>
    )
  // Recherche : tous les jours qui correspondent ; sinon un jour à la fois (13/12).
  if (searching) return <DkDayList days={days} byComp fold renderCard={renderCard} countWord={WORDS} />
  return (
    <DkDayPager days={days} byComp fold renderCard={renderCard} countWord={WORDS} value={dayKey} onChange={setDayKey} />
  )
}

const roundDate = ms => {
  const t = ms.map(m => new Date(m.utcDate).getTime()).filter(Number.isFinite)
  return t.length
    ? new Date(Math.min(...t)).toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short' })
    : null
}

export function ProgrammeDesktop({
  comps,
  pickedComp,
  allMode,
  onAll,
  onPick,
  family,
  famActive,
  onPickFamily,
  compName,
  mode,
  options,
  setMode,
  search,
  onSearch,
  keepAll,
  loading,
  error,
  matches,
  round,
  emptyMessage,
  renderCard,
  listKey,
}) {
  const days = useMemo(() => groupByLocalDay(matches, 'asc'), [matches])
  const searching = !!search.trim()
  // Jour choisi, gardé ici pour survivre à une recherche (relecture 13/12).
  const [dayKey, setDayKey] = useState(null)

  let body
  if (allMode)
    body = (
      <TousDays keep={keepAll} renderCard={renderCard} searching={searching} dayKey={dayKey} setDayKey={setDayKey} />
    )
  else if (loading && matches.length === 0) body = <p className="dk-list__state">Chargement…</p>
  else if (error && matches.length === 0) body = <p className="dk-list__state dk-list__state--err">{error}</p>
  else if (matches.length === 0)
    body = (
      <p className="dk-list__state">
        {searching ? `Aucun match à venir ne correspond à « ${search} ».` : emptyMessage}
      </p>
    )
  else if (mode === 'journee' && !searching && round?.matches?.length)
    body = (
      <section className="dk-day">
        <div className="dk-round">
          <button type="button" onClick={round.prev} disabled={!round.canPrev} aria-label="Journée précédente">
            ‹
          </button>
          <span>
            <b>{round.label}</b>
            {roundDate(round.matches) && <small>{roundDate(round.matches)}</small>}
          </span>
          <button type="button" onClick={round.next} disabled={!round.canNext} aria-label="Journée suivante">
            ›
          </button>
        </div>
        <div className="dk-cards">{round.matches.map(renderCard)}</div>
      </section>
    )
  else if (searching) body = <DkDayList key={listKey} days={days} renderCard={renderCard} countWord={WORDS} />
  else
    body = (
      <DkDayPager
        key={listKey}
        days={days}
        renderCard={renderCard}
        countWord={WORDS}
        value={dayKey}
        onChange={setDayKey}
      />
    )

  return (
    <DkListShell
      srTitle="Programme"
      comps={comps}
      pickedComp={pickedComp}
      allActive={allMode}
      onAll={onAll}
      onPick={onPick}
      search={search}
      onSearch={onSearch}
      controls={
        !allMode && (
          <>
            {family.length > 0 && (
              <CompFamilyMenu
                family={family}
                active={famActive}
                onPick={onPickFamily}
                fallbackName={compName}
                variant="desktop"
              />
            )}
            <DkSeg value={searching ? 'jour' : mode} options={options} onChange={setMode} label="Affichage" />
          </>
        )
      }
    >
      {body}
    </DkListShell>
  )
}
