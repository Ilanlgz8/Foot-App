// Carte d'un match EN DIRECT — version ordinateur (maquette 12/12) : carte sobre au liseré du
// championnat, minute pile au-dessus du tiret, score à hauteur des logos, buteurs de chaque côté,
// cotes du direct. (Frise retirée le 12/12 à la demande de l'utilisateur : illisible sur fond sombre.) Minute/score : useLiveScoreView ; cotes : useMatchOdds ; lignes
// buteurs/rouges : shareLines (MatchActions.jsx) — rien de recalculé ici.
import { getMatchPeriod } from '../utils/matchUtils'
import { shareLines } from '../components/MatchActions'
import { LiveOddsBlock } from '../components/MatchModal'
import { useLiveScoreView } from './useLiveScoreView'
import { DkTeam, DkCenter, ScoreText, MinuteText } from './DkMatch'
import { compAccent, compEmblem, compName, liveLabel } from './dkUtils'
import { DkCompLogo } from './DkCompLogo'
import { compForMatch } from '../data/competitions'
import { posterTint } from '../utils/posterTint'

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

// `hideComp` (16/12, nouvel accueil ordinateur) : les cartes y sont rangées dans un bloc par
// compétition, dont l'en-tête porte déjà le nom → seule la période (« 1re MT ») reste en haut.
export function DkLiveCard({ match, espn, onClick, hideComp = false }) {
  const view = useLiveScoreView(match, espn)
  const { label, tone } = liveLabel(view)
  const period = getMatchPeriod(match)
  const scorers = espn?.scorers ?? []
  const cards = espn?.cards ?? []
  const note = view.repriseImminente
    ? 'Reprise imminente'
    : view.repriseDans != null
      ? `Reprise dans ${view.repriseDans} min`
      : null

  // Fond aux couleurs du championnat, même recette que les cartes du mobile (posterTint).
  const tint = posterTint(compForMatch(match), { live: true })

  return (
    <button
      type="button"
      className="dk-card dk-lc"
      style={{ '--acc': compAccent(match), ...tint.style }}
      onClick={() => onClick?.(match)}
    >
      <span className={'dk-lc__bg ' + tint.cls} aria-hidden="true">
        <span className="poster__bg poster__bg--gradient" />
        <span className="poster__bg poster__bg--gradientAlt" />
        <span className="poster__bg poster__bg--gradientTri" />
        <span className="poster__overlay" />
      </span>
      <span className="dk-lc__head">
        {hideComp ? (
          <span className="dk-lc__comp" />
        ) : (
          <span className="dk-lc__comp">
            {compEmblem(match) ? <DkCompLogo match={match} size={18} /> : <span className="dk-lc__dot" />}
            {compName(match)}
            {match.matchday != null && match.stage === 'REGULAR_SEASON' ? ` · ${match.matchday}e journée` : ''}
          </span>
        )}
        {period && <span className="dk-lc__period">{period}</span>}
      </span>
      {note && <span className="dk-lc__note">{note}</span>}
      <span className="dk-lc__row">
        <DkTeam team={match.homeTeam} match={match} size="l" />
        <DkCenter
          top={<MinuteText label={label} />}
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
      <span className="dk-lc__odds">
        <LiveOddsBlock match={match} />
      </span>
    </button>
  )
}
