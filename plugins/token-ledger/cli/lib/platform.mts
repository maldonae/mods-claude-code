// Enrichissement optionnel des PR via gh ou glab (désactivé par défaut).
// gh/glab absent, non authentifié ou en échec : on continue, l'état reste « unknown ».
import type { ActivityConfig } from './config.mts'
import type { DB } from './db.mts'
import { execProgram, ProgramNotFoundError, type Exec } from './program.mts'

type PrState = { state: 'open' | 'merged' | 'closed' | 'unknown'; mergedAt: string | null; reviews: number | null }

function run(exec: Exec, cmd: string, args: string[], cwd: string, missing: Set<string>): string | null {
  try {
    return String(exec(cmd, args, { cwd, encoding: 'utf8', timeout: 15_000, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }))
  } catch (e) {
    if (e instanceof ProgramNotFoundError) missing.add(e.program)
    return null
  }
}

export function parseGhPr(raw: string): PrState | null {
  try {
    const o = JSON.parse(raw) as { state?: unknown; mergedAt?: unknown; reviews?: unknown }
    const s = typeof o.state === 'string' ? o.state.toLowerCase() : ''
    const state = s === 'open' ? 'open' : s === 'merged' ? 'merged' : s === 'closed' ? 'closed' : 'unknown'
    return { state, mergedAt: typeof o.mergedAt === 'string' && o.mergedAt !== '' ? o.mergedAt : null, reviews: Array.isArray(o.reviews) ? o.reviews.length : null }
  } catch {
    return null
  }
}

export function parseGlabMr(raw: string): PrState | null {
  try {
    const o = JSON.parse(raw) as { state?: unknown; merged_at?: unknown }
    const s = typeof o.state === 'string' ? o.state.toLowerCase() : ''
    const state = s === 'opened' ? 'open' : s === 'merged' ? 'merged' : s === 'closed' ? 'closed' : 'unknown'
    return { state, mergedAt: typeof o.merged_at === 'string' ? o.merged_at : null, reviews: null }
  } catch {
    return null
  }
}

export function refreshPlatform(db: DB, projectId: number, repo: string, cfg: ActivityConfig, exec: Exec = execProgram): string | null {
  const prs = db.prepare('SELECT ref, number, url FROM pull_requests WHERE project_id = ? AND number IS NOT NULL').all(projectId) as { ref: string; number: number; url: string | null }[]
  if (prs.length === 0) return null
  let failures = 0
  const missing = new Set<string>()
  for (const pr of prs) {
    const useGlab = cfg.platformTool === 'glab' || (cfg.platformTool === 'auto' && (pr.url ?? '').includes('/-/merge_requests/'))
    const num = String(Math.trunc(pr.number))
    const raw = useGlab ? run(exec, 'glab', ['mr', 'view', num, '--output', 'json'], repo, missing) : run(exec, 'gh', ['pr', 'view', num, '--json', 'state,mergedAt,reviews'], repo, missing)
    const st = raw === null ? null : useGlab ? parseGlabMr(raw) : parseGhPr(raw)
    if (!st) {
      failures++
      continue
    }
    db.prepare('UPDATE pull_requests SET state = ?, merged_at = COALESCE(?, merged_at), platform_reviews = COALESCE(?, platform_reviews) WHERE project_id = ? AND ref = ?').run(
      st.state,
      st.mergedAt,
      st.reviews,
      projectId,
      pr.ref,
    )
  }
  if (missing.size > 0) return `${[...missing].join(' et ')} introuvable dans le PATH : ${failures} PR non vérifiée(s)`
  return failures > 0 ? `${failures} PR non vérifiée(s) : gh/glab absent, non authentifié ou en échec` : null
}
