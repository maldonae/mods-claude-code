// Journal d'erreurs et d'avertissements (hook, permissions) : ~/.claude/token-ledger/token-ledger.log,
// créé en 600. Au-delà de 1 Mo, il devient token-ledger.log.1 (le précédent est remplacé) et un
// journal neuf commence : les dernières erreurs restent lisibles. N'échoue jamais.
import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs'
import path from 'node:path'

import { logPath } from './config.mts'

export function appendLog(message: string): void {
  try {
    const file = logPath()
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    try {
      if (statSync(file).size > 1_000_000) renameSync(file, `${file}.1`)
    } catch {
      // pas encore de journal, ou renommage impossible : la ligne s'ajoute au journal actuel
    }
    appendFileSync(file, `${new Date().toISOString()} ${message}\n`, { mode: 0o600 })
  } catch {
    // rien : le journal ne doit jamais faire échouer l'appelant
  }
}
