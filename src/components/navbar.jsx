/**
 * Navbar v2 — refonte navigation
 *
 * Mobile  (<640px) : header [date | StatFootix centré | cloche]
 *                    + bottom tab bar fixe (zone du pouce) avec orb Live central
 * Desktop (≥640px) : header [brand | liens | DIRECT + cloche]
 *
 * Le lien Live (orb mobile + pill DIRECT desktop) est TOUJOURS visible
 * (fini le layout shift ET la disparition totale du point d'accès /live
 * en desktop quand rien n'est en cours) : badge + pulsation/rouge
 * uniquement quand des matchs sont en cours.
 */
import { NavLink, useLocation } from 'react-router-dom'
import { useLiveData } from '../context/LiveProvider'
import { useEffect, useState } from 'react'
import { isCardLive } from '../utils/matchUtils'
import { onMatchStateChange, espnSaysFinal } from '../utils/matchStateTracker'

// Nombre de matchs en direct pour le bouton « Match » et le bouton « Direct » (15/11, « faut que ce
// soit vraiment carré ») : recalculé à chaque donnée ESPN reçue (abonnement) + toutes les 5 s en filet,
// et un match sort du compte dès qu'ESPN siffle la fin — sans attendre la double confirmation.
function useLiveCount(liveMatches) {
  const [, setTick] = useState(0)
  useEffect(() => {
    const bump = () => setTick(t => t + 1)
    const off = onMatchStateChange(bump)
    const id = setInterval(bump, 5_000)
    return () => {
      off()
      clearInterval(id)
    }
  }, [])
  return liveMatches.filter(m => isCardLive(m) && !espnSaysFinal(m.id)).length
}
import NotificationBell from './NotificationBell'
import '../profil.css' // icône profil du haut d'écran (.sfProfileBtn)
import { usePushNotifications } from '../hooks/usePushNotifications'

// La cloche (17/11) est passée dans la page Profil. Son hook faisait aussi, à chaque lancement,
// le re-envoi silencieux de l'abonnement push au serveur (voir usePushNotifications) : on le
// garde monté ici, sans rien afficher, pour ne pas perdre ce re-envoi.
function useWide() {
  const q = '(min-width: 640px)'
  const [wide, setWide] = useState(() => typeof window !== 'undefined' && window.matchMedia(q).matches)
  useEffect(() => {
    const mq = window.matchMedia(q)
    const on = () => setWide(mq.matches)
    mq.addEventListener('change', on)
    return () => mq.removeEventListener('change', on)
  }, [])
  return wide
}

function PushResync() {
  usePushNotifications()
  return null
}
import '../../navbar.css'

// ⚠️ AJOUT (28/10, demande explicite utilisateur : "on met fiche équipe [...]
// pile poil entre [StatFootix et la cloche] [...] une icône bien propre qui
// fait pas ChatGPT ou quoi") — bouton d'accès à la nouvelle route /equipe
// (recherche d'équipe + récap de ses matchs, voir TeamSearchPage.jsx).
// Icône dessinée à la main plutôt que copiée d'une bibliothèque externe
// (contrairement aux icônes de la barre du bas, "récupérées directement
// depuis @tabler/icons") : aucun accès réseau possible dans cet environnement
// vers les sources habituelles de ces icônes (raw.githubusercontent.com/
// cdn.jsdelivr.net, les deux renvoient vide ici — déjà rencontré pour npm/
// Turso, voir CLAUDE.md) pour en récupérer un tracé exact et vérifié. Forme
// volontairement simple et géométrique (jamais une icône de marque/chatbot),
// pour minimiser le risque d'une "contrefaçon" bâclée déjà signalé 2 fois sur
// ce projet pour d'autres icônes approximées à la main (21/09, voir le
// commentaire sur ICONS ci-dessous) — aucune bibliothèque précise n'est
// prétendue reproduite.
// 28/10 — retour utilisateur round 2 : "il est trop petit, on voit à peine
// l'icône" (entre la cloche et le brand, en haut). Bouton/svg agrandis dans
// navbar.css (2.2rem→2.4rem / 1.2rem→1.5rem) + tracé épaissi (1.8→2.2).
// Round 3, MÊME remarque malgré ce premier passage ("soit un peu plus gros
// quand même [...] c'est un peu petit là") : bouton/svg réagrandis une 2e
// fois dans navbar.css (2.4rem→2.7rem / 1.5rem→1.8rem) ET le tracé repassé
// à 2.4 — un tracé qui reste fin relativement à la taille du bouton se
// perçoit toujours comme "petit" même quand le SVG grandit.
// Round 4 (28/10, même jour) : le tracé lui-même (écusson + loupe) jugé
// "pas ouf [...] mettre une vraie icône propre [...] dans le même style"
// que les autres icônes du header — remplacé par une "fiche" (petite carte
// avec un avatar schématique + lignes de texte, cohérent avec "Fiche
// équipe") redessinée pour coller au style de NotificationBell.jsx (le
// seul autre icône du header) : même strokeWidth 2 (au lieu de 2.4),
// mêmes strokeLinecap/strokeLinejoin "round", même nombre réduit de
// chemins simples — plutôt qu'un icône plus complexe/plus illustratif.
// Icône « Mon profil » (17/11) : même trait et même taille que l'icône fiche équipe, sans pastille.
function ProfileIcon() {
  // P1 (choix utilisateur 17/11) : tête + épaules, sans cercle, trait comme la barre du bas.
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="8" r="4" />
      <path d="M4.5 20.5c1.2-3.6 4-5.5 7.5-5.5s6.3 1.9 7.5 5.5" />
    </svg>
  )
}

