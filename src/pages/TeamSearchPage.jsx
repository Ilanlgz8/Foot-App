/**
 * TeamSearchPage — route /equipe, "fiche équipe" (demande utilisateur
 * 28/10) : chercher une équipe (ex. PSG) et voir le récap de tous ses
 * matchs depuis le début de la saison, toutes compétitions de club
 * couvertes par l'app confondues (voir useTeamSearch.js pour le détail des
 * compétitions), avec un filtre par compétition et des stats/forme récente.
 *
 * Recherche et agrégation PAR NOM (teamSearch.js) — aucun id n'est commun
 * entre les différentes sources (FD.org pour les 5 grands championnats + C1,
 * ESPN pour les 2 autres coupes européennes), donc impossible de relier les
 * matchs d'une même équipe entre compétitions autrement que par son nom.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import {
  useTeamSearchMatches,
  useTeamStandingsMulti,
  useTeamScorersMulti,
  NATIONAL_COMP_CODES,
} from '../hooks/useTeamSearch'
import { useLineups, useFdLineups } from '../hooks/useMatchDetail'
import { scorersUpdateDue } from '../hooks/useScorers'
import { normalizeTeamQuery, teamMatchesQuery, teamIdentityKey, teamDisplayName } from '../utils/teamSearch'
import { outcomeForSide, finalScore } from '../utils/matchUtils'
import { translateTeam } from '../data/teamNames'
import { COMPETITIONS, NO_SCORERS_COMPS, DOMESTIC_CUPS } from '../data/competitions'
import { getTeamColor, hexToRgbTriplet } from '../data/teamPhotos'
import { FormDiamonds } from '../accueil/FormDiamonds'
import { StandingsTable } from '../components/StandingsTable'
import { getStandingsRules } from '../data/standingsRules'
import LineupPitch from '../components/LineupPitch'
import { slugFromKey, keyFromSlug } from '../utils/teamSlug'
import { useTeamSeo } from '../utils/routeMeta'
import { usePlayerIndexes } from '../hooks/usePlayers'
import { searchPlayers } from '../utils/playerSearch'
import { playerSlug } from '../utils/teamSlug'
import { POSITION_FR, nationalityFr } from '../utils/playerStats'
import { COMPETITION_ESPN_SLUG } from '../data/competitions'
import '../teamSearchPage.css'
import '../playerPage.css'

// isCup : un match de coupe garde le code du championnat parent → logo de la COUPE (12/11).
function compEmblem(code, isCup = false) {
  if (isCup && DOMESTIC_CUPS[code]?.emblem) return DOMESTIC_CUPS[code].emblem
  return COMPETITIONS.find(c => c.id === code)?.emblem ?? null
}

function formatMatchDate(utcDate) {
  const d = new Date(utcDate)
  const now = new Date()
  const opts = { day: 'numeric', month: 'short' }
  if (d.getFullYear() !== now.getFullYear()) opts.year = 'numeric'
  return d.toLocaleDateString('fr-FR', opts)
}

function formatKickoffTime(utcDate) {
  return new Date(utcDate).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })
}

// Construit, pour une équipe identifiée (key), la liste de ses matchs à
// partir de TOUTE la donnée déjà fetchée (pas seulement celle qui matchait la
// recherche) — une fois l'équipe trouvée, on veut son récap complet.
function buildTeamProfile(matches, key) {
  const teamMatches = []
  for (const m of matches) {
    const homeKey = teamIdentityKey(m.homeTeam)
    const awayKey = teamIdentityKey(m.awayTeam)
    if (homeKey === key) teamMatches.push({ match: m, isHome: true })
    else if (awayKey === key) teamMatches.push({ match: m, isHome: false })
  }
  // Ordre chronologique (du plus ancien au plus récent, les matchs à venir
  // ferment la liste) — demande explicite utilisateur du 28/10 : l'ancien tri
  // "plus récent d'abord" plaçait les matchs à venir (date la plus grande) au
  // tout début, ce qui repoussait TOUS les matchs déjà joués en bas de liste.
  teamMatches.sort((a, b) => new Date(a.match.utcDate) - new Date(b.match.utcDate))
  return teamMatches
}

function computeStats(rows) {
  let played = 0,
    wins = 0,
    draws = 0,
    losses = 0,
    gf = 0,
    ga = 0,
    cleanSheets = 0
  let homePlayed = 0,
    homeWins = 0,
    homeDraws = 0,
    homeLosses = 0
  let awayPlayed = 0,
    awayWins = 0,
    awayDraws = 0,
    awayLosses = 0

  for (const { match, isHome } of rows) {
    if (match.status !== 'FINISHED') continue
    const outcome = outcomeForSide(match, isHome)
    if (!outcome) continue
    const fs = finalScore(match.score)
    const own = isHome ? fs.home : fs.away
    const opp = isHome ? fs.away : fs.home
    if (own == null || opp == null) continue

    played++
    gf += own
    ga += opp
    // Clean sheet = match terminé sans le moindre but encaissé (demande
    // explicite utilisateur, 28/10 : "mettre possiblement plus de stats,
    // genre par exemple combien de clean sheets").
    if (opp === 0) cleanSheets++
    if (outcome === 'W') wins++
    else if (outcome === 'D') draws++
    else losses++

    if (isHome) {
      homePlayed++
      if (outcome === 'W') homeWins++
      else if (outcome === 'D') homeDraws++
      else homeLosses++
    } else {
      awayPlayed++
      if (outcome === 'W') awayWins++
      else if (outcome === 'D') awayDraws++
      else awayLosses++
    }
  }

  // Forme récente : les 5 derniers matchs joués, du plus ancien (gauche) au
  // plus récent (droite) — même convention que FormDiamonds partout ailleurs
  // dans l'app. rows est maintenant trié du plus ancien au plus récent, donc
  // les 5 derniers matchs JOUÉS de la liste sont déjà dans le bon ordre.
  const form = rows
    .filter(r => r.match.status === 'FINISHED')
    .slice(-5)
    .map(r => outcomeForSide(r.match, r.isHome))
    .filter(Boolean)

  return {
    played,
    wins,
    draws,
    losses,
    gf,
    ga,
    diff: gf - ga,
    cleanSheets,
    form,
    home: { played: homePlayed, wins: homeWins, draws: homeDraws, losses: homeLosses },
    away: { played: awayPlayed, wins: awayWins, draws: awayDraws, losses: awayLosses },
  }
}

function RecordBar({ wins, draws, losses }) {
  const total = wins + draws + losses
  if (total === 0) return <div className="teamSearchPage__recordBar teamSearchPage__recordBar--empty" />
  return (
    <div className="teamSearchPage__recordBar">
      <span
        className="teamSearchPage__recordBarSeg teamSearchPage__recordBarSeg--w"
        style={{ width: `${(wins / total) * 100}%` }}
      />
      <span
        className="teamSearchPage__recordBarSeg teamSearchPage__recordBarSeg--d"
        style={{ width: `${(draws / total) * 100}%` }}
      />
      <span
        className="teamSearchPage__recordBarSeg teamSearchPage__recordBarSeg--l"
        style={{ width: `${(losses / total) * 100}%` }}
      />
    </div>
  )
}

// ⚠️ AJOUT (28/10, demande utilisateur : "la compo la utilisé [...] avec la
// disposition des joueurs etc") — réutilise EXACTEMENT les mêmes sources que
// ComposTab (MatchModal.jsx) pour un match "normal" : ESPN en priorité
// (useLineups, gère aussi les comps ESPN-only UEL/UECL via espnNativeSlug),
// puis football-data.org en repli (useFdLineups, /v4/matches/{id} — no-op
// silencieux si `match.id` n'est pas un vrai id FD.org numérique, ex. un
// match ESPN-sourcé). `LineupPitch` en mode `singleTeam` (voir son
// commentaire) affiche uniquement le côté de l'équipe recherchée, sans
// l'onglet home/away qui n'aurait pas de sens ici (pas de "match" affiché).
// Honnêteté : si aucune des 2 sources n'a la compo pour CE match précis
// (fréquent avant le coup d'envoi suivant, ou pour un vieux match jamais
// republié), rien n'est affiché plutôt qu'un terrain vide trompeur — même
// principe que partout ailleurs dans ce projet (readCacheStale/gaps connus).
// Compo de la fiche équipe : sur le terrain, les 11 titulaires tels qu'ils ont commencé le match (aucun
// changement affiché) ; la liste des remplaçants reste en dessous (30/12, demande utilisateur).
function startersOnly(lineup) {
  // eslint-disable-next-line no-unused-vars
  const starters = (lineup.starters ?? []).map(({ replacedBy, subOff, ...p }) => p)
  return { ...lineup, starters, changes: [] }
}

function TeamLineupSection({ row, hColor, teamCrest }) {
  const { match, isHome } = row
  const isFinished = match.status === 'FINISHED'
  const { data: espnLineups, isLoading: espnLoading } = useLineups(match, isFinished)
  const { data: fdLineups, isLoading: fdLoading } = useFdLineups(match)

  const espnHasData = espnLineups?.home?.starters?.length
  const lineups = espnHasData ? espnLineups : fdLineups?.home?.starters?.length ? fdLineups : null
  const loading = espnLoading || (!espnHasData && fdLoading)
  const teamLineup = lineups ? (isHome ? lineups.home : lineups.away) : null

  if (!teamLineup?.starters?.length) {
    if (!loading) return null
    return (
      <section className="teamSearchPage__section">
        <h3 className="teamSearchPage__sectionTitle">Compo</h3>
        <span className="teamSearchPage__standingsHint">Chargement…</span>
      </section>
    )
  }

  return (
    <section className="teamSearchPage__section">
      <h3 className="teamSearchPage__sectionTitle">
        Compo
        <span className="teamSearchPage__sectionCount">dernier match</span>
      </h3>
      {/* Terrain = titulaires seulement (30/12, demande utilisateur) : pas de changements dessus
          (pastilles qui se retournent, minute de sortie) ; remplaçants listés en dessous. */}
      <LineupPitch home={{ ...startersOnly(teamLineup), crest: teamCrest }} hColor={hColor} singleTeam />
    </section>
  )
}

