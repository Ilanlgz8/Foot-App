// Fiche joueur (29/12, demande utilisateur : « une belle page pour les joueurs », stats en nombre et
// en pourcentage). Refonte du 29/12 au soir (« pas assez travaillé niveau couleur, bouton » ;
// compétitions dans un menu déroulant au lieu de pastilles côte à côte) : anneaux de % en tête,
// une couleur par bloc, sélecteur de compétition avec logos et buts / passes D. de chacune.
// Adresse /joueur/{nom}-{idESPN}. Données : api/espn.js mode `player` (api/_players.js).
// Pas de photo : ESPN n'en a presque pour personne (vérifié le 29/12 : 0/29 au PSG, 3/33 à Lyon).
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { usePlayer } from '../hooks/usePlayers'
import { buildPlayerStats, POSITION_FR, nationalityFr, sumComps } from '../utils/playerStats'
import { idFromPlayerSlug, playerSlug, espnTeamSlug } from '../utils/teamSlug'
import { translateTeam } from '../data/teamNames'
import { COMPETITIONS, COMPETITION_ESPN_SLUG, DOMESTIC_CUPS } from '../data/competitions'
import { usePlayerSeo } from '../utils/routeMeta'
import '../teamSearchPage.css'
import '../playerPage.css'

// Logo d'une compétition ESPN (slug) d'après les données de l'app.
const EMBLEM_BY_SLUG = (() => {
  const m = {}
  for (const c of COMPETITIONS) {
    const sl = COMPETITION_ESPN_SLUG[c.id]
    if (sl && c.emblem && !m[sl]) m[sl] = c.emblem
  }
  for (const c of Object.values(DOMESTIC_CUPS)) if (c.slug && c.emblem) m[c.slug] = c.emblem
  return m
})()

// Couleur de chaque bloc de stats.
const SECTION_TONE = {
  Attaque: 'red',
  Passes: 'blue',
  'Duels & défense': 'green',
  Discipline: 'amber',
  Gardien: 'violet',
}
// Pourcentages mis en avant dans les anneaux (dans cet ordre, s'ils existent).
const RING_PICK = {
  G: ['Tirs arrêtés', 'Passes réussies', 'Longs ballons réussis'],
  other: ['Passes réussies', 'Tirs cadrés', 'Duels gagnés'],
}
const RING_SHORT = {
  'Tirs arrêtés': 'Arrêts',
  'Passes réussies': 'Passes',
  'Longs ballons réussis': 'Longs ballons',
  'Tirs cadrés': 'Tirs cadrés',
  'Duels gagnés': 'Duels',
}

function Ring({ item, tone }) {
  const r = 26
  const c = 2 * Math.PI * r
  return (
    <div className={`pp-ring pp-ring--${tone}`}>
      <div className="pp-ringArc">
        <svg viewBox="0 0 64 64" aria-hidden="true">
          <circle cx="32" cy="32" r={r} className="pp-ringBg" />
          <circle
            cx="32"
            cy="32"
            r={r}
            className="pp-ringFg"
            strokeDasharray={`${(item.pct / 100) * c} ${c}`}
            transform="rotate(-90 32 32)"
          />
        </svg>
        <div className="pp-ringVal">
          {item.pct}
          <small>%</small>
        </div>
      </div>
      <div className="pp-ringLbl">{RING_SHORT[item.label] ?? item.label}</div>
      <div className="pp-ringSub">
        {item.a}/{item.b}
      </div>
    </div>
  )
}

