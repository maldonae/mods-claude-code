// Journal des échecs d'import (rotation, avertissements de droits), marqueurs d'import coupé et session pas encore enregistrée.
// Tout est écrit dans un dossier temporaire par test (données et faux dossier personnel).
// Seul le processus enfant lancé par le test est arrêté, par son PID. « claude » n'est jamais lancé.
import assert from 'node:assert/strict'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, test } from 'node:test'
import { pathToFileURL } from 'node:url'

import { safeCause, safeName, SetupError } from '../cli/lib/journal.mts'
import { appendLog } from '../cli/lib/log.mts'
import { FIXTURE_ROOT, IDS } from './fixtures/make-fixtures.mts'
import { privateTmp } from './fixtures/private-tmp.mts'

const ROOT = path.resolve(import.meta.dirname, '..')
const CLI = path.join(ROOT, 'cli', 'token-ledger.mts')
const HOOK = path.join(ROOT, 'cli', 'hook.mts')
const CANARY = 'CONTENU-CONFIDENTIEL'
const NEW_ID = '99999999-9999-4999-8999-999999999999'
const BUDGET_MS = 1500 // budget de fermeture par défaut de Claude Code

type Box = { home: string; projects: string; db: string; env: NodeJS.ProcessEnv; log: () => string; markers: () => string[]; ingest: (id: string, ...more: string[]) => { status: number | null; stdout: string; stderr: string } }

async function box(fn: (b: Box) => void | Promise<void>, projects?: string): Promise<void> {
  const root = privateTmp('token-ledger-journal-')
  const home = path.join(root, 'ledger')
  const user = path.join(root, 'utilisateur')
  const own = path.join(root, 'projects')
  for (const d of [home, user, path.join(own, 'p')]) mkdirSync(d, { recursive: true })
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: user, USERPROFILE: user, TOKEN_LEDGER_HOME: home, TOKEN_LEDGER_PROJECTS_DIR: projects ?? own }
  delete env['TOKEN_LEDGER_DB']
  delete env['CLAUDE_CONFIG_DIR']
  const logFile = path.join(home, 'token-ledger.log')
  const dir = path.join(home, 'imports-en-cours')
  try {
    await fn({
      home,
      projects: own,
      db: path.join(home, 'ledger.db'),
      env,
      log: () => (existsSync(logFile) ? readFileSync(logFile, 'utf8') : ''),
      markers: () => (existsSync(dir) ? readdirSync(dir) : []),
      ingest: (id, ...more) => spawnSync(process.execPath, [CLI, 'ingest', '--session', id, '--quiet', '--no-git', '--log-errors', ...more], { env, encoding: 'utf8' }),
    })
    assert.deepEqual(readdirSync(user), [], 'écriture dans le dossier personnel')
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
}

const assistant = (model: string): string => `${JSON.stringify({ type: 'assistant', sessionId: NEW_ID, timestamp: '2026-12-18T10:00:00Z', message: { id: 'm1', model, content: [{ type: 'text', text: CANARY }], usage: { input_tokens: 10, output_tokens: 5 } } })}\n`

const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))

async function until(what: string, ok: () => boolean): Promise<void> {
  const limit = Date.now() + 15_000
  while (!ok()) {
    if (Date.now() > limit) throw new Error(`délai dépassé : ${what}`)
    await sleep(20)
  }
}

// Arrête l'enfant du test, et lui seul, par son PID.
async function kill(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null || child.pid === undefined) return
  const closed = new Promise(r => child.once('close', r))
  process.kill(child.pid, 'SIGKILL')
  await closed
}

describe('cause journalisable', () => {
  test('un message de JSON.parse, qui cite le texte lu, ne passe pas', () => {
    let error: unknown
    try {
      JSON.parse(`${CANARY} {`)
    } catch (e) {
      error = e
    }
    assert.match((error as Error).message, /CONTENU/) // le risque est réel
    assert.equal(safeCause(error), 'SyntaxError')
  })
  test('codes système et SQLite, étape préparatoire, valeurs inattendues', () => {
    assert.equal(safeCause(Object.assign(new Error(CANARY), { code: 'ENOENT', syscall: 'open' })), 'ENOENT (open)')
    assert.equal(safeCause(Object.assign(new Error(CANARY), { code: 'ERR_SQLITE_ERROR', errcode: 5, errstr: 'database is locked' })), 'SQLite 5 (database is locked)')
    assert.equal(safeCause(new SetupError('tarifs', new Error('clé attendue\n(ligne 3)'))), 'tarifs : clé attendue (ligne 3)')
    assert.equal(safeCause(Object.assign(new Error(CANARY), { name: `x ${CANARY}`, code: CANARY })), 'erreur')
    assert.equal(safeCause(CANARY), 'erreur inconnue')
    assert.equal(safeName('claude-opus-5-6[1m]'), 'claude-opus-5-6[1m]')
    assert.equal(safeName(`modèle ${CANARY}`), '?')
  })
})

