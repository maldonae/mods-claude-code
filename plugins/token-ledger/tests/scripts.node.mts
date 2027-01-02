// Statusline (lecture incrémentale) et hook SessionEnd (silencieux, code retour 0).
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, test } from 'node:test'

import { loadPricing } from '../cli/lib/config.mts'
import { aclRestricted, parseIcacls, resolveLocalAdmin, restrictWindowsAcl, userSid, windowsPrincipal } from '../cli/lib/db.mts'
import { findProgram } from '../cli/lib/program.mts'
import { silenceSqliteNotice } from '../cli/lib/quiet.mts'
import { applyChunk, freshState, render } from '../cli/statusline.mts'
import { FIXTURE_ROOT, IDS } from './fixtures/make-fixtures.mts'
import { privateTmp } from './fixtures/private-tmp.mts'

const prices = loadPricing()
const ROOT = path.resolve(import.meta.dirname, '..')

describe('statusline', () => {
  test('lignes complètes seulement, doublons ignorés, tours comptés', () => {
    const line = (o: unknown): string => `${JSON.stringify(o)}\n`
    const a = { type: 'assistant', timestamp: '2026-12-18T10:00:00Z', message: { id: 'm1', model: 'claude-opus-5-5', usage: { input_tokens: 1000, output_tokens: 1000 } } }
    const text = line({ type: 'user', promptId: 'p1' }) + line(a) + line(a) + '{"type":"assistant","mess'
    const state = freshState()
    const used = applyChunk(state, Buffer.from(text), prices)
    assert.equal(used, Buffer.byteLength(text) - '{"type":"assistant","mess'.length)
    assert.equal(state.turns, 1)
    assert.equal(state.tokens, 2000)
    assert.equal(state.cost, 1000 * 4 + 1000 * 20) // micro-dollars, entier
    // Référence Claude Code déjà convertie en micro-dollars (0.03 $ = 30 000 µ$).
    assert.equal(render(state, 30_000), 'Récent 2.0k · 2.0k/tour · session $0.02 (Claude Code $0.03) · estimé')
  })
  test('la ligne tient dans 80 colonnes, même avec des montants à trois chiffres', () => {
    const state = { ...freshState(), turnTokens: 640_000, tokens: 6_291_000, turns: 10, cost: 6_800_000 }
    assert.equal(render(state, 7_000_000), 'Récent 640k · 629.1k/tour · session $6.80 (Claude Code $7.00) · estimé')
    const wide = render({ ...state, turnTokens: 640_400, cost: 123_450_000, approx: true, unknown: true }, 123_450_000)
    assert.match(wide, /session ≈\$123\.45\+\? \(Claude Code \$123\.45\) · estimé$/)
    assert.ok([...wide].length <= 80, `${[...wide].length} colonnes`)
  })
  test('modèle sans tarif signalé', () => {
    const state = freshState()
    applyChunk(state, Buffer.from(`${JSON.stringify({ type: 'assistant', message: { id: 'x', model: 'inconnu-1', usage: { input_tokens: 5 } } })}\n`), prices)
    assert.match(render(state, null), /\$0\.00\+\?/)
  })
  test('répartition de cache absente ou requête sans horodatage : coût marqué ≈', () => {
    const state = freshState()
    const l = (o: unknown): string => `${JSON.stringify(o)}\n`
    applyChunk(state, Buffer.from(l({ type: 'assistant', timestamp: '2026-12-18T10:00:00Z', message: { id: 'a', model: 'claude-opus-5-5', usage: { cache_creation_input_tokens: 1_000_000 } } })), prices)
    assert.equal(state.cost, 5_000_000)
    assert.match(render(state, null), /session ≈\$5\.00/)
    const undated = freshState()
    applyChunk(undated, Buffer.from(l({ type: 'assistant', message: { id: 'b', model: 'claude-opus-5-5', usage: { input_tokens: 10 } } })), prices)
    assert.equal(undated.unknown, true) // ni horodatage ni début de session : inconnu, pas le tarif le plus récent
  })
})

