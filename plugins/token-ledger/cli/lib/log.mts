// Journal d'erreurs et d'avertissements (hook, permissions) : ~/.claude/token-ledger/token-ledger.log,
// borné à 1 Mo, créé en 600. N'échoue jamais.
import { appendFileSync, mkdirSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { logPath } from './config.mts'

export function appendLog(message: string): void {
  try {
    const file = logPath()
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    try {
      if (statSync(file).size > 1_000_000) writeFileSync(file, '', { mode: 0o600 })
    } catch {
      // pas encore de journal
    }
    appendFileSync(file, `${new Date().toISOString()} ${message}\n`, { mode: 0o600 })
  } catch {
    // rien : le journal ne doit jamais faire échouer l'appelant
  }
}
