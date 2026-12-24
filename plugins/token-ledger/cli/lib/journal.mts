// Échecs d'import : causes journalisables et marqueurs d'import en cours.
// Le journal ne reçoit JAMAIS de contenu de transcript : un message d'erreur brut peut en citer
// (JSON.parse recopie un extrait du texte lu). Seuls passent des codes, des noms d'erreur et nos
// propres libellés.
import { mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { ledgerHome, MOD_ROOT } from './config.mts'
import { appendLog } from './log.mts'
import { byCodeUnit } from './order.mts'
import { cleanTitle } from './sanitize.mts'

// Code de sortie de « ingest --session » quand la session n'a pas encore de transcript.
export const EXIT_NOT_RECORDED = 3

export class SessionNotRecordedError extends Error {
  constructor(sessionId: string) {
    super(`session pas encore enregistrée (aucun transcript pour ${sessionId})`)
    this.name = 'SessionNotRecordedError'
  }
}

// Étape préparatoire (configuration, ouverture de la base) : aucun transcript n'y est lu,
// son message d'erreur est donc journalisable.
export class SetupError extends Error {
  constructor(step: string, cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause), { cause })
    this.name = 'SetupError'
    this.step = step
  }
  readonly step: string
}

export function setup<T>(step: string, fn: () => T): T {
  try {
    return fn()
  } catch (e) {
    throw new SetupError(step, e)
  }
}

// Cause sans contenu : code SQLite ou système, sinon le nom de l'erreur ; jamais son message.
export function safeCause(e: unknown): string {
  if (e instanceof SetupError) return `${e.step} : ${cleanTitle(e.message, 200) ?? 'erreur'}`
  if (!(e instanceof Error)) return 'erreur inconnue'
  const x = e as Error & { code?: unknown; syscall?: unknown; errcode?: unknown; errstr?: unknown }
  // errstr : libellé fixe de SQLite pour ce code (sqlite3_errstr), sans donnée.
  if (x.code === 'ERR_SQLITE_ERROR' && typeof x.errcode === 'number') return `SQLite ${x.errcode}${typeof x.errstr === 'string' ? ` (${cleanTitle(x.errstr, 80)})` : ''}`
  if (typeof x.code === 'string' && /^E[A-Z0-9_]{2,60}$/.test(x.code)) return typeof x.syscall === 'string' && /^[a-z]{1,20}$/.test(x.syscall) ? `${x.code} (${x.syscall})` : x.code
  return /^[A-Za-z]{1,40}$/.test(e.name) ? e.name : 'erreur'
}

// Nom venu d'un transcript (modèle) ou d'un chemin : jeu de caractères restreint, sinon « ? ».
export const safeName = (s: string): string => (/^[\w.:@/[\]-]{1,80}$/.test(s) ? s : '?')

export const logImportFailure = (sessionId: string | undefined, cause: string): void => appendLog(`import échoué, session ${sessionId ? safeName(sessionId) : '(toutes)'} : ${cause}`)

// ── Marqueurs ────────────────────────────────────────────────────────────────
// Un fichier vide « <session>.<pid> » existe pendant l'import. Processus tué : le marqueur reste.
// L'import suivant le journalise (une fois) et le renomme « <session>.interrompu » ; il est alors
// signalé par /ledger jusqu'à un réimport réussi de la session.
const INTERRUPTED = '.interrompu'
const STALE_MS = 10 * 60_000
const markersDir = (): string => path.join(ledgerHome(), 'imports-en-cours')

export function beginImport(sessionId: string): () => void {
  if (!/^[\w-]{1,100}$/.test(sessionId)) return () => undefined
  const file = path.join(markersDir(), `${sessionId}.${process.pid}`)
  try {
    mkdirSync(markersDir(), { recursive: true, mode: 0o700 })
    writeFileSync(file, '', { mode: 0o600 })
  } catch {
    return () => undefined // le marqueur ne doit jamais empêcher un import
  }
  return () => {
    try {
      rmSync(file, { force: true })
    } catch {
      // il sera signalé, à tort, comme interrompu : sans conséquence sur la base
    }
  }
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0) // signal 0 : teste l'existence, n'arrête rien
    return true
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM'
  }
}

// Commande complète : « token-ledger » n'est pas forcément dans le PATH.
const retry = (sessionId?: string): string => `node "${path.join(MOD_ROOT, 'cli', 'token-ledger.mts')}" ingest${sessionId ? ` --session ${sessionId}` : ''}`

// Journalise les imports coupés. Un marqueur de plus de 10 min est périmé même si son pid a été réattribué.
export function reportInterrupted(now = Date.now()): string[] {
  const found: string[] = []
  let names: string[]
  try {
    names = readdirSync(markersDir())
  } catch {
    return found
  }
  for (const name of names) {
    const m = /^([\w-]{1,100})\.(\d{1,10})$/.exec(name)
    if (!m?.[1] || !m[2]) continue
    const file = path.join(markersDir(), name)
    try {
      if (isRunning(Number(m[2])) && now - statSync(file).mtimeMs < STALE_MS) continue
      renameSync(file, path.join(markersDir(), m[1] + INTERRUPTED)) // d'abord renommer : deux imports simultanés ne le journalisent qu'une fois
    } catch {
      continue
    }
    appendLog(`import interrompu, session ${m[1]} : processus arrêté avant la fin ; relancez : ${retry(m[1])}`)
    found.push(m[1])
  }
  return found
}

// Sessions coupées, pas encore réimportées.
export function interruptedSessions(): string[] {
  try {
    return readdirSync(markersDir())
      .filter(n => n.endsWith(INTERRUPTED) && /^[\w-]{1,100}$/.test(n.slice(0, -INTERRUPTED.length)))
      .map(n => n.slice(0, -INTERRUPTED.length))
      .sort(byCodeUnit)
  } catch {
    return []
  }
}

export function clearInterrupted(sessionId: string): void {
  try {
    rmSync(path.join(markersDir(), sessionId + INTERRUPTED), { force: true })
  } catch {
    // l'avertissement restera affiché jusqu'au prochain réimport
  }
}

// Avertissements de /ledger : une ligne par session coupée, trois au plus.
export function interruptedWarnings(max = 3): string[] {
  const ids = interruptedSessions()
  const lines = ids.slice(0, max).map(id => `⚠ Import interrompu, session ${id} : ses chiffres peuvent être incomplets. Relancez : ${retry(id)}`)
  if (ids.length > max) lines.push(`⚠ Import interrompu pour ${ids.length - max} autre(s) session(s). Tout relancer : ${retry()}`)
  return lines
}
