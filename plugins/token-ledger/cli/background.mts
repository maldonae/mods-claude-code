#!/usr/bin/env node
// Processus d'arrière-plan, démarré par cli/launch.mts : importe une session, ou rattrape les retards.
// Silencieux, borné à 10 minutes, sans appel réseau (gh/glab jamais lancés d'ici).
import { catchUp, type CatchUpProgress } from './lib/catchup.mts'
import { reportInterrupted, SessionNotRecordedError } from './lib/journal.mts'
import { appendLog } from './lib/log.mts'
import { loggedIngest } from './token-ledger.mts'

const MAX_MS = 10 * 60_000
const fromEnv = (name: string, max: number, fallback: number): number => {
  const n = Number(process.env[name] ?? Number.NaN)
  return Number.isFinite(n) && n >= 0 ? Math.min(n, max) : fallback
}
const maxMs = fromEnv('TOKEN_LEDGER_BACKGROUND_MAX_MS', MAX_MS, MAX_MS)
// Claude Code écrit encore quelques lignes dans le transcript après le hook de fermeture.
const delayMs = fromEnv('TOKEN_LEDGER_BACKGROUND_DELAY_MS', 60_000, 2_000)

const [mode, id = ''] = process.argv.slice(2)
const progress: CatchUpProgress = { total: 0, done: 0 }

// Le marqueur de l'import en cours reste en place : le prochain import le signalera.
setTimeout(() => {
  appendLog(mode === 'catchup' ? `rattrapage : arrêté, durée maximale dépassée (${progress.done} session(s) traitée(s) sur ${progress.total})` : `import abandonné, session ${id} : durée maximale dépassée`)
  process.exit(0)
}, maxMs).unref()

async function run(): Promise<void> {
  if (!/^[A-Za-z0-9][\w-]{0,99}$/.test(id)) return
  if (mode === 'catchup') {
    await catchUp(id, progress, (session, transcript) => loggedIngest({ session, transcript, platform: false }))
  } else if (mode === 'session') {
    await new Promise(r => setTimeout(r, delayMs))
    reportInterrupted()
    await loggedIngest({ session: id, platform: false })
  }
}

run().then(
  () => process.exit(0),
  (e: unknown) => {
    // loggedIngest a déjà journalisé son échec ; le reste est signalé sans détail.
    if (mode === 'catchup' && !(e instanceof SessionNotRecordedError)) appendLog('rattrapage : arrêté par une erreur')
    process.exit(0)
  },
)
