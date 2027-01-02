// Tests d'intégration : fixtures anonymisées → SQLite → rapports.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { after, before, describe, test } from 'node:test'

import { loadActivity, loadPricing, toPattern } from '../cli/lib/config.mts'
import { openDb, SCHEMA_VERSION, type DB } from '../cli/lib/db.mts'
import { DISCLAIMER } from '../cli/lib/format.mts'
import { ingestFiles, ingestGit, recomputeProject, reprice } from '../cli/lib/ingest.mts'
import { refreshPlatform } from '../cli/lib/platform.mts'
import { findProgram } from '../cli/lib/program.mts'
import { clientGap, renderList, renderSession, resolveSession } from '../cli/lib/reports.mts'
import { clientUsageOf, parseTranscript } from '../cli/lib/transcript.mts'
import { main, runIngest } from '../cli/token-ledger.mts'
import { FIXTURE_ROOT, IDS, PROJECT_CWD } from './fixtures/make-fixtures.mts'

const prices = loadPricing()
const cfg = loadActivity()
// Les fixtures sont copiées dans un dossier temporaire : aucun test n'écrit dans le dossier du mod.
const tmp = mkdtempSync(path.join(os.tmpdir(), 'token-ledger-test-'))
const PROJECTS = path.join(tmp, 'projects')
cpSync(FIXTURE_ROOT, PROJECTS, { recursive: true })
const DIR = path.join(PROJECTS, '-demo-projet-alpha')
const file = (id: string): string => path.join(DIR, `${id}.jsonl`)

const ENV_KEYS = ['TOKEN_LEDGER_HOME', 'TOKEN_LEDGER_DB', 'TOKEN_LEDGER_PROJECTS_DIR', 'TOKEN_LEDGER_PRICING'] as const
const savedEnv: Record<string, string | undefined> = {}

before(() => {
  for (const k of ENV_KEYS) savedEnv[k] = process.env[k]
  process.env['TOKEN_LEDGER_HOME'] = tmp
  process.env['TOKEN_LEDGER_DB'] = path.join(tmp, 'ledger.db')
  process.env['TOKEN_LEDGER_PROJECTS_DIR'] = PROJECTS
  delete process.env['TOKEN_LEDGER_PRICING']
})
after(() => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k]
    else process.env[k] = savedEnv[k]
  }
  rmSync(tmp, { recursive: true, force: true })
})

async function cli(...args: string[]): Promise<{ code: number; text: string }> {
  const out: string[] = []
  const code = await main(args, s => out.push(s))
  return { code, text: out.join('\n') }
}

describe('parsing des transcripts', () => {
  test('petite session : déduplication par message.id, cache 5 min / 1 h, multi-modèles', async () => {
    const s = await parseTranscript(file(IDS.small), prices, cfg)
    assert.equal(s.turns, 2)
    const opus = s.byModel.get('claude-opus-5-5')
    assert.deepEqual(opus?.usage, { input: 15, output: 150, cacheWrite5m: 1000, cacheWrite1h: 2000, cacheWriteUnknown: 0, cacheRead: 13000 })
    assert.equal(opus?.requests, 2) // le doublon n'est pas compté
    // µ$ = Σ tokens × $/MTok : 15×4 + 150×20 + 1000×5 + 2000×8 + 13000×0.2
    assert.equal(opus?.costMicro, 60 + 3000 + 5000 + 16000 + 2600)
    assert.equal(opus?.approxRequests, 0)
    assert.equal(s.byModel.get('claude-haiku-5-5')?.costMicro, 20 + 10)
    assert.equal(s.clientCostMicro, 50_000) // cost-state 0.05 $ converti
    assert.ok(s.requests.every(r => r.daySource === 'message' && r.day === '2026-12-18'))
    assert.equal(s.startedAt, '2026-12-18T10:00:00.000Z')
    assert.equal(s.endedAt, '2026-12-18T10:05:04.000Z')
    assert.equal(s.warnings, 0)
  })

  test('transcript tronqué : lignes invalides ignorées et comptées', async () => {
    const s = await parseTranscript(file(IDS.truncated), prices, cfg)
    assert.equal(s.warnings, 2)
    assert.equal(s.byModel.get('claude-opus-5-5')?.requests, 1)
  })

  test('sous-agent : rattaché à sa session parente, méta lue', async () => {
    const s = await parseTranscript(path.join(DIR, IDS.withSubagents, 'subagents', 'agent-rev1.jsonl'), prices, cfg)
    assert.equal(s.isSubagent, true)
    assert.equal(s.parentSessionId, IDS.withSubagents)
    assert.equal(s.sessionId, `${IDS.withSubagents}:agent-rev1`)
    assert.equal(s.agent?.name, 'code-review')
  })

  test('revue : /code-review puis Skill dans le même tour = une seule revue ; commit après revue = correction', async () => {
    const s = await parseTranscript(file(IDS.withSubagents), prices, cfg)
    const reviews = s.events.filter(e => e.type === 'review')
    assert.equal(reviews.length, 1)
    assert.equal(reviews[0]?.confidence, 'certain')
    const fixes = s.events.filter(e => e.type === 'fix')
    assert.equal(fixes.length, 1)
    assert.equal(fixes[0]?.commitSha, 'abc1234')
    assert.equal(fixes[0]?.confidence, 'probable')
  })

  test('outil PowerShell : PR, commit fix et échec de tests détectés comme avec Bash', async () => {
    const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    const at = path.join(mkdtempSync(path.join(tmp, 'ps-')), `${id}.jsonl`)
    const step = (n: number, command: string, result: string, isError = false): string =>
      [
        { type: 'assistant', sessionId: id, timestamp: `2026-12-20T09:0${n}:00.000Z`, message: { id: `m${n}`, content: [{ type: 'tool_use', id: `t${n}`, name: 'PowerShell', input: { command } }] } },
        { type: 'user', sessionId: id, timestamp: `2026-12-20T09:0${n}:05.000Z`, message: { content: [{ type: 'tool_result', tool_use_id: `t${n}`, content: result, is_error: isError }] } },
      ].map(o => `${JSON.stringify(o)}\n`).join('')
    writeFileSync(
      at,
      step(1, "git commit -m @'\r\nfix: a\r\n'@", '[feat/x abc1234] fix: a') +
        step(2, 'gh pr create --title "feat: x"', 'https://github.com/acme/demo/pull/7') +
        step(3, 'pnpm test', '1 failed', true) +
        step(4, 'git commit -m "chore: b"', '[feat/x def5678] chore: b'),
    )
    const s = await parseTranscript(at, prices, cfg)
    assert.deepEqual(s.events.map(e => [e.type, e.title, e.prNumber]), [['fix', '"fix: a"', null], ['pr', 'feat: x', 7], ['fix', '"chore: b"', null]])
    assert.deepEqual(s.commitShas, ['abc1234', 'def5678'])
  })

  test('fausses PR : ni recherche, ni aide, ni PR déjà existante ; sans preuve, confiance « probable »', async () => {
    const id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
    const at = path.join(mkdtempSync(path.join(tmp, 'pr-')), `${id}.jsonl`)
    const steps: [string, string][] = [
      ['grep -rn "gh pr create" .', 'README.md:3: gh pr create'],
      ['gh pr create --help', 'Create a pull request on GitHub.'],
      ['git commit -m "fix: explain gh pr create"', '[main abc1234] fix: explain gh pr create'],
      ['gh pr create -t x 2>&1 | tail -3', 'a pull request for branch "x" into branch "main" already exists:\nhttps://github.com/acme/demo/pull/12'],
      ['gh pr create -t vraie | tail -1', 'https://github.com/acme/demo/pull/13'],
      ['gh pr create -t muette > /dev/null', ''],
    ]
    const lines = steps.flatMap(([command, content], n) => [
      { type: 'assistant', sessionId: id, timestamp: `2026-12-20T09:0${n}:00.000Z`, message: { id: `m${n}`, content: [{ type: 'tool_use', id: `t${n}`, name: 'Bash', input: { command } }] } },
      { type: 'user', sessionId: id, timestamp: `2026-12-20T09:0${n}:05.000Z`, message: { content: [{ type: 'tool_result', tool_use_id: `t${n}`, content }] } },
    ])
    writeFileSync(at, lines.map(o => `${JSON.stringify(o)}\n`).join(''))
    const s = await parseTranscript(at, prices, cfg)
    assert.deepEqual(s.events.map(e => [e.type, e.title, e.prNumber, e.confidence]), [['fix', '"fix: explain gh pr create"', null, 'probable'], ['pr', 'vraie', 13, 'certain'], ['pr', 'muette', null, 'probable']])
  })

  test('PR : échec non compté, succès avec numéro, fix, test échoué puis commit, commentaire, merge', async () => {
    const s = await parseTranscript(file(IDS.prs), prices, cfg)
    const prs = s.events.filter(e => e.type === 'pr')
    assert.equal(prs.length, 1)
    assert.equal(prs[0]?.prNumber, 142)
    assert.equal(prs[0]?.title, 'feat: review triage')
    assert.equal(prs[0]?.ref, 'pr:#142')
    const fixes = s.events.filter(e => e.type === 'fix').map(e => e.title)
    assert.deepEqual(fixes, ['"fix(auth): null check token"', '"chore: ajuste le test"']) // « nothing to commit » exclu
    const reviews = s.events.filter(e => e.type === 'review')
    assert.equal(reviews.length, 1)
    assert.equal(reviews[0]?.prNumber, 142)
    assert.deepEqual(s.prUpdates.map(u => [u.number, u.action]), [[142, 'merged']])
    assert.deepEqual(s.commitShas, ['1a2b3c4d5e6f', '9f8e7d6'])
  })

  test('session reprise : lignes d’une autre session ignorées ; modèle inconnu signalé', async () => {
    const s = await parseTranscript(file(IDS.resumed), prices, cfg)
    assert.equal(s.byModel.get('claude-opus-5-5')?.usage.cacheWrite1h, 0)
    assert.ok(s.unknownModels.has('claude-mystery-9'))
    assert.equal(s.byModel.get('claude-mystery-9')?.costMicro, null)
  })

  test('cas limites : vide, sans usage, sans horodatage', async () => {
    const empty = await parseTranscript(file(IDS.empty), prices, cfg)
    assert.equal(empty.turns, 0)
    assert.equal(empty.byModel.size, 0)
    const noUsage = await parseTranscript(file(IDS.noUsage), prices, cfg)
    assert.equal(noUsage.turns, 1)
    assert.equal(noUsage.byModel.size, 0)
    const noTs = await parseTranscript(file(IDS.noTimestamps), prices, cfg)
    assert.equal(noTs.startedAt, null)
    assert.equal(noTs.byModel.get('claude-opus-5-5')?.requests, 1)
    // Aucune date du tout : coût inconnu, jamais le tarif le plus récent par défaut.
    assert.equal(noTs.byModel.get('claude-opus-5-5')?.costMicro, null)
    assert.equal(noTs.undatedRequests, 1)
    assert.equal(noTs.unknownModels.size, 0) // le modèle a un tarif : c'est la date qui manque
  })

  test('requête sans horodatage dans une session datée : jour du début de session, approximatif', async () => {
    const sid = 'cccccccc-0000-4000-8000-000000000000'
    const f = path.join(tmp, 'undated', 'p', `${sid}.jsonl`)
    mkdirSync(path.dirname(f), { recursive: true })
    const lines = [
      { type: 'user', sessionId: sid, timestamp: '2026-12-18T10:00:00.000Z', promptId: 'p', message: { content: 'x' } },
      { type: 'assistant', sessionId: sid, message: { id: 'u1', model: 'claude-opus-5-5', content: [], usage: { input_tokens: 1_000_000 } } },
    ]
    writeFileSync(f, lines.map(l => JSON.stringify(l)).join('\n'))
    const s = await parseTranscript(f, prices, cfg)
    assert.deepEqual(
      s.requests.map(r => [r.day, r.daySource, r.costMicro, r.approx]),
      [['2026-12-18', 'session_start', 4_000_000, true]],
    )
  })

  test('répartition 5 min / 1 h absente : default_cache_ttl, coût approximatif', async () => {
    const sid = 'dddddddd-0000-4000-8000-000000000000'
    const f = path.join(tmp, 'nosplit', 'p', `${sid}.jsonl`)
    mkdirSync(path.dirname(f), { recursive: true })
    const line = { type: 'assistant', sessionId: sid, timestamp: '2026-12-18T10:00:00.000Z', message: { id: 'n1', model: 'claude-opus-5-5', content: [], usage: { cache_creation_input_tokens: 1_000_000 } } }
    writeFileSync(f, JSON.stringify(line))
    const s = await parseTranscript(f, prices, cfg)
    assert.equal(s.byModel.get('claude-opus-5-5')?.usage.cacheWriteUnknown, 1_000_000)
    assert.equal(s.byModel.get('claude-opus-5-5')?.costMicro, 5_000_000) // tarif 5 min (default_cache_ttl: 5m)
    assert.equal(s.byModel.get('claude-opus-5-5')?.approxRequests, 1)
  })

  test('déterminisme : deux lectures donnent le même résultat', async () => {
    const a = await parseTranscript(file(IDS.prs), prices, cfg)
    const b = await parseTranscript(file(IDS.prs), prices, cfg)
    assert.deepEqual({ ...a, byModel: [...a.byModel], unknownModels: [...a.unknownModels] }, { ...b, byModel: [...b.byModel], unknownModels: [...b.unknownModels] })
  })
})

