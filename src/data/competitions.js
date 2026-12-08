// ⚠️ LOGOS MIS À JOUR (02/09, fournis par l'utilisateur) : Ligue 1 (nouvelle
// identité), Premier League, Bundesliga et Serie A. Tous recadrés au plus
// près du contenu avant intégration, et compressés en palette (aplats à peu
// de couleurs, aucune perte visible) — le poids compte, c'est une PWA :
//   • Premier League : 1024x600 avec le lion perdu au milieu d'un aplat
//     violet → recadré 256x256 (tel quel, `object-fit: contain` l'aurait
//     rendu minuscule, exactement le défaut corrigé le même jour) ; 45 → 16 ko
//   • Ligue 1 : 960x1200 → 256x256 ; 15,6 → 5,7 ko
//   • Serie A : marge noire du fichier source retirée, recadré sur le badge
//     blanc lui-même (736x736 → 172x256)
//   • Bundesliga : recadré sur sa zone non transparente (300x300 → 246x246)
//
// ⚠️ RECADRAGE ÉTENDU (02/09, constat utilisateur : "le carré blanc, faut
// qu'il s'adapte à chaque logo, qu'il n'y ait pas de blanc autour"). Le CSS
// ne peut pas deviner la marge TRANSPARENTE cuite dans un fichier : elle
// s'affiche comme du blanc dans la pastille. Mesurée sur tous les logos, puis
// recadrée sur le contenu réel là où elle était visible :
//   • coupe-du-monde.png : 28% de marge (640x640 → 286x604) — de loin le pire
//   • caf-can.png        : 3%  (347x326 → 327x306)
//   • euro-generic.png   : 3%  (413x500 → 388x475)
// Les autres étaient déjà collés à leur contenu (vérifié un par un).
//
// `emblemOpaque` distingue les logos à FOND PLEIN — vérifié sur les pixels :
// tuile bleue Ligue 1 (#085DFE), violette Premier League (#39003D), badge
// blanc Serie A, aucune transparence — de ceux tracés sur fond transparent
// (Bundesliga, LaLiga…). Les premiers ne doivent PAS être posés dans la
// pastille blanche de la carte "Match du jour" : ça ferait un carré de
// couleur dans un carré blanc. Ils remplissent leur cadre eux-mêmes, la
// tuile EST la pastille. Les seconds gardent le fond blanc, sans quoi leurs
// tracés sombres seraient invisibles sur le fond sombre de la carte.
import bundesligaLogo from '../assets/leagues/bundesliga-2026.png'
import laligaLogo from '../assets/leagues/laliga-ea-sports.svg'
import ligue1Logo from '../assets/leagues/ligue1-2026.png'
// version blanche sur fond transparent (sans la tuile bleue) : image à partager (shareCard.js, emblemOnDark)
import ligue1LogoOnDark from '../assets/leagues/ligue1-2026-transparent.png'
import premierLeagueLogo from '../assets/leagues/premier-league-2026.png'
import serieALogo from '../assets/leagues/serie-a-2026.png'
import worldCupLogo from '../assets/leagues/coupe-du-monde.png'
import championsLeagueLogo from '../assets/leagues/ldc.png'
// europa-league.png / conference-league.png : mêmes assets que ldc.png ci-
// dessus (même style visuel — fond noir plein, ballon/coupe + texte "UEFA
// ... LEAGUE", déjà validé en prod pour la C1), désormais utilisés (demande
// utilisateur, 23/07 : "et pour la ligue europa et la ligue conference espn
// prend ça en compte normalement ?" → intégration complète ajoutée).
import europaLeagueLogo from '../assets/leagues/europa-league.png'
import conferenceLeagueLogo from '../assets/leagues/conference-league.png'
// Vrais logos ajoutés par l'utilisateur (12/07) — tous nettoyés/détourés :
// - CAF : logo officiel de la confédération, utilisé génériquement pour la
//   CAN comme il n'existe pas de logo CAN intemporel (pratique standard, ex.
//   beIN/RMC Sport). Recadré : le fichier d'origine avait beaucoup de marge
//   vide autour (rendait le logo visuellement plus petit que les autres).
// - Nations League : fond blanc/damier (artefact du site source) retiré,
//   texte "UEFA NATIONS LEAGUE" recoloré en blanc (gris-bleu terne
//   à l'origine, peu lisible sur fond sombre).
// - Euro : euro-generic.png, recadré depuis le logo ESPN "UEFA European
//   Championship" (leaguelogos/soccer/500-dark/74.png, fourni par
//   l'utilisateur) sur l'écusson trophée + arc-en-ciel de drapeaux
//   uniquement — bandeau texte "UEFA / EURO2024 / GERMANY" retiré (coupe
//   nette sur les lignes 100% transparentes qui séparaient déjà icône et
//   texte). ⚠️ Reste visuellement daté de l'édition 2024 (aucune vraie
//   alternative générique trouvée, même limite réseau que les autres), mais
//   bien plus lisible en petit — l'ancien fichier (euro-real.png, tout bleu
//   avec le texte complet) donnait un simple blob bleu illisible en petit
//   (retour utilisateur).
// - Copa America : fond "damier transparent" (en réalité cuit dans les
//   pixels JPEG du site source) aplati en blanc uni plutôt que rendu
//   transparent — le trophée blanc se confondait avec ce damier, une vraie
//   transparence aurait mangé une partie du trophée (testé). Résultat :
//   disque blanc plein (comme la plupart des logos de compétition), coins
//   du canvas d'origine découpés en cercle.
import nationsLeagueLogo from '../assets/leagues/nations-league-real.png'
import canLogo from '../assets/leagues/caf-can.png'
import euroLogo from '../assets/leagues/euro-generic.png'
import copaAmericaLogo from '../assets/leagues/copa-america-real.png'
// Logo officiel Ligue 3 (fourni par l'utilisateur le 12/11, coins blancs détourés).
import ligue3Logo from '../assets/leagues/ligue3.png'
// Logo officiel Ligue 2 BKT (fourni par l'utilisateur le 12/11, coins blancs détourés).
import ligue2Logo from '../assets/leagues/ligue2.png'
import coupeDeFranceLogo from '../assets/leagues/coupe-de-france.png'
import copaDelReyLogo from '../assets/leagues/copa-del-rey.png'
import faCupLogo from '../assets/leagues/fa-cup.png'
import coppaItaliaLogo from '../assets/leagues/coppa-italia.png'
import dfbPokalLogo from '../assets/leagues/dfb-pokal.png'

// Slug ESPN correspondant à chaque compétition — c'est cet identifiant que
// cron-goals.js utilise pour boucler sur les matchs (ESPN_SLUGS), donc c'est
// ce qu'on stocke comme favori côté abonnement push (voir useFavoriteComps.js)
// pour un filtre serveur simple, sans ambiguïté de nom d'équipe/traduction.
export const COMPETITION_ESPN_SLUG = {
  FL1: 'fra.1',
  PL: 'eng.1',
  PD: 'esp.1',
  BL1: 'ger.1',
  SA: 'ita.1',
  CL: 'uefa.champions',
  WC: 'fifa.world',
  EC: 'uefa.euro',
  NL: 'uefa.nations',
  CAN: 'caf.nations',
  // Qualifications CAN 2027 (14/11, constat utilisateur : Maroc–Niger absent) : ESPN les couvre en
  // direct (scores, buts, compos, stats, 12 groupes au classement — vérifié).
  CANQ: 'caf.nations_qual',
  COPA: 'conmebol.america',
  UEL: 'uefa.europa',
  UECL: 'uefa.europa.conf',
  // Tours de qualification des coupes d'Europe (14/11, demande utilisateur) : ESPN, direct complet
  // (vérifié sur juillet-août 2026). Joués de juillet à fin août.
  CLQ: 'uefa.champions_qual',
  UELQ: 'uefa.europa_qual',
  UECLQ: 'uefa.europa.conf_qual',
  // Ligue 2 (12/11) : ESPN la couvre en direct (scores, buts, cartons, compos, stats — vérifié).
  FL2: 'fra.2',
  // Compléments de saison (14/11, demande utilisateur : « qu'on suive tout, de 0 à 100 ») — slugs
  // ESPN vérifiés le 14/11 (scoreboard 200, saisons précédentes présentes).
  ECQ: 'uefa.euroq', // Qualifications Euro 2028 (mars 2027 → mars 2028)
  BARL1: 'fra.1.promotion.relegation', // Play-offs Ligue 2 + barrage L1/L2 (mai)
  BARBL: 'ger.playoff.relegation', // Barrage Bundesliga / 2. Bundesliga (fin mai)
  SCE: 'esp.super_cup', // Supercoupe d'Espagne (janvier)
  SCI: 'ita.super_cup', // Supercoupe d'Italie (décembre/janvier)
  DSC: 'ger.super_cup', // Supercoupe d'Allemagne (août)
  USC: 'uefa.super_cup',
  // Supercoupes nationales (16/08, demande explicite utilisateur) — voir
  // NATIONAL_SUPER_CUP_SLUGS dans espnSlugs.js pour le détail/la vérification.
  TDC: 'fra.super_cup',
  CS: 'eng.charity',
}

// ID numérique football-data.org réel des 6 grands championnats club —
// nécessaire quand ces comps sont exceptionnellement sourcées depuis ESPN
// (useTodayMatches.js, useUpcomingMatchesAllComps dans useMatchs.js) : sans
// lui, elles récupéreraient un competition.id à `null` (SYNTHETIC_COMP_ID,
// espnAdapter.js, n'a pas d'entrée pour elles — seulement pour les comps
// 100% ESPN comme NL/CAN/COPA), cassant le matching live (api/fifa-live.js,
// COMP_ESPN[fdMatch.competition?.id]) et le regroupement par compétition
// ailleurs dans l'app.
export const MAJOR_LEAGUE_FD_ID = { CL: 2001, PL: 2021, FL1: 2015, PD: 2014, BL1: 2002, SA: 2019 }

// Code football-data.org de la division INFÉRIEURE directe de chaque grand
// championnat — sert de repli pour un club fraîchement promu (aucune donnée
// dans SA nouvelle compétition la saison passée, ex. Hull City en PL
// 2026-27, voir calcProno.js computeLambdasWithPromotion). Demande
// utilisateur explicite (02/08) : plutôt qu'un neutre plat pour tout promu,
// aller chercher ses stats dans son ancienne division et les injecter avec
// une forte décote de confiance (LOWER_DIV_SHRINK_K).
// ⚠️ Honnêteté : PL→ELC est le SEUL code vérifié en réel (appel FD.org
// direct, 02/08 — réponse valide, Hull absent de la liste Championship
// actuelle, cohérent avec une promotion). Les 4 autres sont des codes
// FD.org standards par convention (jamais eu de 403/vide en usage courant
// sur ce projet pour PL/ELC) mais PAS testés individuellement ici — le verrou
// d'espacement FD.org a bloqué mes tentatives de vérif (FL2 3x en échec).
// Sans risque : useLowerDivisionStats échoue silencieusement sur un code
// invalide (comme tout le reste des fetchs FD.org du projet), donc une
// entrée fausse ici ne casse rien, elle prive juste ce repli de données.
export const LOWER_DIVISION_FD_CODE = {
  PL: 'ELC', // Championship — vérifié 02/08
  FL1: 'FL2', // Ligue 2 — assumé, non vérifié (verrou FD.org)
  PD: 'SD', // Segunda División — assumé, non vérifié
  BL1: 'BL2', // 2. Bundesliga — assumé, non vérifié
  SA: 'SB', // Serie B — assumé, non vérifié
}