// Onglet « Classement » (15/11, demande utilisateur) : un tableau récapitulatif — une ligne par
// championnat avec la place de l'équipe, ses points et ses matchs joués. Un appui sur la ligne déroule
// le classement complet juste en dessous ; la ligne reste collée en haut de l'écran pendant qu'on fait
// défiler le tableau, pour le replier sans redescendre tout en bas. Mêmes données que la page
// Classement (useTeamStandingsMulti, aucun appel en plus). Colonne Forme masquée (matchs en plus).
const ordinal = n => (n === 1 ? '1er' : `${n}e`)

function TeamStandingsOverview({ comps, standingsByComp, teamKey }) {
  const [openId, setOpenId] = useState(null)

  return (
    <section className="teamSearchPage__section">
      <div className="teamStandOv">
        <div className="teamStandOv__head">
          <span>Compétition</span>
          <span>Place</span>
          <span>Pts</span>
          <span>J</span>
          <span aria-hidden="true" />
        </div>
        {comps.map(c => {
          const entry = standingsByComp[c.code] ?? { standings: [], loading: false }
          const rows = entry.standings
          const teamRow = rows.find(r => teamIdentityKey(r.team) === teamKey) ?? null
          const open = openId === c.id
          const emblem = compEmblem(c.code, c.isCup)
          const canOpen = rows.length > 0
          return (
            <div key={c.id} className={`teamStandOv__item${open ? ' teamStandOv__item--open' : ''}`}>
              <button
                type="button"
                className="teamStandOv__row"
                aria-expanded={open}
                disabled={!canOpen}
                onClick={() => setOpenId(open ? null : c.id)}
              >
                <span className="teamStandOv__comp">
                  {emblem && <img src={emblem} alt="" />}
                  <span>{c.name}</span>
                </span>
                <span className="teamStandOv__pos">
                  {teamRow ? ordinal(teamRow.position) : entry.loading ? '…' : '—'}
                  {teamRow && rows.length > 0 && <small>/{rows.length}</small>}
                </span>
                <span className="teamStandOv__num">{teamRow?.points ?? '—'}</span>
                <span className="teamStandOv__num">{teamRow?.playedGames ?? '—'}</span>
                <svg
                  className="teamStandOv__chevron"
                  viewBox="0 0 24 24"
                  width="16"
                  height="16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.4"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M6 9l6 6 6-6" />
                </svg>
              </button>
              {open && (
                <div className="teamStandOv__table">
                  <StandingsTable
                    rows={rows}
                    qualificationRules={getStandingsRules(c.code, { teamCount: rows.length })}
                    highlightTeams={teamRow ? [teamRow.team] : []}
                    showForm={false}
                    linkComp={c.code}
                  />
                  <button type="button" className="teamSearchPage__standingsToggle" onClick={() => setOpenId(null)}>
                    <span>Réduire</span>
                    <svg
                      viewBox="0 0 24 24"
                      width="16"
                      height="16"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2.4"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                      style={{ transform: 'rotate(180deg)' }}
                    >
                      <path d="M6 9l6 6 6-6" />
                    </svg>
                  </button>
                </div>
              )}
            </div>
          )
        })}
      </div>
      <p className="teamStandOv__hint">Appuie sur une compétition pour voir le classement complet.</p>
    </section>
  )
}

