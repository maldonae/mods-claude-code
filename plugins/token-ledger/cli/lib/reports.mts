// Requêtes et rendus texte des commandes session, list, project, activity, prs, export, pricing.
// Montants : micro-dollars (entiers) ; « ≈ » signale un coût approximatif.
import path from 'node:path'

import type { DB } from './db.mts'
import { APPROX_NOTE, DISCLAIMER, fmtCost, fmtDate, fmtDuration, fmtTime, fmtTokens, fmtUsd, shortId, table, withDisclaimer } from './format.mts'
import { fmtRate } from './money.mts'
import { findPrice, type Pricing } from './pricing.mts'
import { baseModel } from './transcript.mts'

type Totals = { input: number; output: number; w5: number; w1h: number; wUnknown: number; read: number; cost: number | null; approx: boolean; tokens: number }

type SessionRow = {
  session_id: string
  project_id: number
  started_at: string | null
  ended_at: string | null
  duration_s: number | null
  turns: number
  models_used: string | null
  statusline_cost_micro_usd: number | null
  client_cost_micro_usd: number | null
  unknown_models: string | null
  undated_requests: number
  warnings: number
  git_branch: string | null
}

type EventRow = {
  session_id: string | null
  type: string
  timestamp: string | null
  ref: string
  title: string | null
  source: string
  confidence: string
  tokens_attributed: number
  cost_attributed_micro_usd: number | null
  cost_approx: number
  pr_number: number | null
}

const TOKENS = 'input_tokens + output_tokens + cache_write_5m + cache_write_1h + cache_write_unknown_ttl + cache_read'

const TOTALS_SQL = `SELECT COALESCE(SUM(input_tokens), 0) AS input, COALESCE(SUM(output_tokens), 0) AS output, COALESCE(SUM(cache_write_5m), 0) AS w5,
  COALESCE(SUM(cache_write_1h), 0) AS w1h, COALESCE(SUM(cache_write_unknown_ttl), 0) AS wu, COALESCE(SUM(cache_read), 0) AS read, SUM(cost_micro_usd) AS cost,
  SUM(CASE WHEN cost_micro_usd IS NULL THEN 1 ELSE 0 END) AS unknown, COALESCE(SUM(approx_requests), 0) AS approx FROM usage_by_model`

function totals(db: DB, where: string, ...params: (string | number)[]): Totals {
  const r = db.prepare(`${TOTALS_SQL} WHERE ${where}`).get(...params) as { input: number; output: number; w5: number; w1h: number; wu: number; read: number; cost: number | null; unknown: number | null; approx: number }
  return {
    input: r.input,
    output: r.output,
    w5: r.w5,
    w1h: r.w1h,
    wUnknown: r.wu,
    read: r.read,
    cost: (r.unknown ?? 0) > 0 ? null : (r.cost ?? 0),
    approx: r.approx > 0,
    tokens: r.input + r.output + r.w5 + r.w1h + r.wu + r.read,
  }
}

const SESSION_AND_SUBS = 'session_id IN (SELECT session_id FROM sessions WHERE session_id = ? OR parent_session_id = ?)'

export function resolveSession(db: DB, idOrPrefix: string | null, cwd: string): SessionRow | null {
  if (idOrPrefix) {
    const rows = db.prepare("SELECT * FROM sessions WHERE is_subagent = 0 AND session_id LIKE ? ESCAPE '\\' ORDER BY started_at DESC LIMIT 2").all(`${idOrPrefix.replace(/[\\%_]/g, '\\$&')}%`) as SessionRow[]
    if (rows.length > 1 && rows[0]?.session_id !== idOrPrefix) throw new Error(`préfixe ambigu « ${idOrPrefix} »`)
    return rows[0] ?? null
  }
  const project = resolveProject(db, cwd)
  if (!project) return null
  return (db.prepare('SELECT * FROM sessions WHERE project_id = ? AND is_subagent = 0 ORDER BY COALESCE(ended_at, started_at) DESC LIMIT 1').get(project.id) as SessionRow | undefined) ?? null
}

export function resolveProject(db: DB, arg: string): { id: number; path: string; name: string } | null {
  const abs = path.resolve(arg)
  const exact = db.prepare('SELECT * FROM projects WHERE path = ? COLLATE NOCASE').get(abs) as { id: number; path: string; name: string } | undefined
  if (exact) return exact
  // Sous-dossier d'un projet connu : le projet le plus profond qui le contient.
  const all = db.prepare('SELECT * FROM projects').all() as { id: number; path: string; name: string }[]
  const containing = all.filter(p => abs.toLowerCase().startsWith(p.path.toLowerCase() + path.sep)).sort((a, b) => b.path.length - a.path.length)[0]
  if (containing) return containing
  const byName = all.filter(p => p.name.toLowerCase() === arg.toLowerCase())
  return byName.length === 1 ? (byName[0] ?? null) : null
}