// ⚠️ TheSportsDB : testé comme 3e repli classement (23/07), retiré le même
// jour — la clé publique gratuite plafonne lookuptable.php à 5 lignes
// seulement, quelle que soit la ligue (confirmé par appels réels), donc
// inutilisable pour un classement complet. Voir l'historique git.

// Coupes nationales — non couvertes par football-data.org en free tier (voir
// CLAUDE.md), sourcées via ESPN et fusionnées DANS l'onglet du championnat
// parent (pas d'entrée sidebar dédiée, contrairement à NL/CAN/COPA/EC) —
// demande explicite : "dans ligue 1 on rajoute coupe de france mais à
// l'intérieur de ligue 1, sur les cards on précise juste le nom de la coupe".
// ⚠️ AJOUT SA/BL1 (28/10, demande explicite utilisateur : "rajoute la coupe
// italienne et la coupe d'Allemagne [...] comme ça on a tout") : Coppa
// Italia (SA) et DFB-Pokal (BL1), même mécanisme que FL1/PD/PL — slugs
// vérifiés en direct contre l'API ESPN réelle avant ajout (`ita.coppa_italia`
// = league id 3956 "Coppa Italia" ; `ger.dfb_pokal` = league id 3954 "German
// Cup", vrais matchs/équipes renvoyés pour les 2). Honnêteté, caveat déjà
// signalé à l'utilisateur avant cet ajout : chaque entrée ici étend aussi
// EXTRA_NOTIFY_SLUGS (espnSlugs.js) de façon PERMANENTE — le Worker
// Cloudflare (cf-worker/) interroge ces 2 nouveaux slugs chaque minute, toute
// l'année, qu'il y ait match ou non ce jour-là. Coût qui s'additionne à celui
// déjà existant (FL1/PD/PL) — accepté par l'utilisateur malgré le quota
// d'écritures Turso dépassé le jour même (voir l'entrée "QUOTA D'ÉCRITURES
// TURSO DÉPASSÉ" plus haut dans ce fichier).
// `emblem` (12/11) : logos officiels fournis par l'utilisateur, fond détouré, recadrés et mis à
// 256 px de haut. 2e série (même jour) pour FA Cup (tuile rouge), Copa del Rey (sans texte ni
// filigrane) et DFB-Pokal (disque blanc, fond noir retiré). Coppa Italia : texte bleu nuit passé
// en blanc et bandeau sponsor Frecciarossa retiré, pour la lisibilité sur fond sombre.
export const DOMESTIC_CUPS = {
  FL1: { slug: 'fra.coupe_de_france', name: 'Coupe de France', emblem: coupeDeFranceLogo },
  PD: { slug: 'esp.copa_del_rey', name: 'Copa del Rey', emblem: copaDelReyLogo },
  PL: { slug: 'eng.fa', name: 'FA Cup', emblem: faCupLogo },
  SA: { slug: 'ita.coppa_italia', name: 'Coppa Italia', emblem: coppaItaliaLogo },
  BL1: { slug: 'ger.dfb_pokal', name: 'DFB-Pokal', emblem: dfbPokalLogo },
}

// ⚠️ RÉDUIT (26/09, constat utilisateur : "dans la page classement y'a pas
// toutes les competition dans le dropdown") : NL/CAN/COPA/UEL/UECL étaient
// exclues ici par PRUDENCE depuis l'origine ("jamais vérifié en direct pour
// leur format 'phase de ligue'", voir l'historique git) — en confondant avec
// une limite RÉELLE mais différente (le SCOREBOARD ESPN, utilisé pour
// Programme/Résultats, n'expose effectivement pas proprement la structure de
// groupe). Le endpoint dédié `/apis/v2/sports/soccer/{slug}/standings` (voir
// compactEspnStandings, espnSummaryParse.js) est un endpoint SÉPARÉ, conçu et
// documenté depuis le début spécifiquement pour ce cas — jamais vérifié en
// direct jusqu'ici. Testé en direct (appel réel à cet endpoint, 26/09) pour
// les 5 : NL renvoie bien plusieurs vrais groupes ("Group A1" Italie/Belgique
// …), CAN pareil ("Group A" Mali…), Copa America pareil ("Group A"
// Argentine…), UEL/UECL renvoient une table plate "League Phase" (Lyon/Aston
// Villa…/Strasbourg…, ~32 lignes) — exactement le contrat `{table, groups}`
// que Classement.jsx sait déjà consommer pour WC/EC. Retirées d'ici.
// ⚠️ N'est PLUS utilisé par FavoritesPage.jsx pour filtrer les favoris de
// NOTIFS (voir son commentaire dédié) — l'absence de classement n'a aucun
// rapport avec l'éligibilité aux notifs push, seulement avec l'onglet
// Classement.
// USC/TDC/CS restent exclues pour une raison différente et toujours valide :
// un seul match par an, aucun classement n'a jamais de sens ici (même
// principe que SINGLE_MATCH_COMPS ci-dessus, pour Programme/Résultats).
export const NO_STANDINGS_COMPS = new Set([
  'USC',
  'TDC',
  'CS',
  'CLQ',
  'UELQ',
  'UECLQ',
  'BARL1',
  'BARBL',
  'SCE',
  'SCI',
  'DSC',
])

// ⚠️ AJOUT, "CORRIGÉ" PAR ERREUR, PUIS RE-RÉTABLI LE MÊME JOUR (26/09) :
// d'abord introduit en partant du gap documenté de longue date ("aucune
// alternative gratuite connue ne couvre les BUTEURS", voir CLAUDE.md — testé
// à l'époque : TheSportsDB `lookuptopscorers.php` vide, ESPN `/leaders` vide).
// Suite à la demande utilisateur d'ajouter les buteurs pour ces 5 comps, un
// nouvel endpoint JAMAIS essayé (`/apis/site/v2/sports/soccer/{slug}/
// statistics`) a semblé fonctionner (renvoyait bien des noms/buts plausibles,
// vérifié en direct) — brièvement câblé (`ESPN_SOURCED_SCORERS_COMPS`,
// `compactEspnScorers`). Retiré quelques minutes après déploiement : constat
// utilisateur PRÉCIS et vérifiable ("impossible que haaland il est 4 buts et
// joao felix 2 vu que y'avait meme pas 4 buts et 1 but au portugal
// seulement") — recroisé en direct avec les VRAIS totaux d'équipe du même
// ESPN (`/apis/v2/sports/soccer/uefa.nations/standings`) : Portugal n'a
// marqué QUE 1 but au total (1 match joué) alors que João Félix seul
// apparaissait à 2 buts ; Norvège n'a marqué QUE 3 buts au total alors que
// Haaland (4) + Bobb (2) totalisaient 6 à eux deux — mathématiquement
// impossible pour la saison en cours. Cet endpoint `/statistics` semble donc
// renvoyer un cumul historique/all-time de la compétition (toutes éditions
// confondues), pas un classement de l'édition/saison affichée — aucun
// paramètre de saison/édition trouvé pour le corriger. Leçon retenue : une
// vérification "ça renvoie des noms et des chiffres plausibles" ne suffit
// PAS à confirmer qu'une donnée est correcte, il faut la recouper contre une
// autre source (ici, les propres standings d'ESPN) avant de la considérer
// fiable. NL/CAN/COPA/UEL/UECL restent donc dans NO_SCORERS_COMPS ci-dessous.
//
// ⚠️ NL RETIRÉE de NO_SCORERS_COMPS PUIS RE-AJOUTÉE (26/09 → 30/09) : un calcul
// "maison" avait brièvement remplacé l'endpoint ESPN agrégé pour NL seule
// (`api/espn.js` mode `computedScorers=1`, additionnant le détail but-par-but
// de chaque vrai match joué — vérifié exact en direct sur Norvège 3-2
// Danemark) : le mécanisme lui-même fonctionnait (un vrai bug de gaspillage
// CPU y a même été trouvé et corrigé le 30/09, voir CLAUDE.md), mais restait
// bloqué vide en pratique tant que le quota Upstash mensuel reste épuisé
// (confirmé le 26/09) — Redis indisponible = aucun match ne peut jamais être
// marqué "scanné", donc aucun but jamais agrégé. Demande explicite
// utilisateur (30/09, "autant supp le classement buteur de la lique des
// nation ça sert a rien y'a rien qui s'affiche") : retiré entièrement plutôt
// que gardé pour un affichage vide — NL rejoint CAN/COPA/UEL/UECL, aucune des
// 5 n'a de source de buteurs fiable actuellement. Voir CLAUDE.md pour
// l'historique complet des 2 tentatives (endpoint /statistics, puis calcul
// maison) et git history si le calcul maison doit être repris un jour une
// fois le quota Upstash résolu (code supprimé, pas juste désactivé).
export const NO_SCORERS_COMPS = new Set([
  'NL',
  'CAN',
  'CANQ',
  'COPA',
  'UEL',
  'UECL',
  'L3',
  'FL2',
  'CLQ',
  'UELQ',
  'UECLQ',
  'ECQ',
  'BARL1',
  'BARBL',
  'SCE',
  'SCI',
  'DSC',
])

// ⚠️ AJOUT (16/08, demande explicite utilisateur : "ce genre de championnat
// où c'est qu'un match par an, ne le mets pas dans la liste où y'a tous les
// championnats") : sous-ensemble de NO_STANDINGS_COMPS — contrairement à
// NL/CAN/COPA/UEL/UECL (vrais tournois multi-matchs, juste sans classement
// exploitable), USC/TDC/CS sont un SEUL match par an. Les lister dans le
// sélecteur de championnat (Programme/Résultats — Match.jsx/Resultat.jsx)
// n'a pas de sens à l'année longue (rien à y voir la quasi-totalité du
// temps). Reste néanmoins visibles normalement partout ailleurs : card
// Accueil le jour du match, page match dédiée au clic, favoris notifs
// (FavoritesPage.jsx, n'utilise pas ce filtre — activer/désactiver les
// notifs d'un match par an reste légitime).
export const SINGLE_MATCH_COMPS = new Set(['USC', 'TDC', 'CS'])

