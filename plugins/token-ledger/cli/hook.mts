#!/usr/bin/env node
// Hook SessionEnd (ou Stop) : enregistre la session, en silence.
// Ne fait jamais échouer la session : code retour 0 dans tous les cas, erreurs dans le journal.
import { reportInterrupted, SessionNotRecordedError } from './lib/journal.mts'
import { appendLog as log } from './lib/log.mts'
import { silenceSqliteNotice } from './lib/quiet.mts'

// Délai court : le hook ne doit jamais ralentir la fin de session (timeout settings : 15 s).
const HARD_TIMEOUT_MS = Number(process.env['TOKEN_LEDGER_HOOK_TIMEOUT_MS'] ?? 10_000)

async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) return ''
  const chunks: Buffer[] = []
  for await (const c of process.stdin) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(String(c)))
  return Buffer.concat(chunks).toString('utf8')
}

function parseInput(raw: string): { session_id?: unknown; transcript_path?: unknown } {
  try {
    const o: unknown = JSON.parse(raw || '{}')
    return typeof o === 'object' && o !== null ? o : {}
  } catch {
    return {} // le message de JSON.parse citerait l'entrée : on ne le journalise pas
  }
}

let current = '(inconnue)'

async function run(): Promise<void> {
  const input = parseInput(await readStdin())
  const sessionId = typeof input.session_id === 'string' ? input.session_id : ''
  if (!/^[\w-]{1,100}$/.test(sessionId)) return log('import échoué, session (inconnue) : session_id absent ou invalide')
  current = sessionId
  silenceSqliteNotice()
  const { loggedIngest } = await import('./token-ledger.mts') // charge node:sqlite : après la ligne précédente
  const transcript = typeof input.transcript_path === 'string' && input.transcript_path.endsWith('.jsonl') ? input.transcript_path : undefined
  reportInterrupted()
  try {
    // Pas de git ici (rapidité) : les commits sont lus par « token-ledger ingest » manuel.
    await loggedIngest({ session: sessionId, transcript, git: false }) // journalise ses échecs
  } catch (e) {
    if (e instanceof SessionNotRecordedError) return // rien à importer : pas un échec
  }
}

setTimeout(() => {
  // Le marqueur reste en place : l'import suivant signalera aussi l'interruption.
  log(`import abandonné, session ${current} : délai du hook dépassé`)
  process.exit(0)
}, HARD_TIMEOUT_MS).unref()

run().then(
  () => process.exit(0),
  () => {
    log(`import échoué, session ${current} : erreur du hook`)
    process.exit(0)
  },
)