function TeamSearchIcon() {
  // F1 (choix utilisateur 17/11) : une fiche avec un crayon.
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M14 3H6.5A1.5 1.5 0 0 0 5 4.5v15A1.5 1.5 0 0 0 6.5 21h11a1.5 1.5 0 0 0 1.5-1.5V8z" />
      <path d="M14 3v5h5" />
      <path d="M8.5 13h4M8.5 16.5h6" />
      <path d="m15.5 11.5 3.8-3.8 1.6 1.6-3.8 3.8-2 .4z" />
    </svg>
  )
}

const NAV = [
  { name: 'Accueil', href: '/' },
  { name: 'Direct', href: '/live' },
  { name: 'Programme', href: '/matchs' },
  { name: 'Résultats', href: '/resultats' },
  { name: 'Classement', href: '/classement' },
  { name: 'Pronos', href: '/pronos' },
]

/* Icônes tab bar — variante outline (inactif) + variante pleine (actif).
   Les deux sont rendues, le CSS affiche la bonne selon l'état. */
/* ⚠️ ICÔNES REVUES PUIS PARTIELLEMENT REVERTÉES (21/09) — demande initiale
   ambiguë ("pour programme met le 1er [...] sinon le reste c bon [...] pour
   accueil et resultat") interprétée à tort comme "applique aussi la 1re
   option à Accueil/Résultats" ; l'utilisateur a clarifié juste après que
   "le reste c bon" voulait dire NE PAS LES TOUCHER. Accueil et Résultats
   remis à l'identique de leurs tracés d'origine (avant ce round). Seuls
   Programme (calendar-event) et Classement (chart-bar) restent changés —
   ce sont les seuls explicitement demandés/validés dans l'aperçu. */