describe('échec d’import', () => {
  test('import réussi : ni journal ni marqueur', () =>
    box(b => {
      const r = b.ingest(IDS.prs)
      assert.equal(r.status, 0, r.stderr)
      assert.equal(b.log(), '')
      assert.deepEqual(b.markers(), [])
    }, FIXTURE_ROOT))
  test('base illisible : code 1, session et cause journalisées, marqueur retiré', () =>
    box(b => {
      writeFileSync(b.db, 'ceci n’est pas une base SQLite'.repeat(100))
      const r = b.ingest(IDS.prs)
      assert.equal(r.status, 1)
      assert.match(r.stderr, /^token-ledger : /)
      assert.match(b.log(), new RegExp(`import échoué, session ${IDS.prs} : ouverture de la base : `))
      assert.deepEqual(b.markers(), [])
    }, FIXTURE_ROOT))
  test('transcript illisible : échec partiel journalisé', () =>
    box(b => {
      mkdirSync(path.join(b.projects, 'p', `${NEW_ID}.jsonl`)) // un dossier à la place du fichier
      b.ingest(NEW_ID)
      assert.match(b.log(), new RegExp(`import échoué, session ${NEW_ID} : ${NEW_ID}\\.jsonl : E[A-Z]+`))
    }))
  test('aucun contenu de transcript dans le journal', () =>
    box(b => {
      writeFileSync(path.join(b.projects, 'p', `${NEW_ID}.jsonl`), `${assistant(`modèle ${CANARY}`)}{"cassé ${CANARY}\n`)
      assert.equal(b.ingest(NEW_ID).status, 0)
      assert.match(b.log(), /modèles sans tarif : \?/)
      assert.ok(!b.log().includes(CANARY))
    }))
  test('hook : même journal, code 0, entrée invalide non recopiée', () =>
    box(b => {
      const hook = (input: string): number | null => spawnSync(process.execPath, [HOOK], { input, env: b.env, encoding: 'utf8' }).status
      assert.equal(hook(`${CANARY} {`), 0)
      assert.match(b.log(), /session_id absent ou invalide/)
      assert.ok(!b.log().includes(CANARY))
      writeFileSync(b.db, 'pas une base'.repeat(100))
      assert.equal(hook(JSON.stringify({ session_id: IDS.prs })), 0)
      assert.match(b.log(), new RegExp(`import échoué, session ${IDS.prs} : ouverture de la base`))
      assert.deepEqual(b.markers(), [])
    }, FIXTURE_ROOT))
})

