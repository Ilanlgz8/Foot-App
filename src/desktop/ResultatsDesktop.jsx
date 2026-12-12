// Page Résultats — version ORDINATEUR (≥ 1025 px), maquette validée le 12/12 : colonne
// « Tous » + championnats ; « Tous » = les 7 derniers jours, un jour par section (le plus récent
// en haut), un bloc repliable par championnat ; un championnat = « Par jour » ou « Par journée ».
// Cartes = celles du mobile (ResultCard). Toute la logique (données, journées, recherche,
// coupes) reste dans Resultat.jsx : ce fichier ne fait que l'affichage.
import { useMemo } from 'react'
import CompFamilyMenu from '../components/CompFamilyMenu'
import { ResultCard } from '../components/ResultCard'
import { useRecentDaysMatches } from '../hooks/useTodayMatches'
import { DkDayList } from './DkDayList'
import { DkListShell, DkSeg } from './DkListShell'
import { groupByLocalDay } from './dayGroups'
import './desktop.css'

const card = m => <ResultCard key={m.id} match={m} />

function TousDays({ matchesSearch, searching }) {
  const { matches, loading } = useRecentDaysMatches(7)
  const days = useMemo(
    () =>
      groupByLocalDay(
        matches.filter(m => m.status === 'FINISHED' && matchesSearch(m)),
        'desc',
      ),
    [matches, matchesSearch],
  )
  if (loading && days.length === 0) return <p className="dk-list__state">Chargement…</p>
  if (days.length === 0)
    return (
      <p className="dk-list__state">
        {searching ? 'Aucun résultat ne correspond à cette recherche.' : 'Aucun résultat ces 7 derniers jours.'}
      </p>
    )
  return <DkDayList days={days} byComp renderCard={card} countWord={['match terminé', 'matchs terminés']} />
}

export function ResultatsDesktop({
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
  setMode,
  isWC,
  search,
  onSearch,
  matchesSearch,
  loading,
  error,
  matches,
  round,
  pouleBoard,
  emptyMessage,
  listKey,
}) {
  const days = useMemo(() => groupByLocalDay(matches, 'desc'), [matches])
  const options = [
    { value: 'jour', label: 'Par jour' },
    { value: 'journee', label: 'Par journée' },
    ...(isWC ? [{ value: 'poule', label: 'Par poule' }] : []),
  ]
  const searching = !!search.trim()

  let body
  if (allMode) body = <TousDays matchesSearch={matchesSearch} searching={searching} />
  else if (loading && matches.length === 0) body = <p className="dk-list__state">Chargement…</p>
  else if (error && matches.length === 0) body = <p className="dk-list__state dk-list__state--err">{error}</p>
  else if (mode === 'poule' && pouleBoard) body = pouleBoard
  else if (matches.length === 0)
    body = searching ? (
      <p className="dk-list__state">Aucun résultat ne correspond à « {search} ».</p>
    ) : (
      <div className="dk-list__state">{emptyMessage}</div>
    )
  else if (mode === 'journee' && !searching && round)
    body = (
      <section className="dk-day">
        <div className="dk-round">
          <button type="button" onClick={round.older} disabled={!round.canOlder} aria-label="Journée précédente">
            ‹
          </button>
          <span>
            <b>{round.label}</b>
            {round.date && <small>{round.date}</small>}
          </span>
          <button type="button" onClick={round.newer} disabled={!round.canNewer} aria-label="Journée suivante">
            ›
          </button>
        </div>
        <div className="dk-cards">{round.matches.map(card)}</div>
      </section>
    )
  else body = <DkDayList key={listKey} days={days} renderCard={card} countWord={['match terminé', 'matchs terminés']} />

  return (
    <DkListShell
      title="Résultats"
      subtitle={allMode ? 'Tous les championnats · 7 derniers jours' : compName}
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
            <DkSeg value={mode} options={options} onChange={setMode} label="Affichage" />
          </>
        )
      }
    >
      {body}
    </DkListShell>
  )
}
