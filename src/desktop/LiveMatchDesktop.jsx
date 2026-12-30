// Page du match en direct — version ORDINATEUR (≥ 1025 px), maquette validée le 12/12.
// Bandeau : compétition, partage, période ; minute pile au-dessus du tiret ; score bas, juste
// au-dessus des noms ; buteurs ; cotes ; frise. Puis 3 colonnes : déroulement + face-à-face |
// compositions (le terrain vertical du mobile, ComposTab) | statistiques (chiffres seuls) +
// classement. Toutes les données viennent de LiveMatchPage.jsx et des hooks partagés.
import { useEffect, useRef, useState } from 'react'
import { useHalftimeAnchor } from '../hooks/useHalftimeAnchor'
import { halftimeLabel } from '../utils/halftimeCountdown'
import { useMatchOdds } from '../hooks/useMatchOdds'
import { getMatchPeriod, isNationalTeamComp } from '../utils/matchUtils'
import { getBroadcaster } from '../data/broadcasters'
import { NO_STANDINGS_COMPS } from '../data/competitions'
import { CalendarMatchButton, shareLines, ShareMatchButton } from '../components/MatchActions'
import { ComposTab, H2HTabContent, LiveOddsBlock, LiveStatsTab, useLiveSubstitutions } from '../components/MatchModal'
import { useLiveScoreView } from './useLiveScoreView'
import { DkTeam, ScoreText } from './DkMatch'
import { compAccent, compName, kickoffHour, liveLabel, teamLabel } from './dkUtils'
import TeamLink from '../components/TeamLink'
import { baseMinute, buildTimeline } from './timeline'
import { buildMatchFlow } from './matchFlow'
import { DkMatchTable } from './DkMatchTable'
import { DkTicker } from './DkTicker'
import { DkCompLogo } from './DkCompLogo'
import { DkTintBg } from './DkTintBg'
import { matchTint } from '../utils/posterTint'
import './glassFx'
import './desktop.css'
import { CommentaryTab } from '../components/CommentaryTab'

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
      {/* Bloc centré sous l'équipe, lignes alignées à gauche dedans : les ballons sont l'un
          sous l'autre (12/12, demande utilisateur). */}
      {lines.length > 0 && (
        <span className="dk-mh__linesIn">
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
      )}
    </span>
  )
}

// Avancée de la frise selon la minute affichée (relecture 12/12 : les libellés sans chiffre
// — Pause, Prolongation, TAB, Terminé — ne doivent ni vider ni figer la barre). Le temps
// additionnel ne fait pas avancer la barre au-delà de la fin de sa période (45+4 → 45).
function timelineProgress(label, { isTermine, period }) {
  if (isTermine) return 999
  if (label === 'MT') return 45
  const n = baseMinute(label)
  if (n != null) return n
  if (period === 'Prolongations' || period === 'T.A.B.') return 120
  if (label === 'Pause' || label === 'Prolongation' || label === 'TAB') return 90
  return 0 // pas encore commencé (« Débute », « Retardé », « – »)
}

// Grande frise : ⚽ + minute pour chaque but, carton rouge + minute (voir timeline.js).
function BigTimeline({ scorers, cards, now, extra }) {
  const t = buildTimeline({ scorers, cards, now, extra })
  const pos = m => `${(m / t.scale) * 100}%`
  return (
    <div className="dk-btl" aria-label="Déroulement du match">
      <span className="dk-btl__lbl dk-btl__lbl--l">0′</span>
      <span className="dk-btl__lbl dk-btl__lbl--r">{t.scale}′</span>
      <div className="dk-btl__in">
        <span className="dk-btl__track" />
        <span className="dk-btl__done" style={{ width: pos(t.done) }} />
        {t.scale === 120 && <span className="dk-btl__tick" style={{ left: pos(90) }} />}
        <span className="dk-btl__ht" style={{ left: pos(45) }}>
          MT
        </span>
        {t.marks.map((g, i) => {
          const icons = (
            <span className="dk-btl__icons">
              {g.items.map((x, k) =>
                x.red ? (
                  <span key={k} className="dk-btl__red" />
                ) : (
                  <span key={k} className="dk-ball dk-ball--l" aria-hidden="true">
                    ⚽
                  </span>
                ),
              )}
            </span>
          )
          const mins = <span className="dk-btl__min">{g.items.map(x => x.minute).join(' ')}</span>
          return (
            <span key={i} className={`dk-btl__mark dk-btl__mark--${g.side}`} style={{ left: pos(g.m) }}>
              {g.side === 'h' ? mins : icons}
              {g.side === 'h' ? icons : mins}
            </span>
          )
        })}
      </div>
    </div>
  )
}

