import type { EngineInterface, Register } from 'claude-code'

import { cliArgs, describe, type LedgerCommand } from './commands'

// Le cœur est la CLI Node (cli/token-ledger.mts) : le mod la lance sans shell.
// code : code de sortie, ou null si le processus n'a pas abouti (Node absent, délai dépassé).
type NodeRun = { code: number | null; text: string; isTimedOut?: boolean }

const now = async ($: EngineInterface): Promise<number | null> => {
  try {
    return await $.clock.now()
  } catch {
    return null
  }
}

async function node($: EngineInterface, script: 'token-ledger.mts' | 'launch.mts', args: readonly string[], timeoutMs: number): Promise<NodeRun> {
  const start = await now($)
  try {
    const r = await $.process.run(['node', `${$.plugin.root}/cli/${script}`, ...args], { timeoutMs })
    const text = (r.stdout.trim() || r.stderr.trim()).replace(/\(node:\d+\) ExperimentalWarning[^\n]*\n?/g, '').replace(/\(Use `node --trace-warnings[^\n]*\n?/g, '')
    return { code: r.exitCode, text }
  } catch (e) {
    // Le moteur rejette aussi un processus arrêté pour délai dépassé : Node n'est alors pas en cause.
    const end = await now($)
    if (start !== null && end !== null && end - start >= timeoutMs) return { code: null, text: `délai de ${Math.round(timeoutMs / 1000)} s dépassé`, isTimedOut: true }
    return { code: null, text: `token-ledger indisponible : ${e instanceof Error ? e.message : String(e)} (Node ≥ 22.18 requis dans le PATH)` }
  }
}

// Première lecture d'un gros transcript modifié : jusqu'à 106 s mesurées (voir README). Le moteur accepte 10 min au plus.
const IMPORT_TIMEOUT_MS = 300_000

const cli = ($: EngineInterface, args: readonly string[], timeoutMs = 60_000): ReturnType<typeof node> => node($, 'token-ledger.mts', args, timeoutMs)

// Code de sortie de la CLI quand la session n'a pas encore de transcript (EXIT_NOT_RECORDED).
const NOT_RECORDED = 3

// La CLI journalise ses échecs (--log-errors). Si elle n'a pas démarré (Node absent ou trop ancien),
// le mod écrit la ligne lui-même : code d'erreur seulement, jamais la sortie du processus.
async function logNotStarted($: EngineInterface, sessionId: string, r: NodeRun): Promise<void> {
  if (r.code === 0 || r.code === NOT_RECORDED || r.text.startsWith('token-ledger : ')) return
  const cause = r.isTimedOut ? r.text : r.code === null ? `Node non démarré ou arrêté avant la fin (${/\bE[A-Z]{3,}\b/.exec(r.text)?.[0] ?? 'sans code'})` : `CLI non démarrée, code ${r.code} (Node ≥ 22.18 requis)`
  try {
    const config = (await $.env.get('CLAUDE_CONFIG_DIR')) || `${(await $.env.get('USERPROFILE')) || (await $.env.get('HOME'))}/.claude`
    const file = `${(await $.env.get('TOKEN_LEDGER_HOME')) || `${config}/token-ledger`}/token-ledger.log`
    const stat = (await $.fs.exists(file)) ? await $.fs.stat(file) : null
    const before = stat && stat.size <= 1_000_000 ? await $.fs.read(file) : ''
    const now = new Date(await $.clock.now()).toISOString()
    // ifVersion : n'écrase pas une ligne ajoutée entre-temps.
    await $.fs.write(file, `${before}${now} import échoué, session ${sessionId} : ${cause}\n`, { ifVersion: stat?.version ?? 0 })
  } catch {
    // le journal ne doit jamais bloquer
  }
}

// Import de la session courante (rapide : les fichiers inchangés sont ignorés).
// interrupted : sessions dont l'import a été coupé et pas encore refait (demandé par /ledger seulement).
async function ingestCurrent($: EngineInterface, showInterrupted: boolean): Promise<{ recorded: boolean; warning: string | null; interrupted: string[] }> {
  const { transcriptPath } = await $.session.info()
  const id = await $.session.id()
  const args = ['ingest', '--session', id, '--quiet', '--log-errors']
  if (showInterrupted) args.push('--show-interrupted')
  if (transcriptPath) args.push('--transcript', transcriptPath)
  const r = await cli($, args, IMPORT_TIMEOUT_MS)
  await logNotStarted($, id, r)
  const done = r.code === 0 || r.code === NOT_RECORDED
  return {
    recorded: r.code !== NOT_RECORDED,
    warning: done ? null : r.isTimedOut ? `${r.text}, chiffres du dernier import. Relancez la commande.` : r.text,
    interrupted: done ? r.text.split(/\r?\n/).filter(l => l.startsWith('⚠ Import interrompu')) : [],
  }
}

// Réponse d'une slash command : import de la session, puis rendu(s) de la CLI.
async function answer($: EngineInterface, name: LedgerCommand, raw: string): Promise<{ text: string; isTextDisplayOnly: true }> {
  const { recorded, warning, interrupted } = await ingestCurrent($, name === 'ledger')
  const runs = cliArgs(name, raw, await $.session.id())
  if ('error' in runs) return { text: runs.error, isTextDisplayOnly: true }
  const parts: string[] = []
  if (warning) parts.push(`⚠ Import incomplet : ${warning}`)
  if (interrupted.length) parts.push(interrupted.join('\n'))
  if (!recorded) parts.push('Session pas encore enregistrée.')
  for (const args of runs) {
    if (!recorded && args[0] === 'session') continue // rien à afficher pour elle
    parts.push((await cli($, args)).text)
  }
  return { text: parts.join('\n\n'), isTextDisplayOnly: true }
}

// Rattrapage des sessions en retard, dans un processus détaché : seul le lanceur est attendu.
async function startCatchUp($: EngineInterface): Promise<void> {
  const id = await $.session.id()
  await node($, 'launch.mts', ['catchup', id], 5_000)
}

// Import de la session qui se ferme. Le moteur borne toute la fermeture (1,5 s par défaut) : le
// lanceur démarre un processus détaché et rend la main. Import détaché désactivé ou refusé : import
// attaché, coupé s'il dépasse le budget (son marqueur le signalera).
async function importAtEnd($: EngineInterface, sessionId: string): Promise<void> {
  const started = await node($, 'launch.mts', ['session', sessionId], 5_000)
  if (started.code === 0) return
  const r = started.code === null ? started : await cli($, ['ingest', '--session', sessionId, '--quiet', '--log-errors'], 20_000)
  await logNotStarted($, sessionId, r)
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'ledger', description: describe('ledger') })
    await $.command.register({ name: 'ledger-history', description: describe('ledger-history') })
    await $.command.register({ name: 'ledger-project', description: describe('ledger-project') })
    await $.command.register({ name: 'ledger-activity', description: describe('ledger-activity') })
    await $.command.register({ name: 'ledger-prs', description: describe('ledger-prs') })
    $.clock.after(0, () => void startCatchUp($).catch(() => undefined)) // ne retarde pas le démarrage
    return next(e)
  })

  on('command.run', { command: 'ledger' }, async ($, e) => answer($, 'ledger', e.args))
  on('command.run', { command: 'ledger-history' }, async ($, e) => answer($, 'ledger-history', e.args))
  on('command.run', { command: 'ledger-project' }, async ($, e) => answer($, 'ledger-project', e.args))
  on('command.run', { command: 'ledger-activity' }, async ($, e) => answer($, 'ledger-activity', e.args))
  on('command.run', { command: 'ledger-prs' }, async ($, e) => answer($, 'ledger-prs', e.args))

  // Fin de session : enregistrement automatique, silencieux.
  on('session.end', async ($, e, next) => {
    if (e.reason !== 'unload') await importAtEnd($, e.sessionId)
    return next(e)
  })
}
