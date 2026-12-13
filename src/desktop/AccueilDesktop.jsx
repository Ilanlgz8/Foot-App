// Accueil — version ORDINATEUR (≥ 1025 px), maquette « StatFootix 2027 » validée le 12/12.
// Rendu seulement quand Accueil.jsx est en mode ordinateur : le mobile garde sa page inchangée.
// Toutes les données (matchs, direct, résultats, actus) viennent d'Accueil.jsx, déjà calculées :
// cette vue ne fait aucune requête en plus, sauf le classement (DkMiniTable / rang du Match du jour),
// lu dans le MÊME cache que la page Classement (useStandings) — décision utilisateur 12/12.
//
// Disposition : colonne principale (Match du jour, Matchs du jour) + colonne de droite
// (En direct, Résultats récents), puis Actualités sur toute la largeur.
import { useState } from 'react'
import { groupMatchesByCompetition } from '../utils/competitionGroups'
import { isCardLive } from '../utils/matchUtils'
import { NewsCarousel } from '../accueil/NewsCarousel'
import { DkMatchItem, DkLiveRow } from './DkMatch'
import { DkMatchDuJour } from './DkMatchDuJour'
import { DkMiniTable } from './DkStandings'
import { Cocoon } from '../hub/Cocoon'
import { ResultCard } from '../components/ResultCard'
import './desktop.css'

const plural = (n, w) => `${n} ${w}${n > 1 ? 's' : ''}`
const SHOWN = 2

export function AccueilDesktop({
  banner,
  matchDuJour,
  espnScores,
  liveMatches,
  dayMatches,
  dayLoading,
  dayTitle,
  emptyText,
  results,
  resultsLoading,
  news,
  newsLoading,
  newsError,
  onMatch,
  onLive,
  onOpenMatch,
  onSeeAllMatches,
  onSeeAllResults,
  onSeeAllLive,
  formMapByComp,
  matchesByComp,
  onOpenStandings,
}) {
  const [openKeys, setOpenKeys] = useState(() => new Set())
  const toggle = key =>
    setOpenKeys(prev => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  const groups = groupMatchesByCompetition(dayMatches)
  const liveCount = dayMatches.filter(isCardLive).length
  const recent = [...results].sort((a, b) => new Date(b.utcDate) - new Date(a.utcDate)).slice(0, 6)

  return (
    <div className="dk-page">
      {banner}
      <div className="dk-grid">
        <div className="dk-col">
          {matchDuJour && (
            <DkMatchDuJour
              match={matchDuJour}
              espn={espnScores[matchDuJour.id]}
              onClick={() => onOpenMatch(matchDuJour)}
            />
          )}

          <section className="dk-panel">
            <header className="dk-panel__head">
              <h2>{dayTitle}</h2>
              {dayMatches.length > 0 && (
                <span className="dk-panel__meta">
                  {plural(dayMatches.length, 'match')}
                  {liveCount > 0 ? ` · ${liveCount} en direct` : ''}
                </span>
              )}
              <button type="button" className="dk-link" onClick={onSeeAllMatches}>
                Tout le programme
              </button>
            </header>
            {dayLoading && dayMatches.length === 0 && <p className="dk-empty">Chargement des matchs…</p>}
            {!dayLoading && dayMatches.length === 0 && <p className="dk-empty">{emptyText}</p>}
            {/* Un bloc coloré par championnat, comme sur mobile (Cocoon) — 12/12 */}
            {groups.map(g => {
              // 12/12 : 2 matchs par championnat (ceux en direct d'abord), le reste via « Voir les N
              // matchs » ou la flèche de l'en-tête — comme le cocon repliable du mobile.
              const isOpen = openKeys.has(g.key)
              const sorted = [...g.matches.filter(m => isCardLive(m)), ...g.matches.filter(m => !isCardLive(m))]
              const shown = isOpen ? sorted : sorted.slice(0, SHOWN)
              const more = g.matches.length - SHOWN
              return (
                <Cocoon
                  key={g.key}
                  group={g}
                  count={plural(g.matches.length, 'match')}
                  open={isOpen}
                  alwaysBody
                  onToggle={more > 0 ? () => toggle(g.key) : undefined}
                >
                  {/* 13/12 : replié = 2 matchs côte à côte ; déplié (plus de 2 matchs) = 1 match par ligne,
                      comme la page Programme. */}
                  <div className={isOpen && more > 0 ? 'dk-tiles dk-tiles--list' : 'dk-tiles'}>
                    {shown.map(m => (
                      <DkMatchItem
                        key={m.id}
                        match={m}
                        espn={espnScores[m.id]}
                        tile
                        form
                        upcomingCard
                        formMap={formMapByComp?.[m.competition?.code] ?? null}
                        compMatches={matchesByComp?.[m.competition?.code] ?? null}
                        onClick={x => (isCardLive(x) ? onLive(x) : onMatch(x))}
                      />
                    ))}
                  </div>
                  {more > 0 && (
                    <button type="button" className="dk-more dk-more--cocoon" onClick={() => toggle(g.key)}>
                      {isOpen ? 'Réduire' : `Voir les ${g.matches.length} matchs`}
                    </button>
                  )}
                </Cocoon>
              )
            })}
          </section>
        </div>

        <div className="dk-col dk-col--side">
          {liveMatches.length > 0 && (
            <section className="dk-panel">
              <header className="dk-panel__head">
                <span className="dk-livedot" aria-hidden="true" />
                <h2>En direct</h2>
                <button type="button" className="dk-link" onClick={onSeeAllLive}>
                  Tout voir
                </button>
              </header>
              {liveMatches.map(m => (
                <DkLiveRow key={m.id} match={m} espn={espnScores[m.id]} onClick={onLive} />
              ))}
            </section>
          )}

          <section className="dk-panel">
            <header className="dk-panel__head">
              <h2>Résultats récents</h2>
              <button type="button" className="dk-link" onClick={onSeeAllResults}>
                Tous
              </button>
            </header>
            {resultsLoading && recent.length === 0 && <p className="dk-empty">Chargement…</p>}
            {!resultsLoading && recent.length === 0 && <p className="dk-empty">Aucun résultat récent.</p>}
            {/* 12/12 : mêmes cartes que sur mobile (ResultCard, badge championnat) */}
            <div className="dk-recent">
              {recent.map(m => (
                <ResultCard key={m.id} match={m} showComp />
              ))}
            </div>
          </section>

          <DkMiniTable
            comp="FL1"
            title="Ligue 1"
            formMap={formMapByComp?.FL1 ?? null}
            compMatches={matchesByComp?.FL1 ?? null}
            onOpen={onOpenStandings}
          />
        </div>
      </div>

      <div className="dk-news">
        <NewsCarousel news={news} loading={newsLoading} error={newsError} perPage={3} />
      </div>
    </div>
  )
}
