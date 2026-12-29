// Carte « match à venir » de la page Programme (MatchRow, Match.jsx), réutilisée sur ordinateur dans
// l'Accueil et Direct > Tous les matchs (13/12, demande utilisateur : « partout pareil »). Mêmes
// classes que Programme (match.css) → même rendu dans chaque thème ; en plus, la forme récente
// sous le nom de chaque équipe, là où elle était déjà sur ces pages.
import { useQueryClient } from '@tanstack/react-query'
import { translateTeam } from '../data/teamNames'
import { prefetchTeamForm } from '../hooks/useTeamForm'
import { finalScore, isNationalTeamComp } from '../utils/matchUtils'
import { FormDiamonds } from '../accueil/FormDiamonds'
import { matchTint } from '../utils/posterTint'
import { DkTintBg } from './DkTintBg'
import { useLiveScoreView } from './useLiveScoreView'
import { liveLabel, liveStatusText, matchPhase, finishedView } from './dkUtils'
import '../match.css'

const hour = d => new Date(d).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })
// Même libellé que Programme (_fmtD, Match.jsx).
function dayLabel(d) {
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const tomorrow = new Date(today)
  tomorrow.setDate(today.getDate() + 1)
  const date = new Date(d)
  date.setHours(0, 0, 0, 0)
  if (date.getTime() === today.getTime()) return "Aujourd'hui"
  if (date.getTime() === tomorrow.getTime()) return 'Demain'
  return new Date(d).toLocaleDateString('fr-FR', { weekday: 'short', day: '2-digit', month: 'short' })
}
const teamName = t => (t?.name ? translateTeam(t.shortName || t.name) : 'À déterminer')

function Team({ team, side, national, form }) {
  return (
    <div className={`matchs__team matchs__team--${side}`}>
      {team?.crest && (
        <div className="matchs__crestWrap" data-crest={national ? 'country' : 'club'}>
          <img
            src={team.crest}
            alt=""
            className="matchs__crest"
            data-team={team?.name}
            onError={e => (e.target.style.display = 'none')}
          />
        </div>
      )}
      <span className="matchs__teamName">{teamName(team)}</span>
      {form && form.length > 0 && <FormDiamonds form={form} />}
    </div>
  )
}

export function DkUpcomingCard({ match, onClick, homeForm, awayForm, tinted = false }) {
  const queryClient = useQueryClient()
  const national = isNationalTeamComp(match)
  // Comme MatchRow (Programme) : pas de page détail pour la Ligue 3, forme préchargée au clic.
  const open = () => {
    if (match._noDetail) return
    prefetchTeamForm(queryClient, match.competition?.code)
    onClick?.(match)
  }
  // Accueil (17/12, demande utilisateur) : couleur du championnat, comme les cartes du mobile.
  const tint = tinted ? matchTint(match, { live: false }) : null
  const label = `${teamName(match.homeTeam)} – ${teamName(match.awayTeam)}, ${dayLabel(match.utcDate)} à ${hour(match.utcDate)}`
  return (
    <div
      className={'matchs__match matchs__match--upcoming dk-upcoming' + (tinted ? ' dk-upcoming--tinted' : '')}
      style={tint?.style}
      role="button"
      tabIndex={0}
      aria-label={label}
      onClick={open}
      onKeyDown={e => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          open()
        }
      }}
    >
      {tint && <DkTintBg tint={tint} />}
      <span className="matchs__scoreDate">{dayLabel(match.utcDate)}</span>
      <Team team={match.homeTeam} side="home" national={national} form={homeForm} />
      <div className="matchs__score">
        <span className="matchs__scoreHour">{hour(match.utcDate)}</span>
      </div>
      <Team team={match.awayTeam} side="away" national={national} form={awayForm} />
    </div>
  )
}

// ── Ligne de match de l'Accueil ordinateur (29/12, demande utilisateur : « pas des widgets, une
// ligne avec juste le score au milieu et les équipes avec logo, les mêmes cartes que Programme ») ──
// Même carte que Programme (classes matchs__*, même ordre des éléments), une par ligne. En direct :
// minute en rouge au-dessus du score ; terminé : « Terminé » + score ; à venir : jour + heure.
function ScoreCell({ hs, as_, winSide = null }) {
  return (
    <div className="matchs__score">
      <span className="matchs__scoreHour dk-row__score">
        <b className={winSide === 'a' ? 'is-lose' : ''}>{hs ?? '-'}</b>
        <span className="dk-row__dash">–</span>
        <b className={winSide === 'h' ? 'is-lose' : ''}>{as_ ?? '-'}</b>
      </span>
    </div>
  )
}

function RowShell({ match, phase, onClick, top, center, status }) {
  const queryClient = useQueryClient()
  const national = isNationalTeamComp(match)
  const open = () => {
    if (match._noDetail) return
    prefetchTeamForm(queryClient, match.competition?.code)
    onClick?.(match)
  }
  return (
    <div
      className={`matchs__match dk-row dk-row--${phase}${phase === 'upcoming' ? ' matchs__match--upcoming' : ''}`}
      role="button"
      tabIndex={0}
      aria-label={`${teamName(match.homeTeam)} – ${teamName(match.awayTeam)}`}
      onClick={open}
      onKeyDown={e => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          open()
        }
      }}
    >
      {status && <span className="dk-row__status">{status}</span>}
      {top}
      <Team team={match.homeTeam} side="home" national={national} />
      {center}
      <Team team={match.awayTeam} side="away" national={national} />
    </div>
  )
}

function LiveRow({ match, espn, onClick }) {
  const view = useLiveScoreView(match, espn)
  const { label, tone } = liveLabel(view)
  return (
    <RowShell
      match={match}
      phase="live"
      onClick={onClick}
      top={
        <span className={`matchs__scoreDate dk-row__live dk-row__live--${tone}`}>
          {tone === 'live' && <i aria-hidden="true" />}
          {label === 'MT' ? 'Mi-temps' : label}
        </span>
      }
      center={<ScoreCell hs={view.hs} as_={view.as_} />}
      status={liveStatusText(view)}
    />
  )
}

export function DkRowCard({ match, espn, onClick }) {
  const phase = matchPhase(match)
  if (phase === 'live') return <LiveRow match={match} espn={espn} onClick={onClick} />
  if (phase === 'done') {
    const f = finishedView(match, finalScore)
    const win = f.winSide ?? (f.hs > f.as_ ? 'h' : f.as_ > f.hs ? 'a' : null)
    return (
      <RowShell
        match={match}
        phase="done"
        onClick={onClick}
        top={<span className="matchs__scoreDate">{f.note || 'Terminé'}</span>}
        center={<ScoreCell hs={f.hs} as_={f.as_} winSide={win} />}
      />
    )
  }
  return (
    <RowShell
      match={match}
      phase="upcoming"
      onClick={onClick}
      top={<span className="matchs__scoreDate">{dayLabel(match.utcDate)}</span>}
      center={
        <div className="matchs__score">
          <span className="matchs__scoreHour">{hour(match.utcDate)}</span>
        </div>
      }
    />
  )
}
