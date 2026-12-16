// Match du jour — version ORDINATEUR. Refait le 16/12 d'après la maquette validée par l'utilisateur
// (« 1 ter », canvas Claude) : fond noir à lueurs rouges (thème de l'app, plus de couleur de
// championnat), fin trait rouge en haut, logo + nom de la compétition en haut à gauche (plus de
// pastille « Match du jour »), diffuseur + calendrier à droite, très gros logos avec le nom dessous,
// heure en Lexend au centre et, juste en dessous, les cotes de l'app (LiveOddsBlock, inchangées).
// Demandes explicites : ni stade, ni « dans 44 min », ni bande grise.
// Cotes : useMatchOdds / LiveOddsBlock, le calcul unique de l'app. Classement et forme : affichés sous
// le nom seulement quand la donnée existe (championnat), comme avant.
import { useState } from 'react'
import { useMatchOdds } from '../hooks/useMatchOdds'
import { LiveOddsBlock } from '../components/MatchModal'
import { FormDiamonds } from '../accueil/FormDiamonds'
import { getBroadcaster } from '../data/broadcasters'
import { finalScore } from '../utils/matchUtils'
import { matchEventInfo, isAdded, markAdded, addToCalendar } from '../utils/calendarEvent'
import { useLiveScoreView } from './useLiveScoreView'
import { useMatchStandings, findRow } from './standingsLookup'
import { DkTeam, DkCenter, ScoreText } from './DkMatch'
import { DkCompLogo } from './DkCompLogo'
import { compEmblem, compName, finishedView, kickoffHour, liveLabel, matchPhase, teamLabel } from './dkUtils'

// Minute pile au-dessus du tiret du score (16/12, demande utilisateur) : l'apostrophe finale (« 25' »)
// est posée hors du calcul de largeur, sinon les chiffres paraissaient décalés vers la gauche.
function centeredMinute(label) {
  const m = /^(.*\d)'$/.exec(String(label ?? ''))
  if (!m) return label
  return (
    <>
      <span className="dk-mdj2__minDigits">{m[1]}</span>
      <span className="dk-mdj2__prime">'</span>
    </>
  )
}

function LiveHeroCenter({ match, espn }) {
  const view = useLiveScoreView(match, espn)
  const { label, tone } = liveLabel(view)
  return (
    <DkCenter
      top={centeredMinute(label)}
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

function CalendarIcon({ done }) {
  return done ? (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.6"
      aria-hidden="true"
    >
      <path d="M5 12.5l4.5 4.5L19 7.5" />
    </svg>
  ) : (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      aria-hidden="true"
    >
      <rect x="3" y="5" width="18" height="16" rx="3" />
      <path d="M3 10h18M8 3v4M16 3v4" />
    </svg>
  )
}

export function DkMatchDuJour({ match, espn, onClick }) {
  const matchOdds = useMatchOdds(match, espn)
  const phase = matchPhase(match)
  const table = useMatchStandings(match)
  const [added, setAdded] = useState(() => isAdded(match.id))
  const rankOf = team => {
    const r = findRow(table, team)
    return r ? `${r.position}e · ${r.points} pts` : null
  }
  const tv = getBroadcaster(match)?.name ?? null
  const comp = compName(match)
  const matchday = match.matchday != null && match.stage === 'REGULAR_SEASON' ? `${match.matchday}e journée` : null
  const home = teamLabel(match.homeTeam)
  const away = teamLabel(match.awayTeam)

  // Calendrier : seulement avant le coup d'envoi (même évènement que le bandeau « Mon équipe »).
  // eslint-disable-next-line react-hooks/purity
  const upcoming = phase === 'upcoming' && new Date(match.utcDate).getTime() > Date.now()
  const ev = upcoming
    ? matchEventInfo({
        id: match.id,
        homeName: home,
        awayName: away,
        utcDate: match.utcDate,
        compLabel: [comp, matchday].filter(Boolean).join(' · '),
        channel: tv,
      })
    : null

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
      <DkCenter
        top={dayLabel(match.utcDate)}
        topTone="muted"
        main={kickoffHour(match.utcDate)}
        mainClass="dk-mdj__time"
      />
    )

  return (
    <div className="dk-mdj2">
      {/* Toute la carte ouvre le match ; le bouton calendrier passe par-dessus. */}
      <button type="button" className="dk-mdj2__hit" onClick={onClick} aria-label={`Ouvrir ${home} – ${away}`} />
      <span className="dk-mdj2__line" aria-hidden="true" />
      <div className="dk-mdj2__head">
        {compEmblem(match) && <DkCompLogo match={match} size={22} />}
        <span className="dk-mdj2__comp">{[comp, matchday].filter(Boolean).join(' · ')}</span>
        {tv && <span className="dk-mdj2__tv">{tv}</span>}
        {ev && (
          <button
            type="button"
            className={'dk-mdj2__cal' + (added ? ' is-done' : '')}
            aria-label={added ? 'Déjà dans ton agenda' : 'Ajouter au calendrier'}
            title={added ? 'Déjà dans ton agenda' : 'Ajouter au calendrier'}
            onClick={() => {
              if (added) return
              addToCalendar(ev)
              markAdded(match.id)
              setAdded(true)
            }}
          >
            <CalendarIcon done={added} />
          </button>
        )}
      </div>
      <div className="dk-mdj2__row">
        <span className="dk-mdj2__side">
          <DkTeam team={match.homeTeam} match={match} size="xxl" />
          {rankOf(match.homeTeam) && <span className="dk-mdj__rank">{rankOf(match.homeTeam)}</span>}
          <FormDiamonds form={(matchOdds?.hForm ?? []).slice(-5)} />
        </span>
        <span className="dk-mdj2__mid">
          {center}
          {phase !== 'done' && (
            <span className="dk-mdj2__odds">
              <LiveOddsBlock match={match} />
            </span>
          )}
        </span>
        <span className="dk-mdj2__side">
          <DkTeam team={match.awayTeam} match={match} size="xxl" />
          {rankOf(match.awayTeam) && <span className="dk-mdj__rank">{rankOf(match.awayTeam)}</span>}
          <FormDiamonds form={(matchOdds?.aForm ?? []).slice(-5)} />
        </span>
      </div>
    </div>
  )
}
