// Ordre des tris : celui des unités de code, identique à sort() sans argument et indépendant de la langue.
// Les noms choisis distinguent cet ordre de localeCompare (majuscules, chiffres, tirets).
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, before, describe, test } from 'node:test'

import { openDb } from '../cli/lib/db.mts'
import { listTranscripts, subagentFiles } from '../cli/lib/ingest.mts'
import { interruptedSessions } from '../cli/lib/journal.mts'
import { byCodeUnit } from '../cli/lib/order.mts'
import { runIngest } from '../cli/token-ledger.mts'

const saved = { home: process.env['TOKEN_LEDGER_HOME'], projects: process.env['TOKEN_LEDGER_PROJECTS_DIR'] }
let tmp = ''
before(() => {
  tmp = mkdtempSync(path.join(os.tmpdir(), 'token-ledger-ordre-'))
  process.env['TOKEN_LEDGER_HOME'] = path.join(tmp, 'home')
  process.env['TOKEN_LEDGER_PROJECTS_DIR'] = path.join(tmp, 'modeles')
})
after(() => {
  for (const [k, v] of [['TOKEN_LEDGER_HOME', saved.home], ['TOKEN_LEDGER_PROJECTS_DIR', saved.projects]] as const) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
  rmSync(tmp, { recursive: true, force: true })
})
const touch = (file: string, text = ''): void => {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, text)
}

describe('ordre des tris', () => {
  test('comparateur : même résultat que sort() sans argument', () => {
    const alphabet = ['a', 'B', 'b', 'Z', 'é', 'e\u0301', '1', '10', '2', '-', '.', '/', '\\', '_', ' ', '\u0000', '\uffff', '😀']
    let seed = 7
    const next = (n: number): number => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648
      return Math.floor((seed / 2_147_483_648) * n)
    }
    for (let i = 0; i < 300; i++) {
      const list = Array.from({ length: 40 }, () => Array.from({ length: next(5) }, () => alphabet[next(alphabet.length)]).join(''))
      assert.deepEqual([...list].sort(byCodeUnit), [...list].sort())
    }
    const sample = ['b', 'a', 'B']
    assert.notDeepEqual([...sample].sort(byCodeUnit), [...sample].sort((x, y) => x.localeCompare(y, 'fr'))) // l'ordre est bien distinct
  })

  test('transcripts : ordre exact, chaque session avant ses sous-agents', () => {
    const root = path.join(tmp, 'liste')
    for (const id of ['b', 'aa', 'aa-b', 'Z']) {
      touch(path.join(root, 'p', `${id}.jsonl`))
      touch(path.join(root, 'p', id, 'subagents', 'agent-1.jsonl'))
    }
    const list = listTranscripts(root).map(f => path.relative(path.join(root, 'p'), f).replaceAll('\\', '/'))
    const expected = ['Z', 'aa-b', 'aa', 'b'].flatMap(id => [`${id}.jsonl`, `${id}/subagents/agent-1.jsonl`])
    assert.deepEqual([...list].sort(byCodeUnit), [...expected].sort(byCodeUnit))
    for (const id of ['b', 'aa', 'aa-b', 'Z']) assert.ok(list.indexOf(`${id}.jsonl`) < list.indexOf(`${id}/subagents/agent-1.jsonl`), list.join(' '))
    assert.deepEqual(list.filter(f => !f.includes('/')), ['Z.jsonl', 'aa-b.jsonl', 'aa.jsonl', 'b.jsonl'])
  })

  test('sous-agents d’une session', () => {
    const dir = path.join(tmp, 'session')
    for (const n of ['b', '10', 'Z', '2', 'a']) touch(path.join(dir, 'subagents', `agent-${n}.jsonl`))
    assert.deepEqual(subagentFiles(dir).map(f => path.basename(f, '.jsonl')), ['agent-10', 'agent-2', 'agent-Z', 'agent-a', 'agent-b'])
  })

  test('modèles utilisés et modèles sans tarif : à l’insertion puis après recalcul', async () => {
    const models = ['zeta-1', 'Beta-1', 'alpha-10', 'alpha-2']
    const line = (o: object): string => JSON.stringify({ sessionId: 's1', cwd: tmp, timestamp: '2026-12-10T10:00:00.000Z', ...o })
    touch(path.join(tmp, 'modeles', 'p', 's1.jsonl'), [line({ type: 'user', promptId: 'p', message: { content: 'x' } }), ...models.map((model, i) => line({ type: 'assistant', message: { id: `m${i}`, model, content: [], usage: { input_tokens: 5 } } }))].join('\n'))
    const db = openDb(':memory:')
    try {
      // unknown_models est réécrit juste après l'insertion : le déclencheur garde la première valeur.
      db.exec('CREATE TEMP TABLE vu(models TEXT, inconnus TEXT); CREATE TEMP TRIGGER t AFTER INSERT ON main.sessions BEGIN INSERT INTO vu VALUES (NEW.models_used, NEW.unknown_models); END')
      await runIngest(db, { all: true, git: false })
      const want = 'Beta-1,alpha-10,alpha-2,zeta-1'
      assert.deepEqual({ ...db.prepare('SELECT models, inconnus FROM vu').get() }, { models: want, inconnus: want })
      assert.deepEqual({ ...db.prepare('SELECT models_used, unknown_models FROM sessions').get() }, { models_used: want, unknown_models: want })
    } finally {
      db.close()
    }
  })

  test('sessions à l’import interrompu', () => {
    for (const id of ['b', 'a-2', 'Z', 'a-10']) touch(path.join(tmp, 'home', 'imports-en-cours', `${id}.interrompu`))
    assert.deepEqual(interruptedSessions(), ['Z', 'a-10', 'a-2', 'b'])
  })
})
