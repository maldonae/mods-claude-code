// Lecture en streaming d'un transcript JSONL de Claude Code.
// Ne garde que des compteurs et des métadonnées : jamais le texte des prompts,
// des réponses ni des fichiers. Mémoire : une entrée de compteurs par requête
// (dédupliquée par message.id) et les événements.
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { createInterface } from 'node:readline'

import {
  commitFromGitOp,
  commitSubject,
  gitOperation,
  isFixSubject,
  isGitCommit,
  isIgnoredPr,
  isReviewAgent,
  isReviewComment,
  isReviewSkill,
  isReviewSlash,
  isTestCommand,
  prCreateCount,
  prCreateOutcome,
  prFromGitOp,
  prNumberArg,
  prTitle,
  type PrInfo,
  shellOf,
} from './activity.mts'
import type { ActivityConfig } from './config.mts'
import { usdToMicro } from './money.mts'
import { addUsage, emptyUsage, requestCost, totalTokens, utcDay, type Pricing, type Usage } from './pricing.mts'
import { cleanRef, cleanTitle } from './sanitize.mts'

// Une requête (message assistant dédupliqué) : compteurs, jour UTC du tarif, coût en micro-dollars.
// daySource : « message » (horodatage de la requête), « session_start » (requête sans horodatage :
// jour du début de session, coût approximatif) ou null (aucune date : coût inconnu).
export type PricedRequest = {
  seq: number
  model: string
  day: string | null
  daySource: 'message' | 'session_start' | null
  speed: string | null
  usage: Usage
  costMicro: number | null
  approx: boolean
}

export type TranscriptEvent = {
  type: 'review' | 'pr' | 'fix'
  timestamp: string | null
  ref: string
  title: string | null
  confidence: 'certain' | 'probable'
  reqSeq: number // nombre de requêtes vues avant l'événement (attribution des coûts)
  branch: string | null
  prNumber: number | null
  prUrl: string | null
  commitSha: string | null
}

export type ModelTotals = { usage: Usage; costMicro: number | null; requests: number; approxRequests: number }

// Consommation comptée par Claude Code (cost-state.modelUsage), par modèle, appels hors transcript compris.
// Relevé cumulé pris à un instant : reqSeq requêtes du transcript et les lignes datées jusqu'à asOf le précèdent.
export type ClientModelUsage = { model: string; input: number; output: number; cacheWrite5m: number; cacheWrite1h: number; cacheRead: number; costMicro: number }
export type ClientUsage = { models: ClientModelUsage[]; reqSeq: number; asOf: string | null }

export type ParsedSession = {
  sessionId: string
  filePath: string
  isSubagent: boolean
  parentSessionId: string | null
  agent: { type: string | null; name: string | null; description: string | null } | null
  cwd: string | null
  gitBranch: string | null
  startedAt: string | null
  endedAt: string | null
  turns: number
  byModel: Map<string, ModelTotals>
  unknownModels: Set<string>
  undatedRequests: number
  requests: PricedRequest[]
  events: TranscriptEvent[]
  prUpdates: { number: number; url: string | null; action: string; timestamp: string | null }[]
  commitShas: string[]
  clientCostMicro: number | null
  clientUsage: ClientUsage | null
  lines: number
  warnings: number
  fileSize: number
  fileMtimeMs: number
}

type Json = Record<string, unknown>
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)
const n = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0)
const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null)

// « claude-x-20260101 », « claude-x[1m] » → « claude-x » : même clé des deux côtés de la comparaison.
export const baseModel = (model: string): string => model.replace(/\[1m\]$/, '').replace(/-\d{8}$/, '')

// null si le détail est absent ou si une seule de ses valeurs est invalide : jamais de détail partiel.
export function clientUsageOf(raw: unknown): ClientModelUsage[] | null {
  if (!isObj(raw)) return null
  const count = (v: unknown): number | null => (v === undefined ? 0 : typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null)
  const out = new Map<string, ClientModelUsage>()
  for (const [name, u] of Object.entries(raw)) {
    if (!/^[\w.:@/[\]-]{1,100}$/.test(name) || !isObj(u)) return null
    const input = count(u['inputTokens'])
    const output = count(u['outputTokens'])
    const created = count(u['cacheCreationInputTokens'])
    const w5 = count(u['cacheCreationEphemeral5mInputTokens'])
    const w1h = count(u['cacheCreationEphemeral1hInputTokens'])
    const read = count(u['cacheReadInputTokens'])
    const cost = typeof u['costUSD'] === 'number' ? usdToMicro(u['costUSD']) : null
    if (input === null || output === null || created === null || w5 === null || w1h === null || read === null || cost === null) return null
    const model = baseModel(name)
    const t = out.get(model) ?? { model, input: 0, output: 0, cacheWrite5m: 0, cacheWrite1h: 0, cacheRead: 0, costMicro: 0 }
    t.input += input
    t.output += output
    t.cacheWrite5m += w5 + Math.max(0, created - w5 - w1h) // écriture sans durée précisée : rangée en 5 min
    t.cacheWrite1h += w1h
    t.cacheRead += read
    t.costMicro += cost
    out.set(model, t)
  }
  return out.size > 0 ? [...out.values()] : null
}

