import { useEffect, useState } from 'react'
import { useIsFetching } from '@tanstack/react-query'
import { shouldSkipSplash } from '../utils/reloadTrace'

// Écran de lancement (refait le 25/12, demande utilisateur).
//
// L'animation n'est plus dessinée ici : elle est DANS index.html (`#boot`, HTML + CSS seuls), pour
// démarrer dès l'ouverture, pendant le chargement de l'app (avant : écran noir le temps du
// chargement, puis l'animation). « Stat » arrive de la gauche, « Footix » de la droite, ils se
// rejoignent au milieu, puis le ballon roule et se pose sur le i et le trait rouge souligne le nom.
// Ce composant ne fait que la sortie : fondu, puis retrait de l'élément.
// Lancement à froid seulement (monté une fois dans App.jsx). Quand l'app se recharge d'elle-même
// (mise à jour, voir reloadTrace.js), l'élément est retiré tout de suite.
//
// Les durées comptent depuis l'ouverture de la page (performance.now()), pas depuis le montage de
// React, puisque l'animation a démarré avant lui :
//   - jamais avant MIN_MS (le ballon se pose à 3,2 s : l'animation n'est jamais coupée) ;
//   - dès que plus rien ne charge (`useIsFetching`) ;
//   - au plus tard à MAX_MS (jamais bloqué derrière).
const MIN_MS = 3500
const MAX_MS = 4500
const FADE_MS = 500

const bootEl = () => document.getElementById('boot')
const sincePageStart = () => performance.now()

export function SplashScreen() {
  const [skip] = useState(() => shouldSkipSplash())
  const [fading, setFading] = useState(false)
  const isFetching = useIsFetching()

  // Rechargement de mise à jour : pas d'animation.
  useEffect(() => {
    if (skip) bootEl()?.remove()
  }, [skip])

  // Filet de sécurité : fondu au plus tard à MAX_MS.
  useEffect(() => {
    if (skip) return
    const t = setTimeout(() => setFading(true), Math.max(0, MAX_MS - sincePageStart()))
    return () => clearTimeout(t)
  }, [skip])

  // Fondu dès que plus rien ne charge, mais jamais avant MIN_MS.
  useEffect(() => {
    if (skip || fading || isFetching > 0) return
    const t = setTimeout(() => setFading(true), Math.max(0, MIN_MS - sincePageStart()))
    return () => clearTimeout(t)
  }, [isFetching, fading, skip])

  // Fondu CSS puis retrait de l'élément.
  useEffect(() => {
    if (!fading) return
    bootEl()?.classList.add('boot--fading')
    const t = setTimeout(() => bootEl()?.remove(), FADE_MS)
    return () => clearTimeout(t)
  }, [fading])

  return null
}