function Hero({ match, espn, homeCrest, awayCrest, onBack, finished = false, upcoming = false }) {
  const liveView = useLiveScoreView(match, espn)
  // Forme récente sous chaque équipe (12/12) : même source que les cartes (useMatchOdds).
  const odds = useMatchOdds(match)
  // Match terminé ouvert depuis Résultats (12/12) : jamais suivi en direct sur ce téléphone, donc
  // `finished` force l'état « terminé » (le score, lui, vient toujours de useLiveScoreView).
  const view = finished ? { ...liveView, isTermine: true, isHalftime: false } : liveView
  useHalftimeAnchor(match, view.isHalftime)
  const { label, tone } = liveLabel(view)
  const minuteText = view.isTermine ? 'Terminé' : label
  // Match à venir (12/12) : date au-dessus, heure du coup d'envoi à la place du score.
  const dateText = upcoming
    ? new Date(match.utcDate).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' })
    : null
  const period = getMatchPeriod(match)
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
  // Mi-temps (13/12, demande utilisateur) : « Reprise dans X min » sous le score, même compte à
  // rebours que les cartes (halftimeLabel), recalculé toutes les 15 s.
  // Seulement quand la minute affichée vaut « MT » (règle de halftimeLabel) : view.isHalftime suit
  // aussi le statut football-data.org, encore « PAUSED » 1-2 min après la reprise (relecture 13/12).
  const atHalftime = !view.isTermine && !upcoming && label === 'MT'
  const [htLabel, setHtLabel] = useState(null)
  const matchRef = useRef(match)
  useEffect(() => {
    matchRef.current = match
  })
  useEffect(() => {
    if (!atHalftime) return
    const compute = () => setHtLabel(halftimeLabel(matchRef.current))
    const first = setTimeout(compute, 0)
    const id = setInterval(compute, 15_000)
    return () => {
      clearTimeout(first)
      clearInterval(id)
    }
  }, [atHalftime, match.id])
  // Statut sous le score (12/12) — à la mi-temps, le compte à rebours de la reprise.
  const status = atHalftime
    ? htLabel
    : !view.isTermine && !pens && label !== 'MT' && PERIOD[period] !== 'Mi-temps'
      ? PERIOD[period]
      : null

  // Fond aux couleurs du championnat, comme les cartes du mobile et l'accueil (DkTintBg).
  const tint = matchTint(match, { live: !view.isTermine, finished: view.isTermine })

  return (
    <section className="dk-mh" style={{ '--acc': compAccent(match), ...tint.style }}>
      <DkTintBg tint={tint} />
      <div className="dk-mh__top">
        <button type="button" className="dk-mh__back" onClick={onBack} aria-label="Retour">
          ‹
        </button>
        <DkCompLogo match={match} size={30} />
        <span className="dk-mh__comp">
          <b>{[compName(match), matchday].filter(Boolean).join(' · ')}</b>
          {tv && <span>{tv}</span>}
        </span>
        <span className="dk-mh__actions">
          {upcoming ? (
            <CalendarMatchButton
              match={match}
              homeName={teamLabel(match.homeTeam)}
              awayName={teamLabel(match.awayTeam)}
              compName={compName(match)}
              channel={tv ?? null}
            />
          ) : (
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
          )}
        </span>
      </div>

      <div className="dk-mh__row">
        <span className="dk-mh__team">
          <TeamLink team={match.homeTeam} comp={match.isCup ? null : match.competition?.code}>
            <DkTeam team={home} match={match} size="xxl" form={(odds?.hForm ?? []).slice(-5)} />
          </TeamLink>
        </span>
        <span className="dk-mh__center">
          {upcoming ? (
            <>
              <span className="dk-mh__minute dk-mh__minute--date">{dateText}</span>
              <span className="dk-mh__ko">{kickoffHour(match.utcDate)}</span>
            </>
          ) : (
            <>
              <span className={`dk-mh__minute dk-mh__minute--${view.isTermine ? 'done' : tone}`}>
                {!view.isTermine && <span className="dk-mh__dot" aria-hidden="true" />}
                {/['′]$/.test(minuteText) && <span className="dk-ghost">'</span>}
                {minuteText}
              </span>
              <span className="dk-score dk-score--xxl">
                <ScoreText hs={view.hs} as_={view.as_} />
              </span>
            </>
          )}
        </span>
        <span className="dk-mh__team">
          <TeamLink team={match.awayTeam} comp={match.isCup ? null : match.competition?.code}>
            <DkTeam team={away} match={match} size="xxl" form={(odds?.aForm ?? []).slice(-5)} />
          </TeamLink>
        </span>
        {!upcoming && (
          <>
            <HeroLines lines={shareLines(scorers, cards, 'home')} />
            {/* Statut (mi-temps, reprise, T.A.B.) dans la 2e rangée, au niveau du trait qui sépare
                la forme récente des buteurs (13/12, demande utilisateur). */}
            <span className="dk-mh__mid2">
              {(status || pens) && (
                <span className="dk-mh__under">
                  {status && <span className="dk-mh__status">{status}</span>}
                  {pens && (
                    <span className="dk-mh__pens">
                      T.A.B {espn?.homeShootout ?? 0}-{espn?.awayShootout ?? 0}
                    </span>
                  )}
                </span>
              )}
            </span>
            <HeroLines lines={shareLines(scorers, cards, 'away')} />
          </>
        )}
      </div>

      {!view.isTermine && (
        <div className="dk-mh__oddsblk">
          <LiveOddsBlock match={match} />
        </div>
      )}
      {!upcoming && (
        <BigTimeline
          scorers={scorers}
          cards={cards}
          now={timelineProgress(label, { isTermine: view.isTermine, period })}
          extra={
            period === 'Prolongations' ||
            period === 'T.A.B.' ||
            pens ||
            ['EXTRA_TIME', 'PENALTY_SHOOTOUT'].includes(match.score?.duration)
          }
        />
      )}
    </section>
  )
}

function Flow({ match, espn, homeCrest, awayCrest, finished = false, subsOverride = null }) {
  const liveView = useLiveScoreView(match, espn)
  const view = finished ? { ...liveView, isTermine: true, isHalftime: false } : liveView
  const { data: liveSubs } = useLiveSubstitutions(espn, !!espn && !subsOverride)
  const subs = subsOverride ?? liveSubs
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
  const national = isNationalTeamComp(match)
  // Logo de l'équipe sur chaque ligne (12/12) : plus lisible que la couleur.
  const crestOf = side =>
    side === 'home' ? (homeCrest ?? match.homeTeam?.crest) : (awayCrest ?? match.awayTeam?.crest)
  return (
    <section className="dk-panel dk-flow">
      <header className="dk-panel__head">
        <h2>Déroulement</h2>
      </header>
      {items.map(it => (
        <div key={it.key} className={`dk-flow__row dk-flow__row--${it.side ?? 'none'}`}>
          <span className="dk-flow__crest" data-crest={national ? 'country' : 'club'}>
            {it.side && crestOf(it.side) && (
              <img
                src={crestOf(it.side)}
                alt={teamLabel(it.side === 'home' ? match.homeTeam : match.awayTeam)}
                onError={e => (e.currentTarget.style.display = 'none')}
              />
            )}
          </span>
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
          {/* 12/12 : logo à gauche, minute tout à droite, plus de score (demande utilisateur) */}
          <span className={`dk-flow__min${it.kind === 'mark' ? ' dk-flow__min--mark' : ''}`}>{it.minute}</span>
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
  finished = false,
  subs = null,
  statsNode = null,
  dataMatch = null,
  upcoming = false,
  commentaryEventId = null,
  commentarySlug = null,
}) {
  const national = isNationalTeamComp(match)
  // Résumé (28/12) : texte du match phrase par phrase, comme le sous-onglet mobile (CommentaryTab).
  const cmtEventId = commentaryEventId ?? espn?.espnEventId ?? null
  const cmtSlug = commentarySlug ?? espn?.espnSlug ?? null
  return (
    <div className="dk-page dk-mp">
      <h1 className="dk-sr">
        {teamLabel(match.homeTeam)} – {teamLabel(match.awayTeam)}{' '}
        {upcoming ? '· à venir' : finished ? '· terminé' : 'en direct'}
      </h1>
      <div className="dk-mp__cols">
        <div className="dk-col">
          {!upcoming && (
            <Flow
              match={match}
              espn={espn}
              homeCrest={homeCrest}
              awayCrest={awayCrest}
              finished={finished}
              subsOverride={subs}
            />
          )}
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
          <Hero
            match={match}
            espn={espn}
            homeCrest={homeCrest}
            awayCrest={awayCrest}
            onBack={onBack}
            finished={finished}
            upcoming={upcoming}
          />
          <DkTicker currentId={match.id} />
          <section className="dk-panel dk-mstats">
            <header className="dk-panel__head">
              <h2>Statistiques</h2>
            </header>
            {statsNode ?? <LiveStatsTab match={match} espnScore={espnForStats} hideScorers />}
          </section>
        </div>
        <div className="dk-col">
          <section className="dk-panel dk-compos">
            <header className="dk-panel__head">
              <h2>Compositions</h2>
            </header>
            <ComposTab
              match={match}
              dataMatch={dataMatch ?? undefined}
              compMatches={compMatches}
              scorers={espn?.scorers ?? []}
              autoSwitchMs={15_000}
              liveEspn={!upcoming && !subs ? espn : null}
            />
          </section>
          {!upcoming && cmtEventId && cmtSlug && (
            <section className="dk-panel dk-cmt">
              <header className="dk-panel__head">
                <h2>Résumé</h2>
              </header>
              <div className="dk-cmt__scroll">
                <CommentaryTab eventId={cmtEventId} slug={cmtSlug} live={!finished} />
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  )
}