describe('scripts', () => {
  test('mod derrière un lien ou une jonction : CLI et statusline répondent comme par le chemin réel', () => {
    const home = mkdtempSync(path.join(os.tmpdir(), 'token-ledger-lien-'))
    const link = path.join(home, 'mod')
    try {
      symlinkSync(ROOT, link, 'junction')
      const env = { ...process.env, TOKEN_LEDGER_HOME: home, TOKEN_LEDGER_DB: path.join(home, 'l.db') }
      const run = (root: string, script: string, ...args: string[]): string => spawnSync(process.execPath, [path.join(root, 'cli', script), ...args], { input: '{}', env, encoding: 'utf8' }).stdout
      assert.match(run(link, 'token-ledger.mts', 'help'), /^token-ledger — tokens/)
      const direct = run(ROOT, 'statusline.mts')
      assert.notEqual(direct, '')
      assert.equal(run(link, 'statusline.mts'), direct)
    } finally {
      rmSync(link, { force: true }) // le lien seul, jamais sa cible
      rmSync(home, { recursive: true, force: true })
    }
  })
  test('hook : entrée invalide → code 0, erreur journalisée', () => {
    const home = mkdtempSync(path.join(os.tmpdir(), 'token-ledger-hook-'))
    try {
      const r = spawnSync(process.execPath, [path.join(ROOT, 'cli', 'hook.mts')], { input: '{"session_id":"../../etc"}', env: { ...process.env, TOKEN_LEDGER_HOME: home }, encoding: 'utf8' })
      assert.equal(r.status, 0)
      assert.equal(r.stdout, '')
      assert.match(readFileSync(path.join(home, 'token-ledger.log'), 'utf8'), /session_id absent ou invalide/)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
  test('hook : session valide importée, en silence', () => {
    const home = mkdtempSync(path.join(os.tmpdir(), 'token-ledger-hook-'))
    try {
      const env = { ...process.env, TOKEN_LEDGER_HOME: home, TOKEN_LEDGER_DB: path.join(home, 'l.db'), TOKEN_LEDGER_PROJECTS_DIR: FIXTURE_ROOT }
      const r = spawnSync(process.execPath, [path.join(ROOT, 'cli', 'hook.mts')], { input: JSON.stringify({ session_id: IDS.prs, cwd: '/x' }), env, encoding: 'utf8' })
      assert.equal(r.status, 0)
      assert.equal(r.stdout, '')
      const list = spawnSync(process.execPath, [path.join(ROOT, 'cli', 'token-ledger.mts'), 'list'], { env, encoding: 'utf8' })
      assert.match(list.stdout, /44444444…/)
      assert.match(list.stdout, /1 session\(s\)/)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
  test('statusline : transcript absent → message court, code 0', () => {
    const home = mkdtempSync(path.join(os.tmpdir(), 'token-ledger-sl-'))
    try {
      const r = spawnSync(process.execPath, [path.join(ROOT, 'cli', 'statusline.mts')], { input: '{"session_id":"x","transcript_path":"/nulle/part.jsonl"}', env: { ...process.env, TOKEN_LEDGER_HOME: home }, encoding: 'utf8' })
      assert.equal(r.status, 0)
      assert.match(r.stdout, /en attente/)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
})

describe('install', () => {
  test('sauvegarde, ajoute sans écraser, ne duplique pas, refuse un JSON invalide', async () => {
    const { install } = await import('../cli/lib/install.mts')
    const home = mkdtempSync(path.join(os.tmpdir(), 'token-ledger-install-'))
    const saved = process.env['TOKEN_LEDGER_HOME']
    process.env['TOKEN_LEDGER_HOME'] = path.join(home, 'tl')
    try {
      const settings = path.join(home, 'settings.json')
      writeFileSync(settings, JSON.stringify({ model: 'x', hooks: { SessionEnd: [{ hooks: [{ type: 'command', command: 'autre' }] }] } }))
      const out: string[] = []
      assert.equal(await install({ hook: true, yes: true, settings }, s => out.push(s)), 0)
      const next = JSON.parse(readFileSync(settings, 'utf8')) as { model: string; hooks: { SessionEnd: { hooks: { command: string; timeout: number }[] }[] }; statusLine: { command: string } }
      assert.equal(next.model, 'x')
      assert.equal(next.hooks.SessionEnd.length, 2)
      assert.match(next.hooks.SessionEnd[1]?.hooks[0]?.command ?? '', /lanceur\.mjs" hook$/)
      assert.equal(next.hooks.SessionEnd[1]?.hooks[0]?.timeout, 15)
      assert.match(next.statusLine.command, /lanceur\.mjs" statusline$/)
      assert.ok(readdirSync(home).some(f => f.startsWith('settings.json.bak-')))
      assert.deepEqual(readdirSync(path.join(home, 'tl')).sort(), ['lanceur.mjs', 'racine.json']) // tarifs et motifs : plus copiés d'office
      const again: string[] = []
      assert.equal(await install({ hook: true, yes: true, settings }, s => again.push(s)), 0)
      assert.match(again.join('\n'), /Rien à modifier/)
      writeFileSync(settings, '{ cassé')
      assert.equal(await install({ hook: false, yes: true, settings }, () => undefined), 1)
      assert.equal(readFileSync(settings, 'utf8'), '{ cassé')
    } finally {
      if (saved === undefined) delete process.env['TOKEN_LEDGER_HOME']
      else process.env['TOKEN_LEDGER_HOME'] = saved
      rmSync(home, { recursive: true, force: true })
    }
  })
  test('install --dry-run : rien n’est écrit', async () => {
    const { install } = await import('../cli/lib/install.mts')
    const home = mkdtempSync(path.join(os.tmpdir(), 'token-ledger-install-'))
    const saved = process.env['TOKEN_LEDGER_HOME']
    process.env['TOKEN_LEDGER_HOME'] = path.join(home, 'tl')
    try {
      const settings = path.join(home, 'settings.json')
      writeFileSync(settings, '{"model":"x"}')
      const out: string[] = []
      assert.equal(await install({ hook: true, yes: false, dryRun: true, settings }, s => out.push(s)), 0)
      assert.match(out.join('\n'), /Simulation/)
      assert.equal(readFileSync(settings, 'utf8'), '{"model":"x"}')
      assert.deepEqual(readdirSync(home), ['settings.json'])
    } finally {
      if (saved === undefined) delete process.env['TOKEN_LEDGER_HOME']
      else process.env['TOKEN_LEDGER_HOME'] = saved
      rmSync(home, { recursive: true, force: true })
    }
  })
})

describe('uninstall', () => {
  const withHome = async (fn: (home: string, settings: string) => Promise<void>): Promise<void> => {
    const home = mkdtempSync(path.join(os.tmpdir(), 'token-ledger-uninstall-'))
    const saved = process.env['TOKEN_LEDGER_HOME']
    const savedConfig = process.env['CLAUDE_CONFIG_DIR']
    process.env['TOKEN_LEDGER_HOME'] = path.join(home, 'tl')
    process.env['CLAUDE_CONFIG_DIR'] = path.join(home, 'claude') // le vrai settings.json n'est pas lu
    try {
      await fn(home, path.join(home, 'settings.json'))
    } finally {
      if (saved === undefined) delete process.env['TOKEN_LEDGER_HOME']
      else process.env['TOKEN_LEDGER_HOME'] = saved
      if (savedConfig === undefined) delete process.env['CLAUDE_CONFIG_DIR']
      else process.env['CLAUDE_CONFIG_DIR'] = savedConfig
      rmSync(home, { recursive: true, force: true })
    }
  }
  test('retire ce qu’install a ajouté, sauvegarde datée, sans toucher à ledger.db ni aux autres réglages', () =>
    withHome(async (home, settings) => {
      const { install, uninstall } = await import('../cli/lib/install.mts')
      const original = { model: 'x', permissions: { allow: ['Bash(ls)'] }, hooks: { SessionEnd: [{ hooks: [{ type: 'command', command: 'autre' }] }] } }
      writeFileSync(settings, JSON.stringify(original))
      assert.equal(await install({ hook: true, yes: true, settings }, () => undefined), 0)
      // Une base existe : elle ne doit pas bouger.
      const db = path.join(home, 'tl', 'ledger.db')
      writeFileSync(db, 'historique')
      const dbStat = statSync(db)
      const backupsBefore = readdirSync(home).filter(f => f.startsWith('settings.json.bak-')).length

      // Simulation : rien n'est écrit.
      const installed = readFileSync(settings, 'utf8')
      const sim: string[] = []
      assert.equal(await uninstall({ yes: false, dryRun: true, settings }, s => sim.push(s)), 0)
      assert.match(sim.join('\n'), /Simulation/)
      assert.equal(readFileSync(settings, 'utf8'), installed)

      // Sans terminal ni --yes : confirmation impossible, rien n'est écrit.
      const noTty: string[] = []
      assert.equal(await uninstall({ yes: false, settings }, s => noTty.push(s)), 0)
      assert.match(noTty.join('\n'), /Pas de terminal interactif/)
      assert.equal(readFileSync(settings, 'utf8'), installed)

      const out: string[] = []
      assert.equal(await uninstall({ yes: true, settings }, s => out.push(s)), 0)
      assert.deepEqual(JSON.parse(readFileSync(settings, 'utf8')), original)
      assert.equal(readdirSync(home).filter(f => f.startsWith('settings.json.bak-')).length, backupsBefore + 1)
      assert.equal(readFileSync(db, 'utf8'), 'historique')
      assert.equal(statSync(db).mtimeMs, dbStat.mtimeMs)
      assert.deepEqual(readdirSync(path.join(home, 'tl')), ['ledger.db']) // lanceur retiré, historique gardé
    }))
  test('rien à retirer : aucun fichier écrit', () =>
    withHome(async (home, settings) => {
      const { uninstall } = await import('../cli/lib/install.mts')
      writeFileSync(settings, '{"model":"x"}')
      const out: string[] = []
      assert.equal(await uninstall({ yes: true, settings }, s => out.push(s)), 0)
      assert.match(out.join('\n'), /Rien à retirer/)
      assert.deepEqual(readdirSync(home), ['settings.json'])
      assert.match((await (async () => {
        const o: string[] = []
        await uninstall({ yes: true, settings: path.join(home, 'absent.json') }, s => o.push(s))
        return o.join('\n')
      })()), /Rien à retirer/)
    }))
  test('config modifiée à la main entre-temps : entrée modifiée laissée en place et signalée', () =>
    withHome(async (_home, settings) => {
      const { install, uninstall } = await import('../cli/lib/install.mts')
      writeFileSync(settings, '{}')
      await install({ hook: true, yes: true, settings }, () => undefined)
      const edited = JSON.parse(readFileSync(settings, 'utf8')) as { hooks: { SessionEnd: { hooks: { command: string; timeout: number }[] }[] }; statusLine: { command: string }; theme?: string }
      const entry = edited.hooks.SessionEnd[0]?.hooks[0]
      if (entry) entry.command = `${entry.command} --verbose` // modifiée à la main
      edited.theme = 'dark' // réglage ajouté entre-temps
      writeFileSync(settings, JSON.stringify(edited))
      const out: string[] = []
      assert.equal(await uninstall({ yes: true, settings }, s => out.push(s)), 0)
      const after = JSON.parse(readFileSync(settings, 'utf8')) as typeof edited
      assert.match(out.join('\n'), /modifié à la main, laissé en place/)
      assert.equal(after.hooks.SessionEnd[0]?.hooks[0]?.command, entry?.command) // gardée
      assert.equal(after.statusLine, undefined) // statusline intacte depuis install : retirée
      assert.equal(after.theme, 'dark')
    }))
  test('JSON invalide : rien n’est modifié', () =>
    withHome(async (_home, settings) => {
      const { uninstall } = await import('../cli/lib/install.mts')
      writeFileSync(settings, '{ cassé')
      assert.equal(await uninstall({ yes: true, settings }, () => undefined), 1)
      assert.equal(readFileSync(settings, 'utf8'), '{ cassé')
    }))
})

describe('settings.json : cas limites', () => {
  const inHome = async (fn: (home: string, settings: string) => Promise<void>): Promise<void> => {
    const home = mkdtempSync(path.join(os.tmpdir(), 'token-ledger-limites-'))
    const saved = { TOKEN_LEDGER_HOME: process.env['TOKEN_LEDGER_HOME'], CLAUDE_CONFIG_DIR: process.env['CLAUDE_CONFIG_DIR'] }
    process.env['TOKEN_LEDGER_HOME'] = path.join(home, 'tl')
    process.env['CLAUDE_CONFIG_DIR'] = path.join(home, 'claude') // le vrai settings.json n'est pas lu
    try {
      await fn(home, path.join(home, 'settings.json'))
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k]
        else process.env[k] = v
      }
      rmSync(home, { recursive: true, force: true })
    }
  }
  test('fichier non modifiable : signalé, ni lanceur ni sauvegarde laissés', () =>
    inHome(async (home, settings) => {
      const { install, stableCommand, uninstall } = await import('../cli/lib/install.mts')
      const text = JSON.stringify({ statusLine: { type: 'command', command: stableCommand('statusline') } })
      writeFileSync(settings, text, { mode: 0o444 })
      for (const run of [install, uninstall]) {
        const out: string[] = []
        assert.equal(await run({ hook: true, yes: true, settings }, s => out.push(s)), 1)
        assert.match(out.join('\n'), /non modifiable/)
        assert.equal(readFileSync(settings, 'utf8'), text)
        assert.deepEqual(readdirSync(home), ['settings.json'])
      }
    }))
  test('mise en forme conservée : install puis uninstall rend le fichier d’origine', () =>
    inHome(async (_home, settings) => {
      const { install, uninstall } = await import('../cli/lib/install.mts')
      const value = { model: 'x', permissions: { allow: ['Bash(ls)'] } }
      const two = JSON.stringify(value, null, 2)
      for (const text of [`${two}\n`, two, `${two}\n`.replace(/\n/g, '\r\n'), `${JSON.stringify(value, null, 4)}\n`, JSON.stringify(value, null, '\t'), JSON.stringify(value), '{}']) {
        writeFileSync(settings, text)
        assert.equal(await install({ hook: true, yes: true, settings }, () => undefined), 0)
        assert.notEqual(readFileSync(settings, 'utf8'), text)
        assert.equal(await uninstall({ yes: true, settings }, () => undefined), 0)
        assert.equal(readFileSync(settings, 'utf8'), text)
      }
    }))
  test('JSON valide mais pas un objet : refusé et signalé, rien n’est écrit', () =>
    inHome(async (home, settings) => {
      const { install, uninstall } = await import('../cli/lib/install.mts')
      for (const text of ['null', '[]', '"x"', '3']) {
        writeFileSync(settings, text)
        for (const run of [install, uninstall]) {
          const out: string[] = []
          assert.equal(await run({ hook: true, yes: true, settings }, s => out.push(s)), 1)
          assert.match(out.join('\n'), /objet JSON/)
          assert.equal(readFileSync(settings, 'utf8'), text)
          assert.deepEqual(readdirSync(home), ['settings.json'])
        }
      }
    }))
})

describe('avertissement SQLite de Node 22', () => {
  const root = path.join(import.meta.dirname, '..')
  test('seul cet avertissement est masqué', () => {
    const seen: unknown[][] = []
    const target = { emitWarning: (...args: unknown[]): void => void seen.push(args) }
    silenceSqliteNotice(target)
    const sqlite = 'SQLite is an experimental feature and might change at any time'
    const emit = target.emitWarning
    emit(sqlite, 'ExperimentalWarning')
    emit(sqlite, { type: 'ExperimentalWarning' })
    assert.deepEqual(seen, [])
    const others = [['Autre fonction is an experimental feature', 'ExperimentalWarning'], [sqlite, 'DeprecationWarning'], [sqlite], [new Error('x')]]
    for (const args of others) emit(...args)
    assert.deepEqual(seen, others)
  })
  // Sans le filtre, Node 22.18.0 écrit l'avertissement ; la CI lance ce test avec cette version.
  for (const [what, script, args, input] of [
    ['statusline', 'statusline.mts', [], JSON.stringify({ session_id: 'x', transcript_path: '/nulle/part.jsonl', cost: { total_cost_usd: 1 } })],
    ['commande list', 'token-ledger.mts', ['list'], ''],
  ] as const) {
    test(`${what} : rien sur stderr`, () => {
      const home = mkdtempSync(path.join(os.tmpdir(), 'token-ledger-muet-'))
      try {
        const env = { ...process.env, TOKEN_LEDGER_HOME: home, TOKEN_LEDGER_DB: path.join(home, 'ledger.db'), TOKEN_LEDGER_PROJECTS_DIR: path.join(home, 'vide') }
        const r = spawnSync(process.execPath, [path.join(root, 'cli', script), ...args], { env, input, encoding: 'utf8' })
        assert.deepEqual([r.status, r.stderr], [0, ''])
      } finally {
        rmSync(home, { recursive: true, force: true })
      }
    })
  }
  // Échoue sans le filtre avec Node 22.18.0, qui affiche l'avertissement ; Node 24 récent ne l'affiche plus.
  test('hook réel : rien sur stderr, session importée', () => {
    const home = mkdtempSync(path.join(os.tmpdir(), 'token-ledger-muet-'))
    try {
      const env = { ...process.env, TOKEN_LEDGER_HOME: home, TOKEN_LEDGER_DB: path.join(home, 'ledger.db'), TOKEN_LEDGER_PROJECTS_DIR: FIXTURE_ROOT }
      const r = spawnSync(process.execPath, [path.join(root, 'cli', 'hook.mts')], { env, input: JSON.stringify({ session_id: IDS.small }), encoding: 'utf8' })
      assert.deepEqual([r.status, r.stdout, r.stderr], [0, '', ''])
      assert.ok(existsSync(path.join(home, 'ledger.db')))
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
})

describe('permissions Windows (ACL)', () => {
  const ME = 'S-1-5-21-1-2-3-1001'
  const OTHER = 'S-1-5-21-1-2-3-1002'
  const LOCAL = { USERNAME: 'demo', USERDOMAIN: 'PC', COMPUTERNAME: 'PC' }
  // Fichier écrit par « icacls <cible> /save <fichier> » : nom de la cible, puis droits en SDDL.
  const saved = (sddl: string, name = 'token-ledger'): string => `${name}\r\n${sddl}\r\n`
  type Result = { ok: boolean; warning: string | null }
  // Faux icacls et faux whoami. Le fichier /save est écrit en UTF-16LE, comme le vrai ; l'état change après /grant:r.
  const fake = (before: string | null, after: string | null, who = `"PC\\demo","${ME}"\r\n`, env: NodeJS.ProcessEnv = LOCAL, isDir = true): { r: Result; calls: string[][]; left: string[] } => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'token-ledger-sddl-'))
    const calls: string[][] = []
    const home = process.env['TOKEN_LEDGER_HOME']
    let state = before
    const exec = (file: string, args: readonly string[]): string => {
      calls.push([path.basename(file).replace(/\.exe$/, ''), ...args].map(a => a.replaceAll(dir, 'X')))
      if (args[0] === '/user') return who
      if (args[1] === '/save') {
        if (state === null) throw new Error(`Command failed: icacls ${args.join(' ')}\nPermission denied`)
        writeFileSync(args[2] ?? '', saved(state), 'utf16le')
      } else state = after
      return ''
    }
    try {
      if (!isDir) process.env['TOKEN_LEDGER_HOME'] = dir // le fichier /save d'une base hors du dossier va dans token-ledger
      const r = restrictWindowsAcl(isDir ? dir : path.join(dir, 'x.db'), isDir, exec, env)
      return { r: { ok: r.ok, warning: r.warning?.replaceAll(dir, 'X') ?? null }, calls, left: readdirSync(dir) }
    } finally {
      if (home === undefined) delete process.env['TOKEN_LEDGER_HOME']
      else process.env['TOKEN_LEDGER_HOME'] = home
      rmSync(dir, { recursive: true, force: true })
    }
  }
  // Droits relus par le test lui-même, avec le vrai icacls. Sur les machines de GitHub, l'utilisateur est
  // l'Administrateur intégré, écrit LA.
  const realAcl = (target: string, folder: string): ReturnType<typeof parseIcacls> => {
    const out = path.join(folder, 'acl-du-test.tmp')
    const r = spawnSync(findProgram('icacls') ?? '', [target, '/save', out], { encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
    const text = readFileSync(out, 'utf16le')
    rmSync(out)
    return resolveLocalAdmin(parseIcacls(text), userSid())
  }

  test('lecture du fichier icacls /save (SDDL) et vérification', () => {
    const acl = parseIcacls(saved(`D:PAI(A;OICI;FA;;;${ME})(D;ID;0x116;;;BU)`))
    assert.deepEqual(acl, { isProtected: true, aces: [{ sid: ME, inherited: false, allow: true, mask: 0x1f01ff, toChildren: true }, { sid: 'BU', inherited: true, allow: false, mask: 0x116, toChildren: false }] })
    assert.equal(aclRestricted(parseIcacls(saved(`D:AI(A;OICI;FA;;;${ME})(A;OICIID;FA;;;BA)`)), ME, true), false)
    const inherited = parseIcacls(saved(`D:AI(A;ID;FA;;;${ME})`))
    assert.equal(aclRestricted(inherited, ME, true), false) // héritage encore actif
    assert.equal(aclRestricted(inherited, ME, false), false) // fichier hors du dossier : le parent peut être partagé plus tard
    for (const isDir of [true, false]) {
      assert.equal(aclRestricted(parseIcacls(saved(`D:PAI(A;OICI;FA;;;${ME})`)), ME, isDir), true)
      assert.equal(aclRestricted(parseIcacls(saved(`D:AI(A;OICI;FA;;;${ME})`)), ME, isDir), false) // rien d'hérité, mais pas protégé (P)
    }
    assert.equal(aclRestricted(parseIcacls(saved('D:NO_ACCESS_CONTROL')), ME, true), false) // aucune liste : ouvert à tous
  })
  test('fichier /save vide, tronqué ou inattendu : erreur, jamais « droits corrects »', () => {
    for (const text of ['', 'token-ledger\r\n', saved(`D:PAI(A;OICI;FA;;;${ME}`), saved(`D:PAI(A;OICI;FA;;;${ME})(XA;;FA;;;WD;(a == (b)))`), saved('D:PAI(A;OICI;FA)')]) assert.throws(() => parseIcacls(text), /format inattendu/, text)
  })
  test('base hors du dossier : héritage coupé même si seul l’utilisateur en hérite', () => {
    const { r, calls } = fake(`D:AI(A;ID;FA;;;${ME})`, `D:PAI(A;;FA;;;${ME})`, undefined, LOCAL, false)
    assert.deepEqual(r, { ok: true, warning: null })
    assert.deepEqual(calls.filter(c => c.includes('/grant:r')).map(c => c.slice(2)), [['/inheritance:r', '/grant:r', `*${ME}:F`]])
  })
  for (const [what, aces] of [
    ['lecture seule', `(A;OICI;FR;;;${ME})`],
    ['lecture et exécution (masque)', `(A;OICI;0x1200a9;;;${ME})`],
    ['modification, mais pas pour les fichiers du dossier', `(A;;0x1301bf;;;${ME})`],
    ['contrôle total, mais écriture refusée', `(D;OICI;FW;;;${ME})(A;OICI;FA;;;${ME})`],
  ] as const) {
    test(`utilisateur seul, droits insuffisants (${what}) : corrigés, sinon signalés`, () => {
      const fixed = fake(`D:PAI${aces}`, `D:PAI(A;OICI;FA;;;${ME})`)
      assert.deepEqual(fixed.r, { ok: true, warning: null })
      assert.ok(fixed.calls.some(c => c.includes('/grant:r')), 'déclaré correct sans rien corriger')
      assert.equal(fake(`D:PAI${aces}`, `D:PAI${aces}`).r.ok, false)
    })
  }
  test('droits corrects : une seule lecture, aucune modification (dossier, puis base hors du dossier)', () => {
    for (const [acl, isDir] of [
      [`D:PAI(A;OICI;FA;;;${ME})`, true],
      [`D:PAI(A;OICI;0x1301bf;;;${ME})`, true], // « Modification » suffit
      [`D:PAI(A;;FA;;;${ME})`, false],
      [`D:PAI(A;;0x1301bf;;;${ME})`, false],
    ] as const) {
      const { r, calls } = fake(acl, null, undefined, LOCAL, isDir)
      assert.deepEqual(r, { ok: true, warning: null }, acl)
      assert.deepEqual(calls.map(c => [c[0], c.find(a => a.startsWith('/'))]), [['whoami', '/user'], ['icacls', '/save']], acl)
    }
  })
  test('compte Administrateur intégré (alias LA) : reconnu s’il est local', () => {
    const admin = '"PC\\demo","S-1-5-21-1-2-3-500"\r\n'
    const la = 'D:PAI(A;OICI;FA;;;LA)'
    assert.equal(fake(la, la, admin).r.ok, true)
    assert.equal(fake(la, la, admin, { ...LOCAL, USERDOMAIN: 'DOMAINE' }).r.ok, false) // LA serait un autre compte
    assert.equal(fake(la, la).r.ok, false)
  })
  test('principal : USERDOMAIN\\USERNAME, sans expansion « %USERNAME% »', () => {
    assert.equal(windowsPrincipal({ USERNAME: 'demo', USERDOMAIN: 'PC' }), 'PC\\demo')
    assert.equal(windowsPrincipal({ USERNAME: 'demo' }), 'demo')
    assert.equal(windowsPrincipal({}), null)
    assert.equal(windowsPrincipal({ USERNAME: 'a:b' }), null)
  })
  test('icacls appelé sans shell, arguments en tableau ; fichier /save supprimé ; échec → avertissement, jamais d’exception', () => {
    const { r, calls, left } = fake(`D:AI(A;OICIID;FA;;;BA)(A;OICIID;FA;;;${ME})`, `D:PAI(A;OICI;FA;;;${ME})`)
    assert.deepEqual(r, { ok: true, warning: null })
    assert.deepEqual(calls.map(c => c.slice(0, 3)), [['whoami', '/user', '/fo'], ['icacls', 'X', '/save'], ['icacls', 'X', '/inheritance:r'], ['icacls', 'X', '/save']])
    assert.deepEqual(calls[2], ['icacls', 'X', '/inheritance:r', '/grant:r', `*${ME}:(OI)(CI)F`])
    assert.deepEqual(left, [])
    const failing = (): string => {
      throw new Error('spawn icacls ENOENT')
    }
    const f = restrictWindowsAcl('X', true, failing, { USERNAME: 'demo' })
    assert.equal(f.ok, false)
    assert.match(f.warning ?? '', /icacls a échoué/)
  })
  test('droits accordés au SID de whoami, quels que soient USERNAME et USERDOMAIN', () => {
    const open = `D:AI(A;OICIID;FA;;;BA)(A;OICIID;FA;;;${ME})`
    const good = `D:PAI(A;OICI;FA;;;${ME})`
    for (const env of [{ USERNAME: 'autre', USERDOMAIN: 'AILLEURS' }, {}]) {
      const { r, calls } = fake(open, good, undefined, env)
      assert.deepEqual(r, { ok: true, warning: null })
      assert.deepEqual(calls.filter(c => c.includes('/grant:r')).map(c => c.at(-1)), [`*${ME}:(OI)(CI)F`])
    }
  })
  test('avertissement : seulement ce qui ne va pas, chaque compte une fois', () => {
    const trop = (acl: string): string => fake(acl, acl).r.warning?.replace('ACL de X non restreinte après icacls, ', '') ?? ''
    assert.equal(trop(`D:PAI(A;OICI;FA;;;${ME})(A;OICI;FA;;;BA)(A;OICIID;FR;;;BA)(A;OICI;FR;;;BA)`), 'accès en trop : Administrators, Administrators (hérité)')
    assert.equal(trop(`D:AI(A;OICIID;FA;;;${ME})`), 'héritage non coupé')
    assert.equal(trop(`D:PAI(A;OICI;FR;;;${ME})`), 'droits de l’utilisateur insuffisants')
    assert.equal(trop(`D:AI(A;OICIID;FR;;;${ME})(A;OICIID;FA;;;SY)`), 'accès en trop : SYSTEM (hérité) ; héritage non coupé ; droits de l’utilisateur insuffisants')
    assert.equal(trop('D:NO_ACCESS_CONTROL'), 'liste d’accès vide ou absente')
  })
  test('autre compte encore présent après icacls : avertissement qui le nomme', () => {
    const acl = `D:PAI(A;OICI;FR;;;${OTHER})(A;OICI;FA;;;SY)(A;OICI;FA;;;${ME})`
    const { r } = fake(acl, acl)
    assert.equal(r.ok, false)
    assert.equal(r.warning, `ACL de X non restreinte après icacls, accès en trop : ${OTHER}, SYSTEM`)
  })
  test('fichier /save impossible à écrire : dossier restreint quand même, avertissement, même texte à chaque fois', () => {
    const one = fake(null, null)
    assert.equal(one.r.ok, false)
    assert.match(one.r.warning ?? '', /icacls a échoué sur X/)
    assert.ok(one.calls.some(c => c.includes('/inheritance:r')))
    assert.equal(fake(null, null).r.warning, one.r.warning) // sinon l'avertissement se répéterait dans le journal
  })
  test('whoami sans SID : dossier restreint quand même, avertissement', () => {
    const good = `D:PAI(A;OICI;FA;;;${ME})`
    const { r, calls } = fake(good, good, 'demo\n')
    assert.equal(r.ok, false)
    assert.match(r.warning ?? '', /non vérifiée.*whoami/)
    assert.deepEqual(calls.at(-1), ['icacls', 'X', '/inheritance:r', '/grant:r', 'PC\\demo:(OI)(CI)F']) // sans SID : par nom, à défaut
  })
  test('utilisateur accentué (José) seul sur le dossier : droits corrects, aucun avertissement', () => {
    const good = `D:PAI(A;OICI;FA;;;${ME})`
    // whoami écrit le nom en page de codes OEM : illisible en UTF-8, contrairement au SID.
    const { r } = fake(good, good, `"PC\\Jos\ufffd","${ME}"\r\n`, { ...LOCAL, USERNAME: 'José' })
    assert.deepEqual(r, { ok: true, warning: null })
  })
  test('Josè distingué de José par son SID : accès signalé', () => {
    const acl = `D:PAI(A;OICI;FA;;;${ME})(A;OICI;FR;;;${OTHER})`
    const { r } = fake(acl, acl, `"PC\\Jos\ufffd","${ME}"\r\n`, { ...LOCAL, USERNAME: 'José' })
    assert.deepEqual(r, { ok: false, warning: `ACL de X non restreinte après icacls, accès en trop : ${OTHER}` })
  })
  describe('fichiers de la base, dans le dossier token-ledger', () => {
    const DIR = `D:PAI(A;OICI;FA;;;${ME})`
    const MINE = `D:AI(A;ID;FA;;;${ME})`
    // Faux icacls : droits du dossier, puis ceux des fichiers « ledger.db* » (null : lecture impossible).
    const check = (dirAcl: string, files: readonly (readonly [name: string, sddl: string])[] | null): { r: Result; saves: number; changes: string[][] } => {
      const dir = mkdtempSync(path.join(os.tmpdir(), 'token-ledger-fichiers-'))
      const db = path.join(dir, 'ledger.db')
      let saves = 0
      const changes: string[][] = []
      const exec = (_: string, args: readonly string[]): string => {
        if (args[0] === '/user') return `"PC\\demo","${ME}"\r\n`
        if (args[1] !== '/save') changes.push(args.map(a => a.replaceAll(dir, 'X')))
        else if (args[0] === dir) writeFileSync(args[2] ?? '', saved(dirAcl), 'utf16le')
        else {
          saves++
          assert.equal(args[0], `${db}*`)
          if (files === null) throw new Error(`Command failed: icacls ${args.join(' ')}\nPermission denied`)
          writeFileSync(args[2] ?? '', files.map(([name, sddl]) => saved(sddl, name)).join(''), 'utf16le')
        }
        return ''
      }
      try {
        const r = restrictWindowsAcl(dir, true, exec, LOCAL, db)
        assert.deepEqual(readdirSync(dir), []) // fichiers /save supprimés
        return { r: { ok: r.ok, warning: r.warning?.replaceAll(dir, 'X') ?? null }, saves, changes }
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    }
    test('droits hérités du dossier, ou réservés à l’utilisateur : rien à signaler', () => {
      assert.deepEqual(check(DIR, [['ledger.db', MINE], ['ledger.db-wal', `D:PAI(A;;FA;;;${ME})`]]), { r: { ok: true, warning: null }, saves: 1, changes: [] })
    })
    test('accès ajouté sur la base ou sur une copie : signalé par fichier, rien n’est modifié', () => {
      const { r, changes } = check(DIR, [['ledger.db', `D:AI(A;;FR;;;BU)(A;ID;FA;;;${ME})`], ['ledger.db-wal', MINE], ['ledger.db.bak-1', `D:AI(A;;FR;;;${OTHER})(A;;FR;;;WD)(A;ID;FA;;;${ME})`]])
      assert.deepEqual(r, { ok: false, warning: `accès en trop sur ledger.db : Users ; accès en trop sur ledger.db.bak-1 : ${OTHER}, Everyone` })
      assert.deepEqual(changes, [])
    })
    test('refus d’un autre compte : aucun accès, rien à signaler', () => {
      assert.deepEqual(check(DIR, [['ledger.db', `D:AI(D;;FR;;;BU)(A;ID;FA;;;${ME})`]]).r, { ok: true, warning: null })
    })
    test('fichier sans liste d’accès : ouvert à tous, signalé', () => {
      assert.deepEqual(check(DIR, [['ledger.db', 'D:NO_ACCESS_CONTROL']]).r, { ok: false, warning: 'accès en trop sur ledger.db : Everyone' })
    })
    test('accès du dossier hérité par la base : signalé une seule fois, pour le dossier', () => {
      const { r } = check(`D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;${ME})`, [['ledger.db', `D:AI(A;ID;FA;;;SY)(A;ID;FA;;;${ME})`]])
      assert.deepEqual(r, { ok: false, warning: 'ACL de X non restreinte après icacls, accès en trop : SYSTEM' })
    })
    test('accès hérité d’un autre dossier (fichier déplacé) : signalé', () => {
      const { r } = check(DIR, [['ledger.db.bak-1', `D:AI(A;ID;FR;;;BU)(A;ID;FA;;;SY)(A;ID;FA;;;${ME})`]])
      assert.deepEqual(r, { ok: false, warning: 'accès en trop sur ledger.db.bak-1 : Users (hérité), SYSTEM (hérité)' })
    })
    test('accès en trop sur le dossier et sur la base : les deux sont signalés', () => {
      const { r } = check(`D:PAI(A;OICI;FA;;;SY)(A;OICI;FA;;;${ME})`, [['ledger.db', `D:AI(A;;FR;;;BU)(A;ID;FA;;;SY)(A;ID;FA;;;${ME})`]])
      assert.equal(r.warning, 'ACL de X non restreinte après icacls, accès en trop : SYSTEM ; accès en trop sur ledger.db : Users')
    })
    test('lecture impossible : réessayée une fois (un fichier -wal peut disparaître), puis signalée, même texte à chaque fois', () => {
      const one = check(DIR, null)
      assert.equal(one.saves, 2)
      assert.equal(one.r.ok, false)
      assert.match(one.r.warning ?? '', /^droits de ledger\.db\* non lus : /)
      assert.equal(check(DIR, null).r.warning, one.r.warning)
    })
  })
  test('réel (Windows) : accès ajouté directement sur ledger.db → signalé une fois, laissé en place, puis retiré', { skip: process.platform !== 'win32' }, () => {
    const parent = privateTmp('token-ledger-acl-')
    const home = path.join(parent, 'token-ledger')
    const db = path.join(home, 'ledger.db')
    const log = path.join(home, 'token-ledger.log')
    const env = { ...process.env, TOKEN_LEDGER_HOME: home, TOKEN_LEDGER_DB: db, TOKEN_LEDGER_PROJECTS_DIR: path.join(parent, 'vide') }
    const list = (): void => {
      const r = spawnSync(process.execPath, [path.join(ROOT, 'cli', 'token-ledger.mts'), 'list'], { env, encoding: 'utf8' })
      assert.equal(r.status, 0, r.stderr)
    }
    const icacls = (...args: string[]): void => {
      const r = spawnSync(findProgram('icacls') ?? '', args, { encoding: 'utf8' })
      assert.equal(r.status, 0, r.stderr)
    }
    try {
      list()
      list() // base déjà créée : droits hérités, rien à signaler
      assert.equal(existsSync(log), false)
      icacls(db, '/grant', '*S-1-5-32-545:R')
      list()
      list()
      const lines = readFileSync(log, 'utf8').trim().split('\n')
      assert.equal(lines.length, 1, lines.join('\n'))
      assert.match(lines[0] ?? '', / permissions : accès en trop sur ledger\.db : Users /)
      assert.ok(realAcl(db, parent).aces.some(a => a.sid === 'BU'), 'le mod ne doit pas modifier les droits du fichier')
      icacls(db, '/reset')
      list()
      assert.equal(existsSync(path.join(home, 'droits-avertis.txt')), false)
      assert.deepEqual(readdirSync(home).filter(n => n.endsWith('.tmp')), [])
    } finally {
      rmSync(parent, { recursive: true, force: true })
    }
  })
  test('réel (Windows) : base écrite avec des « / », copie déplacée depuis un dossier partagé → signalée', { skip: process.platform !== 'win32' }, () => {
    const parent = privateTmp('token-ledger-acl-')
    const home = path.join(parent, 'token-ledger')
    const shared = path.join(parent, 'partage')
    const db = path.join(home, 'ledger.db').replaceAll('\\', '/')
    try {
      mkdirSync(home)
      mkdirSync(shared)
      const grant = spawnSync(findProgram('icacls') ?? '', [shared, '/grant', '*S-1-5-32-545:(OI)(CI)R'], { encoding: 'utf8' })
      assert.equal(grant.status, 0, grant.stderr)
      assert.deepEqual(restrictWindowsAcl(home, true), { ok: true, warning: null })
      writeFileSync(db, '')
      assert.deepEqual(restrictWindowsAcl(home, true, undefined, process.env, db), { ok: true, warning: null })
      writeFileSync(path.join(shared, 'copie'), '')
      renameSync(path.join(shared, 'copie'), path.join(home, 'ledger.db.bak-1')) // garde les droits de l'ancien dossier
      const r = restrictWindowsAcl(home, true, undefined, process.env, db)
      assert.equal(r.ok, false)
      assert.match(r.warning ?? '', /^accès en trop sur ledger\.db\.bak-1 : .*Users \(hérité\)/)
    } finally {
      rmSync(parent, { recursive: true, force: true })
    }
  })
  test('réel (Windows) : dossier accentué aux droits corrects, aucun avertissement', { skip: process.platform !== 'win32' }, () => {
    const parent = privateTmp('token-ledger-accent-')
    const dir = path.join(parent, 'José')
    try {
      mkdirSync(dir)
      assert.deepEqual(restrictWindowsAcl(dir, true), { ok: true, warning: null })
      assert.deepEqual(realAcl(dir, parent).aces.map(a => a.inherited), [false])
      assert.deepEqual(readdirSync(dir), []) // fichier /save supprimé
    } finally {
      rmSync(parent, { recursive: true, force: true })
    }
  })
  test('privateTmp (Windows) : icacls en échec → erreur, aucun dossier laissé', { skip: process.platform !== 'win32' }, () => {
    const parent = mkdtempSync(path.join(os.tmpdir(), 'token-ledger-prive-'))
    const saved = { TEMP: process.env['TEMP'], USERNAME: process.env['USERNAME'] }
    try {
      Object.assign(process.env, { TEMP: parent, USERNAME: 'compte-absent-token-ledger' })
      assert.throws(() => privateTmp('essai-'))
      assert.deepEqual(readdirSync(parent), [])
    } finally {
      Object.assign(process.env, saved)
      rmSync(parent, { recursive: true, force: true })
    }
  })
  test('réel (Windows) : dossier token-ledger restreint à l’utilisateur, vérifié par icacls', { skip: process.platform !== 'win32' }, () => {
    const parent = privateTmp('token-ledger-acl-')
    const home = path.join(parent, 'token-ledger')
    try {
      const grant = spawnSync(findProgram('icacls') ?? '', [parent, '/grant', '*S-1-5-32-545:(OI)(CI)R'], { encoding: 'utf8' }) // accès hérité par home, à retirer
      assert.equal(grant.status, 0, grant.stderr)
      mkdirSync(home)
      const before = realAcl(home, parent)
      assert.equal(before.aces.length, 2, 'accès hérité du groupe Utilisateurs absent : le test ne prouverait rien')
      const env = { ...process.env, TOKEN_LEDGER_HOME: home, TOKEN_LEDGER_DB: path.join(home, 'ledger.db'), TOKEN_LEDGER_PROJECTS_DIR: path.join(home, 'vide') }
      const r = spawnSync(process.execPath, [path.join(ROOT, 'cli', 'token-ledger.mts'), 'list'], { env, encoding: 'utf8' })
      assert.equal(r.status, 0, r.stderr)
      const sid = userSid()
      const dirAcl = realAcl(home, parent)
      assert.equal(aclRestricted(dirAcl, sid, true), true, JSON.stringify(dirAcl))
      // Base dans le dossier : elle garde l'héritage d'un dossier déjà restreint, même après une autre ouverture.
      const again = spawnSync(process.execPath, [path.join(ROOT, 'cli', 'token-ledger.mts'), 'list'], { env, encoding: 'utf8' })
      assert.equal(again.status, 0, again.stderr)
      const fileAcl = realAcl(path.join(home, 'ledger.db'), parent)
      assert.equal(fileAcl.isProtected, false)
      assert.ok(fileAcl.aces.length > 0 && fileAcl.aces.every(a => a.sid === sid && a.inherited), JSON.stringify(fileAcl))
      assert.deepEqual(readdirSync(home).filter(n => n.endsWith('.tmp')), []) // fichier /save supprimé
      assert.equal(existsSync(path.join(home, 'token-ledger.log')), false) // aucun avertissement
    } finally {
      rmSync(parent, { recursive: true, force: true })
    }
  })
  test('réel (Windows) : base hors du dossier, parent partagé ensuite → base toujours réservée à l’utilisateur', { skip: process.platform !== 'win32' }, () => {
    const parent = privateTmp('token-ledger-acl-')
    const shared = path.join(parent, 'partage')
    const db = path.join(shared, 'x.db')
    try {
      mkdirSync(shared)
      const env = { ...process.env, TOKEN_LEDGER_HOME: path.join(parent, 'token-ledger'), TOKEN_LEDGER_DB: db, TOKEN_LEDGER_PROJECTS_DIR: path.join(parent, 'vide') }
      const r = spawnSync(process.execPath, [path.join(ROOT, 'cli', 'token-ledger.mts'), 'list'], { env, encoding: 'utf8' })
      assert.equal(r.status, 0, r.stderr)
      const grant = spawnSync(findProgram('icacls') ?? '', [shared, '/grant', '*S-1-5-32-545:(OI)(CI)R'], { encoding: 'utf8' })
      assert.equal(grant.status, 0, grant.stderr)
      assert.ok(realAcl(shared, parent).aces.some(a => a.sid === 'BU'), 'partage absent : le test ne prouverait rien')
      const sid = userSid()
      assert.deepEqual(realAcl(db, parent).aces.filter(a => a.sid !== sid), [])
    } finally {
      rmSync(parent, { recursive: true, force: true })
    }
  })
  test('réel (Windows) : lecture seule sur une base hors du dossier → contrôle total rendu', { skip: process.platform !== 'win32' }, () => {
    const parent = privateTmp('token-ledger-acl-')
    const db = path.join(parent, 'x.db')
    const home = process.env['TOKEN_LEDGER_HOME']
    try {
      writeFileSync(db, '')
      const readOnly = spawnSync(findProgram('icacls') ?? '', [db, '/inheritance:r', '/grant:r', `*${userSid()}:R`], { encoding: 'utf8' })
      assert.equal(readOnly.status, 0, readOnly.stderr)
      // ACL relue plutôt qu'une écriture essayée : le compte des runners GitHub écrit malgré elle.
      const sid = userSid()
      assert.equal(aclRestricted(realAcl(db, parent), sid, false), false, 'droits encore suffisants : le test ne prouverait rien')
      process.env['TOKEN_LEDGER_HOME'] = path.join(parent, 'token-ledger')
      assert.deepEqual(restrictWindowsAcl(db, false), { ok: true, warning: null })
      assert.equal(aclRestricted(realAcl(db, parent), sid, false), true)
      writeFileSync(db, 'x')
    } finally {
      if (home === undefined) delete process.env['TOKEN_LEDGER_HOME']
      else process.env['TOKEN_LEDGER_HOME'] = home
      rmSync(parent, { recursive: true, force: true })
    }
  })
  for (const [what, inHome] of [['dossier token-ledger', true], ['base hors du dossier', false]] as const) {
    test(`réel (Windows) : base existante en lecture seule (${what}) → droits rendus par la commande elle-même`, { skip: process.platform !== 'win32' }, () => {
      const parent = privateTmp('token-ledger-acl-')
      const home = path.join(parent, 'token-ledger')
      const db = inHome ? path.join(home, 'ledger.db') : path.join(parent, 'x.db')
      const target = inHome ? home : db
      const env = { ...process.env, TOKEN_LEDGER_HOME: home, TOKEN_LEDGER_DB: db, TOKEN_LEDGER_PROJECTS_DIR: path.join(parent, 'vide') }
      const list = () => spawnSync(process.execPath, [path.join(ROOT, 'cli', 'token-ledger.mts'), 'list'], { env, encoding: 'utf8' })
      try {
        const first = list()
        assert.equal(first.status, 0, first.stderr)
        const sid = userSid()
        const readOnly = spawnSync(findProgram('icacls') ?? '', [target, '/inheritance:r', '/grant:r', `*${sid}:${inHome ? '(OI)(CI)RX' : 'R'}`], { encoding: 'utf8' })
        assert.equal(readOnly.status, 0, readOnly.stderr)
        assert.equal(aclRestricted(realAcl(target, parent), sid, inHome), false, 'droits encore suffisants : le test ne prouverait rien')
        const again = list()
        assert.equal(again.status, 0, again.stderr)
        assert.equal(aclRestricted(realAcl(target, parent), sid, inHome), true)
      } finally {
        // Droits rendus même si le test échoue, sinon le dossier temporaire resterait.
        spawnSync(findProgram('icacls') ?? '', [target, '/reset', '/T'], { encoding: 'utf8' })
        rmSync(parent, { recursive: true, force: true })
      }
    })
  }
  test('réel (Windows) : icacls en échec → avertissement dans le journal, base créée quand même', { skip: process.platform !== 'win32' }, () => {
    const home = mkdtempSync(path.join(os.tmpdir(), 'token-ledger-acl-'))
    try {
      const env = { ...process.env, TOKEN_LEDGER_HOME: home, TOKEN_LEDGER_DB: path.join(home, 'ledger.db'), TOKEN_LEDGER_PROJECTS_DIR: path.join(home, 'vide'), TOKEN_LEDGER_ICACLS: path.join(home, 'absent.exe') }
      const r = spawnSync(process.execPath, [path.join(ROOT, 'cli', 'token-ledger.mts'), 'list'], { env, encoding: 'utf8' })
      assert.equal(r.status, 0, r.stderr)
      assert.ok(existsSync(path.join(home, 'ledger.db')))
      assert.match(readFileSync(path.join(home, 'token-ledger.log'), 'utf8'), /permissions : icacls a échoué/)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
})
