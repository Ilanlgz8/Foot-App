// Classement autour des deux équipes d'un match (version ordinateur) — même donnée et même cache
// que la page Classement (useStandings).
import { useStandings } from '../hooks/useStandings'
import { getStandingsRules } from '../data/standingsRules'
import { NO_STANDINGS_COMPS } from '../data/competitions'
import { findRow } from './standingsLookup'
import { teamLabel } from './dkUtils'
import '../classement.css'

export function DkMatchTable({ match, compId }) {
  const ok = !!compId && !match?.isCup && !NO_STANDINGS_COMPS.has(compId)
  const { standings } = useStandings(ok ? compId : null)
  if (!ok || !standings.length) return null
  const h = findRow(standings, match.homeTeam)
  const a = findRow(standings, match.awayTeam)
  if (!h && !a) return null
  const keep = new Set()
  for (const r of [h, a].filter(Boolean)) for (let p = r.position - 1; p <= r.position + 1; p++) keep.add(p)
  const rows = standings.filter(r => keep.has(r.position))
  const rules = getStandingsRules(compId, { teamCount: standings.length })
  const zone = pos => rules.find(z => pos >= z.start && pos <= z.end)
  const isMatchTeam = r => r === h || r === a
  return (
    <section className="dk-panel">
      <header className="dk-panel__head">
        <h2>Classement</h2>
      </header>
      <div className="dk-mt">
        {rows.map((r, i) => {
          const gap = i > 0 && r.position - rows[i - 1].position > 1
          const z = zone(r.position)
          return (
            <div
              key={r.team?.id ?? r.position}
              className={`dk-mt__row${isMatchTeam(r) ? ' is-on' : ''}${gap ? ' dk-mt__row--gap' : ''}`}
            >
              <span className="dk-mt__pos">
                <span className={z ? z.dotClassName : 'classement__zoneDot classement__zoneDot--spacer'} />
                {r.position}
              </span>
              <span className="dk-mt__team">
                {r.team?.crest && <img src={r.team.crest} alt="" />}
                {teamLabel(r.team)}
              </span>
              <span className="dk-mt__mj">{r.playedGames ?? ''}</span>
              <span className="dk-mt__pts">{r.points}</span>
            </div>
          )
        })}
      </div>
    </section>
  )
}
