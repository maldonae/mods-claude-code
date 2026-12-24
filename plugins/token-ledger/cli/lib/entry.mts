// Un script est-il lancé directement, et non importé ? Node donne à import.meta.filename le chemin réel,
// alors que process.argv[1] garde les liens (~/.claude ou dossier du mod derrière un lien ou une jonction).
import { realpathSync } from 'node:fs'

export function isEntryPoint(filename: string, arg = process.argv[1]): boolean {
  if (arg === undefined) return false
  try {
    return realpathSync(arg) === realpathSync(filename)
  } catch {
    return false
  }
}
