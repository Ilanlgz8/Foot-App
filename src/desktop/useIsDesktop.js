import { useEffect, useState } from 'react'

// Vrai sur ordinateur (≥ 1025 px) : mêmes bornes que les vues dk-* d'Accueil et de Direct.
export function useIsDesktop() {
  const [isDesktop, setIsDesktop] = useState(
    () => typeof window !== 'undefined' && window.matchMedia('(min-width: 1025px)').matches,
  )
  useEffect(() => {
    const mq = window.matchMedia('(min-width: 1025px)')
    const onChange = () => setIsDesktop(mq.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])
  return isDesktop
}