// ── Couleur d'ambiance par championnat ───────────────────────────────────────
// ⚠️ RENFORCÉE ET CORRIGÉE (05/09, retour utilisateur : "c'est pas comme je
// t'avais dit, je voulais la couleur du logo du championnat, et si la couleur
// est moche tu l'embellis un chouia").
// La couleur brute du logo est pensée pour un petit aplat, pas pour une grande
// surface sombre : à cette échelle elle devient criarde (bleu Ligue 1 à
// saturation 100%) ou illisible (violet Premier League presque noir).
// D'où une correction SYSTÉMATIQUE, pas un choix au jugé :
//   • la TEINTE n'est jamais touchée — c'est elle qui fait reconnaître le
//     championnat ;
//   • la saturation est plafonnée à 0,80 (au-delà, effet néon sur une grande
//     surface) ;
//   • la luminosité est ramenée dans 0,24–0,44 : plus clair, le texte blanc
//     ne passe plus ; plus sombre, la teinte ne se voit plus.
//
// ⚠️ 2e CORRECTION (05/09, même jour, nouveau retour : "la ligue 1 c'est censé
// être bleu et c'est tout sauf bleu, et la Bundesliga le rouge est trop vif").
// Deux problèmes distincts trouvés au calcul (pas au jugé, voir le détail du
// dégradé dans LiveMatchPage.css) :
//   1. Bleu et rouge à la MÊME saturation/luminosité ne se perçoivent pas
//      pareil. Le fond de carte est un dégradé qui s'assombrit vers le bas
//      (zone la plus visible) : un bleu à L=44% y devenait rgb(12,34,78),
//      trop sombre pour être identifié comme bleu — pendant qu'un rouge à la
//      même L restait vif et entrait en conflit avec le rouge déjà utilisé
//      partout ailleurs dans l'UI (bordure live, minute, pastille "live").
//      Un plafond uniforme en HSL ne peut pas corriger ça : la correction a
//      donc été refaite par famille de teinte plutôt qu'avec une seule règle
//      pour les 5 —
//        • bleus (Ligue 1, Serie A) : légèrement éclaircis/saturés (L≈47%,
//          S≈78%) pour rester lisibles même dilués dans le bas du dégradé ;
//        • le dégradé lui-même a aussi été moins dilué (voir
//          LiveMatchPage.css) pour que la teinte porte sur toute la carte,
//          pas seulement le coin haut.
//   2. Bundesliga et LaLiga sont TOUTES LES DEUX rouges (6° de teinte
//      d'écart) : aucune correction de luminosité/saturation ne les rend
//      moins "criardes" sans les écarter en teinte, ce qui inventerait une
//      couleur que ces logos n'ont pas. Et un rouge assez sombre pour ne pas
//      crier se confond de toute façon avec les accents rouges de l'app
//      (bordure live, minute). Plutôt qu'un compromis raté, ces deux
//      championnats n'ont PLUS de `tint` : fond neutre, comme la Ligue des
//      champions — décision reprise de la proposition de l'utilisateur lui-
//      même ("le reste on fait du noir").
//
// ⚠️ 3e CORRECTION (05/09, même jour, retour utilisateur après coup : "en tout
// noir c'est moche, essaye un mélange de rouge et blanc"). Bundesliga et
// LaLiga retrouvent un `tint`, mais rouge mélangé au BLANC (rosé/saumon) et
// non plus au noir (bordeaux, déjà essayé et rejeté juste avant — "pas trop
// fan", "mauvaise teinte") : même teinte que chaque logo, luminosité/
// saturation remontées vers le blanc plutôt qu'assombries. Ne règle pas le
// point 2 ci-dessus (toujours la même famille de rouge, donc encore assez
// proche du rouge live) — mais un rosé assez clair s'en distingue déjà
// beaucoup mieux visuellement qu'un rouge sombre ou vif. `tintLight: true`
// (comme Ligue 1/Serie A) : la minute passe en blanc, le rouge du point live
// se fondrait sinon dans ce fond.
// ⚠️ AJOUT (05/09, demande utilisateur : "le fond de la card sur la page du
// direct aux couleurs du championnat, genre Ligue 1 en bleu comme le logo").
// Chaque valeur est EXTRAITE du logo réellement utilisé par l'app, pas choisie
// à la main : couleur dominante des pixels du fichier, en ignorant blancs,
// noirs et gris (jamais la couleur d'identité d'un logo). Le détail par
// championnat est noté sur chaque entrée.
// Une compétition sans `tint` garde le fond sombre neutre — c'est le cas de la
// Ligue des champions, dont le logo est strictement noir et blanc : il n'y a
// aucune couleur à en tirer, et en inventer une n'aurait aucun fondement.
export const COMPETITIONS = [
  {
    id: 'FL1',
    // brut #0054fc (bleu dominant du logo, 20 526 px) → corrigé, puis affiné
    // (05/09, 2e passe) pour rester lisible comme bleu même dilué en bas du
    // dégradé — voir le commentaire au-dessus de COMPETITIONS
    // ⚠️ BLEU DU LOGO (06/09, demande finale : "mets le même bleu que le logo
    // de la Ligue 1"). Relevé directement sur le fichier plutôt que repris du
    // commentaire historique : `ligue1-2026.png` est à 76,2% de #085dfe (2e
    // couleur : blanc, 8,8%). C'est donc la couleur de marque exacte.
    // Historique utile : la teinte brute avait été écartée au tout début
    // parce qu'elle rendait mal une fois diluée dans l'ancienne recette de
    // dégradé — d'où les valeurs intermédiaires #1a5cd6 puis #1c5ce0. Cette
    // recette a changé depuis (zones distinctes + voile nacré), la couleur de
    // marque tient maintenant très bien : vérifié en rendu réel, elle reste
    // franchement bleue et distincte du turquoise de la Serie A.
    // ⚠️ AJOUT (05/09, demande utilisateur : "fond bleu clair comme Serie A ou
    // Ligue 1, la minute doit être en blanc pas en rouge"). Le rouge de la
    // minute (voir .lmp__heroMinute, LiveMatchPage.css) se lit mal sur un
    // fond déjà assez clair/saturé — seuls les tints assez CLAIRS sont
    // concernés, pas un fond neutre sombre où le rouge tranche bien.
    tintLight: true,
    // ⚠️ TEXTURE REPRISE (06/09, demande : "pour les cards des matchs de Ligue 1
    // et Premier League faut revoir les couleurs, et Serie A aussi — c'est les
    // bonnes couleurs mais faut améliorer la texture et la couleur").
    // La teinte de base était donc validée : seul le RENDU changeait. Ces
    // championnats utilisaient encore l'ancienne recette (calque fondu en
    // `overlay` avec une variante éclaircie auto-calculée), qui donnait un
    // aplat un peu terne et subissait en plus le voile noir du poster sur
    // l'Accueil. Ils passent sur la même recette que Bundesliga/LaLiga, déjà
    // validée : zones de couleur distinctes (base → couleur 2 → couleur 3),
    // aucune fusion, voile allégé. Bleu Ligue 1 en base, bleu plus vif au
    // centre, blanc en fin de dégradé (couleurs de marque du championnat).
    // ⚠️ `tint3` N'EST PLUS BLANC (06/09, constat utilisateur : "le blanc est
    // en bas à droite seulement, j'aimerais qu'il soit un peu partout").
    // Même cause et même correctif que pour la Premier League : un dégradé
    // linéaire range forcément sa dernière couleur dans un coin, y mettre du
    // blanc ne pouvait donc pas donner un éclat réparti. Le blanc est
    // entièrement porté par le calque nacré (voir .poster--lightTint
    // .poster__bg--gradientTri) ; `tint3` n'est plus qu'un bleu plus clair,
    // qui donne du relief au dégradé sans créer de zone blanche.
    // ⚠️ VOILE NACRÉ ATTÉNUÉ + FIN DE DÉGRADÉ PLUS BLEUE (06/09, constat
    // utilisateur : "diminue un peu le blanc, le bleu est pas assez
    // prononcé"). Le blanc venait de deux sources cumulées : le voile nacré
    // (calque commun) et `tint3` trop clair. Les deux sont redescendus, ce qui
    // laisse le bleu de marque dominer sans supprimer la brillance.
    // ⚠️ PASSÉ EN "MODE PEINTURE" (12/09, constat utilisateur : "y'a que une
    // couleur c fade" — le dégradé linéaire ci-dessus, même retravaillé
    // plusieurs fois, reste un aplat à une seule teinte). Remplacé par
    // `tintTheme: 'fl1'`, voir `.poster--theme-fl1` dans accueil.css — même
    // famille que Ligue des Nations/Coupe du Monde (grands calques flous,
    // pas de gabarit à taches noires puisqu'aucun noir demandé). Palette
    // choisie avec l'utilisateur : bleu uniquement (+ blanc), pas de 2e
    // couleur de marque distincte à ajouter pour ce championnat. Bleu de
    // marque exact repris tel quel (`#085dfe`, déjà validé ci-dessus) +
    // une nuance marine plus sombre + une nuance plus claire pour le relief,
    // + du blanc (déjà présent dans le logo).
    // ⚠️ BUG CORRIGÉ LE MÊME JOUR (constat utilisateur : "pourquoi c pas la
    // même couleur dans livematchpage et matchpage [...] plus foncé") : le
    // champ `tint: '#085dfe'` ci-dessus avait été OUBLIÉ lors du passage en
    // mode peinture (contrairement à PD/BL1/SA où il avait bien été retiré) —
    // `comp?.tint` restant truthy, `MatchPage.jsx`/`LiveMatchPage.jsx`
    // ajoutaient encore la classe `lmp__hero--tinted`, dont la règle CSS
    // `.lmp__hero--tinted.lmp__hero--lightTint .lmp__heroTintC` (3 classes)
    // est plus spécifique que `.lmp__hero--theme-fl1 .lmp__heroTintC` (2
    // classes) — elle reprenait donc la main et affichait l'ancien voile
    // nacré blanc générique à la place du bleu/blanc voulu, PEU IMPORTE
    // l'ordre des règles dans le fichier CSS (la spécificité prime toujours
    // sur l'ordre). Vérifié en direct (`className` du hero contenait bien
    // `lmp__hero--tinted` en trop). `tint` supprimé, `tintLight` conservé
    // (toujours utile pour le texte blanc, indépendant de ce bug).
    // ⚠️ TACHES BLANCHES RÉDUITES LE MÊME JOUR (demande utilisateur suite au
    // retour sur Premier League : "petit pareil pour la ligue 1") — les 2
    // taches blanches de `.poster--theme-fl1` (38%/62% et 38%/60%, la même
    // taille que les taches de couleur principales) rétrécies à ~15-16%/23-
    // 24% pour rester de VRAIES petites touches plutôt qu'une zone étendue,
    // mêmes positions (20% 80%, 45% 12%).
    tintTheme: 'fl1',
    name: "Ligue 1 McDonald's",
    shortName: 'Ligue 1',
    emblem: ligue1Logo,
    // ⚠️ Logo à FOND PLEIN (tuile bleue), pas un tracé sur transparent —
    // voir emblemOpaque plus bas dans ce fichier.
    emblemOpaque: true,
    emblemOnDark: ligue1LogoOnDark,
  },
  {
    // Ligue 2 (12/11, demande utilisateur) : vraie compétition suivie en direct (source ESPN
    // `fra.2`), mais rangée SOUS la Ligue 1 — `parent` la retire des sélecteurs de compétition
    // (choisie via le menu déroulant du nom « Ligue 1 », voir COMP_FAMILIES).
    id: 'FL2',
    parent: 'FL1',
    name: 'Ligue 2 BKT',
    shortName: 'Ligue 2',
    emblem: ligue2Logo,
    emblemHeroHeight: 30, // logo vertical : 20 px (défaut des pages match) le rendait trop petit
    // Couleurs du logo (relevées sur le fichier : bleu nuit #091c3e, turquoise #15ffcf) — UNIQUEMENT
    // sur les pages match (demande utilisateur 12/11 : « pas comme la Ligue 1 », donc pas sur les
    // cartes de l'Accueil/Programme). Lues via withPageTheme(), même mécanique que l'Euro.
    // 17/11 (thème Sobre) : la teinte Ligue 2 s'applique partout (cartes de l'Accueil comprises), plus
    // seulement sur la page match — « actuellement les cartes, elles sont noires ».
    tint: '#091c3e',
    tint2: '#15ffcf',
    // bleu nuit dominant, turquoise en accent (1er essai 22/55/85 % : presque tout turquoise)
    tintStops: { base: '45%', c2: '80%', c3: '100%' },
    tintPearl: 0.3,
    tintSoft: true,
    tintLight: true, // « Terminé » / minute en blanc : le rouge se lit mal sur le turquoise
  },
  {
    id: 'PL',
    // brut #39003d (violet du logo d'origine, avant détourage) → corrigé
    // ⚠️ VIOLET ÉCLAIRCI (06/09, demande : "pour la Premier League faudrait un
    // violet moins foncé"). Contrairement à la Ligue 1, impossible de relever
    // la couleur sur le fichier : `premier-league-2026.png` est un lion BLANC
    // détouré sur fond transparent (vérifié — 7,9% de blanc, aucun violet).
    // Le violet vient donc de l'identité de marque, dont la référence
    // officielle (#37003C) est très sombre — d'où les valeurs successivement
    // éclaircies : #39003d brut, puis #680c6e, puis celle-ci.
    // Même reprise de texture que Ligue 1 (voir son commentaire) : violet de
    // marque en base, violet plus vif au centre.
    // ⚠️ VERT RETIRÉ (06/09, demande : "enlève le vert mais garde ce côté blanc
    // pour la Premier League un peu partout mais léger, pour pas que ce soit
    // que violet"). Le vert-menthe #00d9a3 (2e couleur officielle PL)
    // tranchait trop.
    // ⚠️ 2e CORRECTION le même jour ("là le blanc est en bas à droite, faudrait
    // qu'il se disperse mais qu'il soit super léger un peu partout, comme si
    // il rajoutait un effet brillant") : un dégradé LINÉAIRE range forcément
    // sa dernière couleur dans un coin — mettre du blanc ici ne pouvait donc
    // jamais donner un éclat diffus. Le blanc a été sorti de ce dégradé et
    // confié à un calque dédié, commun à toutes les compétitions teintées
    // (voir .poster__bg--gradientTri / .lmp__heroTintC : plusieurs halos
    // blancs très larges à faible opacité, répartis sur toute la carte).
    // `tint3` n'est donc plus qu'un violet un peu plus clair : il donne du
    // relief au dégradé sans créer de zone claire identifiable.
    // Voile nacré et fin de dégradé redescendus pour laisser le violet
    // dominer — même demande et même dosage que Ligue 1 ("faut diminuer le
    // blanc", 06/09).
    // ⚠️ PASSÉ EN "MODE PEINTURE" (12/09, même constat que Ligue 1 ci-dessus :
    // "y'a que une couleur c fade"). Remplacé par `tintTheme: 'pl'`, voir
    // `.poster--theme-pl` dans accueil.css — même famille que Ligue des
    // Nations/Coupe du Monde/Ligue 1 (grands calques flous, pas de gabarit à
    // taches noires). Palette choisie avec l'utilisateur : violet + rose/
    // magenta (pas de blanc cette fois, choix explicite). Violet de marque
    // repris tel quel (`#8a1d92`/`#37003c`, déjà validés ci-dessus). Honnêteté :
    // le rose/magenta (`#d6006d`/`#ff2e9e`) n'est PAS une couleur de marque PL
    // officielle vérifiée à la source — choisi comme accent cohérent avec le
    // violet, sur le même principe assumé que d'autres accents de ce fichier
    // (ex. le vert Serie A) plutôt que mesuré sur un pixel de logo.
    // ⚠️ BUG CORRIGÉ LE MÊME JOUR (constat utilisateur : "pourquoi c pas la
    // même couleur dans livematchpage et matchpage [...] plus foncé") — même
    // cause exacte que Ligue 1 (voir son commentaire) : le champ
    // `tint: '#8a1d92'` avait aussi été oublié ici lors du passage en mode
    // peinture, réactivant `.lmp__hero--tinted` (plus spécifique en CSS que
    // `.lmp__hero--theme-pl`) sur MatchPage/LiveMatchPage. Supprimé,
    // `tintLight` conservé.
    // ⚠️ ROSE/MAGENTA RETIRÉ LE MÊME JOUR (reconsidération utilisateur : "c
    // mieux si c du blanc pluto que le rose bizarre la nn ?") — les 2 taches
    // `#d6006d`/`#ff2e9e` remplacées par du blanc dans `.poster--theme-pl`
    // (accueil.css) et `.lmp__hero--theme-pl` (LiveMatchPage.css, gardé
    // identique comme toujours) ; la 3e tache magenta (60% 92%) reconvertie
    // en `#b330c0` (déjà présent ailleurs dans ce même dégradé) pour ne pas
    // laisser de rose isolé. Revient donc de facto à la palette "violet +
    // blanc" qui était l'option "Recommandé" proposée à l'origine.
    // ⚠️ FORME DES TACHES BLANCHES RETRAVAILLÉE LE MÊME JOUR (retour
    // utilisateur juste après : "ça fait un point blanc [...] tu peux pas
    // faire pluto des chose diformes [...] sans forme apparente") — un seul
    // `radial-gradient` produit toujours un rond/une ellipse bien définie, ce
    // qui se lit comme un point net une fois sur l'écran. Chacune des 2
    // taches blanches a été éclatée en 2 petites ellipses de tailles et
    // ratios différents, centrées à quelques % d'écart l'une de l'autre
    // (53%/51% + 61%/61% pour l'ex-tache centrale, 89%/43% + 95%/51% pour
    // l'ex-tache droite) — une fois combinées et floutées (`blur(22px)`),
    // elles fusionnent en une seule tache asymétrique sans contour circulaire
    // net, plutôt qu'un point propre. Honnêteté : CSS ne permet pas de
    // dessiner une forme réellement libre/organique avec `radial-gradient`
    // seul — ceci est une approximation par superposition d'ellipses, pas une
    // vraie forme "sans sens" comme une tache de peinture réelle ; à ajuster
    // si le rendu ressemble encore trop à un rond.
    // ⚠️ BLANC SIMPLIFIÉ ET RÉDUIT LE MÊME JOUR (retour utilisateur : "enlève
    // le blanc en fait pour la premiere league ca va pas ou met des toute
    // petite touche de blanc mais petit") — le découpage en 2 ellipses par
    // tache (point ci-dessus) n'a pas suffi à corriger le ressenti. Choix
    // fait : garder du blanc mais en VRAIES petites touches plutôt que
    // continuer à retravailler la forme — retour à 1 seule ellipse par
    // emplacement (plus simple), taille réduite à ~14-16%/22-24% (contre
    // 34-42% avant), fondu resserré (36-38% au lieu de 42-48%). Même
    // principe de réduction appliqué à la Ligue 1 juste en dessous, sur
    // demande explicite ("petit pareil pour la ligue 1").
    tintTheme: 'pl',
    // ⚠️ AJOUTÉ (06/09, demande : "Terminé" en blanc pour Ligue 1, Premier
    // League et Serie A). Les 2 autres avaient déjà `tintLight` ; la Premier
    // League ne l'avait pas, son violet étant moins clair qu'un bleu — il est
    // pourtant assez saturé pour que le rouge du chrono s'y noie de la même
    // façon. Effet de bord assumé et cohérent : la minute d'un match en direct
    // passe elle aussi en blanc sur cette compétition (même règle CSS).
    tintLight: true,
    name: 'Premier League',
    shortName: 'Premier L.',
    emblem: premierLeagueLogo,
    // ⚠️ L'APLAT VIOLET A ÉTÉ DÉTOURÉ (04/09, demande utilisateur) : le fichier
    // ne contient plus que le lion blanc sur transparent. Le violet était un
    // fond plein baké dans l'image (#39003D), et le lion étant blanc, aucune
    // couleur ne se confondait — le détourage est net, bords anticrénelés
    // compris (opacité résolue par pixel plutôt que découpée au seuil).
    // `emblemOpaque` reste à true : ce drapeau ne dit pas "l'image a un fond",
    // il commande "pas de pastille blanche derrière". Le retirer collerait le
    // lion BLANC sur une pastille BLANCHE, donc invisible — exactement
    // l'inverse du but.
    emblemOpaque: true,
    // Une ombre sombre est bakée dans l'image : invisible sur les fonds
    // sombres de l'app, elle détache le lion si la card affiche une équipe aux
    // couleurs claires. `emblemTransparent` sert uniquement à retirer l'ombre
    // portée du conteneur sur l'affiche "Match du jour" : dessinée autour d'une
    // image sans fond, elle produirait un halo RECTANGULAIRE derrière un logo
    // détouré. Elle reste en place pour Ligue 1 et Serie A, qui sont de vraies
    // tuiles pleines.
    emblemTransparent: true,
  },
  {
    id: 'PD',
    // ⚠️ NOIR + LÉGÈRE COUCHE DE ROUGE (05/09, demande explicite finale :
    // "nn remet en noir avec une légère couche de rouge"). Historique complet
    // des essais rejetés sur CETTE compétition, pour ne pas les refaire :
    //   1. rouge pur assombri (mélangé au noir)  → "pas fan", "mauvaise teinte"
    //   2. rosé (rouge mélangé au blanc)         → remplacé par le rouge+jaune
    //   3. rouge/rose/jaune en fondu uniforme    → "c pas un changement de
    //      couleur que je voulais... vraiment un mélange... des taches"
    //   4. rouge + taches jaunes                 → "ça ressort du orange,
    //      c'est pas ouf" — cause réelle vérifiée : `mix-blend-mode: overlay`
    //      faisait FONDRE le jaune dans le rouge, et rouge+jaune fondus
    //      donnent mécaniquement de l'orange, quelle que soit la nuance de
    //      jaune choisie. 3 alternatives (taches jaunes nettes sur rouge
    //      foncé / bordeaux+or / rouge+blanc) ont été montrées en rendu réel
    //      et toutes écartées au profit du noir ci-dessous.
    // Résultat retenu : `tint` quasi noir (le dégradé partagé le mélange
    // ensuite à du noir pur, voir .lmp__hero) et `tint2` rouge sourd pour les
    // taches en mouvement — d'où un fond noir parcouru d'un voile rouge
    // discret, jamais un aplat coloré. `tintSoft` (voir LiveMatchPage.css)
    // désactive le mode de fusion `overlay` pour cette compétition et adoucit
    // les taches : sur une base aussi sombre, `overlay` écraserait le rouge
    // au lieu de le laisser transparaître.
    // ⚠️ ORDRE DES 3 COULEURS (05/09, demande finale) : noir en couleur
    // PRIMAIRE (le plus présent), puis rouge, puis une pointe de jaune —
    // "pour la liga il manque du noir et du jaune, légèrement pour le jaune
    // et plus de noir". `tint` est donc quasi noir pur (plus sombre qu'avant),
    // `tint2` le rouge, `tint3` le jaune (posé en toute fin de dégradé et à
    // faible opacité, d'où son côté "léger" — voir LiveMatchPage.css).
    // ⚠️ MOINS DE NOIR (05/09, 2e réglage : "pour la liga y'a un peu trop de
    // noir, rajoute du rouge et un peu de jaune"). Le noir s'arrête maintenant
    // à 26% (au lieu des 48% par défaut), le rouge est un peu plus clair et
    // occupe une large plage centrale, et le jaune démarre à 88% pour rester
    // une pointe sans devenir dominant.
    // ⚠️ PASSÉ EN "MODE PEINTURE" (12/09, demande explicite : "tu pourrais
    // faire pareil [que Europa League/Conference League] pour les cards de
    // LaLiga et Bundesliga ?") — remplace la recette dégradé-3-zones ci-dessus
    // (tint/tint2/tint3/tintSoft/tintStops/tintSilverText, gardée en
    // commentaire au-dessus pour l'historique des réglages déjà validés) par
    // le même mécanisme que UEL/UECL/CAN (`tintTheme`, voir `.poster--theme-pd`
    // dans accueil.css) : taches irrégulières floutées, noir dominant (5
    // taches, gabarit identique à UEL/UECL) + rouge/or en accent — reprend
    // EXACTEMENT les couleurs déjà validées ci-dessus (#b3242b rouge, #e0b040
    // or), juste appliquées en taches plutôt qu'en dégradé linéaire à zones.
    // ⚠️ AJOUTÉ (15/09, demande explicite : "pour la minute du match dans
    // livematchpage pour laliga met le en blanc") : `tintLight: true`, même
    // mécanisme déjà en place pour BL1/PL/SA/UCL (voir leurs commentaires
    // respectifs) — ajoute `lmp__hero--lightTint` sur le hero
    // (LiveMatchPage.jsx/MatchPage.jsx), qui met le texte de la minute live
    // et "Terminé" en blanc au lieu de rouge par défaut. LaLiga n'a AUCUN
    // champ `tint` résiduel (vérifié : que `tintTheme`/`name`/`shortName`/
    // `emblem` sur ce bloc) — donc pas de risque de réintroduire le bug du
    // 12/09 (collision de spécificité CSS `lmp__hero--tinted` vs `--theme-*`,
    // voir son historique). S'applique aussi à MatchPage et aux cards
    // Accueil (même flag partagé), cohérent avec le comportement des autres
    // compétitions déjà en `tintLight`.
    tintTheme: 'pd',
    tintLight: true,
    name: 'LALIGA EA SPORTS',
    shortName: 'LaLiga',
    emblem: laligaLogo,
    // ⚠️ FOND NOIR (02/09, demande explicite : "mets un fond noir pour ce
    // championnat uniquement"). Le fichier LaLiga est un tracé MONOCHROME
    // rouge corail (#ff4b44, vérifié : c'est la seule couleur du SVG) — sur la
    // pastille blanche commune il ressort mal. Sur fond sombre il retrouve son
    // rendu de marque. Seule compétition concernée, d'où un réglage par
    // compétition plutôt qu'une règle globale.
    emblemBg: '#0b0b0e',
  },
  {
    id: 'BL1',
    // ⚠️ NOIR + BLANC + UN PEU DE ROUGE (05/09, demande explicite finale :
    // "pour bundesliga fait pareil mais en noir blanc et un peu de rouge" —
    // "pareil" = le traitement validé sur LaLiga juste au-dessus).
    // Essais précédents sur CETTE compétition, pour ne pas les refaire :
    // rouge vif brut (#cc000c, trop agressif), puis rosé (rouge + blanc),
    // puis rosé avec taches blanches fondues en `overlay` — cette dernière
    // donnait un rose délavé, le blanc se diluant dans le rouge.
    // Retenu : base quasi noire (`tint`), taches blanches (`tint2`, calque
    // principal) et taches rouges plus discrètes (`tint3`, 2e calque) — d'où
    // les trois couleurs demandées, sans qu'aucune ne se fonde dans les
    // autres. `tintSoft` coupe le `mix-blend-mode: overlay` (voir
    // LiveMatchPage.css) : indispensable ici, `overlay` sur une base sombre
    // écraserait aussi bien le blanc que le rouge.
    // ⚠️ ORDRE DES 3 COULEURS (05/09, demande finale) : "couleur primaire
    // noir puis rouge puis blanc". tint2/tint3 ont été ÉCHANGÉS par rapport à
    // la version précédente (blanc puis rouge) pour respecter cet ordre : le
    // dégradé va du noir (dominant) vers le rouge, puis finit sur le blanc.
    // ⚠️ `tintStops` (05/09, demande : "pour la bundesliga mets plus de blanc
    // et moins de noir") : positions des arrêts du dégradé, propres à cette
    // compétition. Par défaut (LaLiga, validée telle quelle) le noir occupe
    // toute la première moitié et la 3e couleur n'est qu'une pointe finale ;
    // ici le noir s'arrête bien plus tôt et le blanc occupe tout le dernier
    // tiers. Voir .lmp__hero--softTint (LiveMatchPage.css).
    // ⚠️ ROUGE VIF + PLUS DE BLANC (05/09, demande : "mets un rouge plus vif,
    // vraiment rouge bien prononcé, et plus de blanc, parce que là les
    // dégradés atténuent un peu la couleur"). `tint2` passe du rouge sourd
    // #b81f26 au rouge franc #e30613 (proche du rouge de marque Bundesliga),
    // et les arrêts sont avancés : le noir s'arrête à 20% au lieu de 26%, le
    // blanc démarre à 76% au lieu de 82% et occupe donc tout le dernier quart.
    // L'atténuation venait aussi du voile noir du poster, corrigé séparément
    // (voir .poster--softTint .poster__overlay dans accueil.css).
    // ⚠️ PASSÉ EN "MODE PEINTURE" (12/09, même demande que LaLiga — voir son
    // commentaire juste au-dessus) : `tintTheme: 'bl1'`, voir
    // `.poster--theme-bl1` dans accueil.css. Reprend le rouge de marque déjà
    // validé (#e30613) en plusieurs nuances, sur fond noir dominant (même
    // gabarit de 5 taches noires que UEL/UECL/PD). Le "un peu de blanc" du
    // 05/09 avait d'abord été volontairement écarté ici par prudence (l'ancien
    // essai en dégradé linéaire avait donné un "rosé délavé", voir l'historique
    // juste au-dessus) — puis rajouté quand même le même jour suite à une
    // demande explicite ("rajoute un peu de blanc") : une des taches rouges
    // sombres est remplacée par une tache blanche petite et resserrée dans
    // `.poster--theme-bl1`. Honnêteté : le mécanisme est différent de l'ancien
    // dégradé linéaire (taches radiales discrètes floutées vs. fondu continu),
    // donc le risque de "rosé délavé" ne s'applique pas forcément à l'identique
    // — mais ce n'est pas non plus garanti à 100%, jamais testé sous cette
    // forme précise avant ce changement. Densifié le même jour (demande :
    // "au moins 4 autres [taches blanches], un peu dispersé") : 4 taches
    // rouges de plus converties en blanc, réparties aux 4 coins de la carte
    // (2 taches rouges seulement conservées) — voir `.poster--theme-bl1`.
    // Rouge encore renforcé le même jour (demande : "en bas au milieu et en
    // haut a droite et au milieu aussi rajoute du rouge c la couleur primaire
    // du championnat") : les 2 dernières taches noires hors coin haut-gauche
    // passent au rouge de marque, et la tache "bas milieu" déjà rouge est
    // éclaircie vers ce même rouge primaire — ne reste noir QUE le coin
    // haut-gauche (15% 15%), demandé explicitement à garder à 2 reprises.
    // ⚠️ NOIR ENTIÈREMENT RETIRÉ LE MÊME JOUR (demande explicite : "met que
    // rouge et blanc pas de noir et beaucoup de rouge et du blanc [...] très
    // doux tres fins") — revient sur le "garder le noir en haut à gauche"
    // demandé 2 fois plus tôt dans la journée. La dernière tache noire (15%
    // 15%) passe au rouge de marque `#e30613` : 7 taches rouges au total
    // désormais, 0 noire. Les 5 taches blanches sont réduites ET adoucies
    // pour rester discrètes ("très doux très fins") plutôt que des blocs
    // blancs nets : taille divisée par ~2 (14-16%/20-22% contre 22-46%
    // avant) ET couleur passée de `#ffffff` opaque à `rgba(255,255,255,
    // 0.5-0.55)` (semi-transparent, donc plus "doux") — même principe de
    // réduction que ce qui vient d'être fait sur Premier League/Ligue 1,
    // mais avec en plus la baisse d'opacité (pas seulement la taille) pour
    // le rendu "doux" spécifiquement demandé ici. `TINT_THEME_CAMP_COLORS.
    // bl1` mis à jour (`#000000` → `#c41230`, rouge déjà présent dans le
    // dégradé) pour ne plus référencer le noir retiré.
    // ⚠️ AJOUTÉ (14/09, demande explicite : "pour la bundeliga met les
    // minutes la en blanc stp dans livematchpage et resultat match et tout
    // la") — `tintLight: true`, même mécanisme déjà utilisé pour PL/SA
    // (texte minute/"Terminé" en blanc plutôt que rouge par défaut sur fond
    // saturé), indépendant de `tintTheme` — s'applique automatiquement à
    // LiveMatchPage, MatchPage ET aux cards Accueil/Résultats (même flag
    // partagé par les 3, voir historique du 06/09 pour PL/FL1/SA).
    tintTheme: 'bl1',
    tintLight: true,
    name: 'Bundesliga',
    shortName: 'Bundesliga',
    emblem: bundesligaLogo,
    // ⚠️ AJOUTÉ (06/09, constat utilisateur : "le logo Bundesliga à côté du nom
    // du championnat, y'a trop de blanc en fond qui se voit"). Vérifié sur le
    // fichier lui-même (PNG 246x246, coins à rgb(209,3,19), seulement 13% de
    // pixels transparents) : c'est une TUILE ROUGE PLEINE, pas un tracé
    // détouré. Sans ce drapeau elle recevait en plus la pastille blanche
    // commune (`background: rgba(white,.94)` + 2px de marge), d'où un liseré
    // blanc tout autour. `emblemOpaque` retire pastille et marge : la tuile
    // fait elle-même office de pastille, comme pour Ligue 1 / Serie A.
    emblemOpaque: true,
  },
  {
    id: 'SA',
    // brut #0084cc (bleu dominant du logo, 2 571 px) → corrigé, puis affiné
    // (05/09, 2e passe) même raison que Ligue 1
    // ⚠️ DÉPLACÉ VERS LE TURQUOISE (06/09, constat utilisateur : "pour la Serie
    // A le bleu ressemble à celui de la Ligue 1, on peut pas modifier un peu
    // pour différencier"). Les deux championnats étaient effectivement dans le
    // même registre (#1a8fd6 contre #1c5ce0) : deux bleus qui ne se
    // distinguaient que par la clarté. Deux pistes ont été montrées en rendu
    // réel — un marine plus profond (différence de CLARTÉ) et ce bleu-cyan
    // (différence de TEINTE) ; le turquoise a été retenu parce qu'on ne peut
    // plus confondre les deux d'un coup d'œil. Ça reste fidèle au logo Serie
    // A, dont le bleu dominant (#0084cc) tire déjà vers le cyan.
    // ⚠️ PASSÉ EN "MODE PEINTURE" (12/09, demande explicite : "fait aussi pour
    // la serie a avec un bleu vert et blanc") — remplace la recette dégradé-3-
    // zones ci-dessus (tint/tint2/tint3/tintSoft/tintStops/tintPearl, gardée
    // en commentaire pour l'historique) par le même mécanisme que UEL/UECL/PD/
    // BL1 (`tintTheme`, voir `.poster--theme-sa` dans accueil.css). Structure
    // reprise de `.poster--theme-nl` plutôt que UEL/UECL : pas de composante
    // noire demandée ici (contrairement à UEL/UECL/PD/BL1), et NL a déjà
    // prouvé que le blanc se mélange bien en mode peinture quand il n'est pas
    // associé au rouge (voir l'échec documenté sur Bundesliga ci-dessus,
    // rouge+blanc = rosé délavé — bleu/vert+blanc n'a pas ce problème). Bleus
    // repris de l'ancienne recette (#0a5f7a/#0d97ab/#3bb3c7, déjà validés,
    // choisis à l'époque pour se distancier du bleu Ligue 1), vert choisi par
    // cohérence esthétique (aucun vert n'existait avant dans l'identité Serie
    // A sur ce site, pas de pixel officiel à reprendre).
    tintTheme: 'sa',
    // ⚠️ AJOUT (12/09, demande explicite : "pour la serie a dans livematchpage
    // met la minute du match en blanc plutot que rouge") — même mécanisme déjà
    // en place pour FL1/PL (voir `.lmp__hero--lightTint .lmp__heroMinute`,
    // LiveMatchPage.css) : le rouge du chrono se noie sur un fond mode-peinture
    // déjà saturé (ici bleu/vert). `tintTheme` et `tintLight` sont deux
    // classes indépendantes appliquées ensemble sur le hero (voir LiveMatchPage.
    // jsx) — aucun conflit, PD/BL1/UEL/UECL restent volontairement SANS
    // `tintLight` (jamais demandé pour elles).
    tintLight: true,
    name: 'Serie A Enilive',
    shortName: 'Serie A',
    emblem: serieALogo,
    // Badge BLANC plein (pas un tracé sur transparent) : la tuile sert
    // elle-même de pastille, voir emblemOpaque en tête de fichier.
    emblemOpaque: true,
  },
  {
    id: 'CL',
    // ⚠️ HABILLAGE DÉDIÉ (06/09, révisé 09/09, demande utilisateur, visuels
    // officiels UEFA à l'appui). Cette compétition était volontairement
    // NEUTRE (aucune teinte, fond noir) depuis l'origine — changement de
    // parti pris assumé. Elle ne suit pas la recette commune aux autres
    // championnats (dégradé linéaire à 3 zones), d'où `tintTheme`, qui
    // bascule sur un bloc CSS dédié (voir `.poster--theme-ucl` dans
    // accueil.css et `.lmp__hero--theme-ucl` dans LiveMatchPage.css).
    // Historique : d'abord halos + starball en filigrane (extrait de
    // ldc.png, resté flou car source basse résolution), puis plusieurs
    // tentatives de starball vectorisé net (toutes jugées soit trop
    // envahissantes, soit pas fidèles au vrai rendu UEFA). Décision finale
    // (09/09) : abandon du starball, bleu marine profond + voile nacré
    // (même recette que Ligue 1/PL/Serie A). Les autres champs de teinte ne
    // sont donc PAS lus pour cette compétition.
    tintTheme: 'ucl',
    tintLight: true, // fond bleu saturé : minute et "Terminé" en blanc
    name: 'Ligue des Champions',
    shortName: 'C. League',
    emblem: championsLeagueLogo,
    // ⚠️ `ldc.png` a été DÉTOURÉ (06/09, demande : "supprime le fond noir du
    // logo de la LDC") : le fichier était un logo blanc sur fond NOIR PLEIN,
    // d'où un carré noir visible derrière le starball dans la pastille. Il est
    // désormais blanc sur transparent (alpha = luminance). `emblemOpaque`
    // supprime en plus la pastille blanche commune, qui rendrait un logo blanc
    // totalement invisible — le starball se pose directement sur la carte.
    emblemOpaque: true,
  },
  {
    id: 'UEL',
    // ⚠️ AJOUTÉ (10/09, demande : "noir et orange dégradé bien propre avec de
    // belle couleur"). "Dégradé bien propre" = la recette standard tint/tint2
    // (linéaire à zones, même mécanisme que les championnats club), PAS le
    // "mode peinture" flou utilisé pour CL/NL/WC. Orange mesuré sur les vrais
    // pixels de `europa-league.png` (bucket-count Python/PIL, ~2 400 px
    // orange sur fond noir, pic de saturation #ff7b2d) — contrairement à la
    // note plus haut sur ce fichier ("même style que l'ancien ldc.png"), le
    // PNG contient bien un vrai orange distinct (7% des pixels), pas juste
    // noir/blanc.
    // ⚠️ RETOUCHÉ (10/09, live-preview : "c pas assez noir et les couleurs
    // sont trop transparentes" puis "c trop clair") : noir remonté à `#000000`
    // pur (était quasi-noir), orange assombri #ff7b2d → #8a3c14 (brûlé, moins
    // pastel), arrêts du dégradé repoussés (22/52/82 → 30/62/88) pour que le
    // noir domine largement plus de la carte et que la couleur n'arrive qu'en
    // touche finale — validé à l'œil en direct sur le site ("voila").
    // ⚠️ RETOUCHÉ ENCORE (10/09, même jour, live-preview : "les couleurs sont
    // pas assez prononcé" — le #8a3c14 trop assombri se fondait dans le noir
    // au lieu de ressortir) : orange remonté vers un franc #c8551a (plus
    // saturé/vif que le brûlé précédent, toujours nettement en dessous du
    // #ff7b2d d'origine jugé "trop clair"). Puis "met plus de noir et que
    // orange et vert stp" : arrêts repoussés une 2e fois (30/62/88 → 36/66/88)
    // pour laisser encore plus de noir en haut de carte, tout en gardant la
    // couleur franche (pas de zone de transition qui la ternirait) une fois
    // qu'elle apparaît — validé en direct sur le site.
    // ⚠️ PASSÉ EN "MODE PEINTURE" (10/09, encore le même jour, demande :
    // "plusieurs petites parties difformes de noir et de orange mélangées")
    // : la recette standard tint/tint2 (dégradé à 2 zones nettes, diagonale)
    // ne peut structurellement PAS donner ce résultat — remplacée par le même
    // mécanisme dédié que CL/NL/WC (`tintTheme`, voir `.poster--theme-uel`
    // dans accueil.css) : plusieurs taches irrégulières qui se recouvrent,
    // floutées, mélangeant noir et les mêmes teintes d'orange que ci-dessus
    // (validées "prononcées" juste avant). Champs tint/tint2/tintStops/
    // tintSilverText retirés : ce mécanisme n'en a plus besoin (voir
    // TINT_THEME_CAMP_COLORS plus bas pour la couleur du "Match du jour").
    // ⚠️ tintLight ajouté (16/09, demande explicite : "pour europa league
    // met les minute en blanc") — même mécanisme que PL/SA/BL1, voir leurs
    // entrées : passe la minute live et "Terminé" en blanc sur MatchPage/
    // LiveMatchPage/cards (`.lmp__hero--lightTint`).
    tintTheme: 'uel',
    tintLight: true,
    name: 'Ligue Europa',
    shortName: 'Europa L.',
    emblem: europaLeagueLogo,
    // Pastille blanche retirée (05/11, demande utilisateur). Le fichier est déjà
    // transparent ; la pastille était celle posée par défaut derrière tout logo
    // sans `emblemOpaque`. Même traitement que la LDC : le logo se pose
    // directement sur la carte, sans fond ni ombre rectangulaire.
    emblemOpaque: true,
    emblemTransparent: true,
  },
  {
    id: 'UECL',
    // ⚠️ AJOUTÉ (10/09, demande : "noir et vert"). Même recette que UEL
    // ci-dessus. Vert mesuré sur les vrais pixels de `conference-league.png`
    // (même méthode, pic de saturation #3ec149). Même 2 retouches que UEL —
    // voir ses commentaires : vert remonté #1f5c2a → #2f8a3e (plus prononcé),
    // arrêts repoussés 30/62/88 → 36/66/88 (plus de noir).
    // ⚠️ RETOUCHÉ (10/09, même feedback que UEL) : noir pur, vert assombri
    // #3cb846 → #1f5c2a (sapin), mêmes arrêts repoussés.
    // ⚠️ PASSÉ EN "MODE PEINTURE" (10/09, même demande que UEL) : voir
    // `.poster--theme-uecl` dans accueil.css.
    tintTheme: 'uecl',
    name: 'Ligue Europa Conférence',
    shortName: 'Conférence L.',
    emblem: conferenceLeagueLogo,
  },
  // Tours de qualification (14/11) : sous leur coupe dans le menu déroulant du nom (`parent`).
  // Élimination directe → pas de classement ni de buteurs.
  {
    id: 'CLQ',
    parent: 'CL',
    tintTheme: 'ucl',
    tintLight: true,
    name: 'Qualifications Ligue des Champions',
    shortName: 'Qualif. C1',
    emblem: championsLeagueLogo,
    emblemOpaque: true,
  },
  {
    id: 'UELQ',
    parent: 'UEL',
    tintTheme: 'uel',
    tintLight: true,
    name: 'Qualifications Ligue Europa',
    shortName: 'Qualif. C3',
    emblem: europaLeagueLogo,
    emblemOpaque: true,
    emblemTransparent: true,
  },
  {
    id: 'UECLQ',
    parent: 'UECL',
    tintTheme: 'uecl',
    name: 'Qualifications Ligue Conférence',
    shortName: 'Qualif. C4',
    emblem: conferenceLeagueLogo,
  },
  {
    // Supercoupe de l'UEFA (vainqueur C1 vs vainqueur Ligue Europa) — un seul
    // match par an, 100% ESPN comme NL/CAN/COPA/UEL/UECL (pas d'id
    // football-data.org). Pas de logo dédié disponible (emblem: null, safe —
    // tous les points d'affichage vérifient déjà `comp.emblem &&` avant
    // d'afficher une image).
    id: 'USC',
    name: "Supercoupe de l'UEFA",
    shortName: 'Supercoupe UEFA',
    emblem: null,
  },
  {
    // Trophée des Champions (vainqueur Ligue 1 vs vainqueur Coupe de France)
    // — 1 seul match par an, 100% ESPN (fra.super_cup, vérifié en direct le
    // 16/08), même traitement que USC. Pas de logo dédié disponible.
    id: 'TDC',
    name: 'Trophée des Champions',
    shortName: 'Troph. Champions',
    emblem: null,
  },
  {
    // Community Shield (vainqueur Premier League vs vainqueur FA Cup) — 1
    // seul match par an, 100% ESPN (eng.charity, vérifié en direct le 16/08),
    // même traitement que USC/TDC. Pas de logo dédié disponible.
    id: 'CS',
    name: 'Community Shield',
    shortName: 'Comm. Shield',
    emblem: null,
  },
  // Compléments de saison (14/11) : rangés sous leur championnat (menu déroulant du nom).
  // 17/11 : ils reprennent les couleurs de leur championnat sur les cartes (avant : cartes noires).
  {
    id: 'BARL1',
    parent: 'FL1',
    name: 'Play-offs et barrage L1/L2',
    shortName: 'Barrages L1',
    emblem: null,
    tintTheme: 'fl1',
    tintLight: true,
  },
  {
    id: 'SCE',
    parent: 'PD',
    name: "Supercoupe d'Espagne",
    shortName: 'Supercopa',
    emblem: null,
    tintTheme: 'pd',
    tintLight: true,
  },
  {
    id: 'DSC',
    parent: 'BL1',
    name: "Supercoupe d'Allemagne",
    shortName: 'Supercup',
    emblem: null,
    tintTheme: 'bl1',
    tintLight: true,
  },
  {
    id: 'BARBL',
    parent: 'BL1',
    name: 'Barrage Bundesliga',
    shortName: 'Barrage BL',
    emblem: null,
    tintTheme: 'bl1',
    tintLight: true,
  },
  {
    id: 'SCI',
    parent: 'SA',
    name: "Supercoupe d'Italie",
    shortName: 'Supercoppa',
    emblem: null,
    tintTheme: 'sa',
    tintLight: true,
  },
  {
    // ⚠️ TEINTE AJOUTÉE (10/09, demande utilisateur : "regarder les couleurs
    // pour la ligue des nations... etc" → confirmé via AskUserQuestion :
    // teinte simple façon championnat club, sur TOUTES les compétitions
    // internationales jusque-là neutres). Même méthode que les championnats
    // club (voir le commentaire en tête de fichier) : couleur dominante
    // extraite des pixels réels de `coupe-du-monde.png` (bucket 12, pixels
    // sombres/gris/blancs ignorés) — un bronze-or franc (`#a86000`, cluster le
    // plus fourni après les reflets clairs/crème qui ne sont que la brillance
    // du trophée, pas sa couleur propre), avec une pointe plus claire en
    // `tint2`. Pas de logo "Coupe du Monde" intemporel officiel (chaque
    // édition a le sien) — ce fichier est déjà un générique, voir le
    // commentaire plus haut sur le recadrage de sa marge.
    id: 'WC',
    name: 'Coupe du Monde',
    shortName: 'Coupe du monde',
    emblem: worldCupLogo,
    // ⚠️ "MODE PEINTURE" (10/09) — remplace la teinte or/bronze 2 tons
    // ci-dessus (constat utilisateur : "ça fait pas trop coupe du monde"),
    // puis un essai or + bleu FIFA, puis une palette arc-en-ciel façon Ligue
    // des Nations ("ça fait comme la ligue des nation") — aucun des trois
    // validé. L'utilisateur a ensuite envoyé le vrai logo officiel FIFA World
    // Cup 26 (trophée + anneau vert malachite à sa base) : couleurs
    // RÉELLEMENT mesurées sur ses pixels (or `#f0c000` dominant, vert
    // `#009040` dominant — nettement plus vifs que le premier extrait, fait
    // sur un logo générique de moins bonne qualité). Composition finale : or
    // dominant (contraste lumière/ombre métallique, un aplat plat ne
    // "faisait pas gold" aux yeux de l'utilisateur), PLUS rouge et jaune vif
    // ajoutés en plus du vert (demande explicite finale), zones les plus
    // sombres retirées ("jaune foncé"), fond or moyen SANS noir. Voir le
    // commentaire complet dans accueil.css (`.poster--theme-wc`) pour le
    // détail des couleurs et leur origine. `tintTheme: 'wc'` bascule sur
    // un bloc CSS dédié (comme `tintTheme: 'ucl'`/`'nl'`) — les champs
    // tint/tint2/tintStops/tintLight/tintSoft ne servent plus.
    tintTheme: 'wc',
  },
  {
    // ⚠️ TEINTE AJOUTÉE (10/09) — voir commentaire WC juste au-dessus pour le
    // contexte de la demande. `euro-generic.png` est un arc-en-ciel de
    // drapeaux (voir son commentaire d'import plus haut) : aucune couleur
    // n'y domine vraiment (rouge, jaune, bleu, vert mesurés à quasi égalité,
    // 5-8% chacun) — bleu retenu en base (couleur la plus proche de
    // l'identité UEFA) et rouge en 2e couleur (2e plus fort cluster mesuré),
    // plutôt qu'inventer une couleur hors de ce qui est réellement dans le
    // logo.
    id: 'EC',
    name: 'Euro',
    shortName: 'Euro',
    emblem: euroLogo,
    tint: '#00489c',
    tint2: '#d8000c',
    tintStops: { base: '22%', c2: '55%', c3: '85%' },
    tintLight: true,
    tintPearl: 0.45,
    tintSoft: true,
  },
  {
    // Qualifications Euro 2028 (14/11) : sous l'Euro dans le menu du nom. Tirage le 6/12/2026,
    // matchs de mars 2027 à novembre 2027, barrages en mars 2028. Groupes → classement ESPN.
    id: 'ECQ',
    parent: 'EC',
    name: 'Qualifications Euro 2028',
    shortName: 'Qualif. Euro',
    emblem: euroLogo,
    tint: '#00489c',
    tint2: '#d8000c',
    tintStops: { base: '22%', c2: '55%', c3: '85%' },
    tintLight: true,
    tintPearl: 0.45,
    tintSoft: true,
  },
  {
    // ⚠️ TEINTE AJOUTÉE (10/09) — voir commentaire WC pour le contexte. Le
    // logo (`nations-league-real.png`) est un fanion multicolore (mosaïque de
    // petits drapeaux) : la famille bleu/indigo (plusieurs clusters mesurés
    // ensemble) arrive en tête d'un cheveu devant le rouge, le vert restant
    // 3e — bleu-indigo retenu en base, un bleu plus clair en 2e couleur.
    // ⚠️ CORRIGÉ (10/09, retour utilisateur : "c'est pas ça les couleurs de
    // la ligue des nations... c multicouleur un peu" — capture de référence
    // à l'appui, logo officiel avec texte gris-ardoise plutôt que blanc). Le
    // 1er essai (2 tons bleu/indigo mesurés sur `nations-league-real.png`,
    // l'asset RÉELLEMENT utilisé par l'app) était too en 2 couleurs alors que
    // le vrai fanion est une mosaïque à 4 familles de couleurs. Re-mesuré sur
    // l'image de référence envoyée (même logo, rendu plus net) avec un
    // classement par famille de teinte plutôt qu'un simple bucket brut :
    // bleu 32%, rouge 24%, or 14%, vert 12% des pixels colorés du fanion.
    // Passé à une recette à 3 couleurs (comme Bundesliga/LaLiga) plutôt que
    // 2, pour rendre ce côté "multicolore" : bleu en base (toujours la
    // famille la plus mesurée), rouge en 2e, or en pointe finale — le vert
    // (4e, le plus faible des 4) est laissé de côté, 3 couleurs étant déjà la
    // recette la plus chargée dispo dans le mécanisme commun.
    id: 'NL',
    // Renommée (26/09, demande explicite utilisateur : "ligues des nation tu
    // peux renommer en 'UEFA Nation League'") — nom officiel complet plutôt
    // que la traduction française FD.org/ESPN générique, orthographe
    // corrigée ("Nations", pluriel, comme sur le logo/le site officiel UEFA).
    name: 'UEFA Nations League',
    shortName: 'Ligue des nations',
    emblem: nationsLeagueLogo,
    // ⚠️ "MODE PEINTURE" (10/09) — remplace la teinte 3 tons ci-dessus
    // (bleu/rouge/or en dégradé linéaire), elle-même déjà une révision d'une
    // teinte 2 tons initiale. Aucune des deux n'a satisfait l'utilisateur
    // ("c pas ça les couleurs", "nn fait vraiment mieux" sur une mosaïque
    // géométrique essayée entre-temps). Demande finale : "fais en mode
    // peinture pas de forme juste un melange de pleins de couleur" — approuvé
    // en aperçu live sur la card Accueil ("vas y"). `tintTheme: 'nl'` bascule
    // sur un habillage dédié (comme `tintTheme: 'ucl'`), voir
    // `.poster--theme-nl` dans accueil.css et `.lmp__hero--theme-nl` dans
    // LiveMatchPage.css — mélange flouté de bleu/rouge/vert/or/blanc, sans
    // forme géométrique. Les champs tint/tint2/tint3/tintStops/tintSilverText
    // ne servent plus : la mécanique de teinte partagée n'est pas utilisée
    // par ce thème dédié.
    tintTheme: 'nl',
    // ⚠️ FOND BLANC RETIRÉ (10/09, demande utilisateur : "pour le logo ligue
    // des nation c possible de retirer le fond blanc du logo ?"). Le fichier
    // n'a PAS de fond blanc cuit dans les pixels (transparence vérifiée aux
    // 4 coins, alpha=0) — ce que l'utilisateur voyait est la pastille
    // blanche commune posée automatiquement derrière tout logo sans
    // `emblemOpaque` (`.lmp__heroCompIcon`/`.accueil__mdjLeagueIcon`, fond
    // blanc à 94%). Le texte "UEFA NATIONS LEAGUE" du fichier est en BLANC
    // PUR (vérifié pixel par pixel, exactement comme l'ancien `ldc.png` avant
    // son détourage) : sur la pastille blanche il devenait donc invisible
    // (blanc sur blanc). `emblemOpaque: true` retire cette pastille — le
    // fanion coloré + texte blanc se posent directement sur la carte sombre,
    // où le texte redevient lisible.
    emblemOpaque: true,
  },
  {
    // ⚠️ TEINTE AJOUTÉE (10/09) — voir commentaire WC pour le contexte. Vert
    // très largement dominant dans `caf-can.png` (~38% des pixels colorés
    // mesurés, loin devant tout le reste) — couleurs CAF/panafricaines,
    // cohérent avec l'identité de la confédération. Or en 2e couleur (2e
    // famille la plus mesurée, ~10%).
    // ⚠️ PASSÉ EN "MODE PEINTURE" (10/09, demande : "fait pareil pour... la
    // CAN... avec les couleurs qu'il y'a deja") : même mécanisme que CL/NL/
    // WC/UEL/UECL (`tintTheme`, voir `.poster--theme-can` dans accueil.css) —
    // plusieurs taches irrégulières mélangées, floutées, PAS de nouvelle
    // couleur inventée, reprend exactement le vert/or déjà mesurés ci-dessus.
    id: 'CAN',
    name: 'Coupe d’Afrique des Nations',
    shortName: 'CAN',
    emblem: canLogo,
    tintTheme: 'can',
  },
  {
    // Qualifications CAN 2027 (14/11) : rangées SOUS la CAN (menu déroulant du nom), suivies en
    // direct comme les autres compétitions ESPN. Nom à changer pour la prochaine édition.
    id: 'CANQ',
    parent: 'CAN',
    name: 'Qualifications CAN 2027',
    shortName: 'Qualif. CAN',
    emblem: canLogo,
    tintTheme: 'can',
  },
  {
    // ⚠️ TEINTE AJOUTÉE (10/09) — voir commentaire WC pour le contexte. Bleu
    // largement dominant dans `copa-america-real.png` (~43% des pixels
    // colorés mesurés), rouge en 2e couleur (~24%) — les deux couleurs du
    // drapeau américain stylisé du logo.
    id: 'COPA',
    name: 'Copa America',
    shortName: 'Copa America',
    emblem: copaAmericaLogo,
    tint: '#0060e4',
    tint2: '#f00000',
    tintStops: { base: '22%', c2: '55%', c3: '85%' },
    tintLight: true,
    tintPearl: 0.45,
    tintSoft: true,
    // ⚠️ Trophée à corps BLANC/argent (vérifié visuellement) : même risque
    // d'invisibilité sur la pastille blanche que la Ligue des Nations
    // ci-dessus, mais PAS confirmé texte blanc pur comme NL — laissé sur la
    // pastille par défaut pour l'instant (pas demandé explicitement),
    // signalé à l'utilisateur séparément.
  },
]