export function usageOf(raw: unknown): Usage {
  if (!isObj(raw)) return emptyUsage()
  const created = n(raw['cache_creation_input_tokens'])
  const cc = isObj(raw['cache_creation']) ? raw['cache_creation'] : null
  let w5 = 0
  let w1h = 0
  if (cc) {
    w1h = n(cc['ephemeral_1h_input_tokens'])
    w5 = n(cc['ephemeral_5m_input_tokens'])
  }
  // Écriture sans répartition 5 min / 1 h : tarifée à default_cache_ttl, coût « approximatif ».
  const unknown = Math.max(0, created - w5 - w1h)
  return { input: n(raw['input_tokens']), output: n(raw['output_tokens']), cacheWrite5m: w5, cacheWrite1h: w1h, cacheWriteUnknown: unknown, cacheRead: n(raw['cache_read_input_tokens']) }
}

const maxUsage = (a: Usage, b: Usage): Usage => ({
  input: Math.max(a.input, b.input),
  output: Math.max(a.output, b.output),
  cacheWrite5m: Math.max(a.cacheWrite5m, b.cacheWrite5m),
  cacheWrite1h: Math.max(a.cacheWrite1h, b.cacheWrite1h),
  cacheWriteUnknown: Math.max(a.cacheWriteUnknown, b.cacheWriteUnknown),
  cacheRead: Math.max(a.cacheRead, b.cacheRead),
})

// Tarifie une requête : tarif en vigueur à son jour UTC. Utilisé à l'import et par « reprice ».
export function priceRequest(pricing: Pricing, r: { model: string; day: string | null; daySource: PricedRequest['daySource']; speed: string | null; usage: Usage }): { costMicro: number | null; approx: boolean } {
  if (!r.day) return { costMicro: null, approx: false }
  const c = requestCost(pricing, r.model, r.day, r.usage, r.speed)
  return { costMicro: c.micro, approx: c.approx || r.daySource === 'session_start' }
}

// Agrège les requêtes par modèle.
export function totalsByModel(requests: readonly PricedRequest[]): Map<string, ModelTotals> {
  const out = new Map<string, ModelTotals>()
  for (const r of requests) {
    const t = out.get(r.model) ?? { usage: emptyUsage(), costMicro: 0, requests: 0, approxRequests: 0 }
    t.usage = addUsage(t.usage, r.usage)
    t.costMicro = t.costMicro === null || r.costMicro === null ? null : t.costMicro + r.costMicro
    t.requests++
    if (r.approx) t.approxRequests++
    out.set(r.model, t)
  }
  return out
}

function validTs(v: unknown): string | null {
  if (typeof v !== 'string') return null
  const t = Date.parse(v)
  return Number.isNaN(t) ? null : new Date(t).toISOString()
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.map(c => (isObj(c) && typeof c['text'] === 'string' ? c['text'] : '')).join('\n')
}

// Identité d'un fichier : session principale, ou sous-agent rattaché à sa session parente.
export function identify(filePath: string): { sessionId: string; isSubagent: boolean; parentSessionId: string | null; agentId: string | null } {
  const base = path.basename(filePath).replace(/\.jsonl$/, '')
  const dir = path.basename(path.dirname(filePath))
  if (dir === 'subagents') {
    const parent = path.basename(path.dirname(path.dirname(filePath)))
    return { sessionId: `${parent}:${base}`, isSubagent: true, parentSessionId: parent, agentId: base }
  }
  return { sessionId: base, isSubagent: false, parentSessionId: null, agentId: null }
}

