// Onglet « En direct » (route /live) — version ORDINATEUR (≥ 1025 px), maquette validée le 12/12.
// Mêmes données que Live.jsx (liste du direct, programme du jour, flèches de jour) : seul
// l'affichage change. À gauche : En direct (avec le nombre de matchs), Tous les matchs, Terminés
// et les compétitions ; au centre : les cartes ; à droite : le fil du direct (buts + rouges).
import { useState } from 'react'
import { groupMatchesByCompetition } from '../utils/competitionGroups'
import { isCardLive } from '../utils/matchUtils'
import { DkFoldCocoon } from './DkFoldCocoon'
import { DkMatchItem } from './DkMatch'
import { DkLiveCard } from './DkLiveCard'
import { DkDayNav } from './DkDayNav'
import { dayLabel, localDayKey } from './dayGroups'
import { DkCompLogo } from './DkCompLogo'
import { buildLiveFeed } from './liveFeed'
import { teamLabel } from './dkUtils'
import './glassFx'
import './desktop.css'

const plural = (n, w) => `${n} ${w}${n > 1 ? 's' : ''}`
const todayLong = () => new Date().toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' })

function Rail({ activeTab, onTab, liveCount, groups, compFilter, setCompFilter, onResults }) {
  return (
    <aside className="dk-rail">
      <button
        type="button"
        className={`dk-rail__live${activeTab === 'live' ? ' is-on' : ''}`}
        onClick={() => onTab('live')}
      >
        <span className="dk-livedot" aria-hidden="true" />
        <span className="dk-rail__label">En direct</span>
        {liveCount > 0 && <span className="dk-rail__count">{liveCount}</span>}
      </button>
      <button
        type="button"
        className={`dk-rail__item${activeTab === 'prog' ? ' is-on' : ''}`}
        onClick={() => onTab('prog')}
      >
        Tous les matchs
      </button>
      <button type="button" className="dk-rail__item" onClick={onResults}>
        Terminés
      </button>
      {groups.length > 0 && <p className="dk-rail__title">Compétitions</p>}
      {groups.map(g => (
        <button
          key={g.key}
          type="button"
          className={`dk-rail__comp${compFilter === g.key ? ' is-on' : ''}`}
          onClick={() => setCompFilter(compFilter === g.key ? null : g.key)}
        >
          {g.emblem ? (
            <DkCompLogo src={g.emblem} opaque={g.emblemOpaque} size={20} />
          ) : (
            <span className="dk-rail__sq" style={{ background: g.accent }} />
          )}
          <span className="dk-rail__label">{g.name}</span>
          <span className="dk-rail__n">{g.matches.length}</span>
        </button>
      ))}
    </aside>
  )
}

function Feed({ items, onLive }) {
  return (
    <aside className="dk-feedcol">
      <section className="dk-panel">
        <header className="dk-panel__head">
          <h2>Fil du direct</h2>
        </header>
        {items.length === 0 && <p className="dk-empty">Les buts et les cartons rouges apparaîtront ici.</p>}
        {items.map(it => {
          const team = it.side === 'home' ? it.match.homeTeam : it.match.awayTeam
          return (
            <button key={it.key} type="button" className="dk-feed" onClick={() => onLive(it.match)}>
              <span className="dk-feed__min">{it.minute}</span>
              <span className="dk-feed__crest">{team?.crest && <img src={team.crest} alt="" />}</span>
              <span className="dk-feed__txt">
                <span className="dk-feed__title">
                  {it.kind === 'red' ? (
                    <span className="dk-redcard" />
                  ) : (
                    <span className="dk-ball" aria-hidden="true">
                      ⚽
                    </span>
                  )}
                  {it.kind === 'red'
                    ? `Carton rouge · ${it.name}`
                    : `But de ${it.name}${it.ownGoal ? ' (csc)' : it.penalty ? ' (pen.)' : ''}`}
                </span>
                <span className="dk-feed__sub">
                  {teamLabel(it.match.homeTeam)} – {teamLabel(it.match.awayTeam)}
                </span>
              </span>
            </button>
          )
        })}
      </section>
    </aside>
  )
}