// ⚠️ COULEURS "CAMP" DÉDIÉES (10/09) — les 3 compétitions à `tintTheme`
// (dégradés peints à la main dans accueil.css/LiveMatchPage.css, voir plus
// haut) n'ont PAS de champs `tint`/`tint2` : impossible d'en dériver une
// paire de couleurs directement. Utilisée UNIQUEMENT par
// `getCompetitionCampColors` ci-dessous pour la carte "Match du jour"
// (2 couleurs nécessaires par construction — camp domicile/extérieur), pas
// par les autres cards qui utilisent déjà le bloc CSS dédié en entier.
// Couleurs reprises des dégradés déjà validés par l'utilisateur pour chaque
// thème : bleu vif/bleu marine profond pour la LDC (mêmes valeurs que
// `.poster--theme-ucl`), bleu/rouge du "mode peinture" LDN, jaune vif/rouge
// du "mode peinture" Coupe du Monde (composition finale : or dominant + vert
// + rouge/jaune vif).
const TINT_THEME_CAMP_COLORS = {
  ucl: ['#0232FF', '#010056'],
  nl: ['#0c3c90', '#d8000c'],
  wc: ['#ffe135', '#c1121f'],
  uel: ['#c8551a', '#000000'],
  uecl: ['#2f8a3e', '#000000'],
  can: ['#d8b400', '#00903c'],
  // Ajoutés le 12/09 avec le passage de LaLiga/Bundesliga en mode peinture
  // (voir leurs entrées ci-dessus) — mêmes couleurs que les taches dominantes
  // de chaque thème.
  // ⚠️ REVERT COMPLET (16/09) — plusieurs essais successifs le même jour
  // (rouge orangé, rouge vif, rouge=couleur du logo #ff4b44, tentatives de
  // "vrai mélange" noir/rouge/or) tous rejetés, retour à la valeur d'avant
  // la première retouche : voir le commentaire détaillé dans accueil.css.
  pd: ['#b3242b', '#e0b040'],
  // ⚠️ bl1 : noir retiré le 12/09 (voir commentaire détaillé sur l'entrée
  // Bundesliga ci-dessus, "que rouge et blanc pas de noir") — 2e couleur
  // repassée à `#c41230` (rouge sombre déjà présent dans le dégradé), plus
  // de `#000000` référencé.
  bl1: ['#e30613', '#c41230'],
  sa: ['#0b3a4d', '#3bb3c7'],
  // Ajoutés le 12/09 avec le passage de Ligue 1/Premier League en mode
  // peinture (constat utilisateur : "y'a que une couleur c fade").
  fl1: ['#085dfe', '#04225c'],
  // ⚠️ pl : rose/magenta retiré le 12/09 (reconsidération utilisateur, voir
  // commentaire détaillé sur l'entrée PL ci-dessus) — 2e couleur repassée à
  // `#37003c` (violet foncé de marque, déjà présent dans le dégradé).
  // ⚠️ RETOUCHÉ (13/09, demande explicite : "inverse les couleurs et le
  // violet met que du violet clair rosé") — le violet marque foncé
  // (`#8a1d92`/`#37003c`) est entièrement retiré du dégradé PL, remplacé par
  // un violet clair rosé unique (`#da70d6`, orchidée) associé au blanc,
  // ordre inversé (violet au coin haut-gauche, blanc au coin bas-droite).
  // ⚠️ ASSOMBRI (13/09, demande explicite : "pour la premiere league met un
  // violet + foncé") — `#da70d6` (orchidée claire) → `#9932cc` (orchidée
  // foncée / "darkorchid"), même position dans le dégradé, blanc inchangé.
  // ⚠️ RE-ASSOMBRI (13/09, demande explicite juste après : "encore + foncé
  // comme la couleur du logo officielle") — `#9932cc` était un choix
  // générique (nom CSS standard), pas une couleur de marque vérifiée.
  // Remplacé par `#37003c`, le violet foncé de marque PL déjà utilisé et
  // documenté dans ce fichier avant le passage en mode peinture du 12/09
  // (ancien `tint2`) — réutilisation d'une couleur déjà établie plutôt
  // qu'une nouvelle teinte inventée.
  pl: ['#8a1d92', '#ffffff'],
}

