// Mises à jour du mod : lanceur stable, réparation des anciens chemins, tarifs et base d'une autre version.
// Deux versions sont copiées dans une fausse arborescence de cache ; tout reste en dossier temporaire.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, test } from 'node:test'

import { MOD_ROOT } from '../cli/lib/config.mts'
import { openDb, SCHEMA_VERSION } from '../cli/lib/db.mts'
import { origin, stableCommand } from '../cli/lib/install.mts'
import { FIXTURE_ROOT, IDS } from './fixtures/make-fixtures.mts'

let tmp = ''
let home = '' // ~/.claude/token-ledger factice
let settings = ''
let env: NodeJS.ProcessEnv = {}
const saved = { home: process.env['TOKEN_LEDGER_HOME'] }

const versionDir = (v: string): string => path.join(tmp, 'plugins', 'cache', 'maldonae-mods', 'token-ledger', v)
const inHome = (f: string): string => path.join(home, f)
const read = (f: string): string => readFileSync(f, 'utf8')
const oldCommand = (root: string, kind: 'hook' | 'statusline'): string => `node "${path.join(root, 'cli', `${kind}.mts`)}"`
type Written = { statusLine: Record<string, unknown>; hooks: { SessionEnd: { matcher?: string; hooks: Record<string, unknown>[] }[] } }
const written = (): Written => JSON.parse(read(settings)) as Written
const backups = (): number => readdirSync(path.dirname(settings)).filter(f => f.includes('.bak-')).length

// Copie de cette version du mod ; la statusline affiche le numéro pour savoir laquelle a tourné.
function addVersion(v: string): void {
  const dir = versionDir(v)
  for (const f of ['cli', 'token-ledger.pricing.yaml', 'token-ledger.activity.yaml']) cpSync(path.join(MOD_ROOT, f), path.join(dir, f), { recursive: true })
  const file = path.join(dir, 'cli', 'statusline.mts')
  writeFileSync(file, read(file).replace('en attente du transcript', `en attente ${v}`))
}

const run = (script: string, args: string[], input = '', extra: NodeJS.ProcessEnv = {}): { status: number | null; stdout: string; stderr: string } =>
  spawnSync(process.execPath, [script, ...args], { input, env: { ...env, ...extra }, encoding: 'utf8' })
const cli = (v: string, ...args: string[]): ReturnType<typeof run> => run(path.join(versionDir(v), 'cli', 'token-ledger.mts'), args)
const setup = (v: string, command: 'install' | 'uninstall', ...args: string[]): string => {
  const r = cli(v, command, '--yes', '--settings', settings, ...args)
  assert.equal(r.status, 0, r.stderr)
  return r.stdout
}
// Démarrage du mod : même appel que hooks/register.tsx. Code 4 : rattrapage désactivé pour le test.
const start = (v: string): void => assert.equal(run(path.join(versionDir(v), 'cli', 'launch.mts'), ['catchup', 'session-1']).status, 4)
const statusline = (): ReturnType<typeof run> => run(inHome('lanceur.mjs'), ['statusline'], '{"session_id":"x","transcript_path":"/nulle/part.jsonl"}')
const hook = (): ReturnType<typeof run> => run(inHome('lanceur.mjs'), ['hook'], JSON.stringify({ session_id: IDS.prs }))
const silent = (r: ReturnType<typeof run>): void => assert.deepEqual([r.status, r.stdout, r.stderr], [0, '', ''])

beforeEach(() => {
  tmp = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'token-ledger-maj-')))
  home = path.join(tmp, 'claude', 'token-ledger')
  settings = path.join(tmp, 'claude', 'settings.json')
  mkdirSync(path.dirname(settings), { recursive: true })
  env = { ...process.env, CLAUDE_CONFIG_DIR: path.join(tmp, 'claude'), TOKEN_LEDGER_PROJECTS_DIR: FIXTURE_ROOT, TOKEN_LEDGER_CATCH_UP: '0' }
  for (const k of ['TOKEN_LEDGER_HOME', 'TOKEN_LEDGER_DB', 'TOKEN_LEDGER_PRICING', 'TOKEN_LEDGER_ACTIVITY']) delete env[k]
  process.env['TOKEN_LEDGER_HOME'] = home // pour stableCommand(), appelé dans ce processus
  addVersion('0.1.0')
  addVersion('0.1.1')
})
afterEach(() => {
  if (saved.home === undefined) delete process.env['TOKEN_LEDGER_HOME']
  else process.env['TOKEN_LEDGER_HOME'] = saved.home
  rmSync(tmp, { recursive: true, force: true })
})

