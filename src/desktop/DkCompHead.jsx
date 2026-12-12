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
        <img
          className="dk-comphead__logo"
          src={group.emblem}
          alt=""
          onError={e => (e.currentTarget.style.display = 'none')}
        />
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