// Couleurs "camp" (domicile/extérieur) pour la carte "Match du jour" —
// demande utilisateur (10/09) : "met le couleur du championnat aussi au lieu
// de la couleur des equipe je pense que c mieux". Priorité :
//   1) `tintTheme` (LDC/LDN/Coupe du Monde) → paire dédiée ci-dessus ;
//   2) `tint`/`tint2` (tous les championnats club + WC/EC/NL/CAN/COPA
//      pré-mode-peinture, laissé en repli si jamais retiré) → tint comme
//      camp domicile, tint2 (ou tint si absent) comme camp extérieur ;
//   3) `null` → MatchDuJourCard garde alors les couleurs d'équipe (compét.
//      encore neutre : UEL/UECL/USC/TDC/CS, pas dans le scope de cette
//      demande).
export function getCompetitionCampColors(comp) {
  if (!comp) return null
  if (comp.tintTheme && TINT_THEME_CAMP_COLORS[comp.tintTheme]) {
    return TINT_THEME_CAMP_COLORS[comp.tintTheme]
  }
  if (comp.tint) {
    return [comp.tint, comp.tint2 || comp.tint]
  }
  return null
}

// ── Ligue 3 (12/11, demande utilisateur) ─────────────────────────────────────────────────────
// Rangée comme un ONGLET de la Ligue 1 (12/11, demande utilisateur « sinon ça fait trop »), dans
// Programme, Résultats et Classement — jamais dans COMPETITIONS (Accueil, Tous les matchs, direct,
// notifications, Worker). Raison : la source (API FFF, src/utils/ligue3Parse.js) n'a pas de direct,
// le score final arrive ~1 h 30 à 2 h après le match. Pas de buteurs, pas de page détail de match.
export const LIGUE3_COMPETITION = {
  id: 'L3',
  name: 'Ligue 3 Betclic', // sponsor titre (FFF, « Ligue 3 Betclic »)
  shortName: 'Ligue 3',
  emblem: ligue3Logo,
}

