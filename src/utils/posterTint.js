import { compForMatch } from '../data/competitions'

// Fond « couleur du championnat » des cartes de match (posters du mobile), partagé avec les cartes du
// direct sur ordinateur (16/12, demande utilisateur : « chaque couleur pour chaque championnat comme sur
// mobile, c'est l'identité de StatFootix »). Une seule recette : les calques `.poster__bg--*` et
// `.poster__overlay` d'accueil.css, pilotés par ces classes et variables CSS.
export function posterTint(comp, { live = false, finished = false } = {}) {
  const tint = comp?.tint ?? null
  const cls =
    'poster' +
    (live ? ' poster--live' : finished ? ' poster--ft' : '') +
    (tint ? ' poster--tinted' : '') +
    (comp?.tintSoft === true ? ' poster--softTint' : '') +
    // `tintLight` : fond clair/saturé (Ligue 1, Premier League, Serie A) — voir accueil.css.
    (comp?.tintLight ? ' poster--lightTint' : '') +
    // `tintTheme` : habillage dédié à une compétition (Ligue des champions…) — voir competitions.js.
    (comp?.tintTheme ? ` poster--theme-${comp.tintTheme}` : '')
  const style = tint
    ? {
        '--poster-comp': tint,
        ...(comp.tint2 ? { '--poster-comp2': comp.tint2 } : {}),
        ...(comp.tint3 ? { '--poster-comp3': comp.tint3 } : {}),
        ...(comp.tintStops
          ? {
              '--poster-stop-base': comp.tintStops.base,
              '--poster-stop-c2': comp.tintStops.c2,
              '--poster-stop-c3': comp.tintStops.c3,
            }
          : {}),
        // `tintPearl` (optionnel) : dose du voile nacré, 1 par défaut.
        ...(comp.tintPearl != null ? { '--poster-pearl': comp.tintPearl } : {}),
      }
    : undefined
  return { cls, style, tint }
}

// Raccourci à partir d'un match.
export const matchTint = (match, opts = { live: true }) => posterTint(compForMatch(match), opts)
