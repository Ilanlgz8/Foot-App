// « Mon équipe » — version ORDINATEUR (16/12, maquette « 1 ter ») : petite carte en haut de la colonne
// de droite, à la place du grand bandeau. Logo de l'équipe suivie, puis le match (score et minute
// s'il est en cours), puis la compétition et la date. Même match que le bandeau mobile (favMatch,
// calculé dans Accueil.jsx), même score et même minute que les cartes (useLiveScoreView).
import { useFavoriteClubs } from '../hooks/useFavoriteClubs'
import { isNationalTeamComp } from '../utils/matchUtils'
import { useLiveScoreView } from './useLiveScoreView'
import { compName, kickoffHour, liveLabel, teamLabel } from './dkUtils'

function whenLabel(utcDate) {
  const d = new Date(utcDate)
  const day = new Date(d)
  day.setHours(0, 0, 0, 0)
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const diff = Math.round((day - today) / 86400000)
  if (diff === 0) return "Aujourd'hui"
  if (diff === 1) return 'Demain'
  return d.toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short' })
}

export function DkMyTeam({ match, isLive, espn, onClick }) {
  const { isFavorite } = useFavoriteClubs()
  const view = useLiveScoreView(match, espn)
  const fav = isFavorite(match.homeTeam?.id) || !isFavorite(match.awayTeam?.id) ? match.homeTeam : match.awayTeam
  const national = isNationalTeamComp(match)
  const home = teamLabel(match.homeTeam)
  const away = teamLabel(match.awayTeam)
  const { label, tone } = liveLabel(view)
  const scored = isLive && view.hs != null && view.as_ != null

  return (
    <button type="button" className="dk-myteam" onClick={onClick}>
      <span className="dk-myteam__crest" data-crest={national ? 'country' : 'club'}>
        {fav?.crest ? (
          <img src={fav.crest} alt="" onError={e => (e.currentTarget.style.display = 'none')} />
        ) : (
          <span className="dk-team__fallback">{teamLabel(fav)?.[0] ?? ''}</span>
        )}
      </span>
      <span className="dk-myteam__txt">
        <span className="dk-myteam__kicker">
          {isLive && <span className="dk-livedot" aria-hidden="true" />}
          Mon équipe{isLive ? ' · en direct' : ''}
        </span>
        <span className="dk-myteam__match">
          {scored ? (
            <>
              {home}{' '}
              <b className="dk-myteam__score">
                {view.hs} - {view.as_}
              </b>{' '}
              {away}
            </>
          ) : (
            `${home} – ${away}`
          )}
        </span>
        <span className="dk-myteam__sub">
          {compName(match)}
          {' · '}
          {isLive ? (
            <span className={tone === 'ht' ? 'dk-myteam__min dk-myteam__min--ht' : 'dk-myteam__min'}>{label}</span>
          ) : (
            <>
              {whenLabel(match.utcDate)} <span className="dk-myteam__hour">{kickoffHour(match.utcDate)}</span>
            </>
          )}
        </span>
      </span>
    </button>
  )
}
