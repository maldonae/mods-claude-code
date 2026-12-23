// Génère les transcripts de test anonymisés (schéma relevé sur de vrais transcripts,
// contenu fictif). Usage : node tests/fixtures/make-fixtures.mts
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'

export const FIXTURE_ROOT = path.join(import.meta.dirname, 'projects')
export const PROJECT_CWD = '/demo/projet-alpha'
const DIR = path.join(FIXTURE_ROOT, '-demo-projet-alpha')

export const IDS = {
  small: '11111111-1111-4111-8111-111111111111',
  withSubagents: '22222222-2222-4222-8222-222222222222',
  truncated: '33333333-3333-4333-8333-333333333333',
  prs: '44444444-4444-4444-8444-444444444444',
  resumed: '55555555-5555-4555-8555-555555555555',
  empty: '66666666-6666-4666-8666-666666666666',
  noUsage: '77777777-7777-4777-8777-777777777777',
  noTimestamps: '88888888-8888-4888-8888-888888888888',
} as const

type Line = Record<string, unknown>
let seq = 0
const base = (sessionId: string, ts: string | null, extra: Line = {}): Line => ({
  sessionId,
  cwd: PROJECT_CWD,
  gitBranch: 'feat/demo',
  version: '2.1.353',
  ...(ts ? { timestamp: ts } : {}),
  ...extra,
})

const prompt = (sid: string, ts: string | null, promptId: string, text = 'Demande fictive'): Line =>
  base(sid, ts, { type: 'user', promptId, uuid: `u-${promptId}`, message: { role: 'user', content: text } })

const usage = (input: number, output: number, w5: number, w1h: number, read: number, speed = 'standard'): Line => ({
  input_tokens: input,
  output_tokens: output,
  cache_creation_input_tokens: w5 + w1h,
  cache_read_input_tokens: read,
  cache_creation: { ephemeral_5m_input_tokens: w5, ephemeral_1h_input_tokens: w1h },
  service_tier: 'standard',
  speed,
})

const assistant = (sid: string, ts: string | null, id: string, model: string, u: Line, content: unknown[] = [{ type: 'text', text: 'Réponse fictive' }], extra: Line = {}): Line =>
  base(sid, ts, { type: 'assistant', uuid: `a-${id}-${++seq}`, message: { id, model, role: 'assistant', content, usage: u }, ...extra })

const toolUse = (id: string, name: string, input: Line): Line => ({ type: 'tool_use', id, name, input })

const toolResult = (sid: string, ts: string, toolId: string, text: string, isError = false, toolUseResult: Line = {}): Line =>
  base(sid, ts, {
    type: 'user',
    uuid: `r-${toolId}`,
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolId, content: text, ...(isError ? { is_error: true } : {}) }] },
    toolUseResult: { stdout: text, stderr: '', interrupted: false, ...toolUseResult },
  })

const jsonl = (lines: Line[]): string => `${lines.map(l => JSON.stringify(l)).join('\n')}\n`

