// Compos (13/12, AS Roma en 3-4-2-1, signalé par l'utilisateur) : ESPN code souvent les 2 meneurs
// derrière l'avant-centre comme ATTAQUANTS latéralisés (« CF-L » / « CF-R ») et l'avant-centre
// « F ». Avec seulement 4 milieux pour 6 places de milieu (lignes 4 et 2), le « 2 » était rempli
// par les attaquants dans l'ordre gauche→droite : Soulé + MALEN en soutien et DYBALA en pointe,
// alors que la pointe est Malen (« F »).
// Règle : quand les lignes de milieu manquent de joueurs et qu'il y a plus d'attaquants que de
// places en attaque, on fait descendre d'abord les attaquants LATÉRALISÉS (CF-L, CF-R…) ; les
// attaquants centraux (« F », « ST », « CF ») restent en pointe.
export function borrowForwardsForMidLines(mids, fwds, midSlots, fwdSlots, isSided) {
  const deficit = midSlots - mids.length
  const surplus = fwds.length - fwdSlots
  const n = Math.min(deficit, surplus)
  if (!(n > 0)) return { mids, fwds }
  const sided = fwds.filter(p => isSided(p))
  const central = fwds.filter(p => !isSided(p))
  const moved = [...sided, ...central].slice(0, n)
  const movedSet = new Set(moved)
  return { mids: [...mids, ...moved], fwds: fwds.filter(p => !movedSet.has(p)) }
}
