// Match du jour — version ORDINATEUR (maquette 12/12) : carte sombre, liseré à la couleur du
// championnat, gros logos avec le nom dessous, heure (Archivo Black, comme l'affiche mobile) ou
// score au centre, forme récente, cotes avec barre de probabilité.
// Cotes : useMatchOdds, le calcul unique de l'app (même règle de qualification que MatchDuJourCard).
import { useMatchOdds } from '../hooks/useMatchOdds'
import { LiveOddsBlock } from '../components/MatchModal'
import { FormDiamonds } from '../accueil/FormDiamonds'
import { getBroadcaster } from '../data/broadcasters'
import { finalScore } from '../utils/matchUtils'
import { useLiveScoreView } from './useLiveScoreView'
import { useMatchStandings, findRow } from './standingsLookup'
import { DkTeam, DkCenter, ScoreText } from './DkMatch'
import { compAccent, compName, finishedView, kickoffHour, liveLabel, matchPhase } from './dkUtils'

function LiveHeroCenter({ match, espn }) {
  const view = useLiveScoreView(match, espn)
  const { label, tone } = liveLabel(view)
  return (
    <DkCenter
      top={label}
      topTone={tone}
      main={<ScoreText hs={view.hs} as_={view.as_} />}
      mainClass="dk-score dk-score--xl"
    />
  )
}

function dayLabel(utcDate) {
  const d = new Date(utcDate)
  const today = new Date()
  if (d.toDateString() === today.toDateString()) return "Aujourd'hui"
  return d.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' })
}

export function DkMatchDuJour({ match, espn, onClick }) {
  const matchOdds = useMatchOdds(match, espn)
  const phase = matchPhase(match)
  const table = useMatchStandings(match)
  const rankOf = team => {
    const r = findRow(table, team)
    return r ? `${r.position}e · ${r.points} pts` : null
  }
  const tv = getBroadcaster(match)?.name ?? null
  const matchday = match.matchday != null && match.stage === 'REGULAR_SEASON' ? `${match.matchday}e journée` : null

  let center
  if (phase === 'live') center = <LiveHeroCenter match={match} espn={espn} />
  else if (phase === 'done') {
    const f = finishedView(match, finalScore)
    center = (
      <DkCenter
        top="Terminé"
        topTone="done"
        main={<ScoreText hs={f.hs} as_={f.as_} winner winSide={f.winSide} />}
        mainClass="dk-score dk-score--xl"
        bottom={f.note}
      />
    )
  } else
    center = (
      <DkCenter top={dayLabel(match.utcDate)} topTone="muted" main={kickoffHour(match.utcDate)} mainClass="dk-big" />
    )

  return (
    <button type="button" className="dk-card dk-mdj" style={{ '--acc': compAccent(match) }} onClick={onClick}>
      <span className="dk-mdj__head">
        <span className="dk-chip">Match du jour</span>
        <span className="dk-mdj__comp">{[compName(match), matchday].filter(Boolean).join(' · ')}</span>
        {tv && <span className="dk-mdj__tv">{tv}</span>}
      </span>
      <span className="dk-mdj__row">
        <span className="dk-mdj__side">
          <DkTeam team={match.homeTeam} match={match} size="xl" />
          {rankOf(match.homeTeam) && <span className="dk-mdj__rank">{rankOf(match.homeTeam)}</span>}
          <FormDiamonds form={(matchOdds?.hForm ?? []).slice(-5)} />
        </span>
        {center}
        <span className="dk-mdj__side">
          <DkTeam team={match.awayTeam} match={match} size="xl" />
          {rankOf(match.awayTeam) && <span className="dk-mdj__rank">{rankOf(match.awayTeam)}</span>}
          <FormDiamonds form={(matchOdds?.aForm ?? []).slice(-5)} />
        </span>
      </span>
      {phase !== 'done' && (
        <span className="dk-mdj__odds">
          <LiveOddsBlock match={match} />
        </span>
      )}
    </button>
  )
}