function activityLine(e: EventRow): string {
  const title = e.title ?? e.ref
  return `    ${fmtTime(e.timestamp)} ${e.type.padEnd(7)} ${title.length > 48 ? `${title.slice(0, 47)}…` : title.padEnd(48)} ${e.confidence.padEnd(8)} ${fmtCost(e.cost_attributed_micro_usd, e.cost_approx === 1)}`
}

function activitySummary(events: readonly EventRow[]): string {
  const reviews = events.filter(e => e.type === 'review').length
  const prs = events.filter(e => e.type === 'pr')
  const fixes = events.filter(e => e.type === 'fix').length
  const prRefs = prs.map(p => (p.pr_number ? `#${p.pr_number}` : null)).filter(Boolean)
  return `${reviews} review${reviews > 1 ? 's' : ''}, ${prs.length} PR${prRefs.length ? ` (${prRefs.join(', ')})` : ''}, ${fixes} correction${fixes > 1 ? 's' : ''}`
}

// Écart avec la référence de Claude Code (statusline ou cost-state), montants en micro-dollars.
function costGap(ours: number | null, ref: number | null): string {
  if (ref === null || ours === null) return ''
  const gap = ref === 0 ? 0 : ((ours - ref) / ref) * 100 // pourcentage affiché, jamais stocké
  return ` (référence Claude Code ${fmtUsd(ref)}, écart ${gap >= 0 ? '+' : ''}${gap.toFixed(1)} %)`
}

// Écart entre le transcript et le relevé de Claude Code, par modèle et par poste, au moment du relevé :
// les requêtes et sous-agents postérieurs (session reprise ou en cours) sont exclus.
// Valeurs « relevé − transcript » ; écritures de cache sans durée rangées en 5 min des deux côtés.
export type UsageGap = { input: number; output: number; w5: number; w1h: number; read: number; costMicro: number | null }
type UsageSums = { model: string; input: number; output: number; w5: number; w1h: number; read: number; cost: number | null; unknown: number }

// oursMicro : coût du transcript jusqu'au relevé (null si une requête n'a pas de tarif) ; later : requêtes qui suivent.
export type ClientGap = { models: Map<string, UsageGap>; costMicro: number | null; refMicro: number; oursMicro: number | null; asOf: string | null; later: number }

export function clientGap(db: DB, sessionId: string): ClientGap | null {
  const ref = db
    .prepare('SELECT model, input_tokens AS input, output_tokens AS output, cache_write_5m AS w5, cache_write_1h AS w1h, cache_read AS read, cost_micro_usd AS cost, 0 AS unknown, req_seq, as_of FROM client_usage WHERE session_id = ?')
    .all(sessionId) as (UsageSums & { req_seq: number; as_of: string | null })[]
  const at = ref[0]
  if (!at) return null
  const ours = db
    .prepare(
      `SELECT r.model, SUM(r.input_tokens) AS input, SUM(r.output_tokens) AS output, SUM(r.cache_write_5m + r.cache_write_unknown_ttl) AS w5, SUM(r.cache_write_1h) AS w1h,
         SUM(r.cache_read) AS read, SUM(r.cost_micro_usd) AS cost, SUM(CASE WHEN r.cost_micro_usd IS NULL THEN 1 ELSE 0 END) AS unknown
       FROM requests r JOIN sessions s ON s.session_id = r.session_id
       WHERE (s.session_id = ? AND r.seq < ?) OR (s.parent_session_id = ? AND (? IS NULL OR s.started_at IS NULL OR s.started_at <= ?)) GROUP BY r.model`,
    )
    .all(sessionId, at.req_seq, sessionId, at.as_of, at.as_of) as UsageSums[]
  const later = (db.prepare('SELECT COUNT(*) AS n FROM requests WHERE session_id = ? AND seq >= ?').get(sessionId, at.req_seq) as { n: number }).n
  const models = new Map<string, UsageGap>()
  const add = (u: UsageSums, sign: 1 | -1): void => {
    const g = models.get(baseModel(u.model)) ?? { input: 0, output: 0, w5: 0, w1h: 0, read: 0, costMicro: 0 }
    g.input += sign * u.input
    g.output += sign * u.output
    g.w5 += sign * u.w5
    g.w1h += sign * u.w1h
    g.read += sign * u.read
    g.costMicro = g.costMicro === null || u.unknown > 0 ? null : g.costMicro + sign * (u.cost ?? 0)
    models.set(baseModel(u.model), g)
  }
  for (const u of ref) add(u, 1)
  for (const u of ours) add(u, -1)
  const sum = (rows: readonly UsageSums[]): number => rows.reduce((a, u) => a + (u.cost ?? 0), 0)
  const refMicro = sum(ref)
  const oursMicro = ours.some(u => u.unknown > 0) ? null : sum(ours)
  return { models, costMicro: oursMicro === null ? null : refMicro - oursMicro, refMicro, oursMicro, asOf: at.as_of, later }
}

