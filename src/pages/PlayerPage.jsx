// Fiche joueur (29/12, demande utilisateur : « une belle page pour les joueurs », stats en nombre et
// en pourcentage ; design validé sur la démo du 29/12). Adresse /joueur/{nom}-{idESPN}.
// Données : api/espn.js mode `player` (api/_players.js). Pas de photo : ESPN n'en a presque pour
// personne (vérifié le 29/12 : 0/29 au PSG, 3/33 à Lyon) — le numéro sur le blason la remplace.
import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { usePlayer } from '../hooks/usePlayers'
import { buildPlayerStats, POSITION_FR, nationalityFr, sumComps } from '../utils/playerStats'
import { idFromPlayerSlug, playerSlug, espnTeamSlug } from '../utils/teamSlug'
import { translateTeam } from '../data/teamNames'
import { usePlayerSeo } from '../utils/routeMeta'
import '../teamSearchPage.css'
import '../playerPage.css'

function Bar({ item }) {
  return (
    <div className="pp-bar">
      <div className="pp-barTop">
        <span>{item.label}</span>
        <b>
          {item.pct}
          <small>%</small>
        </b>
      </div>
      <div className="pp-track" aria-hidden="true">
        <i style={{ width: `${item.pct}%` }} />
      </div>
      <div className="pp-barSub">
        {item.a} / {item.b}
      </div>
    </div>
  )
}

function Row({ item }) {
  return (
    <div className="pp-row">
      <span>{item.label}</span>
      <span>
        <b>{item.v}</b>
        {item.sub && <em>{item.sub}</em>}
      </span>
    </div>
  )
}

export default function PlayerPage() {
  const navigate = useNavigate()
  const { slug } = useParams()
  const id = idFromPlayerSlug(slug)
  const { data: p, isLoading, isError } = usePlayer(id)
  const [compSlug, setCompSlug] = useState(null)

  // Adresse canonique (nom à jour) une fois la fiche chargée.
  useEffect(() => {
    if (p?.name && p.id) {
      const want = playerSlug(p.name, p.id)
      if (want !== slug) navigate(`/joueur/${want}`, { replace: true })
    }
  }, [p?.name, p?.id, slug, navigate])

  usePlayerSeo(p)

  const realComps = p?.comps ?? []
  // Pastille « Toutes » en premier quand le joueur a joué plusieurs compétitions.
  const comps = useMemo(() => {
    const list = p?.comps ?? []
    return list.length > 1 ? [sumComps(list), ...list] : list
  }, [p?.comps])
  // Par défaut : le championnat (stats détaillées), sinon la 1re compétition.
  const current = comps.find(c => c.slug === compSlug) ?? comps.find(c => c.slug === p?.league) ?? comps[0] ?? null
  const stats = useMemo(() => (current ? buildPlayerStats(current, p?.pos) : null), [current, p?.pos])

  const nat = nationalityFr(p?.nat, translateTeam)
  const club = p?.team?.name ? translateTeam(p.team.name) || p.team.name : null
  const leagueName = realComps.find(c => c.slug === p?.league)?.name
  const badges = [
    p?.leader?.goals && leagueName ? `Meilleur buteur de ${leagueName}` : null,
    p?.leader?.assists && leagueName ? `Meilleur passeur de ${leagueName}` : null,
  ].filter(Boolean)

  return (
    <div className="teamSearchPage pp">
      <div className="teamSearchPage__header">
        <button className="teamSearchPage__back" onClick={() => navigate(-1)} aria-label="Retour" type="button">
          ‹
        </button>
        <h1 className="teamSearchPage__title">Fiche joueur</h1>
      </div>

      {!id && <p className="teamSearchPage__hint">Joueur introuvable.</p>}
      {id && isLoading && <p className="teamSearchPage__hint">Chargement…</p>}
      {id && !isLoading && (isError || !p) && (
        <p className="teamSearchPage__hint">Fiche indisponible pour le moment. Réessaie dans un instant.</p>
      )}

      {p && (
        <>
          <section className="pp-hero">
            {p.jersey && (
              <div className="pp-num" aria-hidden="true">
                {p.jersey}
              </div>
            )}
            <div className="pp-top">
              <div className="pp-badge">
                {p.jersey ?? '–'}
                {p.team?.logo && <img src={p.team.logo} alt="" />}
              </div>
              <div className="pp-id">
                <h2 className="pp-name">{p.name}</h2>
                <div className="pp-meta">
                  {POSITION_FR[p.pos] ?? ''}
                  {POSITION_FR[p.pos] && club ? ' · ' : ''}
                  {club && (
                    <Link to={`/equipe/${espnTeamSlug({ shortDisplayName: p.team.name })}`} className="pp-club">
                      {club}
                    </Link>
                  )}
                </div>
              </div>
            </div>
            <div className="pp-tags">
              {nat && <span className="pp-tag">{nat}</span>}
              {p.age != null && <span className="pp-tag">{p.age} ans</span>}
              {p.heightCm && <span className="pp-tag">{(p.heightCm / 100).toFixed(2).replace('.', ',')} m</span>}
              {badges.map(b => (
                <span key={b} className="pp-tag pp-tag--red">
                  {b}
                </span>
              ))}
            </div>
            {stats && (
              <div className={`pp-key pp-key--${stats.key.length}`}>
                {stats.key.map(k => (
                  <div key={k.l} className="pp-cell">
                    <b>{k.v}</b>
                    <span>{k.l}</span>
                  </div>
                ))}
              </div>
            )}
          </section>

          {comps.length > 1 && (
            <div className="pp-chips" role="tablist">
              {comps.map(c => (
                <button
                  key={c.slug}
                  type="button"
                  role="tab"
                  aria-selected={c === current}
                  className={`pp-chip${c === current ? ' on' : ''}`}
                  onClick={() => setCompSlug(c.slug)}
                >
                  {c.name}
                </button>
              ))}
            </div>
          )}

          {stats?.sections.map(s => (
            <section key={s.title} className="pp-sec">
              <h3 className="pp-h">
                {s.title}
                {s.aside && <small>{s.aside}</small>}
              </h3>
              {s.items.map(it =>
                it.type === 'bar' ? <Bar key={it.label} item={it} /> : <Row key={it.label} item={it} />,
              )}
            </section>
          ))}

          {current?.all && (
            <p className="teamSearchPage__hint">
              Total de la saison, toutes compétitions confondues. Stats détaillées : choisis une compétition.
            </p>
          )}
          {stats && !stats.detailed && !current?.all && (
            <p className="teamSearchPage__hint">Stats détaillées non publiées pour cette compétition.</p>
          )}
          {!realComps.length && <p className="teamSearchPage__hint">Aucun match joué cette saison.</p>}
          <p className="pp-source">Saison {p.season} · stats ESPN</p>
        </>
      )}
    </div>
  )
}
