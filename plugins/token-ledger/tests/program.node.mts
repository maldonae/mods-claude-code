// Programmes externes : un exécutable placé dans un projet n'est jamais lancé à la place du vrai.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, afterEach, before, describe, test } from 'node:test'

import { loadActivity } from '../cli/lib/config.mts'
import { openDb, restrictWindowsAcl } from '../cli/lib/db.mts'
import { readGitCommits } from '../cli/lib/git.mts'
import { refreshPlatform } from '../cli/lib/platform.mts'
import { execProgram, findProgram, ProgramNotFoundError } from '../cli/lib/program.mts'
import { runIngest } from '../cli/token-ledger.mts'

const isWindows = process.platform === 'win32'
const exe = (name: string): string => (isWindows ? `${name}.exe` : name)
const cfg = loadActivity()
const saved = { cwd: process.cwd(), path: process.env['PATH'] ?? '', guard: process.env['NoDefaultCurrentDirectoryInExePath'], projects: process.env['TOKEN_LEDGER_PROJECTS_DIR'] }
let tmp = ''
let project = ''
let trace = '' // écrit par le faux programme (Unix)

// Faux programme inoffensif : whoami sous Windows, script qui laisse une trace ailleurs.
function plant(dir: string, name: string): void {
  mkdirSync(dir, { recursive: true })
  const file = path.join(dir, exe(name))
  if (isWindows) copyFileSync(path.join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'whoami.exe'), file)
  else {
    writeFileSync(file, `#!/bin/sh\necho faux > '${trace}'\n`)
    chmodSync(file, 0o755)
  }
}
const git = (...args: string[]): string => String(execProgram('git', ['-C', project, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8', stdio: 'pipe' }))

before(() => {
  tmp = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'token-ledger-prog-')))
  project = path.join(tmp, 'projet')
  trace = path.join(tmp, 'trace')
  mkdirSync(project)
  git('init', '-q', '-b', 'main')
  git('commit', '-q', '--allow-empty', '-m', 'feat: vrai commit')
  for (const name of ['git', 'gh', 'glab', 'icacls']) {
    plant(project, name)
    plant(path.join(project, 'node_modules', '.bin'), name)
  }
})
afterEach(() => {
  process.chdir(saved.cwd)
  process.env['PATH'] = saved.path
  for (const [k, v] of [['NoDefaultCurrentDirectoryInExePath', saved.guard], ['TOKEN_LEDGER_PROJECTS_DIR', saved.projects]] as const) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
})
after(() => rmSync(tmp, { recursive: true, force: true }))

// Conditions les plus défavorables : lancé depuis le projet, qui se glisse aussi en tête du PATH.
function enterProject(): void {
  process.chdir(project)
  delete process.env['NoDefaultCurrentDirectoryInExePath'] // protection absente d'un terminal ordinaire
  process.env['PATH'] = ['', '.', project, path.join(project, 'node_modules', '.bin'), saved.path].join(path.delimiter)
}