// ── Menu déroulant du nom de la compétition (12/11, demande utilisateur) ─────────────────────
// Dans Programme/Résultats/Classement, toucher le nom (« Ligue 1 ▾ ») ouvre ce menu au lieu
// d'onglets « Coupe de France / Ligue 3 » : chaque entrée a sa propre page.
//   kind 'comp' → une compétition à part entière (données de `id`)
//   kind 'cup'  → la coupe nationale du championnat (vue coupe : Par journée + Tableau)
export function getCompFamily(compId) {
  const base = COMPETITIONS.find(c => c.id === compId)
  if (!base || base.parent) return []
  const out = [{ key: compId, kind: 'comp', id: compId, name: base.name, emblem: base.emblem }]
  for (const c of COMPETITIONS)
    if (c.parent === compId) out.push({ key: c.id, kind: 'comp', id: c.id, name: c.name, emblem: c.emblem })
  if (compId === 'FL1')
    out.push({ key: 'L3', kind: 'comp', id: 'L3', name: LIGUE3_COMPETITION.name, emblem: LIGUE3_COMPETITION.emblem })
  const cup = DOMESTIC_CUPS[compId]
  if (cup) out.push({ key: 'cup', kind: 'cup', id: compId, name: cup.name, emblem: cup.emblem ?? null })
  return out.length > 1 ? out : []
}

