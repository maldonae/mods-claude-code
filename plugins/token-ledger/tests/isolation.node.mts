// Preuve d'isolation : la suite complète (unit, intégration, scripts) est relancée avec un
// dossier personnel factice (HOME / USERPROFILE) et sans variable Token Ledger ni CLAUDE_CONFIG_DIR.
// Tout code qui écrirait dans ~/.claude par défaut écrirait donc dans ce dossier sentinelle.
// On vérifie ensuite que :
//   1. le dossier personnel factice est resté vide ;
//   2. le dossier du mod (sources, fixtures) est identique, octet pour octet (taille + date) ;
//   3. le vrai ~/.claude/token-ledger n'a pas été créé ni modifié (lecture seule).
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

const ROOT = path.resolve(import.meta.dirname, '..')
const SUITE = ['tests/unit.node.mts', 'tests/integration.node.mts', 'tests/scripts.node.mts', 'tests/journal.node.mts', 'tests/background.node.mts', 'tests/update.node.mts', 'tests/program.node.mts', 'tests/order.node.mts']

// Instantané d'un dossier : chemin relatif → taille et date de modification.
function snapshot(dir: string, skip: (rel: string) => boolean = () => false): Map<string, string> {
  const out = new Map<string, string>()
  if (!existsSync(dir)) return out
  const walk = (d: string): void => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, e.name)
      const rel = path.relative(dir, full)
      if (skip(rel)) continue
      if (e.isDirectory()) walk(full)
      else {
        const st = statSync(full)
        out.set(rel, `${st.size}:${st.mtimeMs}`)
      }
    }
  }
  walk(dir)
  return out
}

test('aucun test n’écrit hors de ses dossiers temporaires', { timeout: 280_000 }, () => {
  const fakeHome = mkdtempSync(path.join(os.tmpdir(), 'token-ledger-home-'))
  // Fichiers générés par le moteur au chargement du mod : hors du périmètre des tests.
  const skipMod = (rel: string): boolean => rel === 'node_modules' || rel.startsWith(path.join('.claude-plugin', 'types'))
  const realLedger = path.join(os.homedir(), '.claude', 'token-ledger')
  const modBefore = snapshot(ROOT, skipMod)
  const realBefore = snapshot(realLedger)
  const realExisted = existsSync(realLedger)
  try {
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: fakeHome, USERPROFILE: fakeHome }
    delete env['NODE_TEST_CONTEXT'] // le lanceur parent ne doit pas capter la sortie de la suite enfant
    for (const k of Object.keys(env)) if (k.startsWith('TOKEN_LEDGER_') || k === 'CLAUDE_CONFIG_DIR') delete env[k]
    const r = spawnSync(process.execPath, ['--test', '--test-reporter=spec', ...SUITE], { cwd: ROOT, env, encoding: 'utf8', timeout: 270_000 })
    assert.equal(r.status, 0, `la suite a échoué :\n${(r.stdout + r.stderr).slice(-3000)}`)
    assert.match(r.stdout, /ℹ pass [1-9]\d*/) // la suite enfant a bien tourné
    assert.match(r.stdout, /ℹ fail 0/)
    assert.deepEqual(readdirSync(fakeHome), [], 'écriture dans le dossier personnel (~/.claude par défaut)')
    assert.deepEqual(snapshot(ROOT, skipMod), modBefore, 'écriture dans le dossier du mod')
    assert.equal(existsSync(realLedger), realExisted, 'le vrai ~/.claude/token-ledger a été créé')
    assert.deepEqual(snapshot(realLedger), realBefore, 'le vrai ~/.claude/token-ledger a été modifié')
  } finally {
    rmSync(fakeHome, { recursive: true, force: true })
  }
})