// Appels comptés par Claude Code mais absents du transcript : affichés à part, jamais ajoutés au total.
function outsideLine(gap: ClientGap | null): string[] {
  if (!gap) return []
  const label = '  Hors transcript     : '
  if (gap.costMicro === null) return [`${label}non calculable (modèle sans tarif)`]
  if (gap.costMicro < -10_000) return [`${label}non calculable (relevé de Claude Code inférieur au transcript)`]
  const when = gap.later > 0 ? ` au dernier relevé de Claude Code, ${gap.later} requête(s) plus tôt` : ''
  return [`${label}~${fmtUsd(Math.max(0, gap.costMicro))}${when} (non inclus dans le coût estimé)`]
}

// Session reprise après le relevé de Claude Code : le total actuel n'est pas comparable à ce relevé.
// L'écart porte alors sur le coût du transcript jusqu'au relevé. null : rien ne suit le relevé.
function gapAtReading(gap: ClientGap | null): string | null {
  if (!gap || gap.later === 0) return null
  const until = gap.asOf ? `jusqu’au relevé du ${fmtDate(gap.asOf)} ${fmtTime(gap.asOf)}` : 'jusqu’au dernier relevé'
  if (gap.oursMicro === null) return ` (référence Claude Code ${fmtUsd(gap.refMicro)} ${until} ; écart non calculable : modèle sans tarif)`
  const pct = gap.refMicro === 0 ? 0 : ((gap.oursMicro - gap.refMicro) / gap.refMicro) * 100
  return ` (${until} : ${fmtUsd(gap.oursMicro)}, référence Claude Code ${fmtUsd(gap.refMicro)}, écart ${pct >= 0 ? '+' : ''}${pct.toFixed(1)} %)`
}

export function renderSession(db: DB, s: SessionRow, opts: { subagents?: boolean } = {}): string {
  const t = totals(db, SESSION_AND_SUBS, s.session_id, s.session_id)
  const subs = db.prepare('SELECT session_id, agent_name, agent_type, agent_description FROM sessions WHERE parent_session_id = ? ORDER BY started_at').all(s.session_id) as { session_id: string; agent_name: string | null; agent_type: string | null; agent_description: string | null }[]
  const models = db
    .prepare(`SELECT model, SUM(cost_micro_usd) AS cost, SUM(CASE WHEN cost_micro_usd IS NULL THEN 1 ELSE 0 END) AS unknown, SUM(approx_requests) AS approx, SUM(${TOKENS}) AS tokens FROM usage_by_model WHERE ${SESSION_AND_SUBS} GROUP BY model ORDER BY tokens DESC`)
    .all(s.session_id, s.session_id) as { model: string; cost: number | null; unknown: number; approx: number; tokens: number }[]
  const events = db.prepare('SELECT * FROM activity_events WHERE session_id = ? ORDER BY timestamp, id').all(s.session_id) as EventRow[]
  const ref = s.statusline_cost_micro_usd ?? s.client_cost_micro_usd
  const gap = clientGap(db, s.session_id)
  const compared = (s.statusline_cost_micro_usd === null ? gapAtReading(gap) : null) ?? costGap(t.cost, ref)
  const split = t.w1h > 0 || t.wUnknown > 0 ? ` (5 min ${fmtTokens(t.w5)}, 1 h ${fmtTokens(t.w1h)}${t.wUnknown > 0 ? `, durée non précisée ${fmtTokens(t.wUnknown)}` : ''})` : ''
  const lines = [
    `Session ${shortId(s.session_id)} | ${fmtDate(s.started_at)} | ${fmtDuration(s.duration_s)} | ${s.turns} tour${s.turns > 1 ? 's' : ''}${s.git_branch ? ` | ${s.git_branch}` : ''}`,
    `  Entrée (non cachée) : ${fmtTokens(t.input)}`,
    `  Écriture cache      : ${fmtTokens(t.w5 + t.w1h + t.wUnknown)}${split}`,
    `  Lecture cache       : ${fmtTokens(t.read)}`,
    `  Sortie              : ${fmtTokens(t.output)}`,
    `  Moyenne             : ${s.turns > 0 ? `${fmtTokens(t.tokens / s.turns)} tok/tour` : '—'}`,
    `  Coût estimé         : ${fmtCost(t.cost, t.approx)}${t.approx ? ' (approximatif)' : ''}${compared}`,
    ...outsideLine(gap),
    `  Modèles             : ${models.map(m => `${m.model} ${m.unknown > 0 ? 'inconnu' : fmtCost(m.cost, m.approx > 0)}`).join(' · ') || '—'}`,
  ]
  if (subs.length) {
    const st = totals(db, 'session_id IN (SELECT session_id FROM sessions WHERE parent_session_id = ?)', s.session_id)
    lines.push(`  Sous-agents         : ${subs.length} (inclus : ${fmtTokens(st.tokens)}, ${fmtCost(st.cost, st.approx)})`)
    if (opts.subagents) {
      for (const sub of subs) {
        const one = totals(db, 'session_id = ?', sub.session_id)
        lines.push(`    ${(sub.agent_name ?? sub.agent_type ?? 'agent').slice(0, 24).padEnd(24)} ${fmtTokens(one.tokens).padStart(7)} ${fmtCost(one.cost, one.approx).padStart(9)}  ${sub.agent_description ?? ''}`.trimEnd())
      }
    }
  }
  lines.push(`  Activité            : ${activitySummary(events)}`)
  for (const e of events) lines.push(activityLine(e))
  if (s.unknown_models) lines.push(`  ⚠ Modèles sans tarif : ${s.unknown_models} (coût inconnu, voir « token-ledger pricing --check »)`)
  if (s.undated_requests > 0) lines.push(`  ⚠ ${s.undated_requests} requête(s) sans horodatage : tarif du jour de début de session (approximatif), ou inconnu sans aucune date`)
  if (s.warnings > 0) lines.push(`  ⚠ ${s.warnings} ligne(s) illisible(s) ignorée(s) dans le transcript`)
  if (t.approx || events.some(e => e.cost_approx === 1)) lines.push('', APPROX_NOTE)
  lines.push('', DISCLAIMER)
  return lines.join('\n')
}