describe('programmes externes', () => {
  test('faux git dans le projet : lancé par son nom seul, jamais par token-ledger', () => {
    enterProject()
    // Témoin : par son nom seul, c'est bien le faux qui s'exécute. Sans cela, le test ne prouverait rien.
    let byName = ''
    try {
      byName = String(execFileSync('git', ['--version'], { encoding: 'utf8', stdio: 'pipe' }))
    } catch {
      // whoami refuse l'argument
    }
    assert.doesNotMatch(byName, /git version/)
    rmSync(trace, { force: true })

    const read = readGitCommits(project, null, cfg)
    assert.deepEqual([read.error, read.commits.map(c => c.subject)], [null, ['feat: vrai commit']])
    assert.match(String(execProgram('git', ['--version'], { encoding: 'utf8' })), /^git version/)
    assert.equal(existsSync(trace), false)
  })

  test('aucun programme pris dans le projet, dans un chemin relatif ou dans node_modules', () => {
    enterProject()
    for (const name of ['git', 'gh', 'glab', 'icacls']) {
      const found = findProgram(name)
      assert.ok(found === null || (path.isAbsolute(found) && !found.toLowerCase().startsWith(tmp.toLowerCase())), `${name} → ${found}`)
    }
    const only = ['', '.', '..', 'node_modules/.bin', project, `"${project}"`, `${project}${path.sep}`, path.join(project, 'node_modules', '.bin'), ...(isWindows ? ['\\', 'C:', project.toUpperCase()] : [])].join(path.delimiter)
    assert.equal(findProgram('git', only), null)
    for (const name of ['./git', '../git', 'sous/git', '', 'git.exe', path.join(project, 'absent.exe')]) assert.equal(findProgram(name), null, name)
  })

  test('dépôt piégé (log.showSignature, gpg.program) : le programme désigné n’est pas lancé', () => {
    const repo = path.join(tmp, 'depot-piege')
    const proof = path.join(tmp, 'preuve-gpg')
    const script = path.join(tmp, 'faux-gpg.sh')
    mkdirSync(repo)
    const run = (args: string[], input?: string): string => String(execProgram('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: 'pipe', input })).trim()
    run(['init', '-q', '-b', 'main'])
    const tree = run(['hash-object', '-t', 'tree', '-w', '--stdin'], '')
    const who = 'Test <test@example.invalid> 1766000000 +0000'
    const commit = `tree ${tree}\nauthor ${who}\ncommitter ${who}\ngpgsig -----BEGIN PGP SIGNATURE-----\n \n AAAA\n -----END PGP SIGNATURE-----\n\nfix: commit signé\n`
    run(['update-ref', 'HEAD', run(['hash-object', '-t', 'commit', '-w', '--stdin'], commit)])
    writeFileSync(script, `#!/bin/sh\necho lancé > '${proof.replaceAll('\\', '/')}'\nexit 1\n`)
    chmodSync(script, 0o755)
    run(['config', 'log.showSignature', 'true'])
    run(['config', 'gpg.program', script.replaceAll('\\', '/')])
    run(['log', '--format=%H']) // témoin : sans protection, git lance bien le programme
    assert.equal(existsSync(proof), true)
    rmSync(proof)

    const read = readGitCommits(repo, null, cfg)
    assert.equal(existsSync(proof), false)
    assert.deepEqual([read.error, read.commits.map(c => c.subject)], [null, ['fix: commit signé']])
  })

  test('clone partiel piégé (core.sshCommand) : aucun téléchargement, le programme désigné n’est pas lancé', () => {
    const repo = path.join(tmp, 'clone-piege')
    const proof = path.join(tmp, 'preuve-ssh')
    const script = path.join(tmp, 'faux-ssh.sh')
    mkdirSync(repo)
    const run = (...args: string[]): string => String(execProgram('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: 'pipe' }))
    run('init', '-q', '-b', 'main')
    writeFileSync(script, `#!/bin/sh\necho lancé > '${proof.replaceAll('\\', '/')}'\nexit 1\n`)
    chmodSync(script, 0o755)
    const settings = { 'core.repositoryformatversion': '1', 'extensions.partialClone': 'origin', 'remote.origin.url': 'ssh://exemple.invalid/x', 'remote.origin.promisor': 'true', 'core.sshCommand': `sh '${script.replaceAll('\\', '/')}'` }
    for (const [k, v] of Object.entries(settings)) run('config', k, v)
    writeFileSync(path.join(repo, '.git', 'refs', 'heads', 'main'), `${'1'.repeat(40)}\n`) // commit absent du dépôt
    assert.throws(() => run('log', '--all', '--format=%H')) // témoin : sans protection, git lance bien le programme
    assert.equal(existsSync(proof), true)
    rmSync(proof)

    assert.deepEqual(readGitCommits(repo, null, cfg).commits, [])
    assert.equal(existsSync(proof), false)
  })

  test('premier dossier valable du PATH retenu, guillemets et dossiers absents tolérés', () => {
    const bin = path.join(tmp, 'bin avec espace')
    plant(bin, 'gh')
    mkdirSync(path.join(tmp, 'vide', exe('gh')), { recursive: true }) // un dossier du même nom n'est pas un programme
    assert.equal(findProgram('gh', [path.join(tmp, 'absent'), path.join(tmp, 'vide'), `"${bin}"`].join(path.delimiter)), path.join(bin, exe('gh')))
  })

  test('faux icacls dans le projet : l’ACL est posée par le vrai', { skip: !isWindows }, () => {
    const dir = path.join(tmp, 'acl')
    mkdirSync(dir)
    enterProject()
    assert.deepEqual(restrictWindowsAcl(dir, true), { ok: true, warning: null })
  })
})

describe('programme introuvable', () => {
  test('message clair, sans exception pour git, gh, glab et icacls', () => {
    process.env['PATH'] = path.join(tmp, 'absent')
    assert.throws(() => execProgram('git', [], {}), (e: Error) => e instanceof ProgramNotFoundError && e.message === 'git introuvable dans le PATH')
    assert.deepEqual(readGitCommits(project, null, cfg), { commits: [], error: 'git introuvable dans le PATH', missing: true })
    const acl = restrictWindowsAcl(tmp, true, undefined, { USERNAME: 'demo' })
    assert.equal(acl.ok, false)
    assert.match(acl.warning ?? '', /icacls introuvable dans le PATH/)
    const db = openDb(':memory:')
    db.exec("INSERT INTO projects(id, path, name) VALUES (1, 'p', 'p'); INSERT INTO pull_requests(project_id, ref, number, url) VALUES (1, 'a', 1, NULL), (1, 'b', 2, 'https://exemple.invalid/x/-/merge_requests/2')")
    assert.equal(refreshPlatform(db, 1, project, { ...cfg, platformEnabled: true, platformTool: 'auto' }), 'gh et glab introuvable dans le PATH : 2 PR non vérifiée(s)')
    db.close()
  })

  test('import sans git : session importée, avertissement affiché ; dossier sans dépôt : aucun avertissement', async () => {
    const root = path.join(tmp, 'projects')
    const add = (id: string, cwd: string): void => {
      mkdirSync(path.join(root, id), { recursive: true })
      writeFileSync(path.join(root, id, `${id}.jsonl`), `${JSON.stringify({ type: 'user', sessionId: id, cwd, timestamp: '2026-12-10T10:00:00.000Z', promptId: 'p', message: { content: 'x' } })}\n`)
    }
    process.env['TOKEN_LEDGER_PROJECTS_DIR'] = root
    const db = openDb(':memory:')
    try {
      add('sans-depot', tmp)
      assert.doesNotMatch(await runIngest(db, { all: true }), /⚠/)
      add('avec-depot', project)
      process.env['PATH'] = path.join(tmp, 'absent')
      const text = await runIngest(db, { all: true })
      assert.match(text, /1 importé\(s\)/)
      assert.match(text, /⚠ git introuvable dans le PATH : commits non lus, le reste est importé/)
    } finally {
      db.close()
    }
  })
})
