import { DkCompLogo } from './DkCompLogo'
// En-tête de compétition (logo + nom + journée) des listes ordinateur.
function groupSub(g) {
  const m = g.matches.find(x => x.matchday != null && x.stage === 'REGULAR_SEASON')
  return m ? `${m.matchday}e journée` : null
}

export function DkCompHead({ group, right = null }) {
  const sub = groupSub(group)
  return (
    <div className="dk-comphead">
      {group.emblem ? (
        <DkCompLogo src={group.emblem} opaque={group.emblemOpaque} size={22} />
      ) : (
        <span className="dk-comphead__dot" style={{ background: group.accent }} />
      )}
      <span className="dk-comphead__txt">
        <span className="dk-comphead__name">{group.name}</span>
        {sub && <span className="dk-comphead__sub">{sub}</span>}
      </span>
      {right}
    </div>
  )
}
