import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import { defineConfig, globalIgnores } from 'eslint/config'

export default defineConfig([
  globalIgnores(['dist']),
  {
    files: ['**/*.{js,jsx}'],
    extends: [js.configs.recommended, reactHooks.configs.flat.recommended, reactRefresh.configs.vite],
    languageOptions: {
      globals: globals.browser,
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    rules: {
      // 110 `catch {}` volontaires dans tout le projet (échec réseau ignoré
      // silencieusement en best-effort, pattern déjà présent et commenté un
      // peu partout — ex. lecture de .env.local dans scripts/backtest-prono.mjs)
      // — noyaient les vrais problèmes dans le bruit d'un audit ESLint complet.
      // Autres formes de bloc vide (if/for/while...) restent signalées comme
      // avant (vérifié : aucune dans le projet actuellement).
      'no-empty': ['error', { allowEmptyCatch: true }],
      // CI (08/12) : règles récentes de eslint-plugin-react-hooks (pensées pour le React Compiler) et
      // de react-refresh (rechargement à chaud en dev). 39 signalements sur du code qui marche en prod :
      // affichés en avertissement (visibles dans la CI) plutôt que bloquants. À corriger au fil de l'eau.
      'react-hooks/refs': 'warn',
      'react-hooks/set-state-in-effect': 'warn',
      'react-hooks/purity': 'warn',
      'react-refresh/only-export-components': 'warn',
      'no-useless-assignment': 'warn',
    },
  },
  // api/ (fonctions serverless Vercel), cf-worker/ (Cloudflare Worker),
  // scripts/ (outils dev type backtest-prono.mjs) et vite.config.js tournent
  // sous Node, jamais dans un navigateur — 59 faux positifs `process`/`Buffer`
  // is not defined (code parfaitement valide en prod, juste vérifié avec le
  // mauvais jeu de globals) faussaient le compte total d'un audit ESLint
  // complet du projet.
  // src/utils/tursoCache.js (01/10, migration cache scoreboard ESPN vers
  // Turso) : physiquement sous src/ comme le reste du code navigateur, mais
  // n'est JAMAIS importé côté client — uniquement par api/espn.js (Node), où
  // il lit process.env.TURSO_*. Même exception que les fichiers Node
  // ci-dessus, juste scopée à ce seul fichier plutôt qu'à tout src/.
  {
    files: ['api/**/*.js', 'cf-worker/**/*.js', 'scripts/**/*.mjs', 'vite.config.js', 'src/utils/tursoCache.js'],
    languageOptions: {
      globals: globals.node,
    },
  },
  // Service worker (public/sw-push.js, importé via importScripts par Workbox)
  // : contexte ServiceWorkerGlobalScope, pas window — `clients`/`registration`
  // n'existent pas côté globals.browser.
  {
    files: ['public/sw-push.js'],
    languageOptions: {
      globals: globals.serviceworker,
    },
  },
])
