// Classement sur l'Accueil ordinateur (demande utilisateur 12/12 : « c'est la même donnée que la
// page Classement, juste la déplacer »). useStandings = même clé React Query (['standings', comp])
// et même cache disque que la page Classement et l'onglet Classement d'un match : si la donnée est
// déjà là, aucune requête en plus ; sinon une seule, partagée ensuite par toute l'app.
import { useStandings } from '../hooks/useStandings'
import { getStandingsRules } from '../data/standingsRules'
import { resolveFdTeamId } from '../utils/matchUtils'
import { teamLabel } from './dkUtils'
import '../classement.css' // pastilles de zone (classement__zoneDot--*), mêmes couleurs que la page Classement

const FORM = { W: 'V', D: 'N', L: 'D' }

export function DkMiniTable({ comp = 'FL1', title = 'Ligue 1', formMap = null, compMatches = null, onOpen }) {
  const { standings, loading } = useStandings(comp)
  const rows = standings.slice(0, 6)
  const rules = getStandingsRules(comp, { teamCount: standings.length })
  const zone = pos => rules.find(z => pos >= z.start && pos <= z.end)

  return (
    <section className="dk-panel">
      <header className="dk-panel__head">
        <h2>{title}</h2>
        <button type="button" className="dk-link" onClick={onOpen}>
          Classement complet
        </button>
      </header>
      {loading && rows.length === 0 && <p className="dk-empty">Chargement…</p>}
      {rows.length > 0 && (
        <div className="dk-table">
          <span className="dk-table__h">#</span>
          <span className="dk-table__h">Équipe</span>
          <span className="dk-table__h dk-table__r">Pts</span>
          <span className="dk-table__h dk-table__r">Forme</span>
          {rows.map(r => {
            const z = zone(r.position)
            let form = null
            if (formMap) {
              const fdId = compMatches?.length
                ? resolveFdTeamId(r.team, compMatches, { loose: true, strict: true })
                : r.team?.id
              form = fdId != null ? formMap[fdId] : null
            }
            return (
              <div key={r.team?.id ?? r.position} className="dk-table__row">
                <span className="dk-table__pos">
                  <span className={z ? z.dotClassName : 'classement__zoneDot classement__zoneDot--spacer'} />
                  {r.position}
                </span>
                <span className="dk-table__team">
                  {r.team?.crest && <img src={r.team.crest} alt="" />}
                  {teamLabel(r.team)}
                </span>
                <span className="dk-table__pts">{r.points}</span>
                <span className="dk-table__form">
                  {(form ?? []).slice(-5).map((f, i) => (
                    <span key={i} className={`dk-badge dk-badge--${String(f).toLowerCase()}`}>
                      {FORM[f] ?? f}
                    </span>
                  ))}
                </span>
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}
