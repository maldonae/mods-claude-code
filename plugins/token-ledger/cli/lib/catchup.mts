// Rattrapage : importe les sessions dont un transcript a changé depuis son dernier import.
import { existsSync, mkdirSync, statSync } from 'node:fs'
import path from 'node:path'

import { dbPath, ledgerHome, projectsDir } from './config.mts'
import { openDb, type DB } from './db.mts'
import { listTranscripts } from './ingest.mts'
import { interruptedSessions, reportInterrupted, safeCause } from './journal.mts'
import { appendLog } from './log.mts'
import { DatabaseSync } from './sqlite.mts'

// Une session dont un transcript a été écrit il y a moins de 10 min est ignorée. 10 min, car c'est :
//   - la durée maximale d'une commande Bash de Claude Code : une session active peut se taire jusque-là ;
//   - la durée maximale de l'import détaché : on ne double pas celui d'une session qui vient de fermer.
export const IDLE_MS = 10 * 60_000

export type CatchUpProgress = { total: number; done: number }
export type Late = { session: string; transcript: string }

// Session d'un transcript : « <id>.jsonl » ou « <id>/subagents/agent-*.jsonl ».
const sessionOf = (file: string): string => (path.basename(path.dirname(file)) === 'subagents' ? path.basename(path.dirname(path.dirname(file))) : path.basename(file, '.jsonl'))

// Sessions à rattraper, les plus récentes d'abord ; recent : sessions en retard mais encore actives.
export function lateSessions(db: DB, root: string, current: string, now = Date.now()): { late: Late[]; recent: number } {
  const known = db.prepare('SELECT file_size, file_mtime_ms FROM sessions WHERE file_path = ?')
  const cut = new Set(interruptedSessions())
  const found = new Map<string, { transcript: string | null; changed: boolean; last: number }>()
  for (const file of listTranscripts(root)) {
    const id = sessionOf(file)
    if (id === current || !/^[A-Za-z0-9][\w-]{0,99}$/.test(id)) continue
    let st: { size: number; mtimeMs: number }
    try {
      st = statSync(file)
    } catch {
      continue // supprimé entre-temps
    }
    const s = found.get(id) ?? { transcript: null, changed: cut.has(id), last: 0 }
    const row = known.get(file) as { file_size: number; file_mtime_ms: number } | undefined
    if (!row || row.file_size !== st.size || row.file_mtime_ms !== Math.round(st.mtimeMs)) s.changed = true
    if (path.basename(file) === `${id}.jsonl`) s.transcript = file
    s.last = Math.max(s.last, st.mtimeMs)
    found.set(id, s)
  }
  const changed = [...found].filter(([, s]) => s.changed && s.transcript !== null)
  const idle = changed.filter(([, s]) => now - s.last >= IDLE_MS).sort((a, b) => b[1].last - a[1].last)
  return { late: idle.map(([session, s]) => ({ session, transcript: s.transcript as string })), recent: changed.length - idle.length }
}

// Un seul rattrapage à la fois : verrou exclusif SQLite sur un fichier dédié. Il disparaît avec le
// processus, même tué : pas de verrou périmé à nettoyer. null : un autre rattrapage tourne.
export function takeLock(): (() => void) | null {
  mkdirSync(ledgerHome(), { recursive: true, mode: 0o700 })
  const lock = new DatabaseSync(path.join(ledgerHome(), 'rattrapage.lock'))
  try {
    lock.exec('PRAGMA busy_timeout = 0; BEGIN EXCLUSIVE')
  } catch {
    lock.close()
    return null
  }
  return () => lock.close()
}

function plan(current: string): { late: Late[]; recent: number } {
  const db = openDb(dbPath())
  try {
    return lateSessions(db, projectsDir(), current)
  } finally {
    db.close()
  }
}

// Une ligne de journal par rattrapage (plus une par import en échec, écrite par l'import lui-même).
export async function catchUp(current: string, progress: CatchUpProgress, ingestOne: (session: string, transcript: string) => Promise<unknown>): Promise<void> {
  const release = takeLock()
  if (!release) return
  const started = Date.now()
  try {
    // Base jamais créée : le premier import complet reste une décision de l'utilisateur.
    if (!existsSync(dbPath())) return appendLog('rattrapage : base absente, rien importé (lancez d’abord « ingest --all »)')
    reportInterrupted()
    const { late, recent } = plan(current)
    progress.total = late.length
    for (const l of late) {
      try {
        await ingestOne(l.session, l.transcript)
      } catch {
        // déjà journalisé par l'import ; on passe à la session suivante
      }
      progress.done++
    }
    // Échec = session toujours en retard après son import.
    const still = late.length ? new Set(plan(current).late.map(l => l.session)) : new Set<string>()
    const failed = late.filter(l => still.has(l.session)).length
    appendLog(`rattrapage : ${late.length - failed} session(s) importée(s), ${failed} en échec, ${recent} ignorée(s) car active(s) depuis moins de ${IDLE_MS / 60_000} min, en ${((Date.now() - started) / 1000).toFixed(1)} s`)
  } catch (e) {
    appendLog(`rattrapage : échec, ${safeCause(e)}`)
  } finally {
    release()
  }
}