describe('ingestion et rapports', () => {
  let db: DB
  before(() => {
    db = openDb(path.join(tmp, 'ledger.db'))
  })
  after(() => db.close())

  const snapshot = (): unknown => ({
    sessions: db.prepare('SELECT session_id, turns, models_used, is_subagent, parent_session_id FROM sessions ORDER BY session_id').all(),
    usage: db.prepare('SELECT * FROM usage_by_model ORDER BY session_id, model').all(),
    events: db.prepare('SELECT type, ref, title, source, confidence, tokens_attributed, cost_attributed_micro_usd FROM activity_events ORDER BY type, ref').all(),
    prs: db.prepare('SELECT * FROM pull_requests').all(),
  })

  test('backfill puis relance : idempotent, fichiers inchangés ignorés', async () => {
    const first = await runIngest(db, { all: true, git: false })
    assert.match(first, /10 transcript\(s\) : 10 importé\(s\), 0 inchangé\(s\), 2 ligne\(s\) illisible\(s\)/)
    assert.match(first, /claude-mystery-9/)
    const before = snapshot()
    const second = await runIngest(db, { all: true, git: false })
    assert.match(second, /0 importé\(s\), 10 inchangé\(s\)/)
    const forced = await runIngest(db, { all: true, git: false, force: true })
    assert.match(forced, /10 importé\(s\)/)
    assert.deepEqual(snapshot(), before)
  })

  test('transcript qui grossit : mise à jour sans doublon', async () => {
    const extra = path.join(DIR, `${IDS.noUsage}.jsonl`)
    const original = readFileSync(extra, 'utf8')
    try {
      writeFileSync(extra, `${original}${JSON.stringify({ type: 'assistant', sessionId: IDS.noUsage, cwd: PROJECT_CWD, timestamp: '2026-12-21T11:00:05.000Z', message: { id: 'msg_n1', model: 'claude-opus-5-5', content: [], usage: { input_tokens: 1000000 } } })}\n`)
      await runIngest(db, { session: IDS.noUsage, git: false })
      await runIngest(db, { session: IDS.noUsage, git: false })
      const rows = db.prepare('SELECT * FROM usage_by_model WHERE session_id = ?').all(IDS.noUsage) as { input_tokens: number; cost_micro_usd: number }[]
      assert.equal(rows.length, 1)
      assert.equal(rows[0]?.input_tokens, 1_000_000)
      assert.equal(rows[0]?.cost_micro_usd, 4_000_000)
    } finally {
      writeFileSync(extra, original)
      await runIngest(db, { session: IDS.noUsage, git: false })
    }
  })

  test('sous-agents inclus dans le total ; sous-agent de revue versé à la revue', () => {
    const sub = db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE parent_session_id = ?').get(IDS.withSubagents) as { n: number }
    assert.equal(sub.n, 2)
    const review = db.prepare("SELECT own_tokens, tokens_attributed FROM activity_events WHERE session_id = ? AND type = 'review'").get(IDS.withSubagents) as { own_tokens: number; tokens_attributed: number }
    assert.equal(review.tokens_attributed - review.own_tokens, 100 + 1000 + 2000 + 10000) // tokens du sous-agent code-review, pas de l'autre
  })

  test('attribution : somme des coûts d’événements ≤ coût de la session', () => {
    const ev = db.prepare("SELECT SUM(own_cost_micro_usd) AS c FROM activity_events WHERE session_id = ? AND source = 'transcript'").get(IDS.prs) as { c: number }
    const total = db.prepare('SELECT SUM(cost_micro_usd) AS c FROM usage_by_model WHERE session_id = ?').get(IDS.prs) as { c: number }
    assert.ok(Number.isInteger(ev.c) && Number.isInteger(total.c))
    assert.ok(ev.c > 0 && ev.c <= total.c)
  })

  test('PR : état mergé lu dans le transcript, reviews et corrections liées', () => {
    const pr = db.prepare('SELECT * FROM pull_requests WHERE number = 142').get() as { state: string; reviews_count: number; fixes_count: number; cost_micro_usd: number; created_session_id: string }
    assert.equal(pr.state, 'merged')
    assert.equal(pr.created_session_id, IDS.prs)
    assert.ok(pr.reviews_count >= 1)
    assert.ok(pr.fixes_count >= 2) // même branche feat/demo
    assert.ok(Number.isInteger(pr.cost_micro_usd) && pr.cost_micro_usd > 0)
  })

  test('commandes : session, list, project, activity, prs, pricing', async () => {
    const s = await cli('session', IDS.small.slice(0, 8))
    assert.equal(s.code, 0)
    assert.match(s.text, /Session 11111111… \| 2026-12-18 \| 5 min \| 2 tours/)
    assert.match(s.text, /Écriture cache {6}: 3.0k \(5 min 1.0k, 1 h 2.0k\)/)
    assert.match(s.text, /tok\/tour/)
    assert.match(s.text, /référence Claude Code \$0\.05/)
    assert.match(s.text, /pas la facture/)
    const list = await cli('list', '--sort', 'cost')
    assert.match(list.text, /8 session\(s\)/)
    assert.match(list.text, /inconnu/) // session avec modèle sans tarif
    const proj = await cli('project', PROJECT_CWD)
    assert.equal(proj.code, 0)
    assert.match(proj.text, /PR créées : 1 \(1 mergée/)
    assert.match(proj.text, /Modèles sans tarif : claude-mystery-9 →/)
    assert.match(proj.text, /1 requête\(s\) sans aucune date : coût inconnu/)
    const act = await cli('activity', '--type', 'fix', '--project', PROJECT_CWD)
    assert.match(act.text, /null check token/)
    assert.doesNotMatch(act.text, /review triage/)
    const bySession = await cli('activity', '--by-session')
    assert.match(bySession.text, /Session 44444444…/)
    const prs = await cli('prs', '--state', 'merged')
    assert.match(prs.text, /#142 +feat: review triage/)
    const pricing = await cli('pricing', '--check')
    assert.match(pricing.text, /Relevés le : 2026-12-23 — source : https:\/\/platform\.claude\.com\/docs\/en\/about-claude\/pricing/)
    assert.match(pricing.text, /claude-mystery-9/)
    await assert.rejects(cli('list', '--sort', 'nom'), /--sort/)
  })

  test('montants stockés en entiers (micro-dollars), aucune colonne de montant en flottant', () => {
    const cols = (table: string): { name: string; type: string }[] => db.prepare(`PRAGMA table_info(${table})`).all() as { name: string; type: string }[]
    for (const t of ['sessions', 'usage_by_model', 'requests', 'activity_events', 'pull_requests', 'statusline_costs', 'pricing']) {
      for (const c of cols(t)) {
        assert.notEqual(c.type, 'REAL', `${t}.${c.name} en REAL`)
        const amount = /usd|per_mtok/.test(c.name) || (/cost/.test(c.name) && !/approx/.test(c.name))
        if (amount) assert.match(c.name, /_micro_usd$/, `${t}.${c.name} sans suffixe _micro_usd`)
      }
    }
    const nonInt = db.prepare("SELECT COUNT(*) AS n FROM requests WHERE cost_micro_usd IS NOT NULL AND typeof(cost_micro_usd) <> 'integer'").get() as { n: number }
    assert.equal(nonInt.n, 0)
  })

  test('mention « coût équivalent API estimé » dans toutes les sorties, vides comprises', async () => {
    const outputs = [
      await cli('session', IDS.small.slice(0, 8)),
      await cli('session', 'ffffffff'),
      await cli('list'),
      await cli('list', '--since', '2099-01-01'),
      await cli('project', PROJECT_CWD),
      await cli('project', path.join(tmp, 'inconnu')),
      await cli('activity'),
      await cli('activity', '--by-session'),
      await cli('activity', '--since', '2099-01-01'),
      await cli('prs'),
      await cli('prs', '--state', 'open'),
      await cli('pricing'),
      await cli('pricing', '--check'),
      await cli('reprice', '--dry-run'),
      await cli('export', '--format', 'csv'),
      await cli('export', '--format', 'md'),
      await cli('export', '--format', 'json'),
      await cli('help'),
    ]
    for (const o of outputs) assert.ok(o.text.includes(DISCLAIMER) || o.text.includes(JSON.stringify(DISCLAIMER).slice(1, -1)), `mention absente :\n${o.text.slice(0, 200)}`)
    assert.match(DISCLAIMER, /pas la facture d’un abonnement Pro\/Max/)
    assert.match(DISCLAIMER, /usage facturé à l’API ou aux crédits d’usage/)
  })

  test('export csv, json, md : compteurs seulement, formules neutralisées', async () => {
    const json = await cli('export', '--format', 'json')
    const data = JSON.parse(json.text) as { sessions: unknown[]; activity_events: { title: string | null }[]; disclaimer: string }
    assert.equal(data.sessions.length, 10)
    assert.match(data.disclaimer, /estimé/)
    assert.doesNotMatch(json.text, /Demande fictive|Réponse fictive|corps/) // aucun contenu de conversation
    const csv = await cli('export', '--format', 'csv')
    assert.match(csv.text, /^# sessions$/m)
    db.prepare("UPDATE activity_events SET title = '=HYPERLINK(1)' WHERE ref = 'pr:#142'").run()
    assert.match((await cli('export', '--format', 'csv')).text, /'=HYPERLINK\(1\)/)
    const md = await cli('export', '--format', 'md', '--out', path.join(tmp, 'export.md'))
    assert.match(md.text, /Export écrit/)
    assert.match(readFileSync(path.join(tmp, 'export.md'), 'utf8'), /^## usage_by_model/m)
  })

  test('gh/glab absents : pas d’erreur, état inchangé', () => {
    const pid = (db.prepare('SELECT project_id FROM pull_requests WHERE number = 142').get() as { project_id: number }).project_id
    const missing = ((): never => {
      throw Object.assign(new Error('spawn gh ENOENT'), { code: 'ENOENT' })
    }) as unknown as typeof execFileSync
    const note = refreshPlatform(db, pid, tmp, { ...cfg, platformEnabled: true }, missing)
    assert.match(note ?? '', /non vérifiée/)
    assert.equal((db.prepare('SELECT state FROM pull_requests WHERE number = 142').get() as { state: string }).state, 'merged')
    const fake = (() => JSON.stringify({ state: 'CLOSED', mergedAt: null, reviews: [{}, {}] })) as unknown as typeof execFileSync
    assert.equal(refreshPlatform(db, pid, tmp, { ...cfg, platformEnabled: true }, fake), null)
    const pr = db.prepare('SELECT state, platform_reviews FROM pull_requests WHERE number = 142').get() as { state: string; platform_reviews: number }
    assert.deepEqual({ ...pr }, { state: 'closed', platform_reviews: 2 })
  })
})

describe('sous-agent démarré dans un autre dossier que sa session parente', () => {
  const PARENT = 'aaaaaaaa-0000-4000-8000-000000000001'
  const SUB = `${PARENT}:agent-x1`
  const HOME_DIR = path.resolve('/demo/parent')
  const OTHER_DIR = path.join(HOME_DIR, 'sous-dossier')

  const setup = async (fn: (x: { db: DB; main: string; sub: string; run: (...files: string[]) => Promise<number>; projectOf: (id: string) => string | undefined; paths: () => string[] }) => Promise<void>): Promise<void> => {
    const dir = mkdtempSync(path.join(tmp, 'autre-dossier-'))
    const main = path.join(dir, `${PARENT}.jsonl`)
    const sub = path.join(dir, PARENT, 'subagents', 'agent-x1.jsonl')
    mkdirSync(path.dirname(sub), { recursive: true })
    const line = (cwd: string, id: string, input: number): string =>
      `${JSON.stringify({ type: 'assistant', sessionId: PARENT, cwd, timestamp: '2026-12-20T10:00:00.000Z', message: { id, model: 'claude-opus-5-5', content: [], usage: { input_tokens: input } } })}\n`
    writeFileSync(main, line(HOME_DIR, 'm1', 1_000_000))
    writeFileSync(sub, line(OTHER_DIR, 'm2', 500_000))
    const db = openDb(path.join(dir, 'ledger.db'))
    try {
      await fn({
        db,
        main,
        sub,
        run: async (...files) => {
          const { report } = await ingestFiles(db, files, prices, cfg)
          assert.deepEqual(report.errors, [])
          return report.ingested
        },
        projectOf: id => (db.prepare('SELECT p.path FROM sessions s JOIN projects p ON p.id = s.project_id WHERE s.session_id = ?').get(id) as { path: string } | undefined)?.path,
        paths: () => (db.prepare('SELECT path FROM projects ORDER BY path').all() as { path: string }[]).map(p => p.path),
      })
    } finally {
      db.close()
    }
  }

  test('il prend le projet de la session parente, aucun projet créé pour l’autre dossier', () =>
    setup(async ({ db, main, sub, run, projectOf, paths }) => {
      assert.equal(await run(main, sub), 2)
      assert.equal(projectOf(SUB), HOME_DIR)
      assert.deepEqual(paths(), [HOME_DIR])
      const total = db.prepare('SELECT SUM(u.cost_micro_usd) AS c FROM usage_by_model u JOIN sessions s ON s.session_id = u.session_id JOIN projects p ON p.id = s.project_id WHERE p.path = ?').get(HOME_DIR) as { c: number }
      assert.equal(total.c, 6_000_000) // 4 $ (parente) + 2 $ (sous-agent)
    }))

  test('mal classé par un ancien import, fichier inchangé : reclassé une fois, sans reste ni doublon', () =>
    setup(async ({ db, main, sub, run, projectOf }) => {
      await run(main, sub)
      db.prepare('INSERT INTO projects(id, path, name) VALUES (99, ?, ?)').run(OTHER_DIR, 'sous-dossier')
      db.prepare('UPDATE sessions SET project_id = 99 WHERE session_id = ?').run(SUB)
      db.prepare("INSERT INTO activity_events(session_id, project_id, type, ref, source, confidence) VALUES (?, 99, 'review', ?, 'transcript', 'certain')").run(PARENT, `review:${SUB}`)
      db.prepare("INSERT INTO pull_requests(project_id, ref, created_session_id, state) VALUES (99, 'pr:1', ?, 'unknown')").run(SUB)
      assert.equal(await run(main, sub), 1) // le sous-agent seul
      assert.equal(projectOf(SUB), HOME_DIR)
      for (const t of ['sessions', 'activity_events', 'pull_requests']) assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE project_id = 99`).get() as { n: number }).n, 0, t)
      assert.equal((db.prepare('SELECT COUNT(*) AS n FROM requests WHERE session_id = ?').get(SUB) as { n: number }).n, 1)
      assert.equal(await run(main, sub), 0)
    }))

  test('session parente absente : son propre dossier, puis il la suit dès qu’elle est importée', () =>
    setup(async ({ main, sub, run, projectOf }) => {
      assert.equal(await run(sub), 1)
      assert.equal(projectOf(SUB), OTHER_DIR)
      assert.equal(await run(main, sub), 2)
      assert.equal(projectOf(SUB), HOME_DIR)
    }))
})

describe('relevé de Claude Code (client_usage)', () => {
  const ID = 'bbbbbbbb-0000-4000-8000-000000000001'
  const usage = (over: Record<string, unknown> = {}): Record<string, unknown> => ({ inputTokens: 0, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, cacheCreationEphemeral5mInputTokens: 0, cacheCreationEphemeral1hInputTokens: 0, costUSD: 0, ...over })
  const request = (id: string, minute: number, u: Record<string, unknown>, model = 'claude-opus-5-5'): string =>
    JSON.stringify({ type: 'assistant', sessionId: ID, cwd: '/demo/releve', timestamp: `2026-12-20T10:${String(minute).padStart(2, '0')}:00.000Z`, message: { id, model, content: [], usage: u } })
  const costState = (totalCostUSD: number, modelUsage?: unknown): string => JSON.stringify({ type: 'cost-state', sessionId: ID, totalCostUSD, ...(modelUsage === undefined ? {} : { modelUsage }) })
  const R1 = request('m1', 0, { input_tokens: 100, output_tokens: 1000, cache_read_input_tokens: 1_000_000, cache_creation_input_tokens: 3000, cache_creation: { ephemeral_5m_input_tokens: 1000, ephemeral_1h_input_tokens: 2000 } })
  // R1 = 400 + 20 000 + 5 000 + 16 000 + 200 000 = 241 400 µ$. Le relevé compte en plus 10 / 20 / 30 / 40 / 500 000 tokens et un appel haiku.
  const FULL = {
    'claude-opus-5-5': usage({ inputTokens: 110, outputTokens: 1020, cacheCreationInputTokens: 3070, cacheCreationEphemeral5mInputTokens: 1030, cacheCreationEphemeral1hInputTokens: 2040, cacheReadInputTokens: 1_500_000, costUSD: 0.34231 }),
    'claude-haiku-5-5-20260101': usage({ inputTokens: 1000, outputTokens: 200, costUSD: 0.0002 }),
  }

  const setup = async (fn: (x: { db: DB; file: string; write: (...lines: string[]) => Promise<void>; rows: () => Record<string, unknown>[]; text: () => string }) => Promise<void>): Promise<void> => {
    const dir = mkdtempSync(path.join(tmp, 'releve-'))
    const f = path.join(dir, `${ID}.jsonl`)
    const db = openDb(path.join(dir, 'ledger.db'))
    try {
      await fn({
        db,
        file: f,
        write: async (...lines) => {
          writeFileSync(f, `${lines.join('\n')}\n`)
          const { report } = await ingestFiles(db, [f], prices, cfg, { force: true })
          assert.deepEqual(report.errors, [])
        },
        rows: () => db.prepare('SELECT * FROM client_usage ORDER BY model').all().map(r => ({ ...r })),
        text: () => {
          const s = resolveSession(db, ID, '/')
          assert.ok(s)
          return renderSession(db, s)
        },
      })
    } finally {
      db.close()
    }
  }

  test('écart par poste exact ; ligne affichée, total inchangé', () =>
    setup(async ({ db, write, text }) => {
      await write(R1)
      const without = text()
      assert.doesNotMatch(without, /Hors transcript/)
      await write(R1, costState(0.34251, FULL))
      const gap = clientGap(db, ID)
      assert.deepEqual(gap?.models.get('claude-opus-5-5'), { input: 10, output: 20, w5: 30, w1h: 40, read: 500_000, costMicro: 100_910 })
      assert.deepEqual(gap?.models.get('claude-haiku-5-5'), { input: 1000, output: 200, w5: 0, w1h: 0, read: 0, costMicro: 200 })
      assert.equal(gap?.costMicro, 101_110)
      assert.match(text(), /Hors transcript {5}: ~\$0\.10 \(non inclus dans le coût estimé\)/)
      const cost = (t: string): string | undefined => /Coût estimé +: (\S+)/.exec(t)?.[1]
      assert.equal(cost(text()), '$0.24')
      assert.equal(cost(text()), cost(without))
    }))

  test('dernier cost-state retenu, réimport sans doublon', () =>
    setup(async ({ write, rows }) => {
      const lines = [R1, costState(0.3, { 'claude-opus-5-5': usage({ inputTokens: 1, costUSD: 0.3 }), 'claude-sonnet-5-5': usage({ inputTokens: 1 }) }), costState(0.34251, FULL)]
      await write(...lines)
      const first = rows()
      assert.deepEqual(first.map(r => [r['model'], r['input_tokens'], r['cost_micro_usd'], r['req_seq']]), [['claude-haiku-5-5', 1000, 200, 1], ['claude-opus-5-5', 110, 342_310, 1]])
      await write(...lines)
      assert.deepEqual(rows(), first)
    }))

  test('modelUsage absent ou invalide : aucun détail, import intact', () =>
    setup(async ({ db, write, rows, text }) => {
      for (const bad of [undefined, null, [], {}, 'x', { 'claude-opus-5-5': null }, { 'claude-opus-5-5': usage({ inputTokens: -1 }) }, { 'claude-opus-5-5': usage({ outputTokens: '12' }) }, { 'claude-opus-5-5': usage({ costUSD: undefined }) }, { 'mauvais nom\n': usage() }]) {
        await write(R1, costState(0.3, bad))
        assert.deepEqual(rows(), [], JSON.stringify(bad))
        assert.doesNotMatch(text(), /Hors transcript/)
        assert.equal((db.prepare('SELECT client_cost_micro_usd AS c FROM sessions').get() as { c: number }).c, 300_000)
      }
      // Un seul modèle invalide : pas de détail partiel.
      assert.equal(clientUsageOf({ ...FULL, autre: usage({ cacheReadInputTokens: 1.5 }) }), null)
      // Écriture de cache sans durée : rangée en 5 min.
      assert.equal(clientUsageOf({ 'claude-opus-5-5': usage({ cacheCreationInputTokens: 70, cacheCreationEphemeral1hInputTokens: 50 }) })?.[0]?.cacheWrite5m, 20)
    }))

  test('session reprise après le relevé : comparaison au moment du relevé', () =>
    setup(async ({ db, write, text }) => {
      await write(R1, costState(0.34251, FULL), request('m2', 5, { output_tokens: 1_000_000 }))
      assert.equal(clientGap(db, ID)?.costMicro, 101_110)
      assert.match(text(), /Hors transcript {5}: ~\$0\.10 au dernier relevé de Claude Code, 1 requête\(s\) plus tôt/)
    }))

  const costLine = (t: string): string => /Coût estimé +: (.*)/.exec(t)?.[1] ?? ''

  test('session terminée : écart sur le total, affichage inchangé', () =>
    setup(async ({ write, text }) => {
      await write(R1, costState(0.34251, FULL))
      assert.equal(costLine(text()), '$0.24 (référence Claude Code $0.34, écart -29.5 %)')
    }))

  test('session reprise : écart à périmètre égal, jusqu’au relevé daté', () =>
    setup(async ({ write, text }) => {
      await write(R1, costState(0.34251, FULL), request('m2', 5, { output_tokens: 1_000_000 }))
      // Total 20,24 $ ; jusqu'au relevé : 0,24 $ contre 0,34 $, même écart que pour la session terminée.
      assert.match(costLine(text()), /^\$20\.24 \(jusqu’au relevé du 2026-12-20 \d{2}:\d{2} : \$0\.24, référence Claude Code \$0\.34, écart -29\.5 %\)$/)
    }))

  test('session reprise, modèle sans tarif avant le relevé : aucun pourcentage, et c’est dit', () =>
    setup(async ({ write, text }) => {
      const unknown = request('m0', 0, { input_tokens: 10 }, 'claude-mystery-9')
      await write(unknown, costState(0.34251, FULL), request('m2', 5, { output_tokens: 1000 }))
      assert.match(costLine(text()), /référence Claude Code \$0\.34 jusqu’au relevé du 2026-12-20 \d{2}:\d{2} ; écart non calculable : modèle sans tarif\)$/)
      assert.doesNotMatch(costLine(text()), /%/)
      // Modèle sans tarif après le relevé seulement : le périmètre du relevé reste calculable.
      await write(R1, costState(0.34251, FULL), request('m3', 5, { input_tokens: 10 }, 'claude-mystery-9'))
      assert.match(costLine(text()), /^inconnu \(jusqu’au relevé du .* écart -29\.5 %\)$/)
    }))

  test('sous-agents : comptés s’ils ont démarré avant le relevé', () =>
    setup(async ({ db, file: f, write }) => {
      await write(R1, costState(0.34251, FULL))
      const dir = path.join(path.dirname(f), ID, 'subagents')
      mkdirSync(dir, { recursive: true })
      const haiku = { input_tokens: 1000, output_tokens: 200 }
      const files = [path.join(dir, 'agent-a.jsonl'), path.join(dir, 'agent-b.jsonl')] as const
      writeFileSync(files[0], `${request('s1', 0, haiku, 'claude-haiku-5-5')}\n`)
      writeFileSync(files[1], `${request('s2', 9, haiku, 'claude-haiku-5-5')}\n`) // après le relevé
      await ingestFiles(db, files, prices, cfg)
      assert.equal(clientGap(db, ID)?.models.get('claude-haiku-5-5')?.costMicro, 0)
      assert.equal(clientGap(db, ID)?.costMicro, 100_910)
    }))

  test('modèle sans tarif, relevé inférieur au transcript : non calculable', () =>
    setup(async ({ write, text }) => {
      await write(request('m1', 0, { input_tokens: 10 }, 'claude-mystery-9'), costState(0.3, FULL))
      assert.match(text(), /Hors transcript {5}: non calculable \(modèle sans tarif\)/)
      await write(R1, costState(0.01, { 'claude-opus-5-5': usage({ costUSD: 0.01 }) }))
      assert.match(text(), /Hors transcript {5}: non calculable \(relevé de Claude Code inférieur au transcript\)/)
    }))

  test('transcript disparu, ou relevé absent d’une nouvelle lecture : détail conservé', () =>
    setup(async ({ db, file: f, write, rows, text }) => {
      await write(R1, costState(0.34251, FULL))
      const before = rows()
      rmSync(f)
      const { report } = await ingestFiles(db, [], prices, cfg)
      assert.equal(report.files, 0)
      assert.deepEqual(rows(), before)
      assert.match(text(), /Hors transcript {5}: ~\$0\.10/)
      await write(R1)
      assert.deepEqual(rows(), before)
    }))

  test('migration 2 → 3 : rien de perdu, relançable ; autre version refusée', () => {
    const f = path.join(mkdtempSync(path.join(tmp, 'migration-')), 'ledger.db')
    const v2 = openDb(f)
    v2.exec("INSERT INTO projects(id, path, name) VALUES (1, '/demo/p', 'p'); INSERT INTO sessions(session_id, project_id, turns, client_cost_micro_usd) VALUES ('s1', 1, 3, 42); INSERT INTO requests(session_id, seq, model, cost_micro_usd) VALUES ('s1', 0, 'claude-opus-5-5', 7); INSERT INTO statusline_costs VALUES ('s1', 5, 'x')")
    v2.exec("DROP TABLE client_usage; UPDATE meta SET value = '2' WHERE key = 'schema_version'")
    const dump = (db: DB): unknown => ['projects', 'sessions', 'requests', 'statusline_costs'].map(t => db.prepare(`SELECT * FROM ${t}`).all())
    const before = dump(v2)
    v2.close()
    for (let i = 0; i < 2; i++) {
      const db = openDb(f)
      assert.deepEqual(dump(db), before)
      assert.equal((db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as { value: string }).value, SCHEMA_VERSION)
      assert.equal((db.prepare('SELECT COUNT(*) AS n FROM client_usage').get() as { n: number }).n, 0)
      db.close()
    }
    const other = new DatabaseSync(f)
    other.exec("UPDATE meta SET value = '1' WHERE key = 'schema_version'")
    other.close()
    assert.throws(() => openDb(f), /base au schéma 1, attendu 3/)
  })
})

describe('motif de PR corrigé', () => {
  test('ingest --force retire les fausses PR et garde les vraies, avec leur état', async () => {
    const db = openDb(':memory:')
    try {
      const refs = (): string[] => (db.prepare('SELECT ref, state FROM pull_requests ORDER BY ref').all() as { ref: string; state: string }[]).map(r => `${r.ref} ${r.state}`)
      const tooBroad = { ...cfg, prCreate: [...cfg.prCreate, toPattern('/^git commit/')] }
      await ingestFiles(db, [file(IDS.prs)], prices, tooBroad)
      const pid = (db.prepare('SELECT project_id FROM sessions').get() as { project_id: number }).project_id
      db.prepare("INSERT INTO pull_requests(project_id, ref, created_session_id) VALUES (?, 'pr:#9', 'autre-session')").run(pid)
      assert.ok(refs().some(r => r.includes(IDS.prs)), 'témoin : le motif trop large crée de fausses PR')
      await ingestFiles(db, [file(IDS.prs)], prices, cfg, { force: true })
      assert.deepEqual(refs(), ['pr:#142 merged', 'pr:#9 unknown'])
    } finally {
      db.close()
    }
  })
})

describe('message « already exists » : seule une PR vraiment créée compte', () => {
  const url = (n: number): string => `https://github.com/a/b/pull/${n}`
  const gh = 'a pull request for branch "x" into branch "main" already exists:'
  const github = 'pull request create failed: GraphQL: A pull request already exists for acme:x. (createPullRequest)'
  const ps51 = `${gh}\nAt line:1 char:1\n+ gh pr create --fill 2>&1\n    + CategoryInfo : NotSpecified\n${url(12)}\nfini`
  type Case = [name: string, tool: 'Bash' | 'PowerShell', command: string, output: string, created?: number]
  const prOf = async ([, name, command, content, created]: Case): Promise<(number | null)[]> => {
    const at = path.join(tmp, 'existe.jsonl')
    const gitOperation = created === undefined ? undefined : { pr: { number: created, url: url(created), action: 'created' } }
    const lines = [
      { type: 'assistant', sessionId: 'existe', cwd: tmp, timestamp: '2026-12-20T09:00:00.000Z', message: { id: 'm', content: [{ type: 'tool_use', id: 't', name, input: { command } }] } },
      { type: 'user', sessionId: 'existe', cwd: tmp, timestamp: '2026-12-20T09:00:05.000Z', toolUseResult: { gitOperation }, message: { content: [{ type: 'tool_result', tool_use_id: 't', content }] } },
    ]
    writeFileSync(at, lines.map(o => `${JSON.stringify(o)}\n`).join(''))
    return (await parseTranscript(at, prices, cfg)).events.filter(e => e.type === 'pr').map(e => e.prNumber)
  }
  const refused: Case[] = [
    ['même numéro', 'Bash', 'gh pr create --fill || gh pr view 12', `${gh}\n${url(12)}\ntitle: x\nurl: ${url(12)}`],
    ['numéros différents, corps qui cite #9', 'Bash', 'gh pr create --fill || gh pr view 12', `${gh}\n${url(12)}\nFollow-up to ${url(9)}`],
    ['autre URL avant le message', 'Bash', 'gh pr list; gh pr create --fill', `${url(9)}\n${gh}\n${url(12)}`],
    ['liste après la création', 'Bash', 'gh pr create --fill; gh pr list --json url', `${gh}\n${url(12)}\n[{"url":"${url(9)}"}]`],
    ['texte avant le message, Bash', 'Bash', 'echo "Result: $(gh pr create --fill 2>&1)"', `Result: ${gh}\n${url(12)}`],
    ['PowerShell 5.1, gh :', 'PowerShell', 'gh pr create --fill 2>&1; Write-Output fini', `gh : ${ps51}`],
    ['PowerShell 5.1, gh.exe : et fins de ligne Windows', 'PowerShell', 'gh pr create --fill 2>&1; Write-Output fini', `gh.exe : ${ps51}`.replaceAll('\n', '\r\n')],
    ['message de GitHub, Bash', 'Bash', 'gh pr create --head acme:x --fill || gh pr view 12 --json url', `${github}\n${url(12)}`],
    ['message de GitHub, PowerShell', 'PowerShell', 'gh pr create --fill 2>&1; gh pr view 12', `gh : ${github}\n${url(12)}`],
  ]
  const counted: Case[] = [
    ['deux créations, la première existait', 'Bash', 'gh pr create -H a; gh pr create -H b', `${gh}\n${url(12)}\n${url(14)}`],
    ['création confirmée par Claude Code, Bash', 'Bash', 'gh pr create -H a; gh pr create -H b', `${gh}\n${url(12)}\n${url(15)}`, 15],
    ['création confirmée par Claude Code, PowerShell', 'PowerShell', 'gh pr create -H a 2>&1; gh pr create -H b', `gh : ${ps51}\n${url(15)}`, 15],
    ['titre de commit qui parle de PR existante', 'Bash', 'git log --oneline -1 && gh pr create --fill', `abc1234 fix: handle pull request already exists\n${url(14)}`],
    ['branche git existante', 'Bash', 'git branch x; gh pr create --fill', `fatal: a branch named 'x' already exists\n${url(14)}`],
    ['création simple, PowerShell', 'PowerShell', 'gh pr create --fill', url(14)],
  ]
  for (const c of refused) test(`non comptée : ${c[0]}`, async () => assert.deepEqual(await prOf(c), []))
  for (const c of counted) test(`comptée : ${c[0]}`, async () => assert.deepEqual(await prOf(c), [c[4] ?? 14]))
})

describe('PR annoncée par deux sessions', () => {
  const url = 'https://github.com/acme/demo/pull/12'
  const dir = mkdtempSync(path.join(tmp, 'deux-'))
  const write = (id: string, day: number, steps: [command: string, content: string, op?: unknown][]): string => {
    const at = path.join(dir, `${id}.jsonl`)
    const lines = steps.flatMap(([command, content, gitOperation], n) => [
      { type: 'assistant', sessionId: id, cwd: dir, timestamp: `2026-12-${day}T09:0${n}:00.000Z`, message: { id: `${id}${n}`, content: [{ type: 'tool_use', id: `t${n}`, name: 'Bash', input: { command } }] } },
      { type: 'user', sessionId: id, cwd: dir, timestamp: `2026-12-${day}T09:0${n}:05.000Z`, toolUseResult: { gitOperation }, message: { content: [{ type: 'tool_result', tool_use_id: `t${n}`, content }] } },
    ])
    writeFileSync(at, lines.map(o => `${JSON.stringify(o)}\n`).join(''))
    return at
  }
  const rows = (db: DB): string[] => (db.prepare("SELECT p.ref, p.state, (SELECT COUNT(*) FROM activity_events e WHERE e.type = 'pr' AND e.ref = p.ref) AS events FROM pull_requests p ORDER BY p.ref").all() as { ref: string; state: string; events: number }[]).map(r => `${r.ref} ${r.state} ${r.events}`)
  const falseClaim: [string, string, unknown] = ['gh pr create -t x', url, { pr: { number: 12, url, action: 'created' } }]

  test('la fausse annonce disparaît : la vraie PR et son état restent, quel que soit l’ordre', async () => {
    const creator = write('createur', 20, [['gh pr create -t x', url]])
    const merger = write('fusion', 21, [['gh pr merge 12', 'ok', { pr: { number: 12, action: 'merged' } }]])
    const db = openDb(':memory:')
    try {
      await ingestFiles(db, [creator, write('bavarde', 22, [falseClaim]), merger], prices, cfg)
      assert.deepEqual(rows(db), ['pr:#12 merged 1'])
      const chatty = write('bavarde', 22, [['grep -rn "gh pr create" .', url]]) // n'annonce plus la PR
      await ingestFiles(db, [creator, chatty, merger], prices, cfg) // seule la session modifiée est relue
      assert.deepEqual(rows(db), ['pr:#12 merged 1'])
      await ingestFiles(db, [merger, chatty, creator], prices, cfg, { force: true })
      assert.deepEqual(rows(db), ['pr:#12 merged 1'])
    } finally {
      db.close()
    }
  })
  test('fausse PR annoncée par une seule session : gardée tant que tout n’est pas relu, retirée ensuite', async () => {
    const other = write('autre', 20, [['ls', 'x']])
    const db = openDb(':memory:')
    try {
      await ingestFiles(db, [other, write('seule', 21, [falseClaim])], prices, cfg)
      const fixed = write('seule', 21, [['grep -rn "gh pr create" .', url]])
      await ingestFiles(db, [fixed], prices, cfg, { force: true })
      assert.deepEqual(rows(db), ['pr:#12 unknown 1'])
      await ingestFiles(db, [other, fixed], prices, cfg, { force: true })
      assert.deepEqual(rows(db), [])
    } finally {
      db.close()
    }
  })
})

describe('PR qui n’est plus annoncée : coût compté une seule fois', () => {
  const url = 'https://github.com/acme/demo/pull/12'
  const dir = mkdtempSync(path.join(tmp, 'cout-'))
  type Step = [command: string, content: string, tokens: number, op?: unknown]
  const write = (id: string, steps: Step[]): string => {
    const at = path.join(dir, `${id}.jsonl`)
    const lines = steps.flatMap(([command, content, tokens, gitOperation], n) => [
      { type: 'assistant', sessionId: id, cwd: dir, gitBranch: 'feat/x', timestamp: `2026-12-20T09:0${n}:00.000Z`, message: { id: `${id}${n}`, model: 'claude-opus-5-5', usage: { input_tokens: tokens, output_tokens: 0 }, content: [{ type: 'tool_use', id: `t${n}`, name: 'Bash', input: { command } }] } },
      { type: 'user', sessionId: id, cwd: dir, gitBranch: 'feat/x', timestamp: `2026-12-20T09:0${n}:05.000Z`, toolUseResult: { gitOperation }, message: { content: [{ type: 'tool_result', tool_use_id: `t${n}`, content }] } },
    ])
    writeFileSync(at, lines.map(o => `${JSON.stringify(o)}\n`).join(''))
    return at
  }
  const search = (op?: unknown): Step => [op ? 'gh pr create -t x' : 'grep -rn "gh pr create" .', url, 1_000_000, op]
  const fix: Step = ['git commit -m "fix: c"', '[feat/x abc1234] fix: c', 200_000]
  const before = [search({ pr: { number: 12, url, action: 'created' } }), fix]
  const after = [search(), fix, ['ls', 'x', 0] satisfies Step] // la même session, reprise, n'annonce plus la PR
  const events = (db: DB): string[] => (db.prepare('SELECT type, own_tokens AS own, tokens_attributed AS tokens FROM activity_events ORDER BY type').all() as { type: string; own: number; tokens: number }[]).map(e => `${e.type} ${e.own} ${e.tokens}`)
  const costs = (db: DB): { events: number; requests: number } =>
    db.prepare('SELECT (SELECT SUM(own_cost_micro_usd) FROM activity_events) AS events, (SELECT SUM(cost_micro_usd) FROM requests) AS requests').get() as { events: number; requests: number }
  const check = (db: DB, expected: string[]): void => {
    assert.deepEqual(events(db), expected)
    const c = costs(db)
    assert.ok(c.requests > 0)
    assert.equal(c.events, c.requests)
  }

  test('import normal puis reprice : la PR reste, sans tokens ni coût', async () => {
    const db = openDb(':memory:')
    try {
      await ingestFiles(db, [write('normal', before)], prices, cfg)
      check(db, ['fix 200000 200000', 'pr 1000000 1000000'])
      await ingestFiles(db, [write('normal', after)], prices, cfg)
      check(db, ['fix 1200000 1200000', 'pr 0 0'])
      assert.equal((db.prepare('SELECT COUNT(*) AS n FROM pull_requests').get() as { n: number }).n, 1)
      db.exec('UPDATE requests SET cost_micro_usd = 1')
      reprice(db, prices, cfg, { dryRun: false })
      check(db, ['fix 1200000 1200000', 'pr 0 0'])
      // Cas contraire : la session annonce de nouveau la PR, qui retrouve son coût.
      await ingestFiles(db, [write('normal', before)], prices, cfg, { force: true })
      check(db, ['fix 200000 200000', 'pr 1000000 1000000'])
    } finally {
      db.close()
    }
  })
  test('--force avec un transcript disparu : la PR fusionnée reste, sans tokens ni coût', async () => {
    const gone = write('disparue', [['gh pr merge 12', 'ok', 0, { pr: { number: 12, action: 'merged' } }]])
    const db = openDb(':memory:')
    try {
      await ingestFiles(db, [write('forcee', before), gone], prices, cfg)
      rmSync(gone)
      await ingestFiles(db, [write('forcee', after)], prices, cfg, { force: true })
      check(db, ['fix 1200000 1200000', 'pr 0 0'])
      assert.equal((db.prepare('SELECT state FROM pull_requests').get() as { state: string }).state, 'merged')
    } finally {
      db.close()
    }
  })
})

describe('liste vide', () => {
  const withDb = (fn: (db: DB) => void): void => {
    const db = openDb(path.join(mkdtempSync(path.join(tmp, 'vide-')), 'ledger.db'))
    try {
      db.exec("INSERT INTO projects(id, path, name) VALUES (1, '/demo/plein', 'plein'), (2, '/demo/vide', 'vide')")
      fn(db)
    } finally {
      db.close()
    }
  }
  const fill = (db: DB): void =>
    db.exec("INSERT INTO sessions(session_id, project_id, started_at, is_subagent, parent_session_id) VALUES ('s1', 1, '2026-12-01T00:00:00Z', 0, NULL), ('s2', 1, '2026-12-02T00:00:00Z', 0, NULL), ('s1:agent-a', 2, '2026-12-01T00:00:00Z', 1, 's1')")

  test('base vide : invite à importer', () =>
    withDb(db => assert.match(renderList(db, { projectId: 2 }), /^Aucune session enregistrée\. Lancez/)))

  test('projet vide : chemin, nombre de sessions hors sous-agents, option à utiliser', () =>
    withDb(db => {
      fill(db)
      const text = renderList(db, { projectId: 2 })
      assert.match(text, /^Aucune session pour ce projet \(\/demo\/vide\)\. 2 session\(s\) existent dans la base/)
      assert.match(text, /\/ledger-history --all-projects/)
      assert.doesNotMatch(text, /ingest --all/)
      assert.ok(text.includes(DISCLAIMER))
    }))

  test('période vide : la période est en cause, pas le projet', () =>
    withDb(db => {
      fill(db)
      assert.match(renderList(db, { projectId: 1, since: '2099-01-01' }), /^Aucune session sur cette période pour ce projet \(\/demo\/plein\)\. 2 session/)
      assert.match(renderList(db, { since: '2099-01-01' }), /^Aucune session sur cette période\. 2 session/)
    }))
})

describe('reprice', () => {
  // Tarif corrigé : nouvelle entrée claude-opus-5-5 à partir du 2026-12-19 (UTC), dix fois plus chère.
  const corrected = (): string => {
    const base = readFileSync(path.join(import.meta.dirname, '..', 'token-ledger.pricing.yaml'), 'utf8')
    const extra = `
  - model: claude-opus-5-5
    effective_from: 2026-12-19
    input: 40
    output: 200
    cache_write_5m: 50
    cache_write_1h: 80
    cache_read: 2
`
    const f = path.join(tmp, 'pricing-corrige.yaml')
    writeFileSync(f, base.trimEnd() + '\n' + extra)
    return f
  }
  const costs = (db: DB): unknown => ({
    requests: db.prepare('SELECT session_id, seq, cost_micro_usd, approx FROM requests ORDER BY session_id, seq').all(),
    usage: db.prepare('SELECT session_id, model, cost_micro_usd, approx_requests FROM usage_by_model ORDER BY session_id, model').all(),
    events: db.prepare('SELECT ref, own_cost_micro_usd, cost_attributed_micro_usd, cost_approx FROM activity_events ORDER BY ref').all(),
    prs: db.prepare('SELECT ref, cost_micro_usd FROM pull_requests ORDER BY ref').all(),
  })

  test('simulation sans écriture, confirmation exigée, puis recalcul identique à un import neuf', async () => {
    const db = openDb(path.join(tmp, 'reprice.db'))
    try {
      await runIngest(db, { all: true, git: false })
      const before = costs(db)
      process.env['TOKEN_LEDGER_PRICING'] = corrected()
      process.env['TOKEN_LEDGER_DB'] = path.join(tmp, 'reprice.db')

      // Simulation : nombre de lignes concernées, rien n'est écrit.
      const sim = await cli('reprice', '--dry-run')
      assert.match(sim.text, /Requêtes concernées : \d+ — dont [1-9]\d* à recalculer/)
      assert.match(sim.text, /Simulation \(--dry-run\) : rien n’est écrit/)
      assert.deepEqual(costs(db), before)

      // Sans terminal ni --yes : refus, rien n'est écrit.
      const noTty = await cli('reprice')
      assert.match(noTty.text, /Pas de terminal interactif/)
      assert.deepEqual(costs(db), before)

      // --since (jour UTC) : seules les requêtes du 2026-12-20 et après.
      const since = await cli('reprice', '--since', '2026-12-20', '--dry-run')
      assert.match(since.text, /jour UTC ≥ 2026-12-20/)
      const n = (re: RegExp, t: string): number => Number(re.exec(t)?.[1] ?? -1)
      assert.ok(n(/Requêtes concernées : (\d+)/, since.text) < n(/Requêtes concernées : (\d+)/, sim.text))

      const done = await cli('reprice', '--yes')
      assert.match(done.text, /requête\(s\) recalculée\(s\)/)
      const after = costs(db)
      assert.notDeepEqual(after, before)
      // Une requête du 2026-12-18 garde l'ancien tarif ; une du 2026-12-20 prend le nouveau.
      const opus = (sid: string): number => (db.prepare("SELECT SUM(cost_micro_usd) AS c FROM requests WHERE session_id = ? AND model = 'claude-opus-5-5'").get(sid) as { c: number }).c
      assert.equal(opus(IDS.small), 60 + 3000 + 5000 + 16000 + 2600)

      // Même résultat qu'un import neuf avec le tarif corrigé.
      const fresh = openDb(path.join(tmp, 'fresh.db'))
      try {
        await runIngest(fresh, { all: true, git: false })
        assert.deepEqual(costs(fresh), after)
      } finally {
        fresh.close()
      }
      // Relance : plus rien à recalculer.
      assert.match((await cli('reprice', '--yes')).text, /Rien à recalculer/)
    } finally {
      db.close()
      delete process.env['TOKEN_LEDGER_PRICING']
      process.env['TOKEN_LEDGER_DB'] = path.join(tmp, 'ledger.db')
    }
  })
})

describe('git (lecture seule)', () => {
  test('commits avec et sans trailer, rattachés à une session par l’horodatage, sans doublon', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'token-ledger-git-'))
    const repo = path.join(root, 'repo')
    const projects = path.join(root, 'projects', 'enc')
    mkdirSync(repo, { recursive: true })
    mkdirSync(projects, { recursive: true })
    const git = (args: string[], date?: string): string =>
      String(execFileSync(findProgram('git') ?? '', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, env: { ...process.env, ...(date ? { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : {}) }, encoding: 'utf8' }))
    try {
      git(['init', '-q', '-b', 'main'])
      const commit = (msg: string, date: string): void => {
        writeFileSync(path.join(repo, 'f.txt'), `${msg}${date}`)
        git(['add', 'f.txt'])
        git(['commit', '-q', '-m', msg], date)
      }
      commit('feat: init\n\nCo-Authored-By: Claude <noreply@anthropic.com>', '2026-12-10T10:05:00Z')
      commit('fix: bug humain', '2026-12-10T10:06:00Z') // pas de trailer : ignoré
      commit('fix: bug claude\n\nCo-Authored-By: Claude <noreply@anthropic.com>', '2026-12-10T10:07:00Z')
      commit('fix: hors session\n\nCo-Authored-By: Claude <noreply@anthropic.com>', '2026-12-12T10:07:00Z')
      const sid = 'aaaaaaaa-0000-4000-8000-000000000000'
      const lines = [
        { type: 'user', sessionId: sid, cwd: repo, timestamp: '2026-12-10T10:00:00.000Z', promptId: 'g1', message: { content: 'x' } },
        { type: 'assistant', sessionId: sid, cwd: repo, timestamp: '2026-12-10T10:10:00.000Z', message: { id: 'm1', model: 'claude-opus-5-5', content: [], usage: { input_tokens: 10 } } },
      ]
      writeFileSync(path.join(projects, `${sid}.jsonl`), lines.map(l => JSON.stringify(l)).join('\n'))
      const db = openDb(':memory:')
      process.env['TOKEN_LEDGER_PROJECTS_DIR'] = path.join(root, 'projects')
      try {
        await runIngest(db, { all: true })
        await runIngest(db, { all: true, force: true })
      } finally {
        process.env['TOKEN_LEDGER_PROJECTS_DIR'] = PROJECTS
      }
      const fixes = db.prepare("SELECT title, session_id, source, confidence FROM activity_events WHERE type = 'fix' ORDER BY timestamp").all() as { title: string; session_id: string | null; source: string; confidence: string }[]
      assert.deepEqual(
        fixes.map(f => [f.title, f.session_id, f.source, f.confidence]),
        [
          ['"fix: bug claude"', sid, 'git', 'probable'],
          ['"fix: hors session"', null, 'git', 'probable'],
        ],
      )
      const commits = db.prepare('SELECT COUNT(*) AS n, SUM(is_claude) AS claude FROM git_commits').get() as { n: number; claude: number }
      assert.deepEqual({ ...commits }, { n: 4, claude: 3 })
      const pid = (db.prepare('SELECT id FROM projects').get() as { id: number }).id
      assert.equal(ingestGit(db, pid, cfg).fixes, 2) // relance : même résultat
      recomputeProject(db, pid, cfg)
      db.close()
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  test('dossier qui n’est pas un dépôt : aucune erreur', () => {
    const db = openDb(':memory:')
    db.prepare("INSERT INTO projects(path, name) VALUES (?, 'x')").run(tmp)
    db.prepare("INSERT INTO sessions(session_id, project_id, started_at) VALUES ('s', 1, '2026-12-01T00:00:00Z')").run()
    const r = ingestGit(db, 1, cfg)
    assert.equal(r.fixes, 0)
    db.close()
  })
})

describe('performance', () => {
  test('gros transcript : lecture en streaming, mémoire bornée', async () => {
    const big = path.join(tmp, 'big', 'proj', 'bbbbbbbb-0000-4000-8000-000000000000.jsonl')
    mkdirSync(path.dirname(big), { recursive: true })
    const filler = 'x'.repeat(1500) // contenu volumineux, jamais conservé
    const chunk: string[] = []
    const N = 60_000
    const sid = 'bbbbbbbb-0000-4000-8000-000000000000'
    writeFileSync(big, '')
    for (let i = 0; i < N; i++) {
      const line = { type: 'assistant', sessionId: sid, cwd: PROJECT_CWD, timestamp: new Date(Date.UTC(2026, 11, 1) + i * 1000).toISOString(), message: { id: `m${i >> 1}`, model: 'claude-opus-5-5', content: [{ type: 'text', text: filler }], usage: { input_tokens: 1, output_tokens: 10, cache_read_input_tokens: 1000 } } }
      chunk.push(JSON.stringify(line))
      if (chunk.length === 5000) {
        writeFileSync(big, `${chunk.join('\n')}\n`, { flag: 'a' })
        chunk.length = 0
      }
    }
    const heapBefore = process.memoryUsage().heapUsed
    const t0 = performance.now()
    const s = await parseTranscript(big, prices, cfg)
    const ms = performance.now() - t0
    const grown = process.memoryUsage().heapUsed - heapBefore
    assert.equal(s.byModel.get('claude-opus-5-5')?.requests, N / 2) // une ligne sur deux est un doublon
    assert.ok(ms < 20_000, `trop lent : ${Math.round(ms)} ms`)
    assert.ok(grown < 120 * 1024 * 1024, `mémoire : ${Math.round(grown / 1e6)} Mo`)
  })
})