export type ListOpts = { projectId?: number; since?: string; sort?: 'cost' | 'date' | 'tokens'; limit?: number }

// Liste vide : base vide, projet sans session, ou période sans session.
function emptyList(db: DB, opts: ListOpts): string {
  const count = (where: string, ...params: (string | number)[]): number =>
    (db.prepare(`SELECT COUNT(*) AS n FROM sessions WHERE is_subagent = 0${where}`).get(...params) as { n: number }).n
  const total = count('')
  if (total === 0) return 'Aucune session enregistrée. Lancez « token-ledger ingest --all ».'
  if (opts.projectId === undefined) return `Aucune session sur cette période. ${total} session(s) dans la base : élargissez --since.`
  const { path: dir } = db.prepare('SELECT path FROM projects WHERE id = ?').get(opts.projectId) as { path: string }
  const own = count(' AND project_id = ?', opts.projectId)
  if (own > 0) return `Aucune session sur cette période pour ce projet (${dir}). ${own} session(s) en dehors : élargissez --since.`
  return `Aucune session pour ce projet (${dir}). ${total} session(s) existent dans la base : utilisez « /ledger-history --all-projects », ou « token-ledger list --project <chemin> » pour un autre dossier.`
}

export function renderList(db: DB, opts: ListOpts): string {
  const where = ['s.is_subagent = 0']
  const params: (string | number)[] = []
  if (opts.projectId !== undefined) {
    where.push('s.project_id = ?')
    params.push(opts.projectId)
  }
  if (opts.since) {
    where.push('s.started_at >= ?')
    params.push(opts.since)
  }
  const family = 'u.session_id IN (SELECT session_id FROM sessions x WHERE x.session_id = s.session_id OR x.parent_session_id = s.session_id)'
  const rows = db
    .prepare(
      `SELECT s.session_id, s.started_at, s.duration_s, s.turns, p.name AS project,
         (SELECT COALESCE(SUM(${TOKENS}), 0) FROM usage_by_model u WHERE ${family}) AS tokens,
         (SELECT SUM(cost_micro_usd) FROM usage_by_model u WHERE ${family}) AS cost,
         (SELECT COUNT(*) FROM usage_by_model u WHERE u.cost_micro_usd IS NULL AND ${family}) AS unknown,
         (SELECT COALESCE(SUM(approx_requests), 0) FROM usage_by_model u WHERE ${family}) AS approx,
         (SELECT COUNT(*) FROM activity_events e WHERE e.session_id = s.session_id) AS events
       FROM sessions s JOIN projects p ON p.id = s.project_id WHERE ${where.join(' AND ')}`,
    )
    .all(...params) as { session_id: string; started_at: string | null; duration_s: number | null; turns: number; project: string; tokens: number; cost: number | null; unknown: number; approx: number; events: number }[]
  const sort = opts.sort ?? 'date'
  rows.sort((a, b) => (sort === 'cost' ? (b.cost ?? 0) - (a.cost ?? 0) : sort === 'tokens' ? b.tokens - a.tokens : (b.started_at ?? '').localeCompare(a.started_at ?? '')))
  const shown = opts.limit ? rows.slice(0, opts.limit) : rows
  if (shown.length === 0) return withDisclaimer(emptyList(db, opts))
  const body = table(
    ['Session', 'Date', 'Projet', 'Durée', 'Tours', 'Tokens', 'Tok/tour', 'Coût', 'Évén.'],
    shown.map(r => [
      shortId(r.session_id),
      `${fmtDate(r.started_at)} ${fmtTime(r.started_at)}`,
      r.project.length > 22 ? `${r.project.slice(0, 21)}…` : r.project,
      fmtDuration(r.duration_s),
      String(r.turns),
      fmtTokens(r.tokens),
      r.turns > 0 ? fmtTokens(r.tokens / r.turns) : '—',
      r.unknown > 0 ? 'inconnu' : fmtCost(r.cost ?? 0, r.approx > 0),
      String(r.events),
    ]),
    ['l', 'l', 'l', 'r', 'r', 'r', 'r', 'r', 'r'],
  )
  const total = rows.reduce((acc, r) => acc + (r.cost ?? 0), 0)
  const approx = rows.some(r => r.approx > 0)
  return `${body}\n\n${rows.length} session(s), total ${fmtCost(total, approx)}${rows.some(r => r.unknown > 0) ? ' (hors modèles sans tarif)' : ''}${shown.length < rows.length ? ` — ${shown.length} affichée(s)` : ''}${approx ? `\n${APPROX_NOTE}` : ''}\n${DISCLAIMER}`
}

