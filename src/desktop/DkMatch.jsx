// Briques des cartes de match de la version ORDINATEUR (≥ 1025 px), maquette « StatFootix 2027 »
// validée le 12/12. Règles de la maquette :
//   - logo AU-DESSUS du nom d'équipe, jamais côte à côte ;
//   - score / heure au milieu de la carte ; minute (ou « MT ») au-dessus, décollée ;
//     diffuseur en dessous, décollé — ni l'un ni l'autre ne décale le score ;
//   - polices du mobile : scores Inter 900, heures Lexend 700 (classes dk-score / dk-hour).
// Aucune logique de direct ici : minute et score viennent de useLiveScoreView (la même que les
// cartes du mobile), les cotes de useMatchOdds.
import { getBroadcaster } from '../data/broadcasters'
import { finalScore, isNationalTeamComp, minuteLabelValue, resolveFdTeamId } from '../utils/matchUtils'
import { useLiveScoreView } from './useLiveScoreView'
import { formKey } from '../hooks/useTeamForm'
import { FormDiamonds } from '../accueil/FormDiamonds'
import { teamLabel, kickoffHour, compName, liveLabel, matchPhase, finishedView } from './dkUtils'

export function DkTeam({ team, match, size = 'm' }) {
  const name = teamLabel(team)
  const national = isNationalTeamComp(match)
  return (
    <span className={`dk-team dk-team--${size}`}>
      <span className="dk-team__crest" data-crest={national ? 'country' : 'club'}>
        {team?.crest ? (
          <img src={team.crest} alt="" onError={e => (e.currentTarget.style.display = 'none')} />
        ) : (
          <span className="dk-team__fallback">{name?.[0] ?? ''}</span>
        )}
      </span>
      <span className="dk-team__name">{name}</span>
    </span>
  )
}

// Bloc central : `main` est centré sur la carte ; `top` et `bottom` sont posés au-dessus /
// en dessous en position absolue, donc ils ne déplacent jamais le score.
export function DkCenter({ top, topTone, main, mainClass, bottom }) {
  return (
    <span className="dk-center">
      <span className="dk-center__axis">
        {top != null && <span className={`dk-center__top${topTone ? ` dk-center__top--${topTone}` : ''}`}>{top}</span>}
        <span className={mainClass}>{main}</span>
        {bottom && <span className="dk-center__bottom">{bottom}</span>}
      </span>
    </span>
  )
}

export function ScoreText({ hs, as_, winner = false, winSide = null }) {
  const h = hs ?? '-'
  const a = as_ ?? '-'
  const cls = side => {
    if (!winner || hs == null || as_ == null) return 'dk-score__n'
    if (winSide) return `dk-score__n${winSide === side ? ' dk-score__n--win' : ''}`
    if (hs === as_) return 'dk-score__n dk-score__n--draw'
    const won = side === 'h' ? hs > as_ : as_ > hs
    return `dk-score__n${won ? ' dk-score__n--win' : ''}`
  }
  return (
    <>
      <span className={cls('h')}>{h}</span>
      <span className="dk-score__dash">-</span>
      <span className={cls('a')}>{a}</span>
    </>
  )
}

function LiveCenter({ match, espn }) {
  const view = useLiveScoreView(match, espn)
  const { label, tone } = liveLabel(view)
  return <DkCenter top={label} topTone={tone} main={<ScoreText hs={view.hs} as_={view.as_} />} mainClass="dk-score" />
}

// Carte compacte (Matchs du jour, Résultats récents…). `tile` = fond léger et bordure.
// Forme récente (5 derniers matchs) sous chaque équipe — 12/12. Lue DIRECTEMENT dans le formMap
// de la page (Accueil, Direct : useTeamFormMulti, déjà chargé), avec la même résolution d'ids que
// useMatchOdds. Surtout PAS useMatchOdds ici : il lance par carte un face-à-face football-data.org
// et les stats de division inférieure (constat 12/12 : ~20 appels /api/football de plus à chaque
// ouverture de l'Accueil, la plupart en 429, et autant de commandes Upstash).
function formPair(match, formMap, compMatches) {
  if (!formMap || !match) return [[], []]
  const pool = compMatches ?? []
  const id = team => resolveFdTeamId(team, pool, { loose: true, strict: true })
  return [
    (formMap[formKey(match, id(match.homeTeam))] ?? []).slice(-5),
    (formMap[formKey(match, id(match.awayTeam))] ?? []).slice(-5),
  ]
}

export function DkFormRow({ match, formMap, compMatches, className = 'dk-item__form' }) {
  const [h, a] = formPair(match, formMap, compMatches)
  if (h.length === 0 && a.length === 0) return null
  return (
    <span className={className}>
      <FormDiamonds form={h} />
      <span />
      <FormDiamonds form={a} />
    </span>
  )
}

export function DkMatchItem({
  match,
  espn,
  onClick,
  tile = false,
  showComp = false,
  form = false,
  formMap,
  compMatches,
}) {
  const phase = matchPhase(match)
  let center
  if (phase === 'live') center = <LiveCenter match={match} espn={espn} />
  else if (phase === 'done') {
    const f = finishedView(match, finalScore)
    center = (
      <DkCenter
        main={<ScoreText hs={f.hs} as_={f.as_} winner winSide={f.winSide} />}
        mainClass="dk-score"
        bottom={f.note}
      />
    )
  } else {
    center = (
      <DkCenter main={kickoffHour(match.utcDate)} mainClass="dk-hour" bottom={getBroadcaster(match)?.name ?? null} />
    )
  }
  return (
    <button type="button" className={`dk-item${tile ? ' dk-item--tile' : ''}`} onClick={() => onClick?.(match)}>
      {showComp && <span className="dk-item__comp">{compName(match)}</span>}
      <span className="dk-item__row">
        <DkTeam team={match.homeTeam} match={match} />
        {center}
        <DkTeam team={match.awayTeam} match={match} />
      </span>
      {form && <DkFormRow match={match} formMap={formMap} compMatches={compMatches} />}
    </button>
  )
}

// Ligne du panneau « En direct » de l'Accueil : carte compacte + barre d'avancement du match.
export function DkLiveRow({ match, espn, onClick }) {
  const view = useLiveScoreView(match, espn)
  const { label, tone } = liveLabel(view)
  const value = minuteLabelValue(label)
  const pct = tone === 'ht' ? 50 : value != null ? Math.min(100, (value / 90) * 100) : 0
  return (
    <button type="button" className="dk-item dk-item--live" onClick={() => onClick?.(match)}>
      <span className="dk-item__row">
        <DkTeam team={match.homeTeam} match={match} />
        <DkCenter top={label} topTone={tone} main={<ScoreText hs={view.hs} as_={view.as_} />} mainClass="dk-score" />
        <DkTeam team={match.awayTeam} match={match} />
      </span>
      <span className={`dk-progress dk-progress--${tone}`}>
        <span style={{ width: `${pct}%` }} />
      </span>
    </button>
  )
}
