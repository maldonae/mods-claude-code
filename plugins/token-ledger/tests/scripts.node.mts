// Statusline (lecture incrémentale) et hook SessionEnd (silencieux, code retour 0).
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, test } from 'node:test'

import { loadPricing } from '../cli/lib/config.mts'
import { aclRestricted, otherAccounts, parseIcacls, restrictWindowsAcl, standardSids, windowsPrincipal } from '../cli/lib/db.mts'
import { findProgram } from '../cli/lib/program.mts'
import { silenceSqliteNotice } from '../cli/lib/quiet.mts'
import { applyChunk, freshState, render } from '../cli/statusline.mts'
import { FIXTURE_ROOT, IDS } from './fixtures/make-fixtures.mts'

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
  const SAMPLE = 'C:\\Users\\u\\.claude\\token-ledger PC\\demo:(OI)(CI)(F)\r\n\r\n1 fichiers correctement traités ; échec du traitement de 0 fichiers\r\n'
  test('lecture de la sortie icacls et vérification', () => {
    const aces = parseIcacls(SAMPLE, 'C:\\Users\\u\\.claude\\token-ledger')
    assert.deepEqual(aces, [['PC\\demo', '(OI)(CI)(F)']])
    assert.equal(aclRestricted(aces, 'PC\\demo', true), true)
    assert.equal(aclRestricted([...aces, ['BUILTIN\\Administrateurs', '(I)(F)']], 'PC\\demo', true), false)
    assert.equal(aclRestricted([['PC\\demo', '(I)(F)']], 'PC\\demo', true), false) // héritage encore actif
    assert.equal(aclRestricted([['PC\\demo', '(I)(F)']], 'PC\\demo', false), true) // fichier : héritage du dossier restreint
  })
  // Sortie d'icacls simulée : noms d'un Windows français, et la même ACL en SDDL.
  const USER = 'PC\\demo:(OI)(CI)(F)'
  const SYSTEM = 'AUTORITE NT\\Système:(OI)(CI)(F)'
  const ADMINS = 'BUILTIN\\Administrateurs:(OI)(CI)(F)'
  const sddl = (...sids: string[]): string => `X\r\nD:PAI${sids.map(s => `(A;OICI;FA;;;${s})`).join('')}\r\n`
  const fake = (states: [names: string[], sddl: string][]): { run: () => ReturnType<typeof restrictWindowsAcl>; grants: string[][] } => {
    const grants: string[][] = []
    let step = 0
    const exec = (_file: string, args: readonly string[]): string => {
      const [names, saved] = states[Math.min(step, states.length - 1)] ?? [[], '']
      if (args[1] === '/save') writeFileSync(args[2] ?? '', saved, 'utf16le')
      if (args.includes('/inheritance:r')) {
        grants.push(args.slice(2))
        step++
      }
      return `X ${names.join('\r\n  ')}\r\n`
    }
    return { run: () => restrictWindowsAcl('X', true, exec, { USERNAME: 'demo', USERDOMAIN: 'PC' }), grants }
  }
  const ME = 'S-1-5-21-1-2-3-1001'

  test('SYSTEM et Administrators, reconnus par leur SID : normaux, rien n’est modifié', () => {
    for (const [names, ids] of [[[SYSTEM, ADMINS, USER], ['SY', 'BA', ME]], [[SYSTEM, USER], ['S-1-5-18', ME]], [[ADMINS, USER], ['S-1-5-32-544', ME]], [[USER], [ME]]] as [string[], string[]][]) {
      const f = fake([[names, sddl(...ids)]])
      assert.deepEqual(f.run(), { ok: true, warning: null })
      assert.deepEqual(f.grants, [])
    }
  })
  test('accès hérités : l’héritage est coupé, SYSTEM et Administrators gardent les leurs, les autres non', () => {
    const inherited = (s: string): string => s.replace(':', ':(I)')
    const f = fake([[[inherited(SYSTEM), inherited(ADMINS), inherited('BUILTIN\\Utilisateurs:(OI)(CI)(R)'), inherited(USER)], sddl('SY', 'BA', 'BU', ME)], [[SYSTEM, ADMINS, USER], sddl('SY', 'BA', ME)]])
    assert.deepEqual(f.run(), { ok: true, warning: null })
    assert.deepEqual(f.grants, [['/grant:r', 'PC\\demo:(OI)(CI)F', '*S-1-5-18:(OI)(CI)(F)', '*S-1-5-32-544:(OI)(CI)(F)']])
  })
  test('autre compte avec un accès explicite : avertissement qui ne nomme que lui', () => {
    const r = fake([[[SYSTEM, 'PC\\invite:(OI)(CI)(R)', ADMINS, USER], sddl('SY', 'S-1-5-21-1-2-3-1002', 'BA', ME)]]).run()
    assert.deepEqual(r, { ok: false, warning: 'ACL de X : accès encore donné à PC\\invite' })
  })
  test('dossier et compte accentués, abîmés par la page de codes : utilisateur reconnu', () => {
    const aces = parseIcacls('C:\\Users\\Jos\uFFFD\\token-ledger PC\\Jos\uFFFD:(OI)(CI)(F)\r\n', 'C:\\Users\\José\\token-ledger')
    assert.deepEqual(aces, [['PC\\Jos\uFFFD', '(OI)(CI)(F)']])
    assert.deepEqual(otherAccounts(aces, 'PC\\José'), [])
    assert.deepEqual(otherAccounts(aces, 'PC\\Jose'), ['PC\\Jos\uFFFD'])
  })
  test('autre compte refusé (DENY) : pas d’accès, pas d’avertissement', () => {
    assert.deepEqual(fake([[['PC\\invite:(OI)(CI)(DENY)(F)', USER], sddl('S-1-5-21-1-2-3-1002', ME)]]).run(), { ok: true, warning: null })
  })
  test('faux nom « SYSTEM » ou SDDL qui ne correspond pas : traité comme un autre compte', () => {
    assert.equal(fake([[['PC\\SYSTEM:(OI)(CI)(F)', USER], sddl('S-1-5-21-1-2-3-1002', ME)]]).run().ok, false)
    assert.deepEqual(otherAccounts(parseIcacls(`X ${SYSTEM}\r\n  ${USER}`, 'X'), 'PC\\demo', ['S-1-5-18']), ['AUTORITE NT\\Système'])
    assert.deepEqual(standardSids(sddl('SY', ME, 'BA')), ['S-1-5-18', null, 'S-1-5-32-544'])
  })
  test('réel (Windows) : comptes standards gardés, autre compte signalé', { skip: process.platform !== 'win32' }, () => {
    const parent = mkdtempSync(path.join(os.tmpdir(), 'token-ledger-acl-'))
    const icacls = (...args: string[]): string => spawnSync(findProgram('icacls') ?? '', args, { encoding: 'utf8' }).stdout
    const sids = (dir: string): string[] => {
      const file = path.join(parent, 'acl.txt')
      icacls(dir, '/save', file, '/q')
      return standardSids(readFileSync(file, 'utf16le')).filter(s => s !== null).sort()
    }
    try {
      const me = windowsPrincipal() ?? ''
      icacls(parent, '/inheritance:r', '/grant:r', `${me}:(OI)(CI)F`, '*S-1-5-18:(OI)(CI)F', '*S-1-5-32-544:(OI)(CI)F', '*S-1-5-32-545:(OI)(CI)R')
      const dir = path.join(parent, 'hérité')
      mkdirSync(dir)
      assert.deepEqual(restrictWindowsAcl(dir, true), { ok: true, warning: null }) // Utilisateurs, hérité, est retiré
      assert.deepEqual(sids(dir), ['S-1-5-18', 'S-1-5-32-544'])
      icacls(dir, '/grant', '*S-1-5-32-545:(OI)(CI)R')
      const r = restrictWindowsAcl(dir, true)
      assert.equal(r.ok, false)
      assert.match(r.warning ?? '', /accès encore donné à BUILTIN\\[^,]+$/)
      assert.deepEqual(sids(dir), ['S-1-5-18', 'S-1-5-32-544'])
    } finally {
      rmSync(parent, { recursive: true, force: true })
    }
  })
  test('principal : USERDOMAIN\\USERNAME, sans expansion « %USERNAME% »', () => {
    assert.equal(windowsPrincipal({ USERNAME: 'demo', USERDOMAIN: 'PC' }), 'PC\\demo')
    assert.equal(windowsPrincipal({ USERNAME: 'demo' }), 'demo')
    assert.equal(windowsPrincipal({}), null)
    assert.equal(windowsPrincipal({ USERNAME: 'a:b' }), null)
  })
  test('icacls appelé sans shell, arguments en tableau ; échec → avertissement, jamais d’exception', () => {
    const calls: string[][] = []
    let state = 'BUILTIN\\Utilisateurs:(I)(R)'
    const exec = (file: string, args: readonly string[]): string => {
      calls.push([file, ...args])
      if (args[1] === '/save') writeFileSync(args[2] ?? '', 'X\r\nD:(A;ID;FR;;;BU)\r\n', 'utf16le')
      if (args.includes('/inheritance:r')) state = 'PC\\demo:(OI)(CI)(F)'
      return `X ${state}`
    }
    assert.deepEqual(restrictWindowsAcl('X', true, exec, { USERNAME: 'demo', USERDOMAIN: 'PC' }), { ok: true, warning: null })
    assert.deepEqual(calls[2], ['icacls', 'X', '/inheritance:r', '/grant:r', 'PC\\demo:(OI)(CI)F'])
    const failing = (): string => {
      throw new Error('spawn icacls ENOENT')
    }
    const r = restrictWindowsAcl('X', true, failing, { USERNAME: 'demo' })
    assert.equal(r.ok, false)
    assert.match(r.warning ?? '', /icacls a échoué/)
  })
  test('réel (Windows) : dossier token-ledger fermé aux autres comptes, vérifié par icacls', { skip: process.platform !== 'win32' }, () => {
    const home = mkdtempSync(path.join(os.tmpdir(), 'token-ledger-acl-'))
    try {
      const env = { ...process.env, TOKEN_LEDGER_HOME: home, TOKEN_LEDGER_DB: path.join(home, 'ledger.db'), TOKEN_LEDGER_PROJECTS_DIR: path.join(home, 'vide') }
      const r = spawnSync(process.execPath, [path.join(ROOT, 'cli', 'token-ledger.mts'), 'list'], { env, encoding: 'utf8' })
      assert.equal(r.status, 0, r.stderr)
      const principal = windowsPrincipal() ?? ''
      const icacls = (...args: string[]): string => spawnSync(findProgram('icacls') ?? '', args, { encoding: 'utf8' }).stdout
      const saved = path.join(home, 'acl.txt')
      const sidsOf = (target: string): (string | null)[] => {
        icacls(target, '/save', saved, '/q')
        return standardSids(readFileSync(saved, 'utf16le'))
      }
      const dirAcl = icacls(home)
      assert.equal(aclRestricted(parseIcacls(dirAcl, home), principal, true, sidsOf(home)), true, dirAcl)
      const db = path.join(home, 'ledger.db')
      const fileAcl = icacls(db)
      assert.equal(aclRestricted(parseIcacls(fileAcl, db), principal, false, sidsOf(db)), true, fileAcl)
      assert.equal(existsSync(path.join(home, 'token-ledger.log')), false) // aucun avertissement
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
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