export function renderProject(db: DB, project: { id: number; path: string; name: string }): string {
  const t = totals(db, 'session_id IN (SELECT session_id FROM sessions WHERE project_id = ?)', project.id)
  const n = db.prepare('SELECT COUNT(*) AS main, (SELECT COUNT(*) FROM sessions WHERE project_id = ? AND is_subagent = 1) AS subs, MIN(started_at) AS first, MAX(ended_at) AS last FROM sessions WHERE project_id = ? AND is_subagent = 0').get(project.id, project.id) as { main: number; subs: number; first: string | null; last: string | null }
  const count = (type: string): number => (db.prepare('SELECT COUNT(*) AS c FROM activity_events WHERE project_id = ? AND type = ?').get(project.id, type) as { c: number }).c
  const reviews = count('review')
  const fixes = count('fix')
  const prStates = db.prepare('SELECT state, COUNT(*) AS c FROM pull_requests WHERE project_id = ? GROUP BY state').all(project.id) as { state: string; c: number }[]
  const prs = prStates.reduce((a, r) => a + r.c, 0)
  const st = (s: string): number => prStates.find(r => r.state === s)?.c ?? 0
  const claudeCommits = (db.prepare('SELECT COUNT(*) AS c FROM git_commits WHERE project_id = ? AND is_claude = 1').get(project.id) as { c: number }).c
  const costOf = (type: string): number | null => {
    const r = db.prepare("SELECT SUM(cost_attributed_micro_usd) AS c, SUM(CASE WHEN cost_attributed_micro_usd IS NULL AND source = 'transcript' THEN 1 ELSE 0 END) AS u FROM activity_events WHERE project_id = ? AND type = ?").get(project.id, type) as { c: number | null; u: number | null }
    return (r.u ?? 0) > 0 ? null : (r.c ?? 0)
  }
  const prCost = (db.prepare('SELECT SUM(cost_micro_usd) AS c FROM pull_requests WHERE project_id = ?').get(project.id) as { c: number | null }).c
  // Moyenne d'affichage (arrondie au micro-dollar, jamais stockée).
  const avg = (total: number | null, k: number): string => (k > 0 && total !== null ? fmtUsd(Math.round(total / k)) : '—')

  const models = db
    .prepare(
      `SELECT model, SUM(${TOKENS}) AS tokens, SUM(cost_micro_usd) AS cost, SUM(CASE WHEN cost_micro_usd IS NULL THEN 1 ELSE 0 END) AS unknown, SUM(approx_requests) AS approx
       FROM usage_by_model WHERE session_id IN (SELECT session_id FROM sessions WHERE project_id = ?) GROUP BY model ORDER BY tokens DESC`,
    )
    .all(project.id) as { model: string; tokens: number; cost: number | null; unknown: number; approx: number }[]
  const days = db
    .prepare(
      `SELECT substr(s.started_at, 1, 10) AS day, COUNT(DISTINCT CASE WHEN s.is_subagent = 0 THEN s.session_id END) AS sessions,
         SUM(u.input_tokens + u.output_tokens + u.cache_write_5m + u.cache_write_1h + u.cache_write_unknown_ttl + u.cache_read) AS tokens,
         SUM(u.cost_micro_usd) AS cost, SUM(u.approx_requests) AS approx
       FROM sessions s JOIN usage_by_model u ON u.session_id = s.session_id WHERE s.project_id = ? GROUP BY day ORDER BY day`,
    )
    .all(project.id) as { day: string | null; sessions: number; tokens: number; cost: number | null; approx: number }[]

  const lines = [
    `Projet : ${project.name} (${project.path})`,
    `  ${n.main} session${n.main > 1 ? 's' : ''} (+${n.subs} sous-agent${n.subs > 1 ? 's' : ''}) | ${fmtDate(n.first)} → ${fmtDate(n.last)}`,
    `  Total ${fmtCost(t.cost, t.approx)} | entrée ${fmtTokens(t.input)} | sortie ${fmtTokens(t.output)} | cache écrit ${fmtTokens(t.w5 + t.w1h + t.wUnknown)} | cache lu ${fmtTokens(t.read)}`,
    `  Code reviews : ${reviews} | PR créées : ${prs} (${st('merged')} mergée${st('merged') > 1 ? 's' : ''}, ${st('open')} ouverte${st('open') > 1 ? 's' : ''}, ${st('closed')} fermée${st('closed') > 1 ? 's' : ''}${st('unknown') ? `, ${st('unknown')} état inconnu` : ''}) | Corrections : ${fixes}${claudeCommits ? ` | Commits Claude (git) : ${claudeCommits}` : ''}`,
    `  Coût moyen par PR : ${avg(prCost, prs)} | par review : ${avg(costOf('review'), reviews)} | par correction : ${avg(costOf('fix'), fixes)} | corrections par PR : ${prs > 0 ? (fixes / prs).toFixed(1) : '—'}`,
    '',
    'Par modèle',
    table(['Modèle', 'Tokens', 'Coût'], models.map(m => [m.model, fmtTokens(m.tokens), m.unknown > 0 ? 'inconnu' : fmtCost(m.cost, m.approx > 0)]), ['l', 'r', 'r']),
    '',
    'Par jour',
    table(['Jour', 'Sessions', 'Tokens', 'Coût'], days.map(d => [d.day ?? '—', String(d.sessions), fmtTokens(d.tokens), fmtCost(d.cost, d.approx > 0)]), ['l', 'r', 'r', 'r']),
    '',
    ...(t.approx ? [APPROX_NOTE] : []),
    DISCLAIMER,
  ]
  // Coût inconnu : modèle sans tarif à la date de la requête, ou requête sans aucune date.
  const inProject = 'session_id IN (SELECT session_id FROM sessions WHERE project_id = ?)'
  const noPrice = db.prepare(`SELECT DISTINCT model FROM requests WHERE ${inProject} AND cost_micro_usd IS NULL AND day IS NOT NULL ORDER BY model`).all(project.id) as { model: string }[]
  const undated = (db.prepare(`SELECT COUNT(*) AS n FROM requests WHERE ${inProject} AND day IS NULL`).get(project.id) as { n: number }).n
  const warnings = [
    ...(noPrice.length ? [`  ⚠ Modèles sans tarif : ${noPrice.map(m => m.model).join(', ')} → total incomplet`] : []),
    ...(undated ? [`  ⚠ ${undated} requête(s) sans aucune date : coût inconnu → total incomplet`] : []),
  ]
  lines.splice(5, 0, ...warnings)
  return lines.join('\n')
}