function readAgentMeta(filePath: string): ParsedSession['agent'] {
  const meta = filePath.replace(/\.jsonl$/, '.meta.json')
  if (!existsSync(meta)) return { type: null, name: null, description: null }
  try {
    const o: unknown = JSON.parse(readFileSync(meta, 'utf8'))
    if (!isObj(o)) return { type: null, name: null, description: null }
    return { type: cleanTitle(str(o['agentType']), 80), name: cleanTitle(str(o['name']), 80), description: cleanTitle(str(o['description'])) }
  } catch {
    return { type: null, name: null, description: null }
  }
}

const NOTHING_TO_COMMIT = /nothing (added )?to commit|no changes added to commit/i

// Sha d'un commit lu dans la sortie : « [branche abc1234] sujet » (git commit) ou
// « abc1234 sujet » (git log --oneline), de préférence la ligne dont le sujet correspond.
// Un nom de branche git ne contient jamais « [ » : l'exclure évite une recherche au temps quadratique.
export function commitShaFromOutput(text: string, subject: string | null): string | null {
  const bracket = /\[[^[\]\s]+(?: \([\w -]{1,40}\))? ([0-9a-f]{7,40})\]/.exec(text)
  if (bracket?.[1]) return bracket[1].toLowerCase()
  const lines = [...text.matchAll(/^([0-9a-f]{7,40}) (.+)$/gm)]
  if (lines.length === 0) return null
  const want = (subject ?? '').replace(/^"|"$/g, '').slice(0, 30)
  const hit = want ? lines.find(m => (m[2] ?? '').startsWith(want)) : lines[0]
  return hit?.[1]?.toLowerCase() ?? null
}

type Pending =
  | { kind: 'pr'; title: string | null; creates: number; ts: string | null; seq: number; branch: string | null }
  | { kind: 'reviewComment'; prNumber: number | null; ts: string | null; seq: number; branch: string | null }
  | { kind: 'commit'; subject: string | null; ts: string | null; seq: number; branch: string | null }
  | { kind: 'test' }
  | { kind: 'other'; ts: string | null; seq: number; branch: string | null }

type RawRequest = { seq: number; model: string; ts: string | null; speed: string | null; usage: Usage }

