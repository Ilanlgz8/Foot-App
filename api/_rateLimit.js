// Limite anti-abus PAR IP tenue en mémoire de l'instance (21/12, demande utilisateur : « un écran
// qui reste ouvert pendant les matchs ne doit pas consommer plus que si on regarde de temps en
// temps »). Avant : 1 INCR + 1 EXPIRE Upstash à CHAQUE appel de l'app — les 2 commandes les plus
// fréquentes de toute la base (relevé Upstash du 21/12). Sur Vercel Fluid, une instance sert de
// nombreuses requêtes d'affilée : le compteur en mémoire suffit contre un script en boucle (le seul
// cas visé) ; s'il y a plusieurs instances, chacune compte de son côté (limite un peu plus large,
// sans importance pour un garde-fou anti-abus). Les quotas GLOBAUX (budget football-data.org,
// questions à l'Assistant IA par jour) restent dans Upstash : eux doivent être partagés.
const buckets = new Map()

export function clientIp(req) {
  return (req.headers['x-forwarded-for'] ?? '').split(',')[0].trim() || 'unknown'
}

// true si la limite est dépassée (la requête doit être refusée en 429).
export function overRateLimit(key, limit, windowSec) {
  const now = Date.now()
  let b = buckets.get(key)
  if (!b || b.reset <= now) {
    b = { n: 0, reset: now + windowSec * 1000 }
    buckets.set(key, b)
  }
  b.n += 1
  if (buckets.size > 5000) {
    for (const [k, v] of buckets) if (v.reset <= now) buckets.delete(k)
  }
  return b.n > limit
}