// Compétitions affichées dans les sélecteurs (sans les « filles » comme la Ligue 2).
export const TOP_COMPETITIONS = COMPETITIONS.filter(c => !c.parent)

// Résout le choix du menu pour une compétition : entrée active, compétition des données, vue coupe.
export function resolveCompFamily(compId, subKey, { withCup = true, exclude = null } = {}) {
  const family = getCompFamily(compId).filter(f => (withCup || f.kind !== 'cup') && !exclude?.has(f.id))
  const active = family.find(f => f.key === subKey) ?? family[0] ?? null
  const dataComp = active?.kind === 'comp' ? active.id : compId
  const showingCup = active?.kind === 'cup'
  return { family: family.length > 1 ? family : [], active, dataComp, showingCup }
}

// Teinte propre aux pages match (`pageTheme`, ex. Ligue 2) fusionnée dans l'objet compétition —
// les autres écrans lisent l'objet brut et ne la voient pas.
export function withPageTheme(comp) {
  return comp?.pageTheme ? { ...comp, ...comp.pageTheme } : comp
}

// Compétition à afficher pour un match : un match de coupe nationale garde le `code` du
// championnat parent dans les données (Copa del Rey → PD) — on renvoie alors le nom et le logo
// de la COUPE (12/11), la teinte du championnat restant celle du parent.
export function compForMatch(match) {
  const base = COMPETITIONS.find(c => c.id === match?.competition?.code)
  const cup = match?.isCup ? DOMESTIC_CUPS[match?.competition?.code] : null
  if (!cup) return base
  return {
    ...(base ?? {}),
    name: cup.name,
    shortName: cup.name,
    emblem: cup.emblem ?? base?.emblem,
    emblemOpaque: true, // logo détouré : pas de pastille blanche derrière
    emblemTransparent: true,
    emblemBg: undefined,
    emblemHeroHeight: 28,
  }
}