const ICONS = {
  '/': (
    <>
      <svg
        className="sfTab__icLine"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M3 10.5L12 3l9 7.5" />
        <path d="M5 9.5V20a1 1 0 001 1h4v-6h4v6h4a1 1 0 001-1V9.5" />
      </svg>
      <svg className="sfTab__icFill" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <path d="M12 2.5l9.5 7.9a1 1 0 01-.64 1.77H20V20a2 2 0 01-2 2h-3.5v-6.5h-5V22H6a2 2 0 01-2-2v-7.83H3.14a1 1 0 01-.64-1.77L12 2.5z" />
      </svg>
    </>
  ),
  '/matchs': (
    <>
      {/* ⚠️ CORRIGÉ (21/09, retour utilisateur : "les icones sont pas les
          memes que tu m'as montrer [...] des contrefacon de temu") — la
          1re version était une approximation dessinée à la main, pas le vrai
          tracé Tabler affiché dans l'aperçu. Remplacé par le VRAI path SVG
          `calendar-event` récupéré directement depuis le package
          @tabler/icons (mêmes coordonnées, viewBox 24x24 identique) —
          uniquement l'épaisseur de trait passe de 2 (défaut Tabler) à 1.8
          pour rester cohérente avec les 3 autres icônes de cette barre. */}
      <svg
        className="sfTab__icLine"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <rect x="4" y="5" width="16" height="16" rx="2" />
        <path d="M16 3v4M8 3v4M4 11h16" />
        <rect x="8" y="15" width="2" height="2" />
      </svg>
      <svg className="sfTab__icFill" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <rect x="4" y="5" width="16" height="16" rx="2.5" />
        <rect x="6.8" y="2.2" width="2.4" height="4.6" rx="1.2" />
        <rect x="14.8" y="2.2" width="2.4" height="4.6" rx="1.2" />
      </svg>
    </>
  ),
  '/resultats': (
    <>
      <svg
        className="sfTab__icLine"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <circle cx="12" cy="12" r="9" />
        <path d="M8.5 12.2l2.4 2.4 4.8-5" />
      </svg>
      <svg className="sfTab__icFill" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <path d="M12 2a10 10 0 100 20 10 10 0 000-20zm4.5 7.3l-5.2 5.5a1 1 0 01-1.44.02L7.5 12.4a1 1 0 111.42-1.4l1.63 1.65 4.5-4.76a1 1 0 111.45 1.38z" />
      </svg>
    </>
  ),
  '/classement': (
    <>
      {/* ⚠️ CORRIGÉ UNE 2E FOIS (21/09, retour utilisateur : "les icones sont
          pas les memes que tu m'as montrer [...] des contrefacon de temu") —
          l'essai précédent (3 rects à la main) était une approximation, pas
          le vrai tracé. Remplacé par la VRAIE géométrie du path Tabler
          `chart-bar` récupéré depuis @tabler/icons (rects décodés depuis le
          path source : x/y/largeur/hauteur/rayon exacts) + la ligne de base
          que la vraie icône a réellement (contrairement à ce qui était
          supposé au 1er correctif). */}
      <svg
        className="sfTab__icLine"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <rect x="3" y="12" width="6" height="8" rx="1.3" />
        <rect x="9" y="8" width="6" height="12" rx="1.3" />
        <rect x="15" y="4" width="6" height="16" rx="1.3" />
        <path d="M4 20h14" />
      </svg>
      <svg className="sfTab__icFill" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <rect x="3" y="12" width="6" height="8" rx="1.3" />
        <rect x="9" y="8" width="6" height="12" rx="1.3" />
        <rect x="15" y="4" width="6" height="16" rx="1.3" />
      </svg>
    </>
  ),
  // Pronos (04/12) : vrai tracé Tabler `trophy` (outline + filled, @tabler/icons 3.19.0), trait 1.8 comme les autres.
  '/pronos': (
    <>
      <svg
        className="sfTab__icLine"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M8 21h8M12 17v4M7 4h10" />
        <path d="M17 4v8a5 5 0 0 1-10 0V4" />
        <path d="M3 9a2 2 0 1 0 4 0a2 2 0 1 0-4 0M17 9a2 2 0 1 0 4 0a2 2 0 1 0-4 0" />
      </svg>
      <svg className="sfTab__icFill" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <path d="M17 3a1 1 0 0 1 .993 .883l.007 .117v2.17a3 3 0 1 1 0 5.659v.171a6.002 6.002 0 0 1 -5 5.917v2.083h3a1 1 0 0 1 .117 1.993l-.117 .007h-8a1 1 0 0 1 -.117 -1.993l.117 -.007h3v-2.083a6.002 6.002 0 0 1 -4.996 -5.692l-.004 -.225v-.171a3 3 0 0 1 -3.996 -2.653l-.003 -.176l.005 -.176a3 3 0 0 1 3.995 -2.654l-.001 -2.17a1 1 0 0 1 1 -1h10zm-12 5a1 1 0 1 0 0 2a1 1 0 0 0 0 -2zm14 0a1 1 0 1 0 0 2a1 1 0 0 0 0 -2z" />
      </svg>
    </>
  ),
}

// Barre du bas (04/12, choix utilisateur) : Accueil · Matchs · [Direct] · Classement · Pronos.
// « Matchs » = Programme + Résultats (sélecteur en haut des 2 pages, MatchsSwitch.jsx) : l'onglet
// reste allumé sur /matchs ET /resultats. Le menu du haut (ordinateur) garde NAV, inchangé.
const TABS_LEFT = [
  { name: 'Accueil', href: '/' },
  { name: 'Matchs', href: '/matchs', also: ['/resultats'] },
]
const TABS_RIGHT = [
  { name: 'Classement', href: '/classement' },
  { name: 'Pronos', href: '/pronos' },
]