// ── Fiches joueurs (29/12) : résultats de recherche et onglet Effectif ─────────────────────────
const POS_ORDER = ['G', 'D', 'M', 'F']
const POS_GROUP = { G: 'Gardiens', D: 'Défenseurs', M: 'Milieux', F: 'Attaquants' }
const DOMESTIC_ESPN = ['FL1', 'PL', 'PD', 'BL1', 'SA', 'FL2']

function PlayerLine({ p, showClub }) {
  const sub = [
    showClub ? POSITION_FR[p.pos] : null,
    showClub ? p.team?.name : null,
    !showClub ? nationalityFr(p.nat, translateTeam) : null,
    !showClub && p.age != null ? `${p.age} ans` : null,
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <Link className="fx-p" to={`/joueur/${playerSlug(p.name, p.id)}`}>
      <span className="fx-n">{p.jersey ?? '–'}</span>
      <span className="fx-nm">
        <b>{p.name}</b>
        <span>{sub}</span>
      </span>
      {showClub && p.team?.logo ? (
        <img className="fx-crest" src={p.team.logo} alt="" />
      ) : (
        <span className="fx-ch">›</span>
      )}
    </Link>
  )
}

function SquadTab({ comps, teamKey }) {
  // Championnat seulement (un match de coupe garde le code du championnat parent : un petit club de
  // Coupe de France ne doit pas recevoir l'effectif d'un club de Ligue 1 au nom proche).
  const code = comps
    .filter(c => !c.isCup)
    .map(c => c.code)
    .find(c => DOMESTIC_ESPN.includes(c))
  const slug = code ? COMPETITION_ESPN_SLUG[code] : null
  const { players, isLoading } = usePlayerIndexes(slug ? [slug] : [], !!slug)
  const squad = useMemo(() => {
    if (!slug) return []
    const keyOf = p => normalizeTeamQuery(p.team?.name || '')
    let list = players.filter(p => keyOf(p) === teamKey)
    if (!list.length) {
      // Noms ESPN / football-data.org différents (« Man City » / « Man. City ») : mots entiers.
      const ids = new Set(
        players
          .filter(p => {
            const k = keyOf(p)
            return k && (` ${k} `.includes(` ${teamKey} `) || ` ${teamKey} `.includes(` ${k} `))
          })
          .map(p => p.team.id),
      )
      list = ids.size === 1 ? players.filter(p => ids.has(p.team.id)) : []
    }
    return list
  }, [players, teamKey, slug])

  if (!slug)
    return (
      <p className="teamSearchPage__hint">
        Effectif disponible pour les clubs des grands championnats et de la Ligue 2.
      </p>
    )
  if (isLoading) return <p className="teamSearchPage__hint">Chargement de l'effectif…</p>
  if (!squad.length) return <p className="teamSearchPage__hint">Effectif indisponible pour le moment.</p>
  return (
    <>
      {POS_ORDER.map(pos => {
        const ps = squad.filter(p => p.pos === pos).sort((a, b) => Number(a.jersey) - Number(b.jersey))
        if (!ps.length) return null
        return (
          <div key={pos} className="fx-grp">
            <div className="fx-grpT">
              {POS_GROUP[pos].toUpperCase()} <small>{ps.length}</small>
            </div>
            <div className="fx-list">
              {ps.map(p => (
                <PlayerLine key={p.id} p={p} />
              ))}
            </div>
          </div>
        )
      })}
    </>
  )
}