export async function parseTranscript(filePath: string, pricing: Pricing, cfg: ActivityConfig): Promise<ParsedSession> {
  const id = identify(filePath)
  const st = statSync(filePath)
  const expectedSession = id.isSubagent ? id.parentSessionId : id.sessionId
  const out: ParsedSession = {
    sessionId: id.sessionId,
    filePath,
    isSubagent: id.isSubagent,
    parentSessionId: id.parentSessionId,
    agent: id.isSubagent ? readAgentMeta(filePath) : null,
    cwd: null,
    gitBranch: null,
    startedAt: null,
    endedAt: null,
    turns: 0,
    byModel: new Map(),
    unknownModels: new Set(),
    undatedRequests: 0,
    requests: [],
    events: [],
    prUpdates: [],
    commitShas: [],
    clientCostMicro: null,
    clientUsage: null,
    lines: 0,
    warnings: 0,
    fileSize: st.size,
    fileMtimeMs: Math.round(st.mtimeMs),
  }

  const reqs = new Map<string, RawRequest>()
  const pending = new Map<string, Pending>()
  const promptIds = new Set<string>()
  const reviewedTurns = new Set<string>()
  let fallbackTurns = 0
  let turnKey = 'start'
  let reviewSinceCommit = false
  let testFailedSinceCommit = false
  const seqNow = (): number => reqs.size

  const addEvent = (e: Omit<TranscriptEvent, 'reqSeq'> & { reqSeq?: number }): void => {
    out.events.push({ ...e, reqSeq: e.reqSeq ?? seqNow() })
    if (e.type === 'review') reviewSinceCommit = true
  }

  const addReview = (ref: string, title: string | null, ts: string | null, branch: string | null, prNumber: number | null = null): void => {
    // Une revue par tour : /code-review tapé puis son Skill ne comptent qu'une fois.
    if (reviewedTurns.has(turnKey)) return
    reviewedTurns.add(turnKey)
    addEvent({ type: 'review', timestamp: ts, ref, title, confidence: 'certain', branch, prNumber, prUrl: null, commitSha: null })
  }

  const rl = createInterface({ input: createReadStream(filePath, { encoding: 'utf8' }), crlfDelay: Infinity })
  for await (const line of rl) {
    out.lines++
    if (line.trim() === '') continue
    let o: unknown
    try {
      o = JSON.parse(line)
    } catch {
      out.warnings++ // ligne invalide ou tronquée (session interrompue)
      continue
    }
    if (!isObj(o)) {
      out.warnings++
      continue
    }
    const ts = validTs(o['timestamp'])
    if (ts) {
      if (!out.startedAt || ts < out.startedAt) out.startedAt = ts
      if (!out.endedAt || ts > out.endedAt) out.endedAt = ts
    }
    const lineSession = str(o['sessionId'])
    // Ligne recopiée d'une autre session (reprise) : pas comptée deux fois.
    if (lineSession && expectedSession && lineSession !== expectedSession) continue
    if (!out.cwd) out.cwd = str(o['cwd'])
    const rawBranch = str(o['gitBranch'])
    const branch = rawBranch === 'HEAD' ? null : cleanRef(rawBranch)
    if (branch) out.gitBranch = branch
    const type = o['type']

    if (type === 'cost-state') {
      const c = o['totalCostUSD']
      if (typeof c === 'number' && Number.isFinite(c)) out.clientCostMicro = usdToMicro(c)
      const models = clientUsageOf(o['modelUsage'])
      if (models) out.clientUsage = { models, reqSeq: seqNow(), asOf: out.endedAt } // le dernier relevé valide
      continue
    }

    const message = isObj(o['message']) ? o['message'] : null
    if (type === 'assistant' && message) {
      if (isObj(message['usage'])) {
        const model = str(message['model']) ?? 'inconnu'
        const u = usageOf(message['usage'])
        const speed = str((message['usage'] as Json)['speed'])
        const mid = str(message['id'])
        const prev = mid ? reqs.get(mid) : undefined
        if (prev) {
          // Doublon du même message.id : on garde le maximum de chaque compteur (flux partiel), compté une fois.
          prev.usage = maxUsage(prev.usage, u)
          prev.ts ??= ts
          prev.speed ??= speed
        } else if (totalTokens(u) > 0) {
          reqs.set(mid ?? `#${out.lines}`, { seq: reqs.size, model, ts, speed, usage: u })
        }
      }
      const content = Array.isArray(message['content']) ? message['content'] : []
      for (const c of content) {
        if (!isObj(c) || c['type'] !== 'tool_use') continue
        const toolId = str(c['id'])
        const name = str(c['name'])
        const input = isObj(c['input']) ? c['input'] : {}
        if (!toolId || !name) continue
        const shell = shellOf(name)
        if (name === 'Skill') {
          const skill = str(input['skill']) ?? ''
          if (isReviewSkill(cfg, skill)) addReview(`review:${out.sessionId}:${toolId}`, cleanTitle(`skill ${skill}`), ts, out.gitBranch)
        } else if (name === 'Agent' || name === 'Task') {
          const sub = str(input['subagent_type']) ?? ''
          const desc = str(input['description']) ?? ''
          if (isReviewAgent(cfg, sub, desc)) addReview(`review:${out.sessionId}:${toolId}`, cleanTitle(`sous-agent ${sub}${desc ? ` : ${desc}` : ''}`), ts, out.gitBranch)
        } else if (shell) {
          const command = str(input['command']) ?? ''
          const base = { ts, seq: seqNow(), branch: out.gitBranch }
          const creates = prCreateCount(cfg, command, shell)
          if (creates > 0) pending.set(toolId, { kind: 'pr', title: prTitle(command), creates, ...base })
          else if (isReviewComment(cfg, command)) pending.set(toolId, { kind: 'reviewComment', prNumber: prNumberArg(command), ...base })
          else if (isGitCommit(command)) pending.set(toolId, { kind: 'commit', subject: cleanTitle(commitSubject(command, shell)), ...base })
          else if (isTestCommand(cfg, command)) pending.set(toolId, { kind: 'test' })
          else pending.set(toolId, { kind: 'other', ...base })
        }
      }
      continue
    }

    if (type === 'user' && message) {
      const isSide = o['isSidechain'] === true
      const content = message['content']
      const pid = str(o['promptId'])
      const hasToolResult = Array.isArray(content) && content.some(c => isObj(c) && c['type'] === 'tool_result')
      if (!hasToolResult && o['isMeta'] !== true && (id.isSubagent || !isSide)) {
        if (pid) {
          promptIds.add(pid)
          turnKey = pid
        } else if (textOf(content).trim() !== '') {
          fallbackTurns++
          turnKey = str(o['uuid']) ?? `t${fallbackTurns}`
        }
        const text = textOf(content)
        for (const m of text.matchAll(/<command-name>([^<]{1,80})<\/command-name>/g)) {
          const cmd = m[1] ?? ''
          if (isReviewSlash(cfg, cmd)) addReview(`review:${out.sessionId}:${str(o['uuid']) ?? turnKey}`, cleanTitle(`commande ${cmd}`), ts, out.gitBranch)
        }
      }
      if (!Array.isArray(content)) continue
      for (const c of content) {
        if (!isObj(c) || c['type'] !== 'tool_result') continue
        const toolId = str(c['tool_use_id'])
        if (!toolId) continue
        const p = pending.get(toolId)
        if (!p) continue
        pending.delete(toolId)
        const isError = c['is_error'] === true || (isObj(o['toolUseResult']) && o['toolUseResult']['interrupted'] === true)
        const text = textOf(c['content'])
        const op = gitOperation(o['toolUseResult'])
        const opPr = prFromGitOp(op)
        if (opPr && opPr.action === 'merged' && opPr.number !== null) out.prUpdates.push({ number: opPr.number, url: opPr.url, action: 'merged', timestamp: ts })

        if (p.kind === 'test') {
          if (isError) testFailedSinceCommit = true
          continue
        }
        // Le signal « created » de Claude Code ne suffit pas : il l'envoie aussi pour une recherche qui cite « gh pr create ».
        if (p.kind === 'pr') {
          const outcome = prCreateOutcome(cfg, isError, text, op, p.creates)
          if (!outcome.ok || isIgnoredPr(cfg, outcome.pr?.url ?? null)) continue // création échouée ou PR ignorée : pas comptée
          const pr: PrInfo | null = outcome.pr
          const ref = pr?.number != null ? `pr:#${pr.number}` : pr?.url ? `pr:${pr.url}` : `pr:${out.sessionId}:${toolId}`
          addEvent({ type: 'pr', timestamp: p.ts ?? ts, ref, title: p.title ?? (pr?.number != null ? `#${pr.number}` : null), confidence: pr ? 'certain' : 'probable', reqSeq: p.seq, branch: p.branch, prNumber: pr?.number ?? null, prUrl: pr?.url ?? null, commitSha: null })
          continue
        }
        if (p.kind === 'reviewComment') {
          if (isError) continue
          addEvent({ type: 'review', timestamp: p.ts ?? ts, ref: `review:${out.sessionId}:${toolId}`, title: cleanTitle(p.prNumber ? `commentaire de revue sur #${p.prNumber}` : 'commentaire de revue'), confidence: 'certain', reqSeq: p.seq, branch: p.branch, prNumber: p.prNumber, prUrl: null, commitSha: null })
          continue
        }
        if (p.kind === 'commit') {
          if (isError) continue
          const fromOp = commitFromGitOp(op)
          const sha = fromOp?.sha ?? commitShaFromOutput(text, p.subject)
          if (!fromOp && !sha && NOTHING_TO_COMMIT.test(text)) continue // rien n'a été commité
          if (sha) out.commitShas.push(sha)
          const branchName = fromOp?.branch ?? p.branch
          const byPrefix = isFixSubject(cfg, p.subject)
          const byContext = (cfg.fixAfterReview && reviewSinceCommit) || (cfg.fixAfterTestFailure && testFailedSinceCommit)
          if (byPrefix || byContext) {
            addEvent({ type: 'fix', timestamp: p.ts ?? ts, ref: sha ? `commit:${sha.slice(0, 12)}` : `fix:${out.sessionId}:${toolId}`, title: p.subject ? `"${p.subject}"` : null, confidence: 'probable', reqSeq: p.seq, branch: branchName, prNumber: null, prUrl: null, commitSha: sha })
          }
          reviewSinceCommit = false
          testFailedSinceCommit = false
        }
      }
    }
  }

  out.turns = promptIds.size + fallbackTurns
  // Tarification : jour UTC de la requête ; sans horodatage, jour du début de session (approximatif) ;
  // sans aucune date, coût inconnu. Jamais « le tarif le plus récent » par défaut.
  const startDay = utcDay(out.startedAt)
  for (const r of [...reqs.values()].sort((a, b) => a.seq - b.seq)) {
    const own = utcDay(r.ts)
    const day = own ?? startDay
    const daySource: PricedRequest['daySource'] = own ? 'message' : startDay ? 'session_start' : null
    if (!own) out.undatedRequests++
    const base = { seq: r.seq, model: r.model, day, daySource, speed: r.speed, usage: r.usage }
    const priced = priceRequest(pricing, base)
    if (priced.costMicro === null && day) out.unknownModels.add(r.model)
    out.requests.push({ ...base, ...priced })
  }
  out.byModel = totalsByModel(out.requests)
  return out
}
