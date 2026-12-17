// Thème de l'app (17/11) : 'neon' (style d'origine, par défaut depuis le 17/12), 'sobre' ou 'jaune'
// (= Sobre + cotes jaunes façon site de paris : nom en entier, chiffres italiques, virgule).
// Posé sur <html> dès le démarrage par le script inline d'index.html :
//   data-theme = 'neon' | 'sobre'   (le thème Jaune EST le thème Sobre…)
//   data-odds  = 'jaune'            (…avec ce réglage en plus, voir theme-sobre.css)
// puis modifié ici depuis la page Profil, sans rechargement.
const KEY = 'sf_theme'
// 'jaune' retiré le 13/12 (demande utilisateur) : un ancien choix « jaune » repasse en Sobre.
const THEMES = ['sobre', 'neon']

export function getTheme() {
  try {
    const v = localStorage.getItem(KEY)
    return THEMES.includes(v) ? v : 'neon'
  } catch {
    return 'neon'
  }
}

export function setTheme(t) {
  const v = THEMES.includes(t) ? t : 'neon'
  try {
    localStorage.setItem(KEY, v)
  } catch {
    /* navigation privée : le choix vaut pour la session */
  }
  const root = document.documentElement
  root.setAttribute('data-theme', v === 'neon' ? 'neon' : 'sobre')
  root.removeAttribute('data-odds')
}

// Démarrage : le script inline d'index.html pose encore data-odds="jaune" pour un ancien choix
// « Jaune » (son empreinte est figée dans la CSP, on n'y touche pas) — on le corrige ici, avant le
// 1er rendu.
export function migrateRemovedThemes() {
  try {
    if (localStorage.getItem(KEY) === 'jaune') setTheme('sobre')
  } catch {
    /* navigation privée */
  }
  document.documentElement.removeAttribute('data-odds')
}

// ── Cotes sur les cartes (18/11) ─────────────────────────────────────────────────────────────────
// Réglage du Profil : masquer les cotes sur les cartes de l'Accueil (Match du jour compris) et de
// la page Match (onglets En direct / Tous les matchs). Les pages d'un match gardent toujours leurs
// cotes. Posé sur <html data-card-odds="off"> (CSS dans hub.css), appliqué au démarrage par main.jsx.
const ODDS_KEY = 'sf_cardOdds'

export function getCardOdds() {
  try {
    return localStorage.getItem(ODDS_KEY) !== 'off'
  } catch {
    return true
  }
}

export function applyCardOdds(show = getCardOdds()) {
  if (show) document.documentElement.removeAttribute('data-card-odds')
  else document.documentElement.setAttribute('data-card-odds', 'off')
}

export function setCardOdds(show) {
  try {
    if (show) localStorage.removeItem(ODDS_KEY)
    else localStorage.setItem(ODDS_KEY, 'off')
  } catch {
    /* navigation privée : vaut pour la session */
  }
  applyCardOdds(show)
}