describe('lanceur stable', () => {
  test('0.1.0 → 0.1.1 puis ancien dossier supprimé : statusline et hook marchent, settings.json inchangé', () => {
    writeFileSync(settings, '{}')
    setup('0.1.0', 'install', '--hook')
    const before = read(settings)
    assert.ok(!before.includes('0.1.0'))
    assert.equal(statusline().stdout, 'token-ledger : en attente 0.1.0')
    start('0.1.1')
    rmSync(versionDir('0.1.0'), { recursive: true })
    assert.equal(statusline().stdout, 'token-ledger : en attente 0.1.1')
    silent(hook())
    assert.match(cli('0.1.1', 'list').stdout, /44444444…/) // session importée par le hook
    assert.equal(read(settings), before)
    assert.equal(existsSync(inHome('token-ledger.log')), false)
  })

  test('racine.json absent : statusline vide sans erreur, hook journalisé, réparé au démarrage suivant', () => {
    setup('0.1.0', 'install')
    rmSync(inHome('racine.json'))
    silent(statusline())
    assert.equal(existsSync(inHome('token-ledger.log')), false) // la statusline ne remplit pas le journal
    silent(hook())
    assert.match(read(inHome('token-ledger.log')), /^\S+ hook : version de token-ledger introuvable [^\n]+\n$/)
    start('0.1.0')
    assert.equal(statusline().stdout, 'token-ledger : en attente 0.1.0')
  })

  test('racine.json périmé, ancien dossier encore là : l’ancienne version tourne jusqu’au démarrage suivant', () => {
    setup('0.1.0', 'install')
    // 0.1.1 installée, mais aucune session démarrée depuis.
    assert.equal(statusline().stdout, 'token-ledger : en attente 0.1.0')
    start('0.1.1')
    assert.equal(statusline().stdout, 'token-ledger : en attente 0.1.1')
  })

  test('racine.json pointe vers un dossier supprimé : statusline vide sans erreur, hook journalisé, puis réparé', () => {
    setup('0.1.0', 'install')
    rmSync(versionDir('0.1.0'), { recursive: true })
    silent(statusline())
    silent(hook())
    assert.match(read(inHome('token-ledger.log')), /introuvable/)
    start('0.1.1')
    assert.equal(statusline().stdout, 'token-ledger : en attente 0.1.1')
  })

  test('racine.json illisible, relatif ou d’un autre type : aucune sortie', () => {
    setup('0.1.0', 'install')
    for (const bad of ['{ cassé', 'null', '{"root":42}', '{"root":"../ailleurs"}', '']) {
      writeFileSync(inHome('racine.json'), bad)
      silent(statusline())
    }
    silent(run(inHome('lanceur.mjs'), ['../autre']))
  })

  test('sans install : le démarrage n’écrit rien', () => {
    start('0.1.0')
    assert.equal(existsSync(home), false)
  })
})

describe('install : réparation', () => {
  test('anciens chemins (cache et copie locale) réparés, autres clés et hooks conservés, sauvegarde datée', () => {
    const clone = path.join(tmp, 'mods', 'token-ledger')
    const original = {
      model: 'x',
      statusLine: { type: 'command', command: oldCommand(versionDir('0.0.9'), 'statusline'), padding: 2 },
      hooks: { Stop: [{ hooks: [{ type: 'command', command: 'autre' }] }], SessionEnd: [{ matcher: 'm', hooks: [{ type: 'command', command: 'perso' }, { type: 'command', command: oldCommand(clone, 'hook'), timeout: 40 }] }] },
    }
    writeFileSync(settings, JSON.stringify(original))
    const out = setup('0.1.1', 'install') // sans --hook : une entrée existante est réparée, jamais ajoutée
    assert.match(out, /statusLine : ancien chemin réparé/)
    assert.match(out, /hooks\.SessionEnd : ancien chemin réparé/)
    const expected = structuredClone(original)
    expected.statusLine.command = stableCommand('statusline')
    const h = expected.hooks.SessionEnd[0]?.hooks[1]
    if (h) h.command = stableCommand('hook')
    assert.deepEqual(written(), expected)
    assert.equal(backups(), 1)
    assert.match(setup('0.1.1', 'install'), /Rien à modifier/)
    assert.equal(backups(), 1)
  })

  test('statusline personnelle ou modifiée à la main : jamais écrasée, settings.json non réécrit', () => {
    const own = oldCommand(versionDir('0.1.0'), 'statusline')
    const personal = ['node "D:/scripts/ma-statusline.mjs"', 'bash ~/.claude/statusline.sh', 'node "D:/scripts/token-ledger/statusline.mts"', 'node "D:/perso/cli/statusline.mts"', `${own} --compact`, `echo perso && ${own}`, `${stableCommand('statusline')} | cat`]
    for (const command of personal) {
      const text = JSON.stringify({ statusLine: { type: 'command', command } })
      writeFileSync(settings, text)
      assert.match(setup('0.1.1', 'install'), /laissée? tel(le)? quel/, command)
      assert.equal(read(settings), text, command)
    }
    assert.equal(backups(), 0)
  })

  test('formes reconnues', () => {
    const o = (command: string, kind: 'hook' | 'statusline' = 'statusline'): string => origin({ type: 'command', command }, kind)
    assert.equal(o(stableCommand('statusline')), 'current')
    assert.equal(o('node "C:\\Users\\demo\\.claude\\plugins\\cache\\maldonae-mods\\token-ledger\\0.1.0\\cli\\statusline.mts"'), 'old')
    assert.equal(o('node "/home/demo/.claude/token-ledger/lanceur.mjs" statusline'), 'old')
    assert.equal(o('node "/home/demo/.claude/token-ledger/lanceur.mjs" hook'), 'edited')
    assert.equal(o(oldCommand('/x/token-ledger', 'hook')), 'other') // hook posé en statusline : pas à nous
    assert.equal(origin(null, 'hook'), 'other')
  })

  test('hook seulement avec --hook ; lanceur manquant recréé sans réécrire settings.json', () => {
    writeFileSync(settings, '{}')
    setup('0.1.0', 'install')
    assert.equal(written().hooks, undefined)
    const before = read(settings)
    const count = backups()
    rmSync(inHome('lanceur.mjs'))
    setup('0.1.0', 'install')
    assert.ok(existsSync(inHome('lanceur.mjs')))
    assert.equal(read(settings), before)
    assert.equal(backups(), count)
    setup('0.1.0', 'install', '--hook')
    assert.equal(written().hooks.SessionEnd[0]?.hooks[0]?.['command'], stableCommand('hook'))
  })
})