function TeamProfile({ rows, teamName, teamCrest, teamKey }) {
  const [compFilter, setCompFilter] = useState(null)
  // Onglets (15/11, demande utilisateur : « plusieurs onglets […] pour pas mélanger »).
  const [tab, setTab] = useState('stats')

  const comps = useMemo(() => {
    const byId = new Map()
    for (const { match } of rows) {
      const id = match.competition?.id ?? match.competition?.code
      if (id == null || byId.has(id)) continue
      byId.set(id, {
        id,
        code: match.competition?.code,
        name: match.competition?.name ?? match.competition?.code ?? 'Compétition',
        // ⚠️ isCup (28/10, section Classement ci-dessous) : un match de coupe
        // nationale garde le CODE FD.org du championnat parent (voir
        // fetchEspnCupMatches, espnAdapter.js — ex. une coupe de PD a
        // `competition.code: 'PD'`), seul `competition.id` (synthétique,
        // négatif) le distingue vraiment de la vraie ligue — sans ce flag, un
        // classement serait demandé 2 fois pour le même code FD.org, une pour
        // la ligue et une pour sa coupe (qui n'a de toute façon aucun
        // classement, c'est un tableau à élimination directe).
        isCup: !!match.isCup,
      })
    }
    return [...byId.values()]
  }, [rows])

  // ⚠️ AJOUT (28/10, demande utilisateur : "le classement de l'equipe pour
  // chaque championat ou elle participe et en cours surtout") — seules les
  // compétitions à classement (pas les coupes à élimination directe, voir
  // isCup ci-dessus) sont envoyées au hook de classement.
  const standingsCompCodes = useMemo(
    // Sélections nationales : pas de classement/buteurs ici (voir NATIONAL_COMP_CODES).
    () => [...new Set(comps.filter(c => !c.isCup && c.code && !NATIONAL_COMP_CODES.has(c.code)).map(c => c.code))],
    [comps],
  )
  const standingsByComp = useTeamStandingsMulti(standingsCompCodes)
  // "en cours surtout" : la compétition du tout prochain match à venir de
  // l'équipe (rows est trié chronologiquement, voir buildTeamProfile — le
  // premier match pas encore joué dans cet ordre est le plus proche) est mise
  // en avant en tête de liste ; si plus aucun match à venir (fin de saison),
  // on garde l'ordre naturel des compétitions.
  const currentCompId = useMemo(
    () => rows.find(r => r.match.status !== 'FINISHED')?.match.competition?.id ?? null,
    [rows],
  )

  // ⚠️ AJOUT (28/10, demande utilisateur : "les meilleurs buteurs de
  // l'equipe") — NO_SCORERS_COMPS (UEL/UECL, voir competitions.js) renvoie
  // déjà [] proprement depuis fetchScorersData, filtré ici uniquement pour
  // ne PAS afficher de bloc vide "0 buteur" trompeur pour ces 2 compétitions
  // — honnêteté : pas de source fiable, on ne montre rien plutôt qu'un faux
  // "aucun buteur".
  const scorersCompCodes = useMemo(() => standingsCompCodes.filter(c => !NO_SCORERS_COMPS.has(c)), [standingsCompCodes])
  // ⚠️ AJOUT (02/11, constat utilisateur : "si on fait un appel pour la CAN
  // alors qu'elle joue pas ce jour-là, ça sert à rien") — calculé depuis
  // `rows` (les matchs de l'équipe DÉJÀ chargés, aucun fetch en plus), même
  // règle que Classement.jsx (isScorersLiveWindow, useScorers.js) : seules
  // les compétitions ayant un match de CETTE équipe dans la vraie fenêtre
  // live (coup d'envoi à +200min) gardent le TTL serveur court (5min) —
  // les autres (ex. CAN hors période de tournoi) passent au TTL long (24h).
  const liveCompCodes = useMemo(() => {
    const live = new Set()
    const finishedByComp = {}
    for (const r of rows) {
      const code = r.match.competition?.code
      if (!code) continue
      if (r.match.status === 'FINISHED') {
        if (!finishedByComp[code]) finishedByComp[code] = []
        finishedByComp[code].push(r.match)
      }
    }
    // ⚠️ AJOUT (04/11, même trou que Classement.jsx — voir needsScorersCatchUp,
    // useScorers.js) : sans ça, un match fini pendant que personne n'avait la
    // fiche équipe ouverte reste bloqué 24h sur le total d'avant le match.
    for (const code of Object.keys(finishedByComp)) {
      if (scorersUpdateDue(finishedByComp[code], code)) live.add(code)
    }
    return live
  }, [rows])
  const scorersByComp = useTeamScorersMulti(scorersCompCodes, liveCompCodes)

  const filteredRows = useMemo(() => {
    if (compFilter == null) return rows
    return rows.filter(r => (r.match.competition?.id ?? r.match.competition?.code) === compFilter)
  }, [rows, compFilter])

  const stats = useMemo(() => computeStats(filteredRows), [filteredRows])
  const color = getTeamColor(teamName)
  const rgb = hexToRgbTriplet(color)

  // ⚠️ AJOUT (28/10, demande utilisateur : "la compo la utilisé [...] avec la
  // disposition des joueurs") — la compo du DERNIER match joué, pas une
  // moyenne/compo la plus fréquente statistique : interroger la compo de
  // chacun des 15-40 matchs de la saison coûterait autant de requêtes FD.org
  // individuelles, un risque de rafale déjà documenté comme sensible dans ce
  // projet (suspensions de compte FD.org, voir CLAUDE.md) pour un gain
  // marginal — la dernière compo connue est déjà l'information la plus
  // directe et la plus utile ("la compo utilisée" au sens propre).
  const lastPlayedRow = useMemo(() => {
    const played = rows.filter(r => r.match.status === 'FINISHED')
    return played.length > 0 ? played[played.length - 1] : null
  }, [rows])

  return (
    <div className="teamSearchPage__profile" style={{ '--team-color': color, '--team-color-rgb': rgb }}>
      {/* ⚠️ REDESSINÉ (28/10, round 3 — retour utilisateur : "là où il y a la
          forme récente [...] faut un peu améliorer ça [...] faire une
          disposition vraiment carrée, vraiment propre. Bien lisible pour
          l'utilisateur") : l'ancienne ligne horizontale (blason à gauche,
          colonne texte à droite) devient une vraie carte carrée centrée —
          blason en tête, nom, puis le bilan V/N/D, puis un bloc "Forme
          récente" séparé et titré (au lieu d'un simple rang de losanges
          collé sous le nom) pour une lecture plus claire, bloc par bloc. */}
      <div className="teamSearchPage__hero">
        <div className="teamSearchPage__profileCrestWrap">
          {teamCrest ? (
            <img
              src={teamCrest}
              alt=""
              className="teamSearchPage__profileCrest"
              onError={e => {
                e.currentTarget.style.display = 'none'
              }}
            />
          ) : (
            <span className="teamSearchPage__profileCrestFallback">{teamName.charAt(0)}</span>
          )}
        </div>
        <h2 className="teamSearchPage__profileName">{teamName}</h2>
        <span className="teamSearchPage__heroRecord">
          {stats.wins}V {stats.draws}N {stats.losses}D<span className="teamSearchPage__heroRecordSep">·</span>
          {stats.played} match{stats.played > 1 ? 's' : ''}
        </span>
        {stats.form.length > 0 && (
          <div className="teamSearchPage__heroForm">
            <span className="teamSearchPage__heroFormLabel">Forme récente</span>
            <FormDiamonds form={stats.form} />
          </div>
        )}
      </div>

      <div className="teamSearchPage__tabs" role="tablist">
        {[
          ['stats', 'Statistiques'],
          ...(standingsCompCodes.length > 0 ? [['classement', 'Classement']] : []),
          ['matchs', 'Matchs'],
          ...(comps.some(c => !c.isCup && DOMESTIC_ESPN.includes(c.code)) ? [['effectif', 'Effectif']] : []),
        ].map(([k, label]) => (
          <button
            key={k}
            type="button"
            role="tab"
            aria-selected={tab === k}
            className={`teamSearchPage__tab${tab === k ? ' teamSearchPage__tab--active' : ''}`}
            onClick={() => setTab(k)}
          >
            {label}
          </button>
        ))}
      </div>

      {tab !== 'classement' && tab !== 'effectif' && comps.length > 1 && (
        <div className="teamSearchPage__compChips">
          <button
            type="button"
            className={`teamSearchPage__compChip${compFilter == null ? ' teamSearchPage__compChip--active' : ''}`}
            onClick={() => setCompFilter(null)}
          >
            Toutes
          </button>
          {comps.map(c => {
            const emblem = compEmblem(c.code, c.isCup)
            return (
              <button
                key={c.id}
                type="button"
                className={`teamSearchPage__compChip${compFilter === c.id ? ' teamSearchPage__compChip--active' : ''}`}
                onClick={() => setCompFilter(c.id)}
              >
                {emblem && <img src={emblem} alt="" />}
                <span>{c.name}</span>
              </button>
            )
          })}
        </div>
      )}

      {tab === 'effectif' && <SquadTab comps={comps} teamKey={teamKey} />}

      {tab === 'classement' && standingsCompCodes.length > 0 && (
        <TeamStandingsOverview
          comps={[...comps]
            .filter(c => !c.isCup && standingsCompCodes.includes(c.code))
            .sort((a, b) => (a.id === currentCompId ? -1 : b.id === currentCompId ? 1 : 0))}
          standingsByComp={standingsByComp}
          teamKey={teamKey}
        />
      )}

      {tab === 'stats' && (
        <>
          {/* ⚠️ REDESSINÉ (28/10, round 4 — retour utilisateur : "disposition
          générale" pointée comme le point à revoir). Les 3 anciennes sections
          (Bilan / Buts / Domicile-Extérieur), chacune sa propre carte avec
          son propre titre et sa propre marge, donnaient une suite de blocs
          détachés les uns des autres plutôt qu'une vraie lecture d'ensemble.
          Fusionnées en UN seul panneau "Statistiques", avec 3 rangées
          séparées par de fines lignes internes plutôt que par des cartes
          distinctes — un seul cadre, une seule respiration visuelle, la
          structure interne reste lisible via les séparateurs et les
          libellés, pas via un empilement de boîtes. */}
          <section className="teamSearchPage__statsPanel">
            <h3 className="teamSearchPage__sectionTitle">Statistiques</h3>

            <div className="teamSearchPage__statsPanelRow teamSearchPage__statsPanelRow--record">
              <div className="teamSearchPage__recordNums">
                <span className="teamSearchPage__recordNum teamSearchPage__recordNum--w">
                  {stats.wins}
                  <small>V</small>
                </span>
                <span className="teamSearchPage__recordNum teamSearchPage__recordNum--d">
                  {stats.draws}
                  <small>N</small>
                </span>
                <span className="teamSearchPage__recordNum teamSearchPage__recordNum--l">
                  {stats.losses}
                  <small>D</small>
                </span>
              </div>
              <RecordBar wins={stats.wins} draws={stats.draws} losses={stats.losses} />
              <span className="teamSearchPage__recordCaption">
                {stats.played} match{stats.played > 1 ? 's' : ''} joué{stats.played > 1 ? 's' : ''}
              </span>
            </div>

            <div className="teamSearchPage__statsPanelDivider" />

            <div className="teamSearchPage__statsPanelRow teamSearchPage__statsPanelRow--goals">
              <div className="teamSearchPage__goalPill">
                <span className="teamSearchPage__goalPillValue">{stats.gf}</span>
                <span className="teamSearchPage__goalPillLabel">Marqués</span>
              </div>
              <div className="teamSearchPage__goalPill">
                <span className="teamSearchPage__goalPillValue">{stats.ga}</span>
                <span className="teamSearchPage__goalPillLabel">Concédés</span>
              </div>
              <div className="teamSearchPage__goalPill">
                <span className="teamSearchPage__goalPillValue">{stats.diff > 0 ? `+${stats.diff}` : stats.diff}</span>
                <span className="teamSearchPage__goalPillLabel">Différence</span>
              </div>
              <div className="teamSearchPage__goalPill teamSearchPage__goalPill--cs">
                <span className="teamSearchPage__goalPillValue">{stats.cleanSheets}</span>
                <span className="teamSearchPage__goalPillLabel">Clean sheets</span>
              </div>
            </div>

            <div className="teamSearchPage__statsPanelDivider" />

            <div className="teamSearchPage__statsPanelRow teamSearchPage__statsPanelRow--homeaway">
              <div className="teamSearchPage__homeAwayBlock">
                <span className="teamSearchPage__homeAwayLabel">Domicile</span>
                <span className="teamSearchPage__homeAwayRecord">
                  {stats.home.wins}V {stats.home.draws}N {stats.home.losses}D
                </span>
                <RecordBar wins={stats.home.wins} draws={stats.home.draws} losses={stats.home.losses} />
              </div>
              <div className="teamSearchPage__homeAwayDivider" />
              <div className="teamSearchPage__homeAwayBlock">
                <span className="teamSearchPage__homeAwayLabel">Extérieur</span>
                <span className="teamSearchPage__homeAwayRecord">
                  {stats.away.wins}V {stats.away.draws}N {stats.away.losses}D
                </span>
                <RecordBar wins={stats.away.wins} draws={stats.away.draws} losses={stats.away.losses} />
              </div>
            </div>
          </section>

          {/* ⚠️ AJOUT (28/10, demande utilisateur : "les meilleurs buteurs de
          l'equipe") — top 5 buteurs de l'équipe par compétition (football-
          data.org, voir NO_SCORERS_COMPS plus haut pour les 2 compétitions
          sans source fiable, UEL/UECL, volontairement absentes d'ici). */}
          {scorersCompCodes.length > 0 && (
            <section className="teamSearchPage__section">
              <h3 className="teamSearchPage__sectionTitle">Meilleurs buteurs</h3>
              {scorersCompCodes.map(code => {
                const comp = comps.find(c => c.code === code && !c.isCup)
                const entry = scorersByComp[code] ?? { scorers: [], loading: false }
                const teamScorers = entry.scorers
                  .filter(s => teamIdentityKey(s.team) === teamKey)
                  .sort((a, b) => (b.goals ?? 0) - (a.goals ?? 0))
                  .slice(0, 5)
                if (!entry.loading && teamScorers.length === 0) return null
                return (
                  <div key={code} className="teamSearchPage__scorersBlock">
                    <span className="teamSearchPage__scorersCompLabel">{comp?.name ?? code}</span>
                    {entry.loading && teamScorers.length === 0 ? (
                      <span className="teamSearchPage__standingsHint">Chargement…</span>
                    ) : (
                      <ul className="teamSearchPage__scorersList">
                        {teamScorers.map(s => (
                          <li key={s.player?.id ?? s.player?.name} className="teamSearchPage__scorersRow">
                            <span className="teamSearchPage__scorersName">
                              {translateTeam(s.player?.name) || s.player?.name}
                            </span>
                            <span className="teamSearchPage__scorersGoals">
                              {s.goals} but{s.goals > 1 ? 's' : ''}
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )
              })}
            </section>
          )}

          {/* ⚠️ AJOUT (28/10, demande utilisateur : "la compo la utilisé [...]
          avec la disposition des joueurs") — voir TeamLineupSection plus bas
          dans ce fichier pour le détail des sources (ESPN puis FD.org, même
          mécanisme que ComposTab dans MatchModal.jsx). */}
          {lastPlayedRow && <TeamLineupSection row={lastPlayedRow} hColor={color} teamCrest={teamCrest} />}
        </>
      )}

      {tab === 'matchs' && (
        <section className="teamSearchPage__section">
          <h3 className="teamSearchPage__sectionTitle">
            Tous les matchs
            <span className="teamSearchPage__sectionCount">{filteredRows.length}</span>
          </h3>
          {/* ⚠️ REDESSINÉ (28/10, retour utilisateur : "pour la liste des matchs,
            vraiment faire un truc vraiment plus pro, plus design, comme un peu
            dans la page programme et résultats") — même grammaire visuelle que
            ResultCard.jsx (Résultats) / le bloc "matchs__*" de Match.jsx
            (Programme) : grille 3 colonnes équipe/centre/équipe, gros blasons
            ronds, score en gros chiffres (police d'affichage, vert si
            victoire), badge "Terminé". Pas identique : affiche les 2 VRAIS
            côtés domicile/extérieur (comme sur ces 2 pages) mais met en
            évidence le côté de l'équipe recherchée (anneau coloré + nom en
            couleur d'équipe) — information que ces 2 pages n'ont pas besoin de
            donner, propre à une fiche équipe. */}
          <ul className="teamSearchPage__matchList">
            {filteredRows.map(({ match, isHome }) => {
              const fs = finalScore(match.score)
              const played = match.status === 'FINISHED'
              const outcome = played ? outcomeForSide(match, isHome) : null
              const rowKind = played ? (outcome ? outcome.toLowerCase() : 'none') : 'upcoming'
              const hs = fs.home
              const as_ = fs.away
              const hWin = played && hs != null && as_ != null && hs > as_
              const aWin = played && hs != null && as_ != null && as_ > hs
              const draw = played && hs != null && as_ != null && hs === as_
              const homeName = translateTeam(match.homeTeam?.shortName || match.homeTeam?.name || '?')
              const awayName = translateTeam(match.awayTeam?.shortName || match.awayTeam?.name || '?')

              return (
                <li key={match.id} className={`teamSearchPage__matchRow teamSearchPage__matchRow--${rowKind}`}>
                  <div className="teamSearchPage__matchHead">
                    <span className="teamSearchPage__matchDate">{formatMatchDate(match.utcDate)}</span>
                    <span className="teamSearchPage__matchComp">{match.competition?.name}</span>
                  </div>
                  <div className="teamSearchPage__matchBody">
                    <div className={`teamSearchPage__matchSide${isHome ? ' teamSearchPage__matchSide--self' : ''}`}>
                      <div className="teamSearchPage__matchCrestWrap">
                        {match.homeTeam?.crest ? (
                          <img
                            src={match.homeTeam.crest}
                            alt=""
                            data-team={match.homeTeam?.name}
                            onError={e => {
                              e.currentTarget.style.display = 'none'
                            }}
                          />
                        ) : (
                          <span className="teamSearchPage__matchCrestFb">{homeName.charAt(0)}</span>
                        )}
                      </div>
                      <span className="teamSearchPage__matchSideName">{homeName}</span>
                    </div>

                    <div className="teamSearchPage__matchCenter">
                      {played ? (
                        <>
                          <span className="teamSearchPage__matchFtBadge">Terminé</span>
                          <div className="teamSearchPage__matchScoreRow">
                            <span
                              className={`teamSearchPage__matchScoreNum${hWin ? ' teamSearchPage__matchScoreNum--win' : ''}${draw ? ' teamSearchPage__matchScoreNum--draw' : ''}`}
                            >
                              {hs ?? '–'}
                            </span>
                            <span className="teamSearchPage__matchScoreDash">–</span>
                            <span
                              className={`teamSearchPage__matchScoreNum${aWin ? ' teamSearchPage__matchScoreNum--win' : ''}${draw ? ' teamSearchPage__matchScoreNum--draw' : ''}`}
                            >
                              {as_ ?? '–'}
                            </span>
                          </div>
                        </>
                      ) : (
                        <>
                          <span className="teamSearchPage__matchKickoffLabel">À venir</span>
                          <span className="teamSearchPage__matchKickoff">{formatKickoffTime(match.utcDate)}</span>
                        </>
                      )}
                    </div>

                    <div className={`teamSearchPage__matchSide${!isHome ? ' teamSearchPage__matchSide--self' : ''}`}>
                      <div className="teamSearchPage__matchCrestWrap">
                        {match.awayTeam?.crest ? (
                          <img
                            src={match.awayTeam.crest}
                            alt=""
                            data-team={match.awayTeam?.name}
                            onError={e => {
                              e.currentTarget.style.display = 'none'
                            }}
                          />
                        ) : (
                          <span className="teamSearchPage__matchCrestFb">{awayName.charAt(0)}</span>
                        )}
                      </div>
                      <span className="teamSearchPage__matchSideName">{awayName}</span>
                    </div>
                  </div>
                </li>
              )
            })}
          </ul>
        </section>
      )}
    </div>
  )
}

export default function TeamSearchPage() {
  const navigate = useNavigate()
  const { slug } = useParams()
  const { matches, isLoading } = useTeamSearchMatches()
  // Recherche de joueurs gardée dans l'adresse (?joueurs=kane) : retrouvée en revenant d'une fiche.
  const [query, setQuery] = useState(() =>
    slug ? '' : (new URLSearchParams(window.location.search).get('joueurs') ?? ''),
  )
  // 29/12 : page « Fiches » — Équipes | Joueurs. Le choix est dans l'adresse (?joueurs) pour le
  // retrouver en revenant d'une fiche joueur.
  const [searchParams, setSearchParams] = useSearchParams()
  const playersMode = !slug && searchParams.has('joueurs')
  const setMode = joueurs => {
    if (slug) navigate(joueurs ? '/equipe?joueurs' : '/equipe')
    else setSearchParams(joueurs ? { joueurs: '' } : {}, { replace: true })
    setQuery('')
  }
  const {
    players: allPlayers,
    isLoading: playersLoading,
    isError: playersError,
    isPartial: playersPartial,
  } = usePlayerIndexes(undefined, playersMode)
  const playerResults = useMemo(
    () => (playersMode ? searchPlayers(allPlayers, query) : []),
    [playersMode, allPlayers, query],
  )

  // 28/12 : la fiche d'une équipe a sa propre adresse (/equipe/paris-sg) — partageable et
  // référencée par Google (sitemap). L'équipe affichée vient TOUJOURS de l'adresse.
  const slugKey = slug ? keyFromSlug(slug) : null

  const normalizedQuery = normalizeTeamQuery(query)

  const candidates = useMemo(() => {
    if (normalizedQuery.length < 2) return []
    const byKey = new Map()
    for (const m of matches) {
      for (const team of [m.homeTeam, m.awayTeam]) {
        if (!team || !teamMatchesQuery(team, normalizedQuery)) continue
        const key = teamIdentityKey(team)
        if (!byKey.has(key)) {
          byKey.set(key, { key, displayName: teamDisplayName(team), crest: team.crest, count: 0 })
        }
        byKey.get(key).count++
      }
    }
    return [...byKey.values()].sort((a, b) => b.count - a.count)
  }, [matches, normalizedQuery])

  // Équipe de l'adresse : clé exacte, sinon (adresse venue d'une autre source, ex. sitemap ESPN
  // alors que la saison vient de football-data.org) l'équipe qui correspond le mieux au nom de
  // l'adresse — puis l'adresse est remplacée par la bonne.
  const team = useMemo(() => {
    if (!slugKey) return null
    const byKey = new Map()
    for (const m of matches) {
      for (const t of [m.homeTeam, m.awayTeam]) {
        if (!t) continue
        const key = teamIdentityKey(t)
        const exact = key === slugKey
        // Hors clé exacte : le nom de l'adresse en MOTS ENTIERS (« angers » ≠ « rangers »).
        // Ou l'inverse : nom affiché plus court que celui de l'adresse (« lask » pour « lask linz »).
        const shorter = key.length >= 4 && slugKey.startsWith(`${key} `)
        if (!exact && !shorter && !` ${key} `.includes(` ${slugKey} `)) continue
        const e = byKey.get(key) ?? { key, displayName: teamDisplayName(t), crest: null, count: 0, exact }
        if (!e.crest && t.crest) e.crest = t.crest
        e.count++
        byKey.set(key, e)
      }
    }
    const list = [...byKey.values()].sort((a, b) => b.count - a.count)
    const exact = list.find(e => e.exact)
    // Même nom en plus long avec bien plus de matchs (adresse « atletico » venue d'une coupe ESPN,
    // saison complète sous « Atlético Madrid ») : c'est la vraie fiche.
    const fuller = list.find(e => !e.exact && ` ${e.key} `.includes(` ${slugKey} `))
    if (exact && (isLoading || !fuller || fuller.count < 3 * exact.count)) return exact
    // Repli approché seulement une fois toutes les compétitions chargées (sinon une équipe d'une
    // compétition arrivée plus tôt pourrait passer devant).
    if (isLoading) return null
    return fuller ?? list[0] ?? null
  }, [matches, slugKey, isLoading])

  const selectedKey = team?.key ?? null

  useEffect(() => {
    if (team && team.key !== slugKey) navigate(`/equipe/${slugFromKey(team.key)}`, { replace: true })
  }, [team, slugKey, navigate])

  // Champ de recherche : nom de l'équipe affichée.
  // Champ vidé en revenant sur /equipe (bouton retour), sauf si c'est la frappe qui y a ramené.
  const typedRef = useRef(false)
  const hadTeamRef = useRef(false)
  useEffect(() => {
    if (team?.displayName) {
      setQuery(team.displayName)
      hadTeamRef.current = true
    } else if (!slug && hadTeamRef.current && !typedRef.current) {
      // Retour d'une fiche équipe vers /equipe : on vide le nom de l'équipe (pas au 1er
      // affichage, qui peut reprendre une recherche de joueurs ?joueurs=…).
      setQuery('')
      hadTeamRef.current = false
    }
    typedRef.current = false
  }, [team?.displayName, slug])

  useTeamSeo(team && team.key === slugKey ? team : null)

  const teamRows = useMemo(() => {
    if (!selectedKey) return []
    return buildTeamProfile(matches, selectedKey)
  }, [matches, selectedKey])

  const handlePick = candidate => {
    setQuery(candidate.displayName)
    navigate(`/equipe/${slugFromKey(candidate.key)}`)
  }

  const handleQueryChange = e => {
    setQuery(e.target.value)
    if (playersMode) setSearchParams({ joueurs: e.target.value }, { replace: true })
    if (slug) {
      typedRef.current = true
      navigate('/equipe', { replace: true })
    }
  }

  const selected = team
  const showSuggestions = !slug && !playersMode && normalizedQuery.length >= 2

  return (
    <div className="teamSearchPage">
      <div className="teamSearchPage__header">
        <button className="teamSearchPage__back" onClick={() => navigate(-1)} aria-label="Retour" type="button">
          ‹
        </button>
        <h1 className="teamSearchPage__title">Fiches</h1>
      </div>

      <div className="fx-seg" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={!playersMode}
          className={!playersMode ? 'on' : ''}
          onClick={() => setMode(false)}
        >
          Équipes
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={playersMode}
          className={playersMode ? 'on' : ''}
          onClick={() => setMode(true)}
        >
          Joueurs
        </button>
      </div>

      <div className="teamSearchPage__searchWrap">
        <input
          className="teamSearchPage__searchInput"
          type="text"
          value={query}
          onChange={handleQueryChange}
          placeholder={
            playersMode
              ? 'Cherche un joueur… (Dembélé, Kane, Yamal…)'
              : 'Cherche une équipe ou un pays… (PSG, Real Madrid, France…)'
          }
          autoFocus={!slug}
        />

        {showSuggestions && (
          <div className="teamSearchPage__suggestions">
            {candidates.length === 0 ? (
              <p className="teamSearchPage__suggestEmpty">Aucune équipe trouvée.</p>
            ) : (
              candidates.slice(0, 8).map(c => (
                <button key={c.key} type="button" className="teamSearchPage__suggestItem" onClick={() => handlePick(c)}>
                  {c.crest && (
                    <img
                      src={c.crest}
                      alt=""
                      data-team={c.name}
                      onError={e => {
                        e.currentTarget.style.display = 'none'
                      }}
                    />
                  )}
                  <span>{c.displayName}</span>
                </button>
              ))
            )}
          </div>
        )}
      </div>

      {playersMode && normalizedQuery.length >= 2 && (
        <div className="fx-list fx-results">
          {playerResults.map(p => (
            <PlayerLine key={p.id} p={p} showClub />
          ))}
          {playersPartial && !playersLoading && (
            <p className="teamSearchPage__suggestEmpty">Liste incomplète : un championnat n'a pas pu être chargé.</p>
          )}
          {!playerResults.length && (
            <p className="teamSearchPage__suggestEmpty">
              {playersLoading
                ? 'Chargement des joueurs…'
                : playersError
                  ? 'Joueurs indisponibles pour le moment.'
                  : 'Aucun joueur trouvé.'}
            </p>
          )}
        </div>
      )}

      {playersMode && normalizedQuery.length < 2 && (
        <p className="teamSearchPage__hint">
          Tape le nom d'un joueur des 5 grands championnats ou de la Ligue 2 pour voir sa fiche et ses stats de la
          saison.
        </p>
      )}

      {!slug && !playersMode && normalizedQuery.length < 2 && (
        <p className="teamSearchPage__hint">
          Tape le nom d'une équipe ou d'un pays pour voir tous ses matchs, toutes compétitions confondues (championnat,
          coupe nationale, coupes européennes, compétitions de sélections).
        </p>
      )}

      {isLoading && !slug && !playersMode && <p className="teamSearchPage__hint">Chargement des données…</p>}

      {slug && !selected && (
        <p className="teamSearchPage__hint">
          {isLoading ? 'Chargement des matchs…' : 'Équipe introuvable cette saison.'}
        </p>
      )}

      {selected &&
        (teamRows.length > 0 ? (
          <TeamProfile
            key={selected.key}
            rows={teamRows}
            teamName={selected.displayName}
            teamCrest={selected.crest}
            teamKey={selected.key}
          />
        ) : (
          <p className="teamSearchPage__hint">
            {isLoading ? 'Chargement des matchs…' : 'Aucun match trouvé pour cette équipe cette saison.'}
          </p>
        ))}
    </div>
  )
}