describe('import coupé', () => {
  test('budget de 1,5 s dépassé : marqueur laissé, base intacte, signalé une seule fois', () =>
    box(async b => {
      assert.equal(b.ingest(IDS.prs).status, 0) // crée la base
      const lock = new DatabaseSync(b.db)
      lock.exec('BEGIN IMMEDIATE') // l'import attend ce verrou (jusqu'à 5 s) : il dépasse le budget
      const id = IDS.small
      const started = Date.now()
      const child = spawn(process.execPath, [CLI, 'ingest', '--session', id, '--quiet', '--no-git', '--log-errors'], { env: b.env, stdio: 'ignore' })
      try {
        await until('marqueur', () => b.markers().length === 1)
        await sleep(Math.max(0, BUDGET_MS - (Date.now() - started)))
        assert.equal(child.exitCode, null, 'l’import devait encore tourner à la fin du budget')
      } finally {
        await kill(child)
        lock.exec('ROLLBACK')
        lock.close()
      }
      assert.deepEqual(b.markers(), [`${id}.${child.pid}`])
      assert.equal(b.log(), '') // tué : il n'a rien pu écrire lui-même
      assert.equal(b.ingest(IDS.prs).status, 0)
      assert.match(b.log(), new RegExp(`import interrompu, session ${id} : `))
      assert.deepEqual(b.markers(), [`${id}.interrompu`]) // gardé jusqu'au réimport de cette session
      const db = new DatabaseSync(b.db, { readOnly: true })
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE session_id = ?').get(id)?.['n'], 0)
      db.close()
      const other = b.ingest(IDS.prs, '--show-interrupted')
      assert.match(other.stdout, new RegExp(`^⚠ Import interrompu, session ${id} : .*node ".*token-ledger\\.mts" ingest --session ${id}\\s*$`))
      const own = b.ingest(id, '--show-interrupted')
      assert.equal(own.status, 0, own.stderr)
      assert.equal(own.stdout, '')
      assert.deepEqual(b.markers(), [])
      assert.equal(b.log().match(/import interrompu/g)?.length, 1)
    }, FIXTURE_ROOT))
  test('réimport en échec : avertissement conservé ; deuxième coupure : une deuxième ligne', () =>
    box(b => {
      const dir = path.join(b.home, 'imports-en-cours')
      const past = new Date(Date.now() - 11 * 60_000)
      const cut = (): void => {
        const f = path.join(dir, `${NEW_ID}.${process.pid}`)
        mkdirSync(dir, { recursive: true })
        writeFileSync(f, '')
        utimesSync(f, past, past)
      }
      const transcript = path.join(b.projects, 'p', `${NEW_ID}.jsonl`)
      mkdirSync(transcript) // illisible : un dossier à la place du fichier
      cut()
      assert.match(b.ingest(NEW_ID, '--show-interrupted').stdout, /Import interrompu/)
      assert.deepEqual(b.markers(), [`${NEW_ID}.interrompu`])
      cut()
      b.ingest(NEW_ID)
      assert.equal(b.log().match(/import interrompu/g)?.length, 2)
      assert.deepEqual(b.markers(), [`${NEW_ID}.interrompu`])
      rmSync(transcript, { recursive: true })
      assert.equal(b.ingest(NEW_ID, '--show-interrupted').status, 3) // transcript disparu : rien à réimporter
      assert.deepEqual(b.markers(), [])
    }))
  test('coupure avant les calculs de fin : refaits même si les transcripts sont inchangés', () =>
    box(b => {
      assert.equal(b.ingest(IDS.prs).status, 0)
      const db = new DatabaseSync(b.db)
      const before = db.prepare('SELECT ref, cost_micro_usd, fixes_count, reviews_count FROM pull_requests ORDER BY ref').all()
      assert.ok(before.length > 0)
      db.exec('UPDATE pull_requests SET cost_micro_usd = 123456789, fixes_count = 99')
      const dir = path.join(b.home, 'imports-en-cours')
      mkdirSync(dir, { recursive: true })
      writeFileSync(path.join(dir, `${IDS.prs}.interrompu`), '')
      assert.equal(b.ingest(IDS.prs).status, 0)
      assert.deepEqual(db.prepare('SELECT ref, cost_micro_usd, fixes_count, reviews_count FROM pull_requests ORDER BY ref').all(), before)
      db.close()
      assert.deepEqual(b.markers(), [])
    }, FIXTURE_ROOT))
  test('trois avertissements au plus ; un import complet réussi les efface', () =>
    box(b => {
      const dir = path.join(b.home, 'imports-en-cours')
      mkdirSync(dir)
      for (const n of [1, 2, 3, 4, 5]) writeFileSync(path.join(dir, `s${n}.interrompu`), '')
      const lines = b.ingest(IDS.prs, '--show-interrupted').stdout.trim().split(/\r?\n/)
      assert.equal(lines.length, 4)
      assert.match(lines[3] ?? '', /2 autre\(s\) session\(s\)/)
      const all = spawnSync(process.execPath, [CLI, 'ingest', '--all', '--quiet', '--no-git', '--show-interrupted'], { env: b.env, encoding: 'utf8' })
      assert.equal(all.status, 0, all.stderr)
      assert.equal(all.stdout, '')
      assert.deepEqual(b.markers(), [])
    }, FIXTURE_ROOT))
  test('processus tué en pleine transaction : SQLite l’annule', () =>
    box(async b => {
      assert.equal(b.ingest(IDS.prs).status, 0)
      const script = path.join(b.home, 'transaction-lente.mts')
      const url = JSON.stringify(pathToFileURL(path.join(ROOT, 'cli', 'lib', 'db.mts')).href)
      // Script qui dépasse le délai : transaction ouverte, pages écrites sur le disque, jamais validée.
      writeFileSync(
        script,
        `import { openDb } from ${url}
const db = openDb(process.argv[2])
db.exec('PRAGMA cache_size = 1; BEGIN IMMEDIATE; DELETE FROM requests; DELETE FROM usage_by_model')
const ins = db.prepare("INSERT INTO projects(path, name) VALUES (?, 'x')")
for (let i = 0; i < 5000; i++) ins.run('/x/' + i + 'x'.repeat(200))
process.stdout.write('pret')
setInterval(() => undefined, 1000)
`,
      )
      const child = spawn(process.execPath, [script, b.db], { env: b.env, stdio: ['ignore', 'pipe', 'ignore'] })
      try {
        await new Promise((resolve, reject) => {
          child.stdout.once('data', resolve)
          child.once('exit', () => reject(new Error('arrêté trop tôt')))
        })
      } finally {
        await kill(child)
      }
      assert.ok(existsSync(`${b.db}-journal`), 'journal d’annulation présent')
      const db = new DatabaseSync(b.db)
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM projects').get()?.['n'], 1)
      assert.ok(Number(db.prepare('SELECT COUNT(*) AS n FROM requests').get()?.['n']) > 0)
      assert.equal(db.prepare('PRAGMA integrity_check').get()?.['integrity_check'], 'ok')
      db.close()
    }, FIXTURE_ROOT))
  test('import en cours respecté, marqueur périmé signalé, nom étranger ignoré', () =>
    box(b => {
      const dir = path.join(b.home, 'imports-en-cours')
      mkdirSync(dir)
      const old = path.join(dir, `perime.${process.pid}`)
      writeFileSync(path.join(dir, `en-cours.${process.pid}`), '')
      writeFileSync(old, '')
      writeFileSync(path.join(dir, 'autre fichier.txt'), '')
      const past = new Date(Date.now() - 11 * 60_000)
      utimesSync(old, past, past)
      assert.equal(b.ingest(IDS.prs).status, 0)
      assert.match(b.log(), /import interrompu, session perime /)
      assert.ok(!b.log().includes('en-cours'))
      assert.deepEqual(b.markers().sort(), ['autre fichier.txt', `en-cours.${process.pid}`, 'perime.interrompu'])
    }, FIXTURE_ROOT))
})