describe('uninstall après mise à jour', () => {
  test('entrées d’une autre version retirées, lanceur supprimé, base gardée', () => {
    writeFileSync(settings, JSON.stringify({ model: 'x', statusLine: { type: 'command', command: oldCommand(versionDir('0.1.0'), 'statusline') } }))
    setup('0.1.0', 'install', '--hook')
    writeFileSync(inHome('ledger.db'), 'historique')
    setup('0.1.1', 'uninstall')
    assert.deepEqual(JSON.parse(read(settings)), { model: 'x' })
    assert.deepEqual(readdirSync(home), ['ledger.db'])
    writeFileSync(settings, JSON.stringify({ model: 'x', statusLine: { type: 'command', command: oldCommand(versionDir('0.0.9'), 'statusline') } }))
    setup('0.1.1', 'uninstall') // ancien chemin jamais réparé
    assert.deepEqual(JSON.parse(read(settings)), { model: 'x' })
  })

  test('lanceur gardé si une entrée modifiée ou le settings.json personnel s’en sert encore', () => {
    writeFileSync(settings, '{}')
    setup('0.1.0', 'install')
    const other = path.join(tmp, 'projet.json')
    writeFileSync(other, read(settings))
    assert.equal(cli('0.1.0', 'uninstall', '--yes', '--settings', other).status, 0)
    assert.deepEqual(JSON.parse(read(other)), {})
    assert.ok(existsSync(inHome('lanceur.mjs')))
    const edited = JSON.stringify({ statusLine: { type: 'command', command: `${stableCommand('statusline')} | cat` } })
    writeFileSync(settings, edited)
    assert.match(setup('0.1.0', 'uninstall'), /modifié à la main, laissé en place/)
    assert.equal(read(settings), edited)
    assert.ok(existsSync(inHome('lanceur.mjs')))
  })
})

describe('tarifs et base', () => {
  test('tarifs : copie personnelle plus ancienne signalée par pricing et session, jamais remplacée', () => {
    assert.equal(cli('0.1.1', 'ingest', '--session', IDS.prs, '--no-git').status, 0)
    const shipped = read(path.join(MOD_ROOT, 'token-ledger.pricing.yaml'))
    const copy = inHome('token-ledger.pricing.yaml')
    const outputs = (): string[] => [cli('0.1.1', 'pricing').stdout, cli('0.1.1', 'session', IDS.prs).stdout]
    for (const o of outputs()) assert.doesNotMatch(o, /plus ancien/) // fichier livré
    for (const line of ['checked_on: 2026-01-02', '# sans date']) {
      const old = shipped.replace(/^checked_on:.*$/m, line)
      writeFileSync(copy, old)
      for (const o of outputs()) assert.match(o, /⚠ Tarifs : votre fichier .+ est plus ancien que celui du mod/)
      assert.equal(read(copy), old)
    }
    writeFileSync(copy, shipped)
    for (const o of outputs()) assert.doesNotMatch(o, /plus ancien/) // même date
  })

  test('base plus récente que le mod : message sans conseil de renommage, fichier intact', () => {
    const file = path.join(tmp, 'recente.db')
    const db = openDb(file)
    db.exec(`UPDATE meta SET value = '${Number(SCHEMA_VERSION) + 1}' WHERE key = 'schema_version'`)
    db.close()
    const before = readFileSync(file)
    assert.throws(
      () => openDb(file),
      (e: Error) => /version plus récente de token-ledger/.test(e.message) && /redémarrez Claude Code/.test(e.message) && !/renommez/.test(e.message),
    )
    assert.deepEqual(readFileSync(file), before)
    renameSync(file, `${file}.libre`) // plus aucun descripteur ouvert
  })

  test('même numéro de version dans plugin.json et package.json', () => {
    const v = (f: string): unknown => (JSON.parse(read(path.join(MOD_ROOT, f))) as { version: unknown }).version
    assert.equal(v('.claude-plugin/plugin.json'), v('package.json'))
  })
})
