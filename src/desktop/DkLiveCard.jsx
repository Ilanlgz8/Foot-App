// Carte d'un match EN DIRECT — version ordinateur (maquette 12/12) : carte sobre au liseré du
// championnat, minute pile au-dessus du tiret, score à hauteur des logos, buteurs de chaque côté,
// cotes du direct. (Frise retirée le 12/12 à la demande de l'utilisateur : illisible sur fond sombre.) Minute/score : useLiveScoreView ; cotes : useMatchOdds ; lignes
// buteurs/rouges : shareLines (MatchActions.jsx) — rien de recalculé ici.
import { useMatchOdds } from '../hooks/useMatchOdds'
import { AnimatedOdd } from '../components/AnimatedOdd'
import { getMatchPeriod } from '../utils/matchUtils'
import { shareLines } from '../components/MatchActions'
import { useLiveScoreView } from './useLiveScoreView'
import { DkTeam, DkCenter, ScoreText } from './DkMatch'
import { compAccent, compName, liveLabel, teamLabel } from './dkUtils'

function Lines({ lines }) {
  return (
    <span className="dk-lc__lines">
      {lines.map((l, i) => (
        <span key={i} className="dk-lc__line">
          {l.kind === 'red' ? (
            <span className="dk-redcard" aria-label="Carton rouge" />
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

export function DkLiveCard({ match, espn, onClick }) {
  const view = useLiveScoreView(match, espn)
  const { label, tone } = liveLabel(view)
  const period = getMatchPeriod(match)
  const odds = useMatchOdds(match, espn)
  const qualif = odds?.qualification
  const o = qualif ? { ...odds.odds, ...qualif.odds } : odds?.odds
  const scorers = espn?.scorers ?? []
  const cards = espn?.cards ?? []
  const cells = [
    { key: 'home', label: teamLabel(match.homeTeam) },
    ...(qualif ? [] : [{ key: 'draw', label: 'Nul' }]),
    { key: 'away', label: teamLabel(match.awayTeam) },
  ]
  const note = view.repriseImminente
    ? 'Reprise imminente'
    : view.repriseDans != null
      ? `Reprise dans ${view.repriseDans} min`
      : null

  return (
    <button
      type="button"
      className="dk-card dk-lc"
      style={{ '--acc': compAccent(match) }}
      onClick={() => onClick?.(match)}
    >
      <span className="dk-lc__head">
        <span className="dk-lc__comp">
          <span className="dk-lc__dot" />
          {compName(match)}
          {match.matchday != null && match.stage === 'REGULAR_SEASON' ? ` · ${match.matchday}e journée` : ''}
        </span>
        {period && <span className="dk-lc__period">{period}</span>}
      </span>
      {note && <span className="dk-lc__note">{note}</span>}
      <span className="dk-lc__row">
        <DkTeam team={match.homeTeam} match={match} size="l" />
        <DkCenter
          top={label}
          topTone={tone}
          main={<ScoreText hs={view.hs} as_={view.as_} />}
          mainClass="dk-score dk-score--l"
        />
        <DkTeam team={match.awayTeam} match={match} size="l" />
      </span>
      <span className="dk-lc__scorers">
        <Lines lines={shareLines(scorers, cards, 'home')} />
        <span />
        <Lines lines={shareLines(scorers, cards, 'away')} />
      </span>
      {o && (
        <span className="dk-odds dk-odds--card">
          {cells.map(c => (
            <span key={c.key} className="dk-odds__cell">
              <span className="dk-odds__lbl">{c.label}</span>
              <span className="dk-odds__val">
                <AnimatedOdd value={o[c.key]} />
              </span>
            </span>
          ))}
        </span>
      )}
    </button>
  )
}
