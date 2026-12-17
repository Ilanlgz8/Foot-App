// Accueil — version ORDINATEUR (≥ 1025 px). Refait le 16/12 d'après la maquette validée par
// l'utilisateur (« 1 ter », canvas Claude) : « qu'on voie tout sans tout voir ».
// Rendu seulement quand Accueil.jsx est en mode ordinateur : le mobile garde sa page inchangée.
// Toutes les données (matchs, direct, résultats, actus) viennent d'Accueil.jsx, déjà calculées :
// cette vue ne fait aucune requête en plus.
//
// Disposition :
//   - colonne principale : Match du jour, puis « En direct » (cartes de la page Direct, rangées par
//     compétition), puis les matchs à venir du jour (cartes de la page Programme, rangées par
//     compétition) — 4 cartes en direct et 6 à venir au plus, le reste via « Tout le direct » / « Voir tout » ; flèches de jour (17/12) ;
//   - colonne de droite : « Mon équipe » (petite carte) et « Résultats récents » (inchangés) ;
//   - Actualités en bas, sur toute la largeur (comme avant).
import { useState } from 'react'
import { groupMatchesByCompetition } from '../utils/competitionGroups'
import { isCardLive } from '../utils/matchUtils'
import { NewsCarousel } from '../accueil/NewsCarousel'
import { CompetitionHead } from '../hub/Cocoon'
import { ResultPanel } from '../accueil/ResultPanel'
import '../accueil.css'
import { DkMatchItem } from './DkMatch'
import { DkLiveCard } from './DkLiveCard'
import { DkMatchDuJour } from './DkMatchDuJour'
import { DkMyTeam } from './DkMyTeam'
import { DkDayNav } from './DkDayNav'
import './glassFx'
import './desktop.css'

const plural = (n, w) => `${n} ${w}${n > 1 ? 's' : ''}`
const MAX_LIVE = 4 // 2 lignes de 2 cartes
const MAX_UPCOMING = 6

// Garde l'ordre des compétitions et coupe à `max` cartes au total (16/12 : les jours chargés, la
// page ne doit pas devenir un mur de cartes avant « Ce soir »).
// Répartit `max` cartes entre les compétitions, 2 par 2 (une ligne) et à tour de rôle, pour que
// CHAQUE compétition du jour apparaisse (17/12 : 6 cartes de Conférence et aucune de Coupe du Roi).
// Au moins une ligne par compétition, même si ça dépasse `max`.
function capGroups(groups, max) {
  const budget = Math.max(max, groups.length * 2)
  const counts = groups.map(() => 0)
  let used = 0
  let moved = true
  while (used < budget && moved) {
    moved = false
    groups.forEach((g, i) => {
      const add = Math.min(2, g.matches.length - counts[i], budget - used)
      if (add > 0) {
        counts[i] += add
        used += add
        moved = true
      }
    })
  }
  return groups.map((g, i) => ({ ...g, shown: g.matches.slice(0, counts[i]) })).filter(g => g.shown.length > 0)
}

// Un bloc par compétition : en-tête (logo, nom, nombre) cliquable vers la page complète.
function CompBlock({ group, count, onOpen, children }) {
  return (
    <section className="dk-hgroup" style={{ '--acc': group.accent }}>
      <button type="button" className="dk-hgroup__head" onClick={onOpen}>
        <CompetitionHead group={group} count={count} />
        <span className="dk-hgroup__chev" aria-hidden="true">
          ›
        </span>
      </button>
      {children}
    </section>
  )
}

function SectionHead({ title, meta, live = false, linkLabel, onLink }) {
  return (
    <header className="dk-hsec__head">
      {live && <span className="dk-livedot" aria-hidden="true" />}
      <h2>{title}</h2>
      {meta && <span className="dk-hsec__meta">{meta}</span>}
      <button type="button" className="dk-link" onClick={onLink}>
        {linkLabel}
      </button>
    </header>
  )
}

