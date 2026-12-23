// Programmes externes (git, gh, glab, icacls), lancés par leur chemin absolu et sans shell.
// Sous Windows, un nom seul est d'abord cherché dans le dossier courant : un dépôt piégé contenant
// un faux git.exe serait exécuté. Le chemin est donc résolu ici, depuis le PATH seulement.
import { execFileSync, type ExecFileSyncOptions } from 'node:child_process'
import { accessSync, constants, statSync } from 'node:fs'
import path from 'node:path'

export type Exec = (name: string, args: readonly string[], options: ExecFileSyncOptions) => string | Buffer

export class ProgramNotFoundError extends Error {
  readonly program: string
  constructor(program: string) {
    super(`${program} introuvable dans le PATH`)
    this.name = 'ProgramNotFoundError'
    this.program = program
  }
}

const isWindows = process.platform === 'win32'

function isProgram(file: string): boolean {
  try {
    if (!statSync(file).isFile()) return false
    if (!isWindows) accessSync(file, constants.X_OK)
    return true
  } catch {
    return false
  }
}

const samePath = (a: string, b: string): boolean => (isWindows ? a.toLowerCase() === b.toLowerCase() : a === b)

// Dossier du PATH utilisable : chemin complet (lecteur ou partage sous Windows), autre que le dossier
// courant et hors de node_modules, que npm et pnpm ajoutent au PATH et qui appartient au projet.
function trusted(dir: string, cwd: string): boolean {
  if (!path.isAbsolute(dir) || (isWindows && !/^(?:[a-z]:[\\/]|\\\\)/i.test(dir))) return false
  const full = path.resolve(dir)
  return !samePath(full, path.resolve(cwd)) && !full.split(path.sep).includes('node_modules')
}

// Chemin absolu du programme, ou null. Windows : .exe seulement, un .cmd ne se lance pas sans shell.
export function findProgram(name: string, searchPath = process.env['PATH'] ?? '', cwd = process.cwd()): string | null {
  if (path.isAbsolute(name)) return isProgram(name) ? name : null
  if (!/^[\w-]+$/.test(name)) return null
  const file = isWindows ? `${name}.exe` : name
  for (const raw of searchPath.split(path.delimiter)) {
    const dir = raw.trim().replaceAll('"', '')
    if (!trusted(dir, cwd)) continue
    const full = path.join(dir, file)
    if (isProgram(full)) return full
  }
  return null
}

export const execProgram: Exec = (name, args, options) => {
  const file = findProgram(name)
  if (file === null) throw new ProgramNotFoundError(name)
  return execFileSync(file, [...args], options)
}