export function LiveDesktop({
  activeTab,
  setTab,
  live,
  progMatches,
  loading,
  espnScores,
  dayOffset,
  prevDay,
  nextDay,
  goToDay,
  onMatchClick,
  onLiveClick,
  onResults,
}) {
  const [compFilter, setCompFilter] = useState(null)
  const list = activeTab === 'live' ? live : progMatches
  const groups = groupMatchesByCompetition(list)
  // Filtre ignoré si la compétition n'a plus de match (fin du dernier match, autre jour) — relecture 12/12.
  const activeFilter = groups.some(g => g.key === compFilter) ? compFilter : null
  const shown = activeFilter ? groups.filter(g => g.key === activeFilter) : groups
  const feed = buildLiveFeed(live, espnScores)
  const dayNav = (() => {
    const d = new Date()
    d.setDate(d.getDate() + (dayOffset ?? 0))
    const { text, rel } = dayLabel(localDayKey(d))
    const title = rel === "Aujourd'hui" || rel === 'Demain' ? rel : text
    const n = shown.reduce((acc, g) => acc + g.matches.length, 0)
    const count = n ? plural(n, 'match') : null
    return { title, sub: [title === text ? null : text.toLowerCase(), count].filter(Boolean).join(' · ') }
  })()
  const changeTab = t => {
    setCompFilter(null)
    setTab(t)
  }
  const changeDay = off => {
    if (off == null) return
    setCompFilter(null)
    goToDay(off)
  }

  return (
    <div className="dk-page dk-live">
      <Rail
        activeTab={activeTab}
        onTab={changeTab}
        liveCount={live.length}
        groups={groups}
        compFilter={activeFilter}
        setCompFilter={setCompFilter}
        onResults={onResults}
      />

      <main className="dk-live__main">
        {activeTab === 'live' ? (
          <>
            <div className="dk-title">
              <h1>En direct</h1>
              <span>
                {live.length > 0 ? `${plural(live.length, 'match')} en cours · ` : ''}
                {todayLong()}
              </span>
            </div>
            {live.length === 0 ? (
              <div className="dk-panel dk-emptybox">
                <b>Aucun match en direct</b>
                <span>Reviens à l'heure du coup d'envoi pour suivre les scores en temps réel.</span>
                <button type="button" className="dk-link" onClick={() => changeTab('prog')}>
                  Voir tous les matchs →
                </button>
              </div>
            ) : (
              <div className="dk-lcgrid">
                {shown
                  .flatMap(g => g.matches)
                  .map(m => (
                    <DkLiveCard key={m.id} match={m} espn={espnScores[m.id]} onClick={onLiveClick} />
                  ))}
              </div>
            )}
          </>
        ) : (
          <>
            {/* 13/12 : plus de titre visible « Tous les matchs », sélecteur de jour (même que Programme). */}
            <h1 className="dk-sr">Tous les matchs</h1>
            <DkDayNav
              title={dayNav.title}
              sub={dayNav.sub}
              today={dayOffset === 0}
              onPrev={prevDay == null ? undefined : () => changeDay(prevDay)}
              onNext={nextDay == null ? undefined : () => changeDay(nextDay)}
            />
            {loading && progMatches.length === 0 && <div className="dk-panel dk-emptybox">Chargement des matchs…</div>}
            {!loading && progMatches.length === 0 && (
              <div className="dk-panel dk-emptybox">
                <b>{dayOffset === 0 ? "Plus de match à suivre aujourd'hui" : 'Aucun match ce jour-là'}</b>
                <span>Les matchs terminés sont dans « Résultats ».</span>
                {nextDay != null && (
                  <button type="button" className="dk-link" onClick={() => changeDay(nextDay)}>
                    Prochain jour de matchs →
                  </button>
                )}
              </div>
            )}
            {shown.map(g => (
              // 13/12 : même bloc de championnat que Programme (Cocoon), cartes de Programme dedans.
              // 17/12 : bloc replié par défaut, l'affiche en premier (DkFoldCocoon).
              <DkFoldCocoon
                key={g.key}
                group={g}
                count={plural(g.matches.length, 'match')}
                render={list => (
                  <div className="dk-tiles dk-tiles--list">
                    {list.map(m => (
                      <DkMatchItem
                        key={m.id}
                        match={m}
                        espn={espnScores[m.id]}
                        tile
                        upcomingCard
                        tinted
                        onClick={x => (isCardLive(x) ? onLiveClick(x) : onMatchClick(x))}
                      />
                    ))}
                  </div>
                )}
              />
            ))}
          </>
        )}
      </main>

      <Feed items={feed} onLive={onLiveClick} />
    </div>
  )
}
