// Page du match en direct — version ORDINATEUR (≥ 1025 px), maquette validée le 12/12.
// Bandeau : compétition, partage, période ; minute pile au-dessus du tiret ; score bas, juste
// au-dessus des noms ; buteurs ; cotes ; frise. Puis 3 colonnes : déroulement + face-à-face |
// compositions (le terrain vertical du mobile, ComposTab) | statistiques (chiffres seuls) +
// classement. Toutes les données viennent de LiveMatchPage.jsx et des hooks partagés.
import { useMatchOdds } from '../hooks/useMatchOdds'
import { useHalftimeAnchor } from '../hooks/useHalftimeAnchor'
import { getMatchPeriod, isNationalTeamComp } from '../utils/matchUtils'
import { getBroadcaster } from '../data/broadcasters'
import { AnimatedOdd } from '../components/AnimatedOdd'
import { NO_STANDINGS_COMPS } from '../data/competitions'
import { shareLines, ShareMatchButton } from '../components/MatchActions'
import { ComposTab, H2HTabContent, LiveStatsTab, useLiveSubstitutions } from '../components/MatchModal'
import { useLiveScoreView } from './useLiveScoreView'
import { DkTeam, ScoreText } from './DkMatch'
import { compAccent, compName, liveLabel, teamLabel } from './dkUtils'
import { minuteNumber } from './liveFeed'
import { buildMatchFlow } from './matchFlow'
import { DkMatchTable } from './DkMatchTable'
import './desktop.css'

const PERIOD = {
  'Mi-temps': 'Mi-temps',
  Prolongations: 'Prolongations',
  'T.A.B.': 'Tirs au but',
  '1ère MT': '1re mi-temps',
  '2ème MT': '2e mi-temps',
}

function HeroLines({ lines }) {
  return (
    <span className="dk-mh__lines">
      {lines.map((l, i) => (
        <span key={i} className="dk-mh__line">
          {l.kind === 'red' ? (
            <span className="dk-redcard" />
          ) : (
            <span className="dk-ball" aria-hidden="true">
              ⚽
            </span>
          )}
          {l.name} {l.minutes}
        </span>
      ))}
    </span>
  )
}

// Grande frise avec le nom et la minute de chaque action.
// Avancée de la frise selon la minute affichée (relecture 12/12 : les libellés sans chiffre
// — Pause, Prolongation, TAB, Terminé — ne doivent ni vider ni figer la barre).
function timelineProgress(label, { isTermine, period }) {
  if (isTermine) return 999
  if (label === 'MT') return 45
  const n = minuteNumber(label)
  if (n != null) return n
  if (period === 'Prolongations' || period === 'T.A.B.') return 120
  if (label === 'Pause' || label === 'Prolongation' || label === 'TAB') return 90
  return 0 // pas encore commencé (« Débute », « Retardé », « – »)
}

function BigTimeline({ scorers, cards, now, extra }) {
  const marks = [
    ...scorers
      .filter(s => !s.shootout)
      .map(s => ({
        m: minuteNumber(s.minute),
        side: s.team === 'home' ? 'h' : 'a',
        red: false,
        name: s.name,
        minute: s.minute,
      })),
    ...cards
      .filter(c => c.red)
      .map(c => ({
        m: minuteNumber(c.minute),
        side: c.team === 'home' ? 'h' : 'a',
        red: true,
        name: c.name,
        minute: c.minute,
      })),
  ].filter(x => x.m != null)
  const scale = extra || now > 90 || marks.some(x => x.m > 92) ? 122 : 92
  const pos = m => `${(Math.min(m, scale) / scale) * 100}%`
  return (
    <div className="dk-btl" aria-label="Déroulement du match">
      <span className="dk-btl__track" />
      <span className="dk-btl__done" style={{ width: pos(Math.min(now, scale === 92 ? 90 : 120)) }} />
      <span className="dk-btl__ht" style={{ left: pos(45) }} />
      <span className="dk-btl__lbl" style={{ left: 0 }}>
        0′
      </span>
      <span className="dk-btl__lbl dk-btl__lbl--c" style={{ left: pos(45) }}>
        MT
      </span>
      <span className="dk-btl__lbl dk-btl__lbl--r">{scale === 92 ? '90′' : '120′'}</span>
      {marks.map((x, i) => (
        <span key={i} className={`dk-btl__mark dk-btl__mark--${x.side}`} style={{ left: pos(x.m) }}>
          {x.side === 'h' && (
            <span className="dk-btl__name">
              {x.name} {x.minute}
            </span>
          )}
          {x.red ? (
            <span className="dk-btl__red" />
          ) : (
            <span className="dk-ball dk-ball--l" aria-hidden="true">
              ⚽
            </span>
          )}
          {x.side === 'a' && (
            <span className="dk-btl__name">
              {x.name} {x.minute}
            </span>
          )}
        </span>
      ))}
    </div>
  )
}

