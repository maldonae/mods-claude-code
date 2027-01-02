// Ingestion idempotente : transcripts → SQLite, puis git et (si activé) la plateforme.
import { existsSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'

import { isIgnoredPr, isReviewAgent } from './activity.mts'
import type { ActivityConfig } from './config.mts'
import { syncPricing, tx, upsertProject, type DB } from './db.mts'
import { readGitCommits } from './git.mts'
import { safeCause, safeName } from './journal.mts'
import { byCodeUnit } from './order.mts'
import { refreshPlatform } from './platform.mts'
import { totalTokens, type Pricing } from './pricing.mts'
import { parseTranscript, priceRequest, type ParsedSession, type PricedRequest } from './transcript.mts'

export type IngestReport = { files: number; ingested: number; skipped: number; warnings: number; unknownModels: Set<string>; errors: string[]; causes: string[] }

export const newReport = (): IngestReport => ({ files: 0, ingested: 0, skipped: 0, warnings: 0, unknownModels: new Set(), errors: [], causes: [] })

// Tous les transcripts sous ~/.claude/projects : sessions puis sous-agents.
export function listTranscripts(root: string): string[] {
  const out: string[] = []
  if (!existsSync(root)) return out
  for (const proj of readdirSync(root, { withFileTypes: true })) {
    if (!proj.isDirectory()) continue
    const pdir = path.join(root, proj.name)
    for (const e of readdirSync(pdir, { withFileTypes: true })) {
      if (e.isFile() && e.name.endsWith('.jsonl')) out.push(path.join(pdir, e.name))
      else if (e.isDirectory()) out.push(...subagentFiles(path.join(pdir, e.name)))
    }
  }
  return out.sort(byCodeUnit) // « X.jsonl » avant « X/subagents/… », donc la session avant ses sous-agents
}

export function subagentFiles(sessionDir: string): string[] {
  const dir = path.join(sessionDir, 'subagents')
  if (!existsSync(dir)) return []
  return readdirSync(dir, { withFileTypes: true })
    .filter(e => e.isFile() && /^agent-[\w-]+\.jsonl$/.test(e.name))
    .map(e => path.join(dir, e.name))
    .sort(byCodeUnit)
}

// Fichiers d'une session : son transcript principal et ceux de ses sous-agents.
export function filesForSession(root: string, sessionId: string, transcriptPath?: string): string[] {
  if (!/^[\w-]+$/.test(sessionId)) throw new Error('identifiant de session invalide')
  let main = transcriptPath && existsSync(transcriptPath) ? transcriptPath : null
  if (!main && existsSync(root)) {
    for (const proj of readdirSync(root, { withFileTypes: true })) {
      if (!proj.isDirectory()) continue
      const candidate = path.join(root, proj.name, `${sessionId}.jsonl`)
      if (existsSync(candidate)) {
        main = candidate
        break
      }
    }
  }
  if (!main) return []
  return [main, ...subagentFiles(path.join(path.dirname(main), sessionId))]
}

// Projet d'un transcript : son cwd, sinon le nom du dossier encodé.
function projectPathOf(s: ParsedSession): string {
  if (s.cwd) return path.resolve(s.cwd)
  const encoded = path.basename(path.dirname(s.isSubagent ? path.dirname(path.dirname(s.filePath)) : s.filePath))
  return `encoded:${encoded}`
}

// Projet de la session parente d'un sous-agent, qui a pu démarrer dans un autre dossier.
// null : session principale, ou parente pas (encore) importée.
function parentProjectId(db: DB, parentSessionId: string | null): number | null {
  if (!parentSessionId) return null
  return (db.prepare('SELECT project_id FROM sessions WHERE session_id = ?').get(parentSessionId) as { project_id: number } | undefined)?.project_id ?? null
}

// Attribution : un événement reçoit les tokens et le coût des requêtes faites depuis l'événement
// précédent de la session (requêtes de rang [précédent, reqSeq[ ). Coût null si une requête de
// l'intervalle n'a pas de tarif ; approx si l'une d'elles est approximative.
export type ReqLite = { tokens: number; costMicro: number | null; approx: boolean }
export type Attributed = { tokens: number; costMicro: number | null; approx: boolean }

export function attribute(events: readonly { reqSeq: number }[], requests: readonly ReqLite[]): Attributed[] {
  const n = requests.length
  const T = [0]
  const C = [0]
  const U = [0]
  const A = [0]
  for (let i = 0; i < n; i++) {
    const r = requests[i] as ReqLite
    T.push((T[i] ?? 0) + r.tokens)
    C.push((C[i] ?? 0) + (r.costMicro ?? 0))
    U.push((U[i] ?? 0) + (r.costMicro === null ? 1 : 0))
    A.push((A[i] ?? 0) + (r.approx ? 1 : 0))
  }
  const order = events.map((e, i) => [Math.max(0, Math.min(n, e.reqSeq)), i] as const).sort((x, y) => x[0] - y[0] || x[1] - y[1])
  const out: Attributed[] = events.map(() => ({ tokens: 0, costMicro: 0, approx: false }))
  let prev = 0
  for (const [seq, i] of order) {
    const at = (arr: number[], k: number): number => arr[k] ?? 0
    out[i] = {
      tokens: at(T, seq) - at(T, prev),
      costMicro: at(U, seq) - at(U, prev) > 0 ? null : at(C, seq) - at(C, prev),
      approx: at(A, seq) - at(A, prev) > 0,
    }
    prev = seq
  }
  return out
}

const reqLite = (r: PricedRequest): ReqLite => ({ tokens: totalTokens(r.usage), costMicro: r.costMicro, approx: r.approx })

// Totaux par modèle d'une session, recalculés depuis ses requêtes (import et reprice).
function rebuildUsage(db: DB, sessionId: string): void {
  db.prepare('DELETE FROM usage_by_model WHERE session_id = ?').run(sessionId)
  db.prepare(
    `INSERT INTO usage_by_model(session_id, model, input_tokens, output_tokens, cache_write_5m, cache_write_1h, cache_write_unknown_ttl, cache_read, cost_micro_usd, requests, approx_requests)
     SELECT session_id, model, SUM(input_tokens), SUM(output_tokens), SUM(cache_write_5m), SUM(cache_write_1h), SUM(cache_write_unknown_ttl), SUM(cache_read),
            CASE WHEN SUM(CASE WHEN cost_micro_usd IS NULL THEN 1 ELSE 0 END) > 0 THEN NULL ELSE SUM(cost_micro_usd) END, COUNT(*), SUM(approx)
     FROM requests WHERE session_id = ? GROUP BY model`,
  ).run(sessionId)
  const unknown = db.prepare("SELECT GROUP_CONCAT(DISTINCT model) AS m FROM requests WHERE session_id = ? AND cost_micro_usd IS NULL AND day IS NOT NULL").get(sessionId) as { m: string | null }
  db.prepare('UPDATE sessions SET unknown_models = ? WHERE session_id = ?').run(unknown.m ? unknown.m.split(',').sort(byCodeUnit).join(',') : null, sessionId)
}

// Remplace le relevé de Claude Code d'une session. Sans relevé dans le transcript, celui de la base est gardé.
export function storeClientUsage(db: DB, s: Pick<ParsedSession, 'sessionId' | 'isSubagent' | 'clientUsage'>): boolean {
  if (s.isSubagent || !s.clientUsage) return false
  db.prepare('DELETE FROM client_usage WHERE session_id = ?').run(s.sessionId)
  const ins = db.prepare(
    `INSERT INTO client_usage(session_id, model, input_tokens, output_tokens, cache_write_5m, cache_write_1h, cache_read, cost_micro_usd, req_seq, as_of)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
  for (const m of s.clientUsage.models) ins.run(s.sessionId, m.model, m.input, m.output, m.cacheWrite5m, m.cacheWrite1h, m.cacheRead, m.costMicro, s.clientUsage.reqSeq, s.clientUsage.asOf)
  return true
}

const prRefs = (s: ParsedSession): Set<string> => new Set(s.events.filter(e => e.type === 'pr').map(e => e.ref))

function deletePr(db: DB, projectId: number, ref: string): void {
  db.prepare("DELETE FROM activity_events WHERE project_id = ? AND type = 'pr' AND ref = ?").run(projectId, ref)
  db.prepare('DELETE FROM pull_requests WHERE project_id = ? AND ref = ?').run(projectId, ref)
}

// Réimport forcé : retire les PR qu'aucune session relue n'annonce plus (motif corrigé, fausse détection).
// Rien n'est retiré si une session du projet a un transcript qui n'a pas été relu. Si un transcript a disparu,
// une PR dont l'état est connu est gardée : cette session a pu la créer.
function prunePrs(db: DB, projectId: number, read: ReadonlySet<string>, announced: ReadonlySet<string>): void {
  const unread = (db.prepare('SELECT session_id, file_path FROM sessions WHERE project_id = ?').all(projectId) as { session_id: string; file_path: string | null }[]).filter(x => !read.has(x.session_id))
  if (unread.some(x => x.file_path !== null && existsSync(x.file_path))) return
  const prs = db.prepare('SELECT ref, state, created_session_id AS owner FROM pull_requests WHERE project_id = ?').all(projectId) as { ref: string; state: string; owner: string | null }[]
  for (const pr of prs) {
    const isKept = announced.has(`${projectId} ${pr.ref}`) || pr.owner === null || !read.has(pr.owner) || (unread.length > 0 && pr.state !== 'unknown')
    if (!isKept) deletePr(db, projectId, pr.ref)
  }
}

// PR que l'utilisateur ignore (pr_create.ignore_urls) : retirées même si leur transcript a disparu.
// Renvoie les projets touchés : le coût des autres PR de la même branche est à recalculer.
function dropIgnoredPrs(db: DB, cfg: ActivityConfig): number[] {
  if (cfg.prIgnore.size === 0) return []
  const prs = db.prepare('SELECT project_id, ref, url FROM pull_requests WHERE url IS NOT NULL').all() as { project_id: number; ref: string; url: string }[]
  const ignored = prs.filter(pr => isIgnoredPr(cfg, pr.url))
  for (const pr of ignored) deletePr(db, pr.project_id, pr.ref)
  return ignored.map(pr => pr.project_id)
}

function store(db: DB, s: ParsedSession): number {
  const projectId = parentProjectId(db, s.parentSessionId) ?? upsertProject(db, projectPathOf(s))
  const duration = s.startedAt && s.endedAt ? Math.round((Date.parse(s.endedAt) - Date.parse(s.startedAt)) / 1000) : null
  const models = [...s.byModel.keys()].filter(m => (s.byModel.get(m)?.requests ?? 0) > 0).sort(byCodeUnit)
  const statusline = db.prepare('SELECT cost_micro_usd FROM statusline_costs WHERE session_id = ?').get(s.sessionId) as { cost_micro_usd: number } | undefined
  db.prepare(
    `INSERT INTO sessions(session_id, project_id, started_at, ended_at, duration_s, turns, models_used, is_subagent, parent_session_id,
       statusline_cost_micro_usd, client_cost_micro_usd, git_branch, agent_type, agent_name, agent_description, unknown_models, undated_requests, warnings, file_path, file_size, file_mtime_ms, ingested_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(session_id) DO UPDATE SET project_id = excluded.project_id, started_at = excluded.started_at, ended_at = excluded.ended_at,
       duration_s = excluded.duration_s, turns = excluded.turns, models_used = excluded.models_used, is_subagent = excluded.is_subagent,
       parent_session_id = excluded.parent_session_id, statusline_cost_micro_usd = COALESCE(excluded.statusline_cost_micro_usd, sessions.statusline_cost_micro_usd),
       client_cost_micro_usd = excluded.client_cost_micro_usd, git_branch = excluded.git_branch, agent_type = excluded.agent_type, agent_name = excluded.agent_name,
       agent_description = excluded.agent_description, unknown_models = excluded.unknown_models, undated_requests = excluded.undated_requests, warnings = excluded.warnings,
       file_path = excluded.file_path, file_size = excluded.file_size, file_mtime_ms = excluded.file_mtime_ms, ingested_at = excluded.ingested_at`,
  ).run(
    s.sessionId,
    projectId,
    s.startedAt,
    s.endedAt,
    duration,
    s.turns,
    models.join(','),
    s.isSubagent ? 1 : 0,
    s.parentSessionId,
    statusline?.cost_micro_usd ?? null,
    s.clientCostMicro,
    s.gitBranch,
    s.agent?.type ?? null,
    s.agent?.name ?? null,
    s.agent?.description ?? null,
    [...s.unknownModels].sort(byCodeUnit).join(',') || null,
    s.undatedRequests,
    s.warnings,
    s.filePath,
    s.fileSize,
    s.fileMtimeMs,
    new Date().toISOString(),
  )

  db.prepare('DELETE FROM requests WHERE session_id = ?').run(s.sessionId)
  const insReq = db.prepare('INSERT INTO requests VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
  for (const r of s.requests) {
    const u = r.usage
    insReq.run(s.sessionId, r.seq, r.model, r.day, r.daySource, r.speed, u.input, u.output, u.cacheWrite5m, u.cacheWrite1h, u.cacheWriteUnknown, u.cacheRead, r.costMicro, r.approx ? 1 : 0)
  }
  rebuildUsage(db, s.sessionId)
  storeClientUsage(db, s)

  db.prepare('DELETE FROM session_commits WHERE session_id = ?').run(s.sessionId)
  const insCommit = db.prepare('INSERT OR IGNORE INTO session_commits VALUES (?, ?)')
  for (const sha of s.commitShas) insCommit.run(s.sessionId, sha)

  // Sous-agent reclassé : rien de lui ne reste dans l'ancien projet.
  if (s.isSubagent) {
    db.prepare('DELETE FROM activity_events WHERE ref = ? AND project_id <> ?').run(`review:${s.sessionId}`, projectId)
    db.prepare('DELETE FROM pull_requests WHERE created_session_id = ? AND project_id <> ?').run(s.sessionId, projectId)
  }

  // Événements : ceux de cette session sont remplacés en bloc (relance = même résultat).
  // Exception : une PR que cette session n'annonce plus. Une autre session, non relue ici, l'annonce peut-être :
  // elle est gardée, et retirée au besoin par prunePrs. Son événement perd tokens et coût : ils reviennent à
  // l'événement suivant de la session. Une PR sans numéro ni URL n'appartient qu'à sa session.
  const announced = prRefs(s)
  db.prepare("DELETE FROM activity_events WHERE session_id = ? AND source = 'transcript' AND (type <> 'pr' OR project_id <> ?)").run(s.sessionId, projectId)
  const oldPrs = db.prepare("SELECT ref FROM activity_events WHERE session_id = ? AND source = 'transcript' AND type = 'pr'").all(s.sessionId) as { ref: string }[]
  // req_seq vide : reprice ne lui rend pas de coût.
  const dropCost = db.prepare(
    `UPDATE activity_events SET own_tokens = 0, own_cost_micro_usd = 0, own_cost_approx = 0, tokens_attributed = 0, cost_attributed_micro_usd = 0, cost_approx = 0, req_seq = NULL
     WHERE project_id = ? AND type = 'pr' AND ref = ?`,
  )
  for (const { ref } of oldPrs) {
    if (announced.has(ref)) db.prepare("DELETE FROM activity_events WHERE project_id = ? AND type = 'pr' AND ref = ?").run(projectId, ref)
    else if (ref.startsWith(`pr:${s.sessionId}:`)) deletePr(db, projectId, ref)
    else dropCost.run(projectId, ref)
  }
  const costs = attribute(s.events, s.requests.map(reqLite))
  const insEvent = db.prepare(
    `INSERT INTO activity_events(session_id, project_id, type, timestamp, ref, title, source, confidence, tokens_attributed, cost_attributed_micro_usd, own_tokens, own_cost_micro_usd, own_cost_approx, cost_approx, req_seq, branch, pr_number, commit_sha)
     VALUES (?, ?, ?, ?, ?, ?, 'transcript', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(project_id, type, ref) DO UPDATE SET session_id = excluded.session_id, timestamp = excluded.timestamp, title = COALESCE(excluded.title, activity_events.title),
       source = 'transcript', confidence = excluded.confidence, own_tokens = excluded.own_tokens, own_cost_micro_usd = excluded.own_cost_micro_usd,
       tokens_attributed = excluded.tokens_attributed, cost_attributed_micro_usd = excluded.cost_attributed_micro_usd, own_cost_approx = excluded.own_cost_approx, cost_approx = excluded.cost_approx, req_seq = excluded.req_seq,
       branch = excluded.branch, pr_number = COALESCE(excluded.pr_number, activity_events.pr_number), commit_sha = COALESCE(excluded.commit_sha, activity_events.commit_sha)`,
  )
  s.events.forEach((e, i) => {
    const c = costs[i] ?? { tokens: 0, costMicro: null, approx: false }
    insEvent.run(s.sessionId, projectId, e.type, e.timestamp, e.ref, e.title, e.confidence, c.tokens, c.costMicro, c.tokens, c.costMicro, c.approx ? 1 : 0, c.approx ? 1 : 0, e.reqSeq, e.branch, e.prNumber, e.commitSha)
    if (e.type === 'pr') {
      db.prepare(
        `INSERT INTO pull_requests(project_id, ref, number, url, title, branch, created_session_id, created_at, state)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'unknown')
         ON CONFLICT(project_id, ref) DO UPDATE SET number = COALESCE(excluded.number, number), url = COALESCE(excluded.url, url),
           title = COALESCE(excluded.title, title), branch = COALESCE(excluded.branch, branch), created_session_id = excluded.created_session_id,
           created_at = excluded.created_at`,
      ).run(projectId, e.ref, e.prNumber, e.prUrl, e.title, e.branch, s.sessionId, e.timestamp)
    }
  })
  for (const u of s.prUpdates) {
    db.prepare("UPDATE pull_requests SET state = 'merged', merged_at = COALESCE(merged_at, ?) WHERE project_id = ? AND number = ?").run(u.timestamp, projectId, u.number)
  }
  return projectId
}

export async function ingestFiles(db: DB, files: readonly string[], pricing: Pricing, cfg: ActivityConfig, opts: { force?: boolean } = {}): Promise<{ report: IngestReport; projects: Set<number> }> {
  const report = newReport()
  const projects = new Set<number>()
  const read = new Set<string>()
  const announced = new Set<string>() // « projet ref » des PR annoncées par les sessions relues
  for (const id of tx(db, () => dropIgnoredPrs(db, cfg))) projects.add(id) // avant la lecture : une vraie PR de même numéro peut alors reprendre sa place
  const known = db.prepare('SELECT file_size, file_mtime_ms, project_id, parent_session_id FROM sessions WHERE file_path = ?')
  for (const file of files) {
    report.files++
    try {
      const st = statSync(file)
      const prev = known.get(file) as { file_size: number; file_mtime_ms: number; project_id: number; parent_session_id: string | null } | undefined
      // Fichier inchangé depuis le dernier import : rien à refaire, sauf sous-agent classé hors du projet de sa session parente.
      const misfiled = prev !== undefined && (parentProjectId(db, prev.parent_session_id) ?? prev.project_id) !== prev.project_id
      if (!opts.force && prev && !misfiled && prev.file_size === st.size && prev.file_mtime_ms === Math.round(st.mtimeMs)) {
        report.skipped++
        continue
      }
      const parsed = await parseTranscript(file, pricing, cfg)
      report.warnings += parsed.warnings
      for (const m of parsed.unknownModels) report.unknownModels.add(m)
      const projectId = tx(db, () => store(db, parsed))
      projects.add(projectId)
      read.add(parsed.sessionId)
      for (const ref of prRefs(parsed)) announced.add(`${projectId} ${ref}`)
      report.ingested++
    } catch (e) {
      report.errors.push(`${path.basename(file)} : ${e instanceof Error ? e.message : String(e)}`)
      report.causes.push(`${safeName(path.basename(file))} : ${safeCause(e)}`) // version journalisable, sans contenu
    }
  }
  if (opts.force) tx(db, () => projects.forEach(id => prunePrs(db, id, read, announced)))
  return { report, projects }
}

// Recalcule ce qui dépend de plusieurs sessions : coût des sous-agents de revue, PR.
export function recomputeProject(db: DB, projectId: number, cfg: ActivityConfig): void {
  tx(db, () => {
    db.prepare("UPDATE activity_events SET tokens_attributed = own_tokens, cost_attributed_micro_usd = own_cost_micro_usd, cost_approx = own_cost_approx WHERE project_id = ? AND source = 'transcript'").run(projectId)
    db.prepare("DELETE FROM activity_events WHERE project_id = ? AND source = 'transcript' AND ref LIKE 'review:%:agent-%' AND session_id IN (SELECT session_id FROM sessions WHERE is_subagent = 0)").run(projectId)

    // Un sous-agent de revue verse ses tokens à la revue de sa session parente qui l'a lancé (la dernière avant son début).
    const subs = db
      .prepare(
        `SELECT s.session_id, s.parent_session_id, s.started_at, s.agent_type, s.agent_name, s.agent_description,
                COALESCE(SUM(u.input_tokens + u.output_tokens + u.cache_write_5m + u.cache_write_1h + u.cache_write_unknown_ttl + u.cache_read), 0) AS tokens,
                SUM(u.cost_micro_usd) AS cost, SUM(CASE WHEN u.cost_micro_usd IS NULL THEN 1 ELSE 0 END) AS unknown, COALESCE(SUM(u.approx_requests), 0) AS approx
         FROM sessions s LEFT JOIN usage_by_model u ON u.session_id = s.session_id
         WHERE s.project_id = ? AND s.is_subagent = 1 GROUP BY s.session_id ORDER BY s.started_at`,
      )
      .all(projectId) as { session_id: string; parent_session_id: string; started_at: string | null; agent_type: string | null; agent_name: string | null; agent_description: string | null; tokens: number; cost: number | null; unknown: number; approx: number }[]
    const findReview = db.prepare(
      "SELECT id FROM activity_events WHERE session_id = ? AND type = 'review' AND (timestamp IS NULL OR ? IS NULL OR timestamp <= ?) ORDER BY timestamp DESC LIMIT 1",
    )
    for (const sub of subs) {
      if (!isReviewAgent(cfg, sub.agent_name ?? undefined, sub.agent_type ?? undefined, sub.agent_description ?? undefined)) continue
      const cost = sub.unknown > 0 ? null : (sub.cost ?? 0)
      let target = findReview.get(sub.parent_session_id, sub.started_at, sub.started_at) as { id: number } | undefined
      if (!target) {
        // La session parente n'a pas d'événement de revue visible (lancement indirect) : le sous-agent en crée un.
        db.prepare(
          `INSERT INTO activity_events(session_id, project_id, type, timestamp, ref, title, source, confidence, own_tokens, own_cost_micro_usd, tokens_attributed, cost_attributed_micro_usd)
           VALUES (?, ?, 'review', ?, ?, ?, 'transcript', 'certain', 0, 0, 0, 0) ON CONFLICT(project_id, type, ref) DO NOTHING`,
        ).run(sub.parent_session_id, projectId, sub.started_at, `review:${sub.session_id}`, `sous-agent ${sub.agent_name ?? sub.agent_type ?? ''}`.trim())
        target = db.prepare("SELECT id FROM activity_events WHERE project_id = ? AND type = 'review' AND ref = ?").get(projectId, `review:${sub.session_id}`) as { id: number } | undefined
      }
      if (!target) continue
      db.prepare(
        'UPDATE activity_events SET tokens_attributed = tokens_attributed + ?, cost_attributed_micro_usd = CASE WHEN cost_attributed_micro_usd IS NULL OR ? IS NULL THEN NULL ELSE cost_attributed_micro_usd + ? END, cost_approx = MAX(cost_approx, ?) WHERE id = ?',
      ).run(sub.tokens, cost, cost, sub.approx > 0 ? 1 : 0, target.id)
    }

    // PR : événements liés = même numéro, ou même branche (hors branche par défaut).
    const prs = db.prepare('SELECT ref, number, branch FROM pull_requests WHERE project_id = ?').all(projectId) as { ref: string; number: number | null; branch: string | null }[]
    for (const pr of prs) {
      const branch = pr.branch && !/^(main|master|develop|trunk|HEAD)$/.test(pr.branch) ? pr.branch : null
      const row = db
        .prepare(
          `SELECT SUM(CASE WHEN type = 'review' THEN 1 ELSE 0 END) AS reviews, SUM(CASE WHEN type = 'fix' THEN 1 ELSE 0 END) AS fixes,
                  SUM(cost_attributed_micro_usd) AS cost, SUM(CASE WHEN cost_attributed_micro_usd IS NULL AND source = 'transcript' THEN 1 ELSE 0 END) AS unknown
           FROM activity_events WHERE project_id = ? AND (ref = ? OR (pr_number IS NOT NULL AND pr_number = ?) OR (? IS NOT NULL AND branch = ?))`,
        )
        .get(projectId, pr.ref, pr.number, branch, branch) as { reviews: number | null; fixes: number | null; cost: number | null; unknown: number | null }
      db.prepare('UPDATE pull_requests SET reviews_count = ?, fixes_count = ?, cost_micro_usd = ? WHERE project_id = ? AND ref = ?').run(
        row.reviews ?? 0,
        row.fixes ?? 0,
        (row.unknown ?? 0) > 0 ? null : (row.cost ?? 0),
        projectId,
        pr.ref,
      )
    }
  })
}

// Commits git attribués à Claude (trailer) : corrections hors transcript, rattachées à une session par l'horodatage.
export function ingestGit(db: DB, projectId: number, cfg: ActivityConfig): { commits: number; fixes: number; error: string | null; missing: boolean } {
  const project = db.prepare('SELECT path FROM projects WHERE id = ?').get(projectId) as { path: string } | undefined
  if (!project || project.path.startsWith('encoded:') || !existsSync(project.path)) return { commits: 0, fixes: 0, error: null, missing: false }
  const range = db.prepare('SELECT MIN(started_at) AS since FROM sessions WHERE project_id = ?').get(projectId) as { since: string | null }
  const read = readGitCommits(project.path, range.since, cfg)
  if (read.error) return { commits: 0, fixes: 0, error: read.error, missing: read.missing }
  const windowMs = cfg.sessionWindowMinutes * 60_000
  const sessions = db
    .prepare('SELECT session_id, started_at, ended_at, git_branch FROM sessions WHERE project_id = ? AND is_subagent = 0 AND started_at IS NOT NULL')
    .all(projectId) as { session_id: string; started_at: string; ended_at: string | null; git_branch: string | null }[]
  const seenSha = db.prepare('SELECT 1 FROM session_commits sc JOIN sessions s ON s.session_id = sc.session_id WHERE s.project_id = ? AND (sc.sha = ? OR ? LIKE sc.sha || \'%\') LIMIT 1')
  const sameFix = db.prepare("SELECT 1 FROM activity_events WHERE project_id = ? AND type = 'fix' AND title = ? AND timestamp IS NOT NULL AND ABS(julianday(timestamp) - julianday(?)) * 86400000 <= ? LIMIT 1")
  let fixes = 0
  tx(db, () => {
    db.prepare("DELETE FROM activity_events WHERE project_id = ? AND source = 'git'").run(projectId)
    for (const c of read.commits) {
      const t = Date.parse(c.authoredAt)
      // Session la plus proche contenant l'horodatage (fenêtre configurable), à branche égale de préférence.
      const candidates = sessions.filter(s => t >= Date.parse(s.started_at) - windowMs && t <= Date.parse(s.ended_at ?? s.started_at) + windowMs)
      const session = candidates.find(s => s.git_branch && c.branches.includes(s.git_branch)) ?? candidates[0] ?? null
      db.prepare('INSERT INTO git_commits VALUES (?, ?, ?, ?, ?) ON CONFLICT(project_id, sha) DO UPDATE SET session_id = excluded.session_id, is_claude = excluded.is_claude').run(
        projectId,
        c.sha,
        c.authoredAt,
        session?.session_id ?? null,
        c.isClaude ? 1 : 0,
      )
      if (!c.isFix || !c.isClaude) continue
      if (seenSha.get(projectId, c.sha, c.sha)) continue // déjà vu dans un transcript
      if (sameFix.get(projectId, `"${c.subject}"`, c.authoredAt, windowMs)) continue // même commit réécrit (rebase)
      db.prepare(
        `INSERT INTO activity_events(session_id, project_id, type, timestamp, ref, title, source, confidence, branch, commit_sha)
         VALUES (?, ?, 'fix', ?, ?, ?, 'git', 'probable', ?, ?) ON CONFLICT(project_id, type, ref) DO NOTHING`,
      ).run(session?.session_id ?? null, projectId, c.authoredAt, `commit:${c.sha.slice(0, 12)}`, `"${c.subject}"`, c.branches[0] ?? null, c.sha)
      fixes++
    }
  })
  return { commits: read.commits.length, fixes, error: null, missing: false }
}

export function ingestPlatform(db: DB, projectId: number, cfg: ActivityConfig): string | null {
  if (!cfg.platformEnabled) return null
  const project = db.prepare('SELECT path FROM projects WHERE id = ?').get(projectId) as { path: string } | undefined
  if (!project || !existsSync(project.path)) return null
  return refreshPlatform(db, projectId, project.path, cfg)
}

// ── reprice ──────────────────────────────────────────────────────────────────
// Recalcule les coûts à partir des tokens stockés, requête par requête, avec le fichier de tarifs
// actuel : tarif en vigueur au jour UTC de la requête (effective_from). sinceDay (AAAA-MM-JJ, UTC)
// limite aux requêtes de ce jour ou après. dryRun : rien n'est écrit.
export type RepriceReport = { requests: number; changed: number; sessions: number; beforeMicro: number; afterMicro: number; unknownBefore: number; unknownAfter: number; projects: Set<number> }

type ReqRow = {
  session_id: string
  seq: number
  model: string
  day: string | null
  day_source: 'message' | 'session_start' | null
  speed: string | null
  input_tokens: number
  output_tokens: number
  cache_write_5m: number
  cache_write_1h: number
  cache_write_unknown_ttl: number
  cache_read: number
  cost_micro_usd: number | null
  approx: number
  project_id: number
}

export function reprice(db: DB, pricing: Pricing, cfg: ActivityConfig, opts: { sinceDay?: string | null; dryRun: boolean }): RepriceReport {
  const since = opts.sinceDay ?? null
  const rows = db
    .prepare(
      `SELECT r.*, s.project_id FROM requests r JOIN sessions s ON s.session_id = r.session_id
       WHERE ? IS NULL OR r.day >= ? ORDER BY r.session_id, r.seq`,
    )
    .all(since, since) as ReqRow[]
  const report: RepriceReport = { requests: rows.length, changed: 0, sessions: 0, beforeMicro: 0, afterMicro: 0, unknownBefore: 0, unknownAfter: 0, projects: new Set() }
  const updates: [number | null, number, string, number][] = []
  const sessions = new Set<string>()
  for (const r of rows) {
    const usage = { input: r.input_tokens, output: r.output_tokens, cacheWrite5m: r.cache_write_5m, cacheWrite1h: r.cache_write_1h, cacheWriteUnknown: r.cache_write_unknown_ttl, cacheRead: r.cache_read }
    const next = priceRequest(pricing, { model: r.model, day: r.day, daySource: r.day_source, speed: r.speed, usage })
    report.beforeMicro += r.cost_micro_usd ?? 0
    report.afterMicro += next.costMicro ?? 0
    if (r.cost_micro_usd === null) report.unknownBefore++
    if (next.costMicro === null) report.unknownAfter++
    if (next.costMicro !== r.cost_micro_usd || (next.approx ? 1 : 0) !== r.approx) {
      report.changed++
      updates.push([next.costMicro, next.approx ? 1 : 0, r.session_id, r.seq])
      sessions.add(r.session_id)
      report.projects.add(r.project_id)
    }
  }
  report.sessions = sessions.size
  if (opts.dryRun || updates.length === 0) return report

  syncPricing(db, pricing)
  tx(db, () => {
    const upd = db.prepare('UPDATE requests SET cost_micro_usd = ?, approx = ? WHERE session_id = ? AND seq = ?')
    for (const u of updates) upd.run(...u)
    const reqs = db.prepare('SELECT input_tokens + output_tokens + cache_write_5m + cache_write_1h + cache_write_unknown_ttl + cache_read AS tokens, cost_micro_usd, approx FROM requests WHERE session_id = ? ORDER BY seq')
    const evs = db.prepare("SELECT id, req_seq FROM activity_events WHERE session_id = ? AND source = 'transcript' AND req_seq IS NOT NULL")
    const updEv = db.prepare('UPDATE activity_events SET own_tokens = ?, own_cost_micro_usd = ?, own_cost_approx = ? WHERE id = ?')
    for (const sid of sessions) {
      rebuildUsage(db, sid)
      const lite = (reqs.all(sid) as { tokens: number; cost_micro_usd: number | null; approx: number }[]).map(r => ({ tokens: r.tokens, costMicro: r.cost_micro_usd, approx: r.approx === 1 }))
      const events = (evs.all(sid) as { id: number; req_seq: number }[]).map(e => ({ id: e.id, reqSeq: e.req_seq }))
      attribute(events, lite).forEach((a, i) => {
        const e = events[i]
        if (e) updEv.run(a.tokens, a.costMicro, a.approx ? 1 : 0, e.id)
      })
    }
  })
  for (const pid of report.projects) recomputeProject(db, pid, cfg)
  return report
}