function Bar({ item }) {
  return (
    <div className="pp-bar">
      <div className="pp-barTop">
        <span>{item.label}</span>
        <span className="pp-barVal">
          <em>
            {item.a}/{item.b}
          </em>
          <b>
            {item.pct}
            <small>%</small>
          </b>
        </span>
      </div>
      <div className="pp-track" aria-hidden="true">
        <i style={{ width: `${item.pct}%` }} />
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

const compSummary = c => {
  const g = c.detail?.totalGoals ?? c.basic?.totalGoals
  const a = c.detail?.goalAssists ?? c.basic?.goalAssists
  const parts = []
  if (typeof g === 'number') parts.push(`${g} but${g > 1 ? 's' : ''}`)
  if (typeof a === 'number') parts.push(`${a} passe${a > 1 ? 's' : ''} D.`)
  return parts.join(' · ')
}

function CompEmblem({ comp }) {
  const src = EMBLEM_BY_SLUG[comp.slug]
  if (comp.all)
    return (
      <span className="pp-sel__emb pp-sel__emb--all" aria-hidden="true">
        Σ
      </span>
    )
  return src ? (
    <span className="pp-sel__emb">
      <img src={src} alt="" />
    </span>
  ) : (
    <span className="pp-sel__emb pp-sel__emb--none" aria-hidden="true">
      {comp.name.slice(0, 1)}
    </span>
  )
}

/** Menu déroulant des compétitions (logo, nom, buts / passes D. de chacune). */
function CompSelect({ comps, current, onChange }) {
  const [open, setOpen] = useState(false)
  const ref = useRef(null)
  useEffect(() => {
    if (!open) return
    const close = e => {
      if (e.type === 'keydown' ? e.key === 'Escape' : !ref.current?.contains(e.target)) setOpen(false)
    }
    document.addEventListener('pointerdown', close)
    document.addEventListener('keydown', close)
    return () => {
      document.removeEventListener('pointerdown', close)
      document.removeEventListener('keydown', close)
    }
  }, [open])
  return (
    <div className={`pp-sel${open ? ' is-open' : ''}`} ref={ref}>
      <button
        type="button"
        className="pp-sel__btn"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen(o => !o)}
      >
        <CompEmblem comp={current} />
        <span className="pp-sel__txt">
          <span className="pp-sel__lbl">Compétition</span>
          <b>{current.all ? 'Toutes les compétitions' : current.name}</b>
        </span>
        <svg className="pp-sel__chev" viewBox="0 0 20 20" aria-hidden="true">
          <path d="m5 8 5 5 5-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        </svg>
      </button>
      {open && (
        <ul className="pp-sel__menu" role="listbox">
          {comps.map(c => (
            <li key={c.slug}>
              <button
                type="button"
                role="option"
                aria-selected={c === current}
                className={`pp-sel__opt${c === current ? ' is-on' : ''}`}
                onClick={() => {
                  onChange(c.slug)
                  setOpen(false)
                }}
              >
                <CompEmblem comp={c} />
                <span className="pp-sel__txt">
                  <b>{c.all ? 'Toutes les compétitions' : c.name}</b>
                  <span className="pp-sel__lbl">{compSummary(c) || 'Aucun but'}</span>
                </span>
                {c === current && (
                  <svg className="pp-sel__check" viewBox="0 0 20 20" aria-hidden="true">
                    <path
                      d="m4.5 10.5 3.5 3.5 7.5-8"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2.2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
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
  // « Toutes » en premier quand le joueur a joué plusieurs compétitions.
  const comps = useMemo(() => {
    const list = p?.comps ?? []
    return list.length > 1 ? [sumComps(list), ...list] : list
  }, [p?.comps])
  // Par défaut : le championnat (stats détaillées), sinon la 1re compétition.
  const current = comps.find(c => c.slug === compSlug) ?? comps.find(c => c.slug === p?.league) ?? comps[0] ?? null
  const stats = useMemo(() => (current ? buildPlayerStats(current, p?.pos) : null), [current, p?.pos])

  const rings = useMemo(() => {
    if (!stats) return []
    const bars = stats.sections.flatMap(s => s.items.filter(i => i.type === 'bar').map(i => ({ ...i, sec: s.title })))
    const pick = RING_PICK[p?.pos === 'G' ? 'G' : 'other']
    return pick.map(l => bars.find(b => b.label === l)).filter(Boolean)
  }, [stats, p?.pos])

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
      {id && isLoading && <div className="pp-skel" aria-label="Chargement" />}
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
                <span>{p.jersey ?? '–'}</span>
                {p.team?.logo && <img src={p.team.logo} alt="" />}
              </div>
              <div className="pp-id">
                {POSITION_FR[p.pos] && <span className="pp-pos">{POSITION_FR[p.pos]}</span>}
                <h2 className="pp-name">{p.name}</h2>
                {club && (
                  <Link to={`/equipe/${espnTeamSlug({ shortDisplayName: p.team.name })}`} className="pp-club">
                    {club}
                    <svg viewBox="0 0 20 20" aria-hidden="true">
                      <path d="m8 5 5 5-5 5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
                    </svg>
                  </Link>
                )}
              </div>
            </div>
            <div className="pp-tags">
              {nat && <span className="pp-tag">{nat}</span>}
              {p.age != null && <span className="pp-tag">{p.age} ans</span>}
              {p.heightCm && <span className="pp-tag">{(p.heightCm / 100).toFixed(2).replace('.', ',')} m</span>}
              {badges.map(b => (
                <span key={b} className="pp-tag pp-tag--gold">
                  ★ {b}
                </span>
              ))}
            </div>
          </section>

          {current && comps.length > 1 && <CompSelect comps={comps} current={current} onChange={setCompSlug} />}

          {stats && stats.key.length > 0 && (
            <div className={`pp-key pp-key--${stats.key.length}`}>
              {stats.key.map(k => (
                <div
                  key={k.l}
                  className={`pp-cell${['Buts', 'Buts + passes D.', 'Arrêts'].includes(k.l) ? ' pp-cell--hl' : ''}`}
                >
                  <b>{k.v}</b>
                  <span>{k.l}</span>
                </div>
              ))}
            </div>
          )}

          {rings.length >= 2 && (
            <section className="pp-rings">
              {rings.map(r => (
                <Ring key={r.label} item={r} tone={SECTION_TONE[r.sec] ?? 'red'} />
              ))}
            </section>
          )}

          {stats?.sections.map(s => (
            <section key={s.title} className={`pp-sec pp-sec--${SECTION_TONE[s.title] ?? 'red'}`}>
              <h3 className="pp-h">
                <span className="pp-hDot" aria-hidden="true" />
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
