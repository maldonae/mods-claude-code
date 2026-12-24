// Dossier temporaire dont les droits Windows ne dépendent pas du poste : seul l'utilisateur y a accès, et ses
// sous-dossiers en héritent. Sur certaines machines (runners GitHub), Windows ajoute SYSTEM et Administrators en
// entrées explicites à chaque nouveau dossier ; token-ledger le signale alors dans le journal.
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { windowsPrincipal } from '../../cli/lib/db.mts'
import { execProgram } from '../../cli/lib/program.mts'

export function privateTmp(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  const user = windowsPrincipal()
  if (process.platform === 'win32' && user !== null) {
    const icacls = (...args: string[]): void => void execProgram('icacls', [dir, ...args], { stdio: 'pipe', windowsHide: true })
    let ready = false
    try {
      icacls('/inheritance:r', '/grant:r', `${user}:(OI)(CI)F`)
      icacls('/remove:g', '*S-1-5-18', '*S-1-5-32-544') // SYSTEM et Administrators, par SID : noms traduits
      ready = true
    } finally {
      if (!ready) rmSync(dir, { recursive: true, force: true }) // l'appelant ne reçoit pas le chemin
    }
  }
  return dir
}
