// Bandeau défilant (page du match en direct, ordinateur — 12/12) : les autres matchs en cours
// défilent lentement de droite à gauche, comme les cartes (logo · score · logo, noms dessous).
// Survol = pause ; clic = page de ce match. Rien si aucun autre match n'est en cours.
import { useNavigate } from 'react-router-dom'
import { useLiveData } from '../context/LiveProvider'
import { isCardLive } from '../utils/matchUtils'
import { useLiveScoreView } from './useLiveScoreView'
import { DkTeam, ScoreText } from './DkMatch'
import { liveLabel } from './dkUtils'

function TickerItem({ match, espn, onClick, hidden }) {
  const view = useLiveScoreView(match, espn)
  const { label, tone } = liveLabel(view)
  return (
    // Les copies (répétition pour remplir la piste) sont cachées aux lecteurs d'écran et au clavier.
    <button
      type="button"
      className="dk-tick__item"
      onClick={onClick}
      aria-hidden={hidden || undefined}
      tabIndex={hidden ? -1 : undefined}
    >
      <DkTeam team={match.homeTeam} match={match} size="s" />
      <span className="dk-tick__center">
        <span className={`dk-tick__min dk-tick__min--${tone}`}>{label}</span>
        <span className="dk-score dk-tick__score">
          <ScoreText hs={view.hs} as_={view.as_} />
        </span>
      </span>
      <DkTeam team={match.awayTeam} match={match} size="s" />
    </button>
  )
}

export function DkTicker({ currentId }) {
  const navigate = useNavigate()
  const { liveMatches, espnScores } = useLiveData()
  const others = (liveMatches ?? []).filter(m => m.id !== currentId && isCardLive(m))
  if (others.length === 0) return null
  // 1 ou 2 matchs : affichés fixes, centrés, sans doublon (demande utilisateur 12/12). Défilement
  // seulement à partir de 3 matchs : liste doublée, la piste glisse d'une moitié et recommence.
  const scroll = others.length > 2
  const items = scroll ? [...others, ...others] : others
  return (
    <section
      className={'dk-tick' + (scroll ? '' : ' dk-tick--static')}
      aria-label="Autres matchs en cours"
      style={{ '--dur': `${others.length * 8}s` }}
    >
      <div className="dk-tick__track">
        {items.map((m, i) => (
          <TickerItem
            key={`${m.id}-${i}`}
            hidden={i >= others.length}
            match={m}
            espn={espnScores?.[m.id]}
            onClick={() => navigate(`/live/${m.id}`)}
          />
        ))}
      </div>
    </section>
  )
}
