// Import détaché à la fermeture et rattrapage au démarrage. Dossiers temporaires uniquement ;
// « claude » n'est jamais lancé ; seul un processus lancé par le test peut être arrêté, par son PID.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, test } from 'node:test'

import { FIXTURE_ROOT, IDS } from './fixtures/make-fixtures.mts'

const ROOT = path.resolve(import.meta.dirname, '..')
const CURRENT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const NEW_ID = '99999999-9999-4999-8999-999999999999'
const BUDGET_MS = 1500
const CANARY = 'CONTENU-CONFIDENTIEL'

type Launch = { status: number | null; stdout: string; stderr: string; ms: number }
type Box = {
  root: string
  home: string
  projects: string
  env: NodeJS.ProcessEnv
  log: () => string
  markers: () => string[]
  sessions: () => string[]
  launch: (args: string[], script?: string) => Launch
  finished: (l: Launch) => Promise<void>
  age: (minutes: number, only?: string) => void
}

// Sous Linux, un processus fini reste visible (« zombie ») tant que son parent système ne l'a pas récolté.
const isZombie = (pid: number): boolean => {
  if (process.platform !== 'linux') return false
  try {
    return /^State:\s+Z/m.test(readFileSync(`/proc/${pid}/status`, 'utf8'))
  } catch {
    return false
  }
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return !isZombie(pid)
  } catch {
    return false
  }
}

// Le nom du dossier contient des espaces : tous les chemins passés aux processus en ont donc.
async function box(fn: (b: Box) => Promise<void>): Promise<void> {
  const root = mkdtempSync(path.join(os.tmpdir(), 'token ledger fond '))
  const home = path.join(root, 'mon ledger')
  const user = path.join(root, 'utilisateur')
  const projects = path.join(root, 'mes projets')
  mkdirSync(home)
  mkdirSync(user)
  cpSync(FIXTURE_ROOT, projects, { recursive: true })
  const env: NodeJS.ProcessEnv = { ...process.env }
  for (const k of Object.keys(env)) if (k.startsWith('TOKEN_LEDGER_') || k === 'CLAUDE_CONFIG_DIR') delete env[k]
  Object.assign(env, { HOME: user, USERPROFILE: user, TOKEN_LEDGER_HOME: home, TOKEN_LEDGER_PROJECTS_DIR: projects, TOKEN_LEDGER_BACKGROUND_DELAY_MS: '0' })
  const started: number[] = []
  const list = (d: string): string[] => (existsSync(d) ? readdirSync(d).sort() : [])
  const files = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? files(path.join(d, e.name)) : [path.join(d, e.name)]))
  const logFile = path.join(home, 'token-ledger.log')
  const b: Box = {
    root,
    home,
    projects,
    env,
    log: () => (existsSync(logFile) ? readFileSync(logFile, 'utf8') : ''),
    markers: () => list(path.join(home, 'imports-en-cours')),
    sessions: () => {
      if (!existsSync(path.join(home, 'ledger.db'))) return []
      const db = new DatabaseSync(path.join(home, 'ledger.db'))
      try {
        return (db.prepare('SELECT session_id FROM sessions WHERE is_subagent = 0 ORDER BY session_id').all() as { session_id: string }[]).map(r => r.session_id)
      } finally {
        db.close()
      }
    },
    launch: (args, script = path.join(ROOT, 'cli', 'launch.mts')) => {
      const t = performance.now()
      const r = spawnSync(process.execPath, [script, ...args], { env, encoding: 'utf8' })
      const pid = Number(r.stdout.trim())
      if (r.status === 0 && pid > 0) started.push(pid)
      return { status: r.status, stdout: r.stdout, stderr: r.stderr, ms: performance.now() - t }
    },
    finished: async l => {
      assert.equal(l.status, 0, l.stderr)
      const pid = Number(l.stdout.trim())
      assert.ok(pid > 0, 'pid attendu sur stdout')
      const limit = Date.now() + 20_000
      while (alive(pid)) {
        if (Date.now() > limit) throw new Error('le processus détaché ne finit pas')
        await new Promise(r => setTimeout(r, 25))
      }
    },
    age: (minutes, only) => {
      const when = new Date(Date.now() - minutes * 60_000)
      for (const f of files(projects)) if (!only || f.includes(only)) utimesSync(f, when, when)
    },
  }
  try {
    b.age(60)
    await fn(b)
    assert.deepEqual(readdirSync(user), [], 'écriture dans le dossier personnel')
  } finally {
    for (const pid of started) if (alive(pid)) process.kill(pid, 'SIGKILL')
    rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
  }
}

const createDb = (b: Box): void => {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'cli', 'token-ledger.mts'), 'ingest', '--session', IDS.small, '--quiet', '--no-git'], { env: b.env, encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
}