export type ActivityOpts = { projectId?: number; since?: string; type?: 'review' | 'pr' | 'fix'; bySession?: boolean }

const ATTRIBUTION_NOTE = 'Coût d’un événement = tokens consommés depuis l’événement précédent de la session (approximatif).'

export function renderActivity(db: DB, opts: ActivityOpts): string {
  const where = ['1 = 1']
  const params: (string | number)[] = []
  if (opts.projectId !== undefined) {
    where.push('e.project_id = ?')
    params.push(opts.projectId)
  }
  if (opts.since) {
    where.push('e.timestamp >= ?')
    params.push(opts.since)
  }
  if (opts.type) {
    where.push('e.type = ?')
    params.push(opts.type)
  }
  const rows = db.prepare(`SELECT e.*, p.name AS project FROM activity_events e JOIN projects p ON p.id = e.project_id WHERE ${where.join(' AND ')} ORDER BY e.timestamp, e.id`).all(...params) as (EventRow & { project: string })[]
  if (rows.length === 0) return withDisclaimer('Aucun événement d’activité.')
  if (opts.bySession) {
    const groups = new Map<string, EventRow[]>()
    for (const r of rows) groups.set(r.session_id ?? '(hors session)', [...(groups.get(r.session_id ?? '(hors session)') ?? []), r])
    const out: string[] = []
    for (const [sid, evs] of groups) {
      out.push(`Session ${shortId(sid)} | ${fmtDate(evs[0]?.timestamp)} | ${activitySummary(evs)}`)
      for (const e of evs) out.push(activityLine(e))
    }
    return withDisclaimer(`${out.join('\n')}\n\n${ATTRIBUTION_NOTE}`)
  }
  const body = table(
    ['Date', 'Heure', 'Type', 'Titre', 'Source', 'Confiance', 'Tokens', 'Coût', 'Session'],
    rows.map(r => [fmtDate(r.timestamp), fmtTime(r.timestamp), r.type, (r.title ?? r.ref).slice(0, 50), r.source, r.confidence, fmtTokens(r.tokens_attributed), fmtCost(r.cost_attributed_micro_usd, r.cost_approx === 1), r.session_id ? shortId(r.session_id) : '—']),
    ['l', 'l', 'l', 'l', 'l', 'l', 'r', 'r', 'l'],
  )
  return withDisclaimer(`${body}\n\n${ATTRIBUTION_NOTE}`)
}

