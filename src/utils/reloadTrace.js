// Rechargements voulus par l'app (mise à jour, bouton « Recharger »…) : markReload() juste avant
// location.reload() → pas d'écran de lancement au redémarrage (14/11 : « éviter de relancer
// l'animation deux voire trois fois » après un déploiement).
// Le journal des lancements (sf_boot_log, battement toutes les 5 s, dernière erreur) a été retiré
// le 30/12 : il n'était plus affiché nulle part depuis le retrait de LiveDiag (24/11).
const SKIP_SPLASH_KEY = 'sf_skip_splash'

// eslint-disable-next-line no-unused-vars
export function markReload(_reason) {
  try {
    sessionStorage.setItem(SKIP_SPLASH_KEY, String(Date.now()))
  } catch {
    /* bloqué */
  }
}

// Vrai si ce lancement suit (moins d'une minute) un rechargement déclenché par l'app.
export function shouldSkipSplash() {
  try {
    return Date.now() - Number(sessionStorage.getItem(SKIP_SPLASH_KEY) || 0) < 60_000
  } catch {
    return false
  }
}

// Ménage des clés de l'ancien journal (une fois, sans risque si déjà absentes).
export function clearOldBootLog() {
  try {
    for (const k of ['sf_boot_log', 'sf_heartbeat', 'sf_last_error', 'sf_reload_intent']) localStorage.removeItem(k)
  } catch {
    /* bloqué */
  }
}
