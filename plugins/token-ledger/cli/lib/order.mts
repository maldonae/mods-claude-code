// Ordre des unités de code UTF-16 : exactement celui de sort() sans argument, écrit explicitement.
// Pas de localeCompare : son résultat dépend de la langue du système, celui-ci est le même partout.
export function byCodeUnit(a: string, b: string): number {
  if (a === b) return 0
  return a < b ? -1 : 1
}