export function renderPrs(db: DB, opts: { projectId?: number; state?: string }): string {
  const where = ['1 = 1']
  const params: (string | number)[] = []
  if (opts.projectId !== undefined) {
    where.push('pr.project_id = ?')
    params.push(opts.projectId)
  }
  if (opts.state) {
    where.push('pr.state = ?')
    params.push(opts.state)
  }
  const rows = db
    .prepare(
      `SELECT pr.*, p.name AS project,
         (SELECT GROUP_CONCAT(DISTINCT substr(e.session_id, 1, 8)) FROM activity_events e WHERE e.project_id = pr.project_id AND e.session_id IS NOT NULL
            AND (e.ref = pr.ref OR e.pr_number = pr.number OR (pr.branch IS NOT NULL AND pr.branch NOT IN ('main', 'master') AND e.branch = pr.branch))) AS sessions
       FROM pull_requests pr JOIN projects p ON p.id = pr.project_id WHERE ${where.join(' AND ')} ORDER BY pr.created_at`,
    )
    .all(...params) as { number: number | null; title: string | null; state: string; branch: string | null; project: string; reviews_count: number; fixes_count: number; cost_micro_usd: number | null; created_at: string | null; merged_at: string | null; sessions: string | null; platform_reviews: number | null }[]
  if (rows.length === 0) return withDisclaimer('Aucune PR enregistrée.')
  const STATE: Record<string, string> = { open: 'ouverte', merged: 'mergée', closed: 'fermée', unknown: 'inconnu' }
  return `${table(
    ['PR', 'Titre', 'Projet', 'État', 'Créée', 'Sessions', 'Reviews', 'Corr.', 'Coût'],
    rows.map(r => [
      r.number ? `#${r.number}` : '—',
      (r.title ?? '').slice(0, 40),
      r.project.slice(0, 20),
      STATE[r.state] ?? r.state,
      fmtDate(r.created_at),
      r.sessions ?? '—',
      r.platform_reviews !== null ? `${r.reviews_count} (+${r.platform_reviews} reçues)` : String(r.reviews_count),
      String(r.fixes_count),
      fmtUsd(r.cost_micro_usd),
    ]),
    ['l', 'l', 'l', 'l', 'l', 'l', 'r', 'r', 'r'],
  )}\n\nCoût d’une PR = somme des coûts attribués aux événements liés (approximatif).\n${DISCLAIMER}`
}

export function renderPricing(db: DB, pricing: Pricing, file: string, check: boolean): string {
  const prices = pricing.entries
  const option = (p: Pricing['entries'][number]): string =>
    [
      p.longContext ? `> ${fmtTokens(p.longContext.aboveTokens)} tok : $${fmtRate(p.longContext.rates.input)}/$${fmtRate(p.longContext.rates.output)}` : '',
      p.fast ? `rapide${p.fast.input !== undefined ? ` $${fmtRate(p.fast.input)}` : ''}${p.fast.output !== undefined ? `/$${fmtRate(p.fast.output)}` : ''}` : '',
    ]
      .filter(Boolean)
      .join(', ')
  const lines = [
    `Tarifs : ${file}`,
    `Relevés le : ${pricing.checkedOn ?? 'non précisé (checked_on absent du fichier)'}${pricing.source ? ` — source : ${pricing.source}` : ''}`,
    table(
      ['Modèle', 'Depuis (UTC)', 'Entrée', 'Sortie', 'Cache 5 min', 'Cache 1 h', 'Cache lu', 'Option'],
      prices.map(p => [p.model, p.effectiveFrom, `$${fmtRate(p.rates.input)}`, `$${fmtRate(p.rates.output)}`, `$${fmtRate(p.rates.cacheWrite5m)}`, `$${fmtRate(p.rates.cacheWrite1h)}`, `$${fmtRate(p.rates.cacheRead)}`, option(p)]),
      ['l', 'l', 'r', 'r', 'r', 'r', 'r', 'l'],
    ),
    '($ par million de tokens, lus en décimal exact)',
    `Écriture de cache sans répartition 5 min / 1 h : tarif ${pricing.defaultCacheTtl === '1h' ? '1 h' : '5 min'} (default_cache_ttl), coût marqué approximatif.`,
  ]
  if (check) {
    // Chaque couple (modèle, jour UTC) rencontré doit avoir un tarif en vigueur ce jour-là.
    const used = db.prepare('SELECT model, day, COUNT(*) AS n FROM requests WHERE day IS NOT NULL GROUP BY model, day').all() as { model: string; day: string; n: number }[]
    const missing = new Map<string, { first: string; n: number }>()
    for (const u of used) {
      if (findPrice(prices, u.model, u.day)) continue
      const m = missing.get(u.model) ?? { first: u.day, n: 0 }
      m.n += u.n
      if (u.day < m.first) m.first = u.day
      missing.set(u.model, m)
    }
    const undated = (db.prepare('SELECT COUNT(*) AS n FROM requests WHERE day IS NULL').get() as { n: number }).n
    lines.push(
      '',
      missing.size
        ? `⚠ Modèles sans tarif à la date des requêtes (${missing.size}) :\n${[...missing].map(([model, m]) => `  - ${model} (${m.n} requête(s), dès ${m.first})`).join('\n')}\nAjoutez-les au fichier puis lancez « token-ledger reprice ».`
        : '✓ Tous les modèles rencontrés ont un tarif à la date de leurs requêtes.',
    )
    if (undated) lines.push(`⚠ ${undated} requête(s) sans aucune date (ni horodatage ni début de session) : coût inconnu.`)
  }
  lines.push('', DISCLAIMER)
  return lines.join('\n')
}

// Export complet : sessions, consommation par modèle, événements, PR. Aucun contenu de conversation.
export const EXPORT_UNITS = 'Montants en micro-dollars (entiers, colonnes *_micro_usd) : 1 $ = 1 000 000.'

export function exportData(db: DB): Record<string, Record<string, unknown>[]> {
  return {
    projects: db.prepare('SELECT * FROM projects ORDER BY id').all() as Record<string, unknown>[],
    sessions: db.prepare('SELECT session_id, project_id, started_at, ended_at, duration_s, turns, models_used, is_subagent, parent_session_id, statusline_cost_micro_usd, client_cost_micro_usd, git_branch, agent_type, agent_name, unknown_models, undated_requests FROM sessions ORDER BY started_at').all() as Record<string, unknown>[],
    usage_by_model: db.prepare('SELECT * FROM usage_by_model ORDER BY session_id, model').all() as Record<string, unknown>[],
    client_usage: db.prepare('SELECT * FROM client_usage ORDER BY session_id, model').all() as Record<string, unknown>[],
    activity_events: db.prepare('SELECT session_id, project_id, type, timestamp, ref, title, source, confidence, tokens_attributed, cost_attributed_micro_usd, cost_approx, branch, pr_number, commit_sha FROM activity_events ORDER BY timestamp, id').all() as Record<string, unknown>[],
    pull_requests: db.prepare('SELECT * FROM pull_requests ORDER BY created_at').all() as Record<string, unknown>[],
  }
}

// CSV : une section par table ; les cellules commençant par = + - @ sont neutralisées (injection de formules).
export function toCsv(data: Record<string, Record<string, unknown>[]>): string {
  const cell = (v: unknown): string => {
    if (v === null || v === undefined) return ''
    let s = String(v)
    if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`
    return /[",\n\r;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }
  const parts: string[] = [`# ${DISCLAIMER}`, `# ${EXPORT_UNITS}`, '']
  for (const [name, rows] of Object.entries(data)) {
    const cols = rows[0] ? Object.keys(rows[0]) : []
    parts.push(`# ${name}`, cols.join(','), ...rows.map(r => cols.map(c => cell(r[c])).join(',')), '')
  }
  return parts.join('\n')
}

export function toMarkdown(data: Record<string, Record<string, unknown>[]>): string {
  const esc = (v: unknown): string => (v === null || v === undefined ? '' : String(v).replace(/\|/g, '\\|').replace(/\n/g, ' '))
  const parts = ['# Token Ledger — export', '', `> ${DISCLAIMER}`, '', `> ${EXPORT_UNITS}`, '']
  for (const [name, rows] of Object.entries(data)) {
    parts.push(`## ${name} (${rows.length})`, '')
    const cols = rows[0] ? Object.keys(rows[0]) : []
    if (cols.length) parts.push(`| ${cols.join(' | ')} |`, `| ${cols.map(() => '---').join(' | ')} |`, ...rows.map(r => `| ${cols.map(c => esc(r[c])).join(' | ')} |`))
    parts.push('')
  }
  return parts.join('\n')
}