describe('session pas encore enregistrée', () => {
  for (const flags of [['--log-errors'], []]) {
    test(`code 3, sans ⚠, ni journal ni marqueur ${flags.join('')}`, () =>
      box(b => {
        const r = spawnSync(process.execPath, [CLI, 'ingest', '--session', NEW_ID, '--quiet', ...flags], { env: b.env, encoding: 'utf8' })
        assert.equal(r.status, 3)
        assert.match(r.stdout, /session pas encore enregistrée/)
        assert.ok(!(r.stdout + r.stderr).includes('⚠'))
        assert.equal(b.log(), '')
        assert.deepEqual(b.markers(), [])
      }))
  }
  test('hook : code 0, rien dans le journal', () =>
    box(b => {
      const r = spawnSync(process.execPath, [HOOK], { input: JSON.stringify({ session_id: NEW_ID }), env: b.env, encoding: 'utf8' })
      assert.equal(r.status, 0)
      assert.equal(b.log(), '')
    }))
})

describe('journal conservé', () => {
  const LIMIT = 1_000_000
  const OLD_ERROR = `2026-12-18T10:00:00.000Z import échoué, session ${NEW_ID} : ENOENT (open)\n`
  const filler = (bytes: number): string => `${'x'.repeat(99)}\n`.repeat(Math.ceil(bytes / 100))
  // appendLog lit TOKEN_LEDGER_HOME dans ce processus : redirigé vers le dossier du test, puis remis.
  const append = (b: Box, message: string): void => {
    const saved = process.env['TOKEN_LEDGER_HOME']
    process.env['TOKEN_LEDGER_HOME'] = b.home
    try {
      appendLog(message)
    } finally {
      if (saved === undefined) delete process.env['TOKEN_LEDGER_HOME']
      else process.env['TOKEN_LEDGER_HOME'] = saved
    }
  }
  const open = (b: Box): void => {
    const r = spawnSync(process.execPath, [CLI, 'list'], { env: b.env, encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
  }
  const warnings = (b: Box): string[] => b.log().split('\n').filter(l => l.includes(' permissions : '))
  const windowsOnly = { skip: process.platform !== 'win32' }

  test('plus de 1 Mo : ancien journal gardé dans .1, qui remplace le précédent', () =>
    box(b => {
      const file = path.join(b.home, 'token-ledger.log')
      writeFileSync(`${file}.1`, 'journal encore plus ancien\n')
      writeFileSync(file, OLD_ERROR + filler(LIMIT))
      append(b, 'nouvelle ligne')
      assert.match(b.log(), /^\S+ nouvelle ligne\n$/)
      assert.ok(existsSync(`${file}.1`))
      assert.ok(readFileSync(`${file}.1`, 'utf8').startsWith(OLD_ERROR), 'erreur d’import perdue')
      if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600)
    }))
  test('renommage impossible : aucune exception, rien n’est perdu', () =>
    box(b => {
      const file = path.join(b.home, 'token-ledger.log')
      mkdirSync(path.join(`${file}.1`, 'occupé'), { recursive: true }) // un dossier non vide à la place du fichier
      writeFileSync(file, OLD_ERROR + filler(LIMIT))
      append(b, 'nouvelle ligne')
      assert.ok(b.log().startsWith(OLD_ERROR), 'erreur d’import perdue')
      assert.match(b.log(), / nouvelle ligne\n$/)
    }))
  test('avertissement de droits : une ligne par cause, de nouveau possible après des droits corrects', windowsOnly, () =>
    box(b => {
      const warned = path.join(b.home, 'droits-avertis.txt')
      const absent = path.join(b.home, 'absent.exe')
      b.env['TOKEN_LEDGER_ICACLS'] = absent
      open(b)
      open(b)
      assert.equal(warnings(b).length, 1, b.log())
      assert.match(warnings(b)[0] ?? '', /icacls a échoué/)
      assert.ok(warnings(b)[0]?.endsWith(` ${readFileSync(warned, 'utf8')}`), 'texte différent de celui du journal')
      b.env['TOKEN_LEDGER_ICACLS'] = process.execPath // autre cause : se lance, mais échoue sur un dossier
      open(b)
      open(b)
      assert.equal(warnings(b).length, 2, b.log())
      assert.notEqual(warnings(b)[0]?.slice(25), warnings(b)[1]?.slice(25))
      delete b.env['TOKEN_LEDGER_ICACLS'] // vrai icacls : droits corrects
      open(b)
      assert.equal(existsSync(warned), false)
      assert.equal(warnings(b).length, 2, b.log())
      b.env['TOKEN_LEDGER_ICACLS'] = absent
      open(b)
      assert.equal(warnings(b).length, 3, b.log())
    }))
  test('avertissement de droits non écrit (journal en lecture seule) : réessayé à l’ouverture suivante', windowsOnly, () =>
    box(b => {
      const file = path.join(b.home, 'token-ledger.log')
      const warned = path.join(b.home, 'droits-avertis.txt')
      b.env['TOKEN_LEDGER_ICACLS'] = path.join(b.home, 'absent.exe')
      writeFileSync(file, '')
      chmodSync(file, 0o444)
      try {
        open(b)
        assert.equal(b.log(), '', 'le journal devait refuser l’écriture : le test ne prouverait rien')
        assert.equal(existsSync(warned), false, 'avertissement noté comme écrit alors qu’il ne l’est pas')
      } finally {
        chmodSync(file, 0o666)
      }
      open(b)
      open(b)
      assert.equal(warnings(b).length, 1, b.log())
      assert.ok(existsSync(warned))
    }))
  test('avertissement de droits disparu du journal : réécrit une fois, sauf s’il est encore dans .1', windowsOnly, () =>
    box(b => {
      const file = path.join(b.home, 'token-ledger.log')
      b.env['TOKEN_LEDGER_ICACLS'] = path.join(b.home, 'absent.exe')
      open(b)
      assert.equal(warnings(b).length, 1, b.log())
      renameSync(file, `${file}.1`) // rotation : encore lisible dans .1
      writeFileSync(file, 'journal neuf\n')
      open(b)
      assert.equal(warnings(b).length, 0, b.log())
      writeFileSync(`${file}.1`, 'journal suivant\n') // deuxième rotation : il n'est plus nulle part
      open(b)
      open(b)
      assert.equal(warnings(b).length, 1, b.log())
    }))
  test('erreur d’import toujours dans le journal après des avertissements répétés', windowsOnly, () =>
    box(b => {
      const failed = new RegExp(`import échoué, session ${NEW_ID} : `)
      b.env['TOKEN_LEDGER_ICACLS'] = path.join(b.home, 'absent.exe')
      mkdirSync(path.join(b.projects, 'p', `${NEW_ID}.jsonl`)) // un dossier à la place du fichier
      b.ingest(NEW_ID)
      assert.match(b.log(), failed)
      // Journal amené juste sous le seuil : quelques avertissements de plus suffisaient à le vider.
      const file = path.join(b.home, 'token-ledger.log')
      const room = LIMIT - statSync(file).size - 100
      writeFileSync(file, `${b.log()}${'x'.repeat(room - 1)}\n`)
      for (let i = 0; i < 4; i++) open(b)
      assert.match(b.log(), failed)
    }))
})