/* Ballon de foot — emoji système, net à toutes les tailles.
   Le style/anim (fond sombre, néon, rotation) est porté par .sfTabLive__orb. */
const BallIcon = () => (
  <span className="sfTabLive__ball" aria-hidden="true">
    ⚽
  </span>
)

// ⚠️ SÉPARÉ EN 2 COMPOSANTS (14/09, 14e signalement de la barre du bas
// décollée — voir l'historique complet dans navbar.css/App.jsx) : après 13
// tentatives de patcher `.sfTabbar` en `position: fixed` (portail body,
// couches GPU, watchdogs, scroll-lock #root...), la dernière (restaurer
// `transform: translateZ(0)`) a été confirmée déployée en production ET
// confirmée insuffisante par l'utilisateur (test refait après fermeture
// complète de l'app). Plutôt qu'une 15e théorie sur `.sfTabbar` elle-même,
// changement structurel : `position: fixed` est abandonné entièrement pour
// la barre du bas, au profit d'une mise en page en colonne flex pleine
// hauteur (voir `.appShell`/`.appScroll` dans `App.css` et leur usage dans
// `App.jsx`) où la barre est un simple élément de flux, toujours exactement
// au bas de l'écran par construction — plus aucune classe de bug WebKit liée
// à `position: fixed` (compositing, glissement au scroll, écart viewport
// visuel, ancêtre transformé...) ne peut plus l'affecter, puisqu'elle n'est
// plus jamais positionnée "par-dessus" quoi que ce soit. `Navbar` (header,
// toujours visible en haut, hors de la zone qui défile) et `BottomTabBar`
// (barre du bas, hors de la zone qui défile elle aussi, mais tout en bas de
// la colonne) sont désormais 2 exports distincts pour être placés aux 2
// extrémités de `.appShell` dans `App.jsx`, avec `.appScroll` (contenu
// routé + footer) seul à défiler entre les deux. Le portail direct dans
// `<body>` (10/09) est retiré : il n'a plus lieu d'être, la barre n'a plus
// besoin d'être immunisée contre un ancêtre transformé puisqu'elle n'est
// plus `position: fixed` du tout.
function Navbar() {
  const { liveMatches } = useLiveData()
  // ⚠️ REVU EN PROFONDEUR (constat utilisateur, 20/08 — voir le commentaire
  // détaillé dans Live.jsx, même fix) : `shouldShowLiveWidget` (fenêtre de
  // grâce 8s + mémoire anti-réapparition partagée entre pages) restait
  // instable malgré plusieurs correctifs successifs sur cette même zone
  // (flicker "continue / Terminé mais reste / disparaît puis revient",
  // surtout après une fenêtre où l'app était en arrière-plan). `isCardLive`
  // (matchUtils.js) — le même dérivé STATELESS déjà utilisé par la card
  // classique de l'Accueil, qui elle n'a jamais eu ce problème — remplace la
  // décision ici : `liveCount` reflète l'état courant à chaque render, sans
  // fenêtre de temps ni état à synchroniser entre navbar/Live.jsx/Accueil.jsx.
  // Perd le court affichage "Terminé" avant disparition (l'orb disparaît
  // instantanément dès `ft: true`) — compromis assumé pour ne plus jamais
  // revoir ce flicker. Plus besoin de ticker dédié : `liveCount` se
  // recalcule déjà naturellement au rythme du polling ESPN/FD.org
  // (LiveProvider), exactement comme la card Accueil.
  const liveCount = useLiveCount(liveMatches)
  const wide = useWide()

  return (
    <header className="sfHeader">
      <div className="sfHeader__inner">
        {/* Pronos — mobile uniquement, à la place de la date (voir
              sfHeader__pronosBtn). Le wrapper flex date de l'époque où
              "Mes Paris" l'accompagnait ici (fonctionnalité entièrement
              retirée le 02/09, décision produit : simulation de paris hors
              du périmètre stats/live/notifs de l'app, et sujet sensible
              — classement 18+ des stores, cadre ANJ en France) ; il est
              conservé tel quel pour ne pas toucher au grid-template-columns
              existant du header. */}
        {/* 17/11 : à gauche, la loupe (fiche équipe) — « Pronos » et la cloche sont passés dans la
              page Profil (icône à droite). Mobile uniquement, comme avant. */}
        <div className="sfHeader__leftGroup">
          <NavLink
            to="/profil"
            className={({ isActive }) => (isActive ? 'sfProfileBtn sfProfileBtn--active' : 'sfProfileBtn')}
            aria-label="Mon profil"
            title="Mon profil"
          >
            <ProfileIcon />
          </NavLink>
        </div>

        <NavLink to="/" className="sfHeader__brand">
          <span>Stat</span>Footix
        </NavLink>

        {/* Liens — desktop uniquement. 12/12 (maquette ordinateur validée) : menu centré en pilule,
            « Direct » dedans (point rouge + nombre de matchs en cours) et Pronos ajouté. */}
        <nav className="sfHeader__nav" aria-label="Navigation principale">
          {NAV.map(item => (
            <NavLink
              key={item.href}
              to={item.href}
              end={item.href === '/'}
              className={({ isActive }) => (isActive ? 'sfNavLink sfNavLink--active' : 'sfNavLink')}
            >
              {item.href === '/live' && liveCount > 0 && <span className="sfNavLink__dot" aria-hidden="true" />}
              {item.name}
              {item.href === '/live' && liveCount > 0 && <span className="sfNavLink__count">{liveCount}</span>}
            </NavLink>
          ))}
        </nav>

        <div className="sfHeader__right">
          <NavLink
            to="/equipe"
            className={({ isActive }) => (isActive ? 'teamSearchBtn teamSearchBtn--active' : 'teamSearchBtn')}
            aria-label="Fiche équipe"
            title="Fiche équipe"
          >
            <TeamSearchIcon />
          </NavLink>
          {/* Une seule instance de usePushNotifications (relecture 12/12) : la cloche sur ordinateur
              (elle fait aussi la resynchro), sinon PushResync comme avant. */}
          {wide ? (
            <span className="sfHeader__bell">
              <NotificationBell />
            </span>
          ) : (
            <PushResync />
          )}
          <NavLink
            to="/profil"
            className={({ isActive }) =>
              isActive
                ? 'sfProfileBtn sfProfileBtn--desktop sfProfileBtn--active'
                : 'sfProfileBtn sfProfileBtn--desktop'
            }
            aria-label="Mon profil"
            title="Mon profil"
          >
            <ProfileIcon />
          </NavLink>
        </div>
      </div>
    </header>
  )
}

