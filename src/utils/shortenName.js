// Nom d'équipe raccourci pour les cartes (extrait de LiveCardWidget.jsx le 12/12, partagé avec
// la version ordinateur).
import { TEAM_SHORT } from '../data/teamShortNames'

export function shortenName(name) {
  if (!name) return name
  if (TEAM_SHORT[name]) return TEAM_SHORT[name]
  if (name.length <= 13) return name
  const words = name.trim().split(/\s+/)
  if (words.length < 2) return name
  return `${words[0][0]}. ${words.slice(1).join(' ')}`
}