export function AccueilDesktop({
  favMatch,
  onOpenFav,
  matchDuJour,
  espnScores,
  liveMatches,
  dayMatches,
  dayLoading,
  dayTitle,
  isToday = true,
  onPrevDay,
  onNextDay,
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
}) {
  const live = isToday ? liveMatches : []
  const liveIds = new Set(live.map(m => m.id))
  const upcoming = dayMatches.filter(m => !isCardLive(m) && !liveIds.has(m.id))
  const liveGroups = capGroups(groupMatchesByCompetition(live), MAX_LIVE)
  const upGroups = capGroups(groupMatchesByCompetition(upcoming), MAX_UPCOMING)
  const [resultView, setResultView] = useState('chrono')

  // « Ce soir » si tout ce qui reste aujourd'hui commence à 18 h ou plus tard, sinon « Aujourd'hui ».
  const evening = upcoming.length > 0 && upcoming.every(m => new Date(m.utcDate).getHours() >= 18)
  const upTitle = isToday ? (evening ? 'Ce soir' : "Aujourd'hui") : dayTitle
  const upMeta =
    upcoming.length === 0
      ? null
      : isToday && matchDuJour
        ? `${upcoming.length} ${upcoming.length > 1 ? 'autres matchs' : 'autre match'}`
        : plural(upcoming.length, 'match')

  return (
    <div className="dk-page dk-home">
      <div className="dk-home__grid">
        <div className="dk-col">
          {matchDuJour && (
            <DkMatchDuJour
              key={matchDuJour.id}
              match={matchDuJour}
              espn={espnScores[matchDuJour.id]}
              onClick={() => onOpenMatch(matchDuJour)}
            />
          )}

          {live.length > 0 && (
            <section className="dk-hsec">
              <SectionHead
                title="En direct"
                meta={plural(live.length, 'match')}
                linkLabel="Tout le direct"
                onLink={onSeeAllLive}
              />
              {liveGroups.map(g => (
                <CompBlock key={g.key} group={g} count={`${g.matches.length} en direct`} onOpen={onSeeAllLive}>
                  <div className="dk-home__lcgrid">
                    {g.shown.map(m => (
                      <DkLiveCard key={m.id} match={m} espn={espnScores[m.id]} onClick={onLive} hideComp />
                    ))}
                  </div>
                </CompBlock>
              ))}
            </section>
          )}

          {/* Plus rien à venir mais du direct : la section disparaît (un bloc vide faisait triste),
              sauf s'il y a un autre jour où aller avec les flèches. */}
          {(upcoming.length > 0 || live.length === 0 || onNextDay || onPrevDay) && (
            <section className="dk-hsec">
              {/* 17/12 (demande utilisateur) : flèches de jour comme Programme et Direct. */}
              <DkDayNav title={upTitle} sub={upMeta} today={isToday} onPrev={onPrevDay} onNext={onNextDay} />
              {dayLoading && dayMatches.length === 0 && <p className="dk-empty">Chargement des matchs…</p>}
              {!dayLoading && upcoming.length === 0 && <p className="dk-empty">{emptyText}</p>}
              {upGroups.map(g => (
                <CompBlock key={g.key} group={g} count={plural(g.matches.length, 'match')} onOpen={onSeeAllMatches}>
                  <div className="dk-tiles">
                    {g.shown.map(m => (
                      <DkMatchItem
                        key={m.id}
                        match={m}
                        espn={espnScores[m.id]}
                        tile
                        form
                        upcomingCard
                        tinted
                        formMap={formMapByComp?.[m.competition?.code] ?? null}
                        compMatches={matchesByComp?.[m.competition?.code] ?? null}
                        onClick={x => (isCardLive(x) ? onLive(x) : onMatch(x))}
                      />
                    ))}
                  </div>
                </CompBlock>
              ))}
              {upcoming.length > 0 && (
                <button type="button" className="dk-seeAll" onClick={onSeeAllMatches}>
                  Voir tout
                  <svg
                    width="16"
                    height="16"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.6"
                    aria-hidden="true"
                  >
                    <path d="M9 5l7 7-7 7" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </button>
              )}
            </section>
          )}
        </div>

        <div className="dk-col dk-home__side">
          {favMatch && (
            <DkMyTeam
              match={favMatch.match}
              isLive={favMatch.isLive}
              espn={espnScores[favMatch.match.id]}
              onClick={onOpenFav}
            />
          )}

          {/* 17/12 (demande utilisateur) : exactement le panneau du mobile (Tous / Par compétition,
              jour par jour, mêmes cartes, « Voir tous les résultats »). */}
          <div className="accueil__dashPanel accueil__dashPanel--result dk-resultPanel">
            <div className="accueil__dashPanelHeader accueil__dashPanelHeader--withFilter">
              <h2 className="accueil__dashPanelTitle">Résultats récents</h2>
              <div className="accueil__resultHeaderRight">
                <div className="accueil__resultTabs accueil__resultTabs--header">
                  <button
                    type="button"
                    className={'accueil__resultTab' + (resultView === 'chrono' ? ' accueil__resultTab--active' : '')}
                    onClick={() => setResultView('chrono')}
                  >
                    Tous
                  </button>
                  <button
                    type="button"
                    className={'accueil__resultTab' + (resultView === 'comp' ? ' accueil__resultTab--active' : '')}
                    onClick={() => setResultView('comp')}
                  >
                    Par compétition
                  </button>
                </div>
              </div>
            </div>
            <div className="accueil__dashPanelDivider" />
            <ResultPanel
              results={results}
              loading={resultsLoading}
              view={resultView}
              limit={5}
              onSeeAll={onSeeAllResults}
            />
          </div>
        </div>
      </div>

      <div className="dk-news">
        <NewsCarousel news={news} loading={newsLoading} error={newsError} perPage={3} />
      </div>
    </div>
  )
}
