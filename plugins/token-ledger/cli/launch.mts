#!/usr/bin/env node
// Lanceur : démarre cli/background.mts en processus détaché, puis rend la main aussitôt.
// Il doit finir avant le budget de fermeture (1,5 s) : si Claude Code le coupe, tout son arbre de
// processus est tué, enfant détaché compris.
//   launch.mts session <id>   import de la session qui se ferme
//   launch.mts catchup <id>   rattrapage au démarrage de la session <id> (elle-même ignorée)
// Codes : 0 lancé (pid sur stdout), 1 échec du lancement, 2 arguments refusés, 4 désactivé.
import { spawn } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'

import { backgroundEnabled } from './lib/config.mts'
import { refreshLauncher } from './lib/stable.mts'

const PATH_VARS = ['TOKEN_LEDGER_HOME', 'TOKEN_LEDGER_DB', 'TOKEN_LEDGER_PROJECTS_DIR', 'TOKEN_LEDGER_PRICING', 'TOKEN_LEDGER_ACTIVITY', 'CLAUDE_CONFIG_DIR']

const [mode, id = '', ...extra] = process.argv.slice(2)
if ((mode !== 'session' && mode !== 'catchup') || !/^[A-Za-z0-9][\w-]{0,99}$/.test(id) || extra.length > 0) {
  process.stderr.write('token-ledger : lancement refusé, arguments invalides\n')
  process.exit(2)
}
if (mode === 'catchup') refreshLauncher() // démarrage : le lanceur stable suit la version chargée
if (!backgroundEnabled(mode)) process.exit(4)

// Le dossier de travail change : les chemins relatifs éventuels sont fixés avant.
const env: NodeJS.ProcessEnv = { ...process.env }
for (const k of PATH_VARS) if (env[k]) env[k] = path.resolve(env[k])

// Sans shell, arguments en tableau : Node met lui-même entre guillemets un chemin avec espaces.
const child = spawn(process.execPath, [path.join(import.meta.dirname, 'background.mts'), mode, id], {
  detached: true,
  stdio: 'ignore',
  windowsHide: true,
  cwd: os.homedir(), // ne pas bloquer le dossier du projet (renommage, suppression)
  env,
})
child.once('error', () => {
  process.stderr.write('token-ledger : processus d’arrière-plan non démarré\n')
  process.exit(1)
})
child.once('spawn', () => {
  child.unref()
  process.stdout.write(`${child.pid}\n`, () => process.exit(0))
})
