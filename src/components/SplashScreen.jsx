import { useEffect, useState } from 'react'
import { useIsFetching } from '@tanstack/react-query'
import { shouldSkipSplash } from '../utils/reloadTrace'

// Écran de lancement (refait le 25/12, demande utilisateur).
//
// Le logo n'est plus dessiné ici : il est DANS index.html (`#boot`), pour s'afficher
// dès l'ouverture, avant même le chargement de l'app (avant, écran noir pendant ce
// temps). C'est le même logo que l'icône de l'écran d'accueil (« Stat » / « Footix »
// sur deux lignes, fond anthracite teinté rouge), sans le ballon sur le i.
// Ce composant ne fait que piloter cet élément :
//   1. au montage de React → classe `go` : le ballon arrive en roulant et se pose
//      sur le i, le trait rouge souligne le nom (animations CSS dans index.html) ;
//   2. fondu de sortie, puis l'élément est retiré du DOM.
// Lancement à froid seulement (composant monté une fois dans App.jsx), et rien
// quand l'app se recharge d'elle-même (mise à jour, voir reloadTrace.js) : le logo
// est alors retiré tout de suite.
//
// Durée : ni fixe ni arbitraire — tant que des requêtes React Query sont en cours
// (`useIsFetching`), bornée par MIN_MS (le ballon se pose à 2,7 s et le trait finit
// à 3,2 s : l'animation n'est jamais coupée) et MAX_MS (jamais bloqué derrière).
const MIN_MS = 3500
const MAX_MS = 4000
const FADE_MS = 500

const bootEl = () => document.getElementById('boot')

export function SplashScreen() {
  const [skip] = useState(() => shouldSkipSplash())
  const [fading, setFading] = useState(false)
  const [mountedAt] = useState(() => Date.now())
  const isFetching = useIsFetching()

  // Démarrage de l'animation (ou retrait immédiat si on ne doit pas la montrer).
  useEffect(() => {
    const el = bootEl()
    if (!el) return
    if (skip) {
      el.remove()
      return
    }
    el.classList.add('go')
  }, [skip])

  // Filet de sécurité : fondu au plus tard à MAX_MS.
  useEffect(() => {
    if (skip) return
    const t = setTimeout(() => setFading(true), MAX_MS)
    return () => clearTimeout(t)
  }, [skip])

  // Fondu dès que plus rien ne charge, mais jamais avant MIN_MS.
  useEffect(() => {
    if (skip || fading || isFetching > 0) return
    const remaining = Math.max(0, MIN_MS - (Date.now() - mountedAt))
    const t = setTimeout(() => setFading(true), remaining)
    return () => clearTimeout(t)
  }, [isFetching, fading, mountedAt, skip])

  // Fondu CSS puis retrait de l'élément.
  useEffect(() => {
    if (!fading) return
    bootEl()?.classList.add('boot--fading')
    const t = setTimeout(() => bootEl()?.remove(), FADE_MS)
    return () => clearTimeout(t)
  }, [fading])

  return null
}