describe('import détaché', () => {
  test('le lanceur rend la main dans le budget, l’enfant importe ensuite', () =>
    box(async b => {
      b.env['TOKEN_LEDGER_BACKGROUND_DELAY_MS'] = '1500'
      const l = b.launch(['session', IDS.prs])
      assert.ok(l.ms < BUDGET_MS, `lanceur : ${l.ms.toFixed(0)} ms`)
      assert.deepEqual(b.sessions(), []) // le lanceur a fini, l'import n'a pas commencé
      await b.finished(l)
      assert.deepEqual(b.sessions(), [IDS.prs])
      assert.deepEqual(b.markers(), [])
      assert.equal(b.log(), '')
    }))
  test('mod installé dans un dossier avec espaces', () =>
    box(async b => {
      const copy = path.join(b.root, 'mon mod')
      for (const f of ['cli', 'token-ledger.pricing.yaml', 'token-ledger.activity.yaml', 'package.json']) cpSync(path.join(ROOT, f), path.join(copy, f), { recursive: true })
      await b.finished(b.launch(['session', IDS.prs], path.join(copy, 'cli', 'launch.mts')))
      assert.deepEqual(b.sessions(), [IDS.prs])
    }))
  test('arguments refusés : rien n’est lancé', () =>
    box(async b => {
      for (const args of [[], ['session'], ['session', ''], ['session', '../x'], ['session', '--force'], ['session', 'a b'], ['session', 'a"&calc'], ['session', 'x'.repeat(101)], ['session', IDS.prs, 'de trop'], ['autre', IDS.prs]]) {
        const l = b.launch(args)
        assert.equal(l.status, 2, JSON.stringify(args))
        assert.equal(l.stdout, '')
      }
      assert.deepEqual(readdirSync(b.home), [])
    }))
  test('désactivation : variable, fichier, et variable prioritaire', () =>
    box(async b => {
      b.env['TOKEN_LEDGER_DETACHED_IMPORT'] = '0'
      b.env['TOKEN_LEDGER_CATCH_UP'] = 'false'
      assert.equal(b.launch(['session', IDS.prs]).status, 4)
      assert.equal(b.launch(['catchup', CURRENT]).status, 4)
      delete b.env['TOKEN_LEDGER_DETACHED_IMPORT']
      delete b.env['TOKEN_LEDGER_CATCH_UP']
      writeFileSync(path.join(b.home, 'token-ledger.activity.yaml'), 'background:\n  detached_import: false\n  catch_up: false\n')
      assert.equal(b.launch(['session', IDS.prs]).status, 4)
      assert.equal(b.launch(['catchup', CURRENT]).status, 4)
      assert.deepEqual(b.sessions(), [])
      b.env['TOKEN_LEDGER_DETACHED_IMPORT'] = '1'
      await b.finished(b.launch(['session', IDS.prs]))
      assert.deepEqual(b.sessions(), [IDS.prs])
    }))
  test('durée maximale : le processus s’arrête de lui-même et le journalise', () =>
    box(async b => {
      b.env['TOKEN_LEDGER_BACKGROUND_DELAY_MS'] = '15000'
      b.env['TOKEN_LEDGER_BACKGROUND_MAX_MS'] = '300'
      await b.finished(b.launch(['session', IDS.prs]))
      assert.match(b.log(), new RegExp(`import abandonné, session ${IDS.prs} : durée maximale dépassée`))
      assert.deepEqual(b.sessions(), [])
    }))
  test('jamais gh/glab en arrière-plan, même si la plateforme est activée', () =>
    box(async b => {
      const yaml = readFileSync(path.join(ROOT, 'token-ledger.activity.yaml'), 'utf8')
      writeFileSync(path.join(b.home, 'token-ledger.activity.yaml'), yaml.replace(/enabled: false/, 'enabled: true'))
      // Témoin : gh échoue (hors dépôt, sans compte) ou est absent. L'import ordinaire le signale.
      const projectDir = path.join(b.root, 'projet')
      mkdirSync(projectDir)
      for (const f of readdirSync(path.join(b.projects, '-demo-projet-alpha'))) {
        const full = path.join(b.projects, '-demo-projet-alpha', f)
        if (f.endsWith('.jsonl')) writeFileSync(full, readFileSync(full, 'utf8').replace(/"cwd":"[^"]*"/g, () => `"cwd":${JSON.stringify(projectDir)}`))
      }
      for (const k of Object.keys(b.env)) if (k.toUpperCase() === 'PATH') b.env[k] = path.join(b.root, 'vide')
      const cli = spawnSync(process.execPath, [path.join(ROOT, 'cli', 'token-ledger.mts'), 'ingest', '--session', IDS.prs], { env: b.env, encoding: 'utf8' })
      assert.match(cli.stdout, /PR non vérifiée/)
      rmSync(path.join(b.home, 'ledger.db'))
      await b.finished(b.launch(['session', IDS.prs]))
      assert.deepEqual(b.sessions(), [IDS.prs])
      assert.ok(!b.log().includes('PR non vérifiée'))
    }))
})

describe('rattrapage', () => {
  test('importe les retards, ignore les sessions actives et la session courante, une ligne par rattrapage', () =>
    box(async b => {
      createDb(b)
      b.age(9, IDS.prs) // écrite il y a 9 min : active
      await b.finished(b.launch(['catchup', IDS.resumed]))
      const seen = b.sessions()
      assert.ok(seen.includes(IDS.withSubagents))
      assert.ok(!seen.includes(IDS.prs))
      assert.ok(!seen.includes(IDS.resumed))
      assert.match(b.log(), /^\S+ rattrapage : [1-9]\d* session\(s\) importée\(s\), 0 en échec, 1 ignorée\(s\) car active\(s\) depuis moins de 10 min, en [\d.]+ s\n$/)
      b.age(11, IDS.prs)
      await b.finished(b.launch(['catchup', CURRENT]))
      assert.ok(b.sessions().includes(IDS.prs) && b.sessions().includes(IDS.resumed))
      await b.finished(b.launch(['catchup', CURRENT]))
      // Une fixture a un modèle sans tarif : sa propre ligne s'ajoute, hors de ce test.
      const lines = b.log().split('\n').filter(l => l.includes(' rattrapage : '))
      assert.equal(lines.length, 3, b.log())
      assert.match(lines[1] ?? '', / 2 session\(s\) importée\(s\), 0 en échec, 0 ignorée/)
      assert.match(lines[2] ?? '', / 0 session\(s\) importée\(s\), 0 en échec, 0 ignorée/)
      assert.deepEqual(b.markers(), [])
    }))
  test('verrou : un second rattrapage s’arrête sans rien faire ni journaliser', () =>
    box(async b => {
      createDb(b)
      const lock = new DatabaseSync(path.join(b.home, 'rattrapage.lock'))
      lock.exec('BEGIN EXCLUSIVE')
      try {
        await b.finished(b.launch(['catchup', CURRENT]))
        assert.deepEqual(b.sessions(), [IDS.small])
        assert.equal(b.log(), '')
      } finally {
        lock.close() // libéré comme à la mort du processus
      }
      await b.finished(b.launch(['catchup', CURRENT]))
      assert.ok(b.sessions().length > 1)
    }))
  test('import coupé auparavant : refait, avertissement retiré', () =>
    box(async b => {
      createDb(b)
      mkdirSync(path.join(b.home, 'imports-en-cours'))
      writeFileSync(path.join(b.home, 'imports-en-cours', `${IDS.small}.interrompu`), '') // transcript inchangé
      await b.finished(b.launch(['catchup', CURRENT]))
      assert.deepEqual(b.markers(), [])
    }))
  test('échec compté, les autres sessions sont importées, aucun contenu dans le journal', () =>
    box(async b => {
      createDb(b)
      const p = path.join(b.projects, 'p')
      mkdirSync(p)
      const line = { type: 'assistant', sessionId: NEW_ID, timestamp: '2026-12-18T10:00:00Z', message: { id: 'm1', model: `modèle ${CANARY}`, content: [{ type: 'text', text: CANARY }], usage: { input_tokens: 1 } } }
      writeFileSync(path.join(p, `${NEW_ID}.jsonl`), `${JSON.stringify(line)}\n{"cassé ${CANARY}\n`)
      b.age(60)
      // Une session refusée par la base : son import échoue à chaque fois.
      const db = new DatabaseSync(path.join(b.home, 'ledger.db'))
      db.exec(`CREATE TRIGGER refus BEFORE INSERT ON sessions WHEN NEW.session_id = '${IDS.prs}' BEGIN SELECT RAISE(ABORT, '${CANARY}'); END`)
      db.close()
      await b.finished(b.launch(['catchup', CURRENT]))
      assert.ok(b.sessions().includes(NEW_ID))
      assert.match(b.log(), /rattrapage : [1-9]\d* session\(s\) importée\(s\), 1 en échec/)
      assert.match(b.log(), new RegExp(`import échoué, session ${IDS.prs} : .*SQLite`))
      assert.ok(!b.log().includes(CANARY))
    }))
  test('base absente : rien n’est importé ni créé', () =>
    box(async b => {
      await b.finished(b.launch(['catchup', CURRENT]))
      assert.ok(!existsSync(path.join(b.home, 'ledger.db')))
      assert.match(b.log(), /rattrapage : base absente/)
    }))
})
