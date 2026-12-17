// Reflet qui suit la souris sur les cartes en verre (17/12, essai « donner de la vie ») : un seul écouteur
// pour toute l'app (ordinateur), qui pose --mx/--my (position du curseur dans la carte) et la classe
// `is-lit` sur la carte survolée. Le rendu est en CSS (desktop.css, bloc « VIE DE L'INTERFACE »).
const SEL = '.dk-mdj2, .dk-mh, .dk-card.dk-lc, .dk-upcoming, .matchs__match, .resultats__card'

if (typeof window !== 'undefined' && !window.__sfGlassFx) {
  window.__sfGlassFx = true
  let lit = null
  let raf = 0
  let last = null
  const apply = () => {
    raf = 0
    const e = last
    const card = e?.target?.closest?.(SEL)
    if (card !== lit) {
      lit?.classList.remove('is-lit')
      lit = card?.closest('.dk-page') ? card : null
      lit?.classList.add('is-lit')
    }
    if (!lit) return
    lit.classList.add('is-lit') // React peut réécrire className (ex. éclair au but) : on la remet.
    const r = lit.getBoundingClientRect()
    lit.style.setProperty('--mx', `${Math.round(e.clientX - r.left)}px`)
    lit.style.setProperty('--my', `${Math.round(e.clientY - r.top)}px`)
    // Légère inclinaison 3D vers le curseur (± 4°).
    const px = (e.clientX - r.left) / r.width - 0.5
    const py = (e.clientY - r.top) / r.height - 0.5
    lit.style.setProperty('--ry', `${(px * 8).toFixed(2)}deg`)
    lit.style.setProperty('--rx', `${(-py * 8).toFixed(2)}deg`)
  }
  window.addEventListener(
    'pointermove',
    e => {
      if (e.pointerType && e.pointerType !== 'mouse') return
      last = e
      if (!raf) raf = requestAnimationFrame(apply)
    },
    { passive: true },
  )
  document.documentElement.addEventListener('mouseleave', () => {
    lit?.classList.remove('is-lit')
    lit = null
  })
}
