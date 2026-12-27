// Onglet « Direct » / « Récit » des pages de match (27/12, demande utilisateur) : le déroulé du
// match phrase par phrase (commentaire écrit d'ESPN, traduit en français par commentaryFr.js).
// Demandé seulement quand l'onglet est ouvert ; toutes les 30 s pendant le match.
import { useQuery } from '@tanstack/react-query'
import { buildCommentary } from '../utils/commentaryFr'
import '../commentary.css'

const ICON = {
  goal: '⚽',
  yellow: null,
  red: null,
  sub: '⇄',
  shot: '◎',
  post: '▮',
  corner: '⚑',
  offside: '⚐',
  foul: '•',
  period: '⏱',
  info: '•',
}

function useCommentary(eventId, slug, live) {
  return useQuery({
    queryKey: ['commentary', eventId, slug],
    queryFn: async () => {
      const r = await fetch(
        `/espn?commentary=1&eventId=${encodeURIComponent(eventId)}&slug=${encodeURIComponent(slug)}`,
      )
      if (!r.ok) throw new Error(String(r.status))
      return r.json()
    },
    enabled: !!eventId && !!slug,
    refetchInterval: q => (live && !q.state.data?.done ? 30_000 : false),
    staleTime: live ? 20_000 : 10 * 60_000,
  })
}

export function CommentaryTab({ eventId, slug, live = false }) {
  const { data, isLoading, isError } = useCommentary(eventId, slug, live)
  if (!eventId || !slug) return <p className="cmt__empty">Texte du match indisponible pour cette rencontre.</p>
  if (isLoading) return <p className="cmt__empty">Chargement du texte du match…</p>
  if (isError) return <p className="cmt__empty">Texte du match indisponible pour le moment.</p>
  const lines = buildCommentary(data?.rows)
  if (!lines.length) return <p className="cmt__empty">Le texte du match apparaîtra ici dès le coup d’envoi.</p>
  return (
    <ol className="cmt">
      {lines.map(l => (
        <li key={l.key} className={`cmt__row cmt__row--${l.kind}`}>
          <span className="cmt__min">{l.minute}</span>
          <span className="cmt__icon" aria-hidden="true">
            {l.kind === 'yellow' || l.kind === 'red' ? (
              <span className={`cmt__card cmt__card--${l.kind}`} />
            ) : (
              ICON[l.kind]
            )}
          </span>
          <span className={`cmt__text${l.translated ? '' : ' cmt__text--en'}`}>{l.text}</span>
        </li>
      ))}
    </ol>
  )
}