// ── Barre du bas — mobile uniquement ──
// Composant séparé (voir commentaire au-dessus de Navbar) : plus de portail,
// plus de position:fixed — rendue normalement dans `.appShell` (App.jsx),
// en flux, toujours au bas de l'écran par construction.
export function BottomTabBar({ hidden = false }) {
  const { liveMatches } = useLiveData()
  const liveCount = useLiveCount(liveMatches)
  const { pathname } = useLocation()

  const tab = item => (
    <NavLink
      key={item.href}
      to={item.href}
      end={item.href === '/'}
      className={({ isActive }) =>
        isActive || item.also?.some(p => pathname.startsWith(p)) ? 'sfTab sfTab--active' : 'sfTab'
      }
    >
      {ICONS[item.href]}
      <span className="sfTab__label">{item.name}</span>
    </NavLink>
  )

  return (
    <nav className={`sfTabbar${hidden ? ' sfTabbar--hidden' : ''}`} aria-label="Navigation">
      {TABS_LEFT.map(tab)}

      {/* Orb Direct central — toujours présent, pulse seulement si live */}
      <NavLink
        to="/live"
        className={({ isActive }) =>
          ['sfTabLive', liveCount > 0 ? 'sfTabLive--hasLive' : '', isActive ? 'sfTabLive--active' : '']
            .filter(Boolean)
            .join(' ')
        }
      >
        <span className="sfTabLive__orb">
          <BallIcon />
          {liveCount > 0 && <span className="sfTabLive__count">{liveCount}</span>}
        </span>
        <span className="sfTab__label">Direct</span>
      </NavLink>

      {TABS_RIGHT.map(tab)}
    </nav>
  )
}

export default Navbar