function Hero({ match, espn, homeCrest, awayCrest, onBack }) {
  const view = useLiveScoreView(match, espn)
  useHalftimeAnchor(match, view.isHalftime)
  const { label, tone } = liveLabel(view)
  const minuteText = view.isTermine ? 'Terminé' : label
  const period = getMatchPeriod(match)
  const odds = useMatchOdds(match, espn)
  const qualif = odds?.qualification
  const o = qualif ? { ...odds.odds, ...qualif.odds } : odds?.odds
  const scorers = espn?.scorers ?? []
  const cards = espn?.cards ?? []
  const tv = getBroadcaster(match)?.name
  const matchday = match.matchday != null && match.stage === 'REGULAR_SEASON' ? `${match.matchday}e journée` : null
  const hSo = espn?.homeShootout ?? null
  const aSo = espn?.awayShootout ?? null
  // Même condition que MatchHeader (showLivePens) : période T.A.B., ou terminé avec des tirs réels.
  const pens = (period === 'T.A.B.' && (hSo != null || aSo != null)) || (view.isTermine && (hSo ?? 0) + (aSo ?? 0) > 0)
  const home = { ...match.homeTeam, crest: homeCrest ?? match.homeTeam?.crest }
  const away = { ...match.awayTeam, crest: awayCrest ?? match.awayTeam?.crest }
  const cells = [
    { key: 'home', label: teamLabel(match.homeTeam) },
    ...(qualif ? [] : [{ key: 'draw', label: 'Nul' }]),
    { key: 'away', label: teamLabel(match.awayTeam) },
  ]

  return (
    <section className="dk-mh" style={{ '--acc': compAccent(match) }}>
      <div className="dk-mh__top">
        <button type="button" className="dk-mh__back" onClick={onBack} aria-label="Retour">
          ‹
        </button>
        <span className="dk-mh__comp">
          <b>{[compName(match), matchday].filter(Boolean).join(' · ')}</b>
          {tv && <span>{tv}</span>}
        </span>
        <span className="dk-mh__actions">
          <ShareMatchButton
            match={match}
            homeName={teamLabel(match.homeTeam)}
            awayName={teamLabel(match.awayTeam)}
            homeCrest={home.crest}
            awayCrest={away.crest}
            hs={view.hs}
            as={view.as_}
            scorers={scorers}
            cards={cards}
            isFinished={view.isTermine}
            statusLabel={minuteText}
            compName={compName(match)}
          />
          {period && PERIOD[period] && <span className="dk-mh__period">{PERIOD[period]}</span>}
        </span>
      </div>

      <div className="dk-mh__row">
        <DkTeam team={home} match={match} size="xxl" />
        <span className="dk-mh__center">
          <span className={`dk-mh__minute dk-mh__minute--${view.isTermine ? 'done' : tone}`}>
            {!view.isTermine && <span className="dk-mh__dot" aria-hidden="true" />}
            {/['′]$/.test(minuteText) && <span className="dk-ghost">'</span>}
            {minuteText}
          </span>
          <span className="dk-score dk-score--xxl">
            <ScoreText hs={view.hs} as_={view.as_} />
          </span>
          {pens && (
            <span className="dk-mh__pens">
              T.A.B {espn?.homeShootout ?? 0}-{espn?.awayShootout ?? 0}
            </span>
          )}
        </span>
        <DkTeam team={away} match={match} size="xxl" />
        <HeroLines lines={shareLines(scorers, cards, 'home')} />
        <span />
        <HeroLines lines={shareLines(scorers, cards, 'away')} />
      </div>

      {o && !view.isTermine && (
        <div className="dk-mh__odds">
          {cells.map(c => (
            <span key={c.key} className="dk-mh__odd">
              <span>{c.label}</span>
              <b>
                <AnimatedOdd value={o[c.key]} />
              </b>
            </span>
          ))}
        </div>
      )}
      <BigTimeline
        scorers={scorers}
        cards={cards}
        now={timelineProgress(label, { isTermine: view.isTermine, period })}
        extra={period === 'Prolongations' || period === 'T.A.B.'}
      />
    </section>
  )
}

function Flow({ match, espn }) {
  const view = useLiveScoreView(match, espn)
  const { data: subs } = useLiveSubstitutions(espn, !!espn)
  const { label } = liveLabel(view)
  const items = buildMatchFlow({
    scorers: espn?.scorers ?? [],
    cards: espn?.cards ?? [],
    subs: subs ?? [],
    hs: view.hs,
    as_: view.as_,
    minute: label,
    isHalftime: view.isHalftime,
    pastHalf:
      view.isTermine || ['2ème MT', 'Prolongations', 'T.A.B.'].includes(getMatchPeriod(match)) || label === 'Pause',
  })
  return (
    <section className="dk-panel dk-flow">
      <header className="dk-panel__head">
        <h2>Déroulement</h2>
        <span className="dk-flow__legend">
          <span className="dk-flow__sq dk-flow__sq--home" />
          {teamLabel(match.homeTeam)}
          <span className="dk-flow__sq dk-flow__sq--away" />
          {teamLabel(match.awayTeam)}
        </span>
      </header>
      {items.map(it => (
        <div key={it.key} className={`dk-flow__row dk-flow__row--${it.side ?? 'none'}`}>
          <span className={`dk-flow__min${it.kind === 'mark' ? ' dk-flow__min--mark' : ''}`}>{it.minute}</span>
          <span className="dk-flow__ic">
            {it.kind === 'goal' && (
              <span className="dk-ball dk-ball--l" aria-hidden="true">
                ⚽
              </span>
            )}
            {it.kind === 'red' && <span className="dk-redcard dk-redcard--l" />}
            {it.kind === 'yellow' && <span className="dk-yellowcard" />}
            {it.kind === 'sub' && (
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" strokeWidth="2.4" aria-hidden="true">
                <path d="M8 20V5M4 9l4-4 4 4" stroke="#4ade80" />
                <path d="M16 4v15M12 15l4 4 4-4" stroke="#f87171" />
              </svg>
            )}
            {it.kind === 'mark' && <span className="dk-flow__mk" />}
          </span>
          <span className="dk-flow__txt">
            {it.kind === 'sub' ? (
              <>
                <b className="dk-sub__in">
                  {it.inName} <span className="dk-in">↑</span>
                </b>
                <span className="dk-sub__out">
                  {it.outName} <span className="dk-out">↓</span>
                </span>
              </>
            ) : (
              <b>{it.title}</b>
            )}
            {it.sub && it.kind !== 'sub' && (
              <small>
                {it.sub}
                {it.side && !it.ownGoal ? ` · ${teamLabel(it.side === 'home' ? match.homeTeam : match.awayTeam)}` : ''}
              </small>
            )}
          </span>
          {it.score && <span className="dk-flow__score">{it.score}</span>}
        </div>
      ))}
    </section>
  )
}

export function LiveMatchDesktop({
  match,
  espn,
  espnForStats,
  compId,
  compMatches,
  homeCrest,
  awayCrest,
  h2hRows,
  h2hLoading,
  h2hHomeId,
  onBack,
}) {
  const national = isNationalTeamComp(match)
  return (
    <div className="dk-page dk-mp">
      <h1 className="dk-sr">
        {teamLabel(match.homeTeam)} – {teamLabel(match.awayTeam)} en direct
      </h1>
      <div className="dk-mp__cols">
        <div className="dk-col">
          <Flow match={match} espn={espn} />
          {(h2hLoading || h2hRows?.length > 0) && (
            <section className="dk-panel">
              <header className="dk-panel__head">
                <h2>Face à face</h2>
              </header>
              <H2HTabContent match={match} rows={h2hRows} isLoading={h2hLoading} homeId={h2hHomeId} />
            </section>
          )}
          {!national && compId && !match.isCup && !NO_STANDINGS_COMPS.has(compId) && (
            <DkMatchTable match={match} compId={compId} />
          )}
        </div>
        <div className="dk-col">
          <Hero match={match} espn={espn} homeCrest={homeCrest} awayCrest={awayCrest} onBack={onBack} />
          <section className="dk-panel dk-mstats">
            <header className="dk-panel__head">
              <h2>Statistiques</h2>
            </header>
            <LiveStatsTab match={match} espnScore={espnForStats} hideScorers />
          </section>
        </div>
        <div className="dk-col">
          <section className="dk-panel dk-compos">
            <header className="dk-panel__head">
              <h2>Compositions</h2>
            </header>
            <ComposTab match={match} compMatches={compMatches} scorers={espn?.scorers ?? []} />
          </section>
        </div>
      </div>
    </div>
  )
}