export function makeFixtures(): void {
  seq = 0
  rmSync(FIXTURE_ROOT, { recursive: true, force: true })
  mkdirSync(DIR, { recursive: true })
  const M = 'claude-opus-5-5'

  // 1. Petite session : 2 tours, doublons de message.id, cache 5 min et 1 h, coût client.
  {
    const s = IDS.small
    writeFileSync(
      path.join(DIR, `${s}.jsonl`),
      jsonl([
        { type: 'ai-title', sessionId: s, aiTitle: 'Titre fictif' },
        prompt(s, '2026-12-18T10:00:00.000Z', 'p1'),
        assistant(s, '2026-12-18T10:00:05.000Z', 'msg_a1', M, usage(10, 100, 1000, 2000, 5000), [{ type: 'thinking', thinking: '' }]),
        assistant(s, '2026-12-18T10:00:05.000Z', 'msg_a1', M, usage(10, 100, 1000, 2000, 5000)), // doublon exact
        assistant(s, '2026-12-18T10:00:09.000Z', 'msg_a2', M, usage(5, 50, 0, 0, 8000)),
        prompt(s, '2026-12-18T10:05:00.000Z', 'p2'),
        assistant(s, '2026-12-18T10:05:04.000Z', 'msg_a3', 'claude-haiku-5-5', usage(200, 20, 0, 0, 0)),
        { type: 'cost-state', sessionId: s, totalCostUSD: 0.05 },
      ]),
    )
  }

  // 2. Session avec revue (Skill code-review) et deux sous-agents (dont un de revue).
  {
    const s = IDS.withSubagents
    writeFileSync(
      path.join(DIR, `${s}.jsonl`),
      jsonl([
        prompt(s, '2026-12-18T14:00:00.000Z', 'q1', '<command-name>/code-review</command-name> <command-args>12</command-args>'),
        assistant(s, '2026-12-18T14:00:02.000Z', 'msg_b1', M, usage(10, 200, 500, 0, 1000), [toolUse('toolu_skill1', 'Skill', { skill: 'code-review', args: '12' })]),
        base(s, '2026-12-18T14:00:03.000Z', { type: 'user', uuid: 'r-skill', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_skill1', content: 'lancé' }] } }),
        prompt(s, '2026-12-18T14:20:00.000Z', 'q2'),
        assistant(s, '2026-12-18T14:20:02.000Z', 'msg_b2', M, usage(10, 300, 0, 0, 3000), [toolUse('toolu_agent1', 'Agent', { subagent_type: 'general-purpose', description: 'Chercher des fichiers', prompt: 'x' })]),
        toolResult(s, '2026-12-18T14:21:00.000Z', 'toolu_agent1', 'résultat'),
        assistant(s, '2026-12-18T14:25:00.000Z', 'msg_b3', M, usage(5, 40, 0, 0, 3500), [toolUse('toolu_c1', 'Bash', { command: "git add -A && git commit -q -F - <<'EOF'\nrefactor: suite à la revue\n\nCo-Authored-By: Claude\nEOF\ngit log --oneline -1" })]),
        toolResult(s, '2026-12-18T14:25:02.000Z', 'toolu_c1', 'abc1234 refactor: suite à la revue'),
      ]),
    )
    const sub = path.join(DIR, s, 'subagents')
    mkdirSync(sub, { recursive: true })
    const subLine = (agent: string, ts: string, id: string, u: Line): Line => ({ ...assistant(s, ts, id, M, u), isSidechain: true, agentId: agent })
    writeFileSync(path.join(sub, 'agent-rev1.jsonl'), jsonl([{ ...prompt(s, '2026-12-18T14:00:04.000Z', 'q1'), isSidechain: true, agentId: 'rev1' }, subLine('rev1', '2026-12-18T14:01:00.000Z', 'msg_s1', usage(100, 1000, 2000, 0, 10000))]))
    writeFileSync(path.join(sub, 'agent-rev1.meta.json'), JSON.stringify({ agentType: 'general-purpose', name: 'code-review', description: '/code-review 12', model: M }))
    writeFileSync(path.join(sub, 'agent-gen1.jsonl'), jsonl([subLine('gen1', '2026-12-18T14:20:30.000Z', 'msg_s2', usage(50, 500, 1000, 0, 2000))]))
    writeFileSync(path.join(sub, 'agent-gen1.meta.json'), JSON.stringify({ agentType: 'general-purpose', description: 'Chercher des fichiers' }))
  }

  // 3. Transcript tronqué (session interrompue) : dernière ligne coupée + ligne invalide.
  {
    const s = IDS.truncated
    const good = jsonl([prompt(s, '2026-12-19T09:00:00.000Z', 't1'), assistant(s, '2026-12-19T09:00:03.000Z', 'msg_t1', M, usage(10, 10, 0, 0, 100))])
    writeFileSync(path.join(DIR, `${s}.jsonl`), `${good}{pas du json}\n${JSON.stringify(assistant(s, '2026-12-19T09:00:09.000Z', 'msg_t2', M, usage(1, 1, 0, 0, 1))).slice(0, 60)}`)
  }

  // 4. PR : une création échouée, une réussie (gitOperation), un commit fix, test en échec puis commit, gh pr comment, merge.
  {
    const s = IDS.prs
    writeFileSync(
      path.join(DIR, `${s}.jsonl`),
      jsonl([
        prompt(s, '2026-12-20T08:00:00.000Z', 'r1'),
        assistant(s, '2026-12-20T08:00:05.000Z', 'msg_p1', M, usage(10, 100, 1000, 0, 2000), [toolUse('toolu_pr_fail', 'Bash', { command: 'gh pr create --title "feat: essai" --body x' })]),
        toolResult(s, '2026-12-20T08:00:08.000Z', 'toolu_pr_fail', 'pull request create failed: GraphQL: No commits between main and feat/demo', true),
        assistant(s, '2026-12-20T08:01:00.000Z', 'msg_p2', M, usage(10, 100, 0, 0, 3000), [toolUse('toolu_fix1', 'Bash', { command: 'git commit -m "fix(auth): null check token" && git push' })]),
        toolResult(s, '2026-12-20T08:01:03.000Z', 'toolu_fix1', '[feat/demo 1a2b3c4] fix(auth): null check token\n 1 file changed', false, { gitOperation: { commit: { sha: '1a2b3c4d5e6f', kind: 'committed', branch: 'feat/demo' } } }),
        assistant(s, '2026-12-20T08:02:00.000Z', 'msg_p3', M, usage(10, 300, 0, 0, 4000), [toolUse('toolu_pr_ok', 'Bash', { command: "gh pr create --title 'feat: review triage' --body \"$(cat <<'EOF'\ncorps\nEOF\n)\"" })]),
        toolResult(s, '2026-12-20T08:02:06.000Z', 'toolu_pr_ok', 'https://github.com/acme/demo/pull/142', false, { gitOperation: { pr: { number: 142, url: 'https://github.com/acme/demo/pull/142', action: 'created' } } }),
        prompt(s, '2026-12-20T08:10:00.000Z', 'r2'),
        assistant(s, '2026-12-20T08:10:05.000Z', 'msg_p4', M, usage(10, 50, 0, 0, 5000), [toolUse('toolu_test1', 'Bash', { command: 'pnpm test' })]),
        toolResult(s, '2026-12-20T08:10:30.000Z', 'toolu_test1', '1 failed', true),
        assistant(s, '2026-12-20T08:11:00.000Z', 'msg_p5', M, usage(10, 80, 0, 0, 5200), [toolUse('toolu_c2', 'Bash', { command: 'git commit -am "chore: ajuste le test"' })]),
        toolResult(s, '2026-12-20T08:11:02.000Z', 'toolu_c2', '[feat/demo 9f8e7d6] chore: ajuste le test'),
        assistant(s, '2026-12-20T08:12:00.000Z', 'msg_p6', M, usage(10, 80, 0, 0, 5300), [toolUse('toolu_cm', 'Bash', { command: 'gh pr comment 142 --body "Revue : OK"' })]),
        toolResult(s, '2026-12-20T08:12:02.000Z', 'toolu_cm', 'https://github.com/acme/demo/pull/142#issuecomment-1'),
        assistant(s, '2026-12-20T08:13:00.000Z', 'msg_p7', M, usage(10, 80, 0, 0, 5400), [toolUse('toolu_noop', 'Bash', { command: 'git commit -m "fix: rien"' })]),
        toolResult(s, '2026-12-20T08:13:01.000Z', 'toolu_noop', 'On branch feat/demo\nnothing to commit, working tree clean'),
        assistant(s, '2026-12-20T08:14:00.000Z', 'msg_p8', M, usage(10, 80, 0, 0, 5500), [toolUse('toolu_merge', 'Bash', { command: 'gh pr merge 142 --squash' })]),
        toolResult(s, '2026-12-20T08:14:05.000Z', 'toolu_merge', '✓ Squashed and merged pull request #142', false, { gitOperation: { pr: { number: 142, action: 'merged' } } }),
      ]),
    )
  }

  // 5. Session reprise : lignes recopiées d'une autre session (ignorées) + lignes propres.
  {
    const s = IDS.resumed
    writeFileSync(
      path.join(DIR, `${s}.jsonl`),
      jsonl([
        { type: 'derived-from', v: 1, sessionId: s, sessions: [{ type: 'claude_code_session', id: IDS.small, via: 'resume' }] },
        assistant(IDS.small, '2026-12-18T10:00:05.000Z', 'msg_a1', M, usage(10, 100, 1000, 2000, 5000)),
        prompt(s, '2026-12-21T10:00:00.000Z', 'z1'),
        assistant(s, '2026-12-21T10:00:05.000Z', 'msg_z1', 'claude-mystery-9', usage(10, 10, 0, 0, 0)),
        assistant(s, '2026-12-21T10:00:06.000Z', 'msg_z2', M, usage(10, 10, 0, 0, 0)),
      ]),
    )
  }

  // 6. Session vide, 7. sans usage, 8. sans horodatage.
  writeFileSync(path.join(DIR, `${IDS.empty}.jsonl`), '')
  writeFileSync(path.join(DIR, `${IDS.noUsage}.jsonl`), jsonl([prompt(IDS.noUsage, '2026-12-21T11:00:00.000Z', 'n1'), { type: 'last-prompt', sessionId: IDS.noUsage, lastPrompt: 'x' }]))
  writeFileSync(path.join(DIR, `${IDS.noTimestamps}.jsonl`), jsonl([prompt(IDS.noTimestamps, null, 'm1'), assistant(IDS.noTimestamps, null, 'msg_m1', M, usage(1, 2, 0, 0, 3))]))
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  makeFixtures()
  process.stdout.write(`Fixtures écrites dans ${FIXTURE_ROOT}\n`)
}
