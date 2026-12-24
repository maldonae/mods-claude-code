// Base SQLite locale (node:sqlite, intégré à Node ≥ 22.13).
// Montants : entiers en micro-dollars (colonnes *_micro_usd). Tarifs : µ$ par million de tokens.
// Permissions : 600 / dossier 700 (Unix) ; sous Windows, ACL du dossier fermée aux autres comptes (icacls).
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { ledgerHome } from './config.mts'
import { appendLog } from './log.mts'
import type { Pricing } from './pricing.mts'
import { execProgram } from './program.mts'

export type DB = DatabaseSync

export const SCHEMA_VERSION = '3'
// Versions reprises sans perte : la version 3 ajoute seulement la table client_usage.
const UPGRADABLE = new Set(['2'])

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS projects (
  id INTEGER PRIMARY KEY,
  path TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  session_id TEXT PRIMARY KEY,
  project_id INTEGER NOT NULL REFERENCES projects(id),
  started_at TEXT,
  ended_at TEXT,
  duration_s INTEGER,
  turns INTEGER NOT NULL DEFAULT 0,
  models_used TEXT,
  is_subagent INTEGER NOT NULL DEFAULT 0,
  parent_session_id TEXT,
  statusline_cost_micro_usd INTEGER,
  client_cost_micro_usd INTEGER,
  git_branch TEXT,
  agent_type TEXT,
  agent_name TEXT,
  agent_description TEXT,
  unknown_models TEXT,
  undated_requests INTEGER NOT NULL DEFAULT 0,
  warnings INTEGER NOT NULL DEFAULT 0,
  file_path TEXT,
  file_size INTEGER,
  file_mtime_ms INTEGER,
  ingested_at TEXT
);
CREATE INDEX IF NOT EXISTS sessions_project ON sessions(project_id);
CREATE INDEX IF NOT EXISTS sessions_parent ON sessions(parent_session_id);
CREATE TABLE IF NOT EXISTS usage_by_model (
  session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE,
  model TEXT NOT NULL,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cache_write_5m INTEGER NOT NULL DEFAULT 0,
  cache_write_1h INTEGER NOT NULL DEFAULT 0,
  cache_write_unknown_ttl INTEGER NOT NULL DEFAULT 0,
  cache_read INTEGER NOT NULL DEFAULT 0,
  cost_micro_usd INTEGER,
  requests INTEGER NOT NULL DEFAULT 0,
  approx_requests INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (session_id, model)
);
CREATE TABLE IF NOT EXISTS requests (
  session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  model TEXT NOT NULL,
  day TEXT,
  day_source TEXT CHECK (day_source IN ('message', 'session_start')),
  speed TEXT,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cache_write_5m INTEGER NOT NULL DEFAULT 0,
  cache_write_1h INTEGER NOT NULL DEFAULT 0,
  cache_write_unknown_ttl INTEGER NOT NULL DEFAULT 0,
  cache_read INTEGER NOT NULL DEFAULT 0,
  cost_micro_usd INTEGER,
  approx INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (session_id, seq)
);
CREATE INDEX IF NOT EXISTS requests_day ON requests(day);
CREATE TABLE IF NOT EXISTS pricing (
  model TEXT NOT NULL,
  variant TEXT NOT NULL DEFAULT 'standard' CHECK (variant IN ('standard', 'fast', 'long_context')),
  input_per_mtok_micro_usd INTEGER NOT NULL,
  output_per_mtok_micro_usd INTEGER NOT NULL,
  cache_write_5m_per_mtok_micro_usd INTEGER NOT NULL,
  cache_write_1h_per_mtok_micro_usd INTEGER NOT NULL,
  cache_read_per_mtok_micro_usd INTEGER NOT NULL,
  above_tokens INTEGER,
  effective_from TEXT NOT NULL,
  PRIMARY KEY (model, effective_from, variant)
);
CREATE TABLE IF NOT EXISTS activity_events (
  id INTEGER PRIMARY KEY,
  session_id TEXT,
  project_id INTEGER NOT NULL REFERENCES projects(id),
  type TEXT NOT NULL CHECK (type IN ('review', 'pr', 'fix')),
  timestamp TEXT,
  ref TEXT NOT NULL,
  title TEXT,
  source TEXT NOT NULL CHECK (source IN ('transcript', 'git', 'platform')),
  confidence TEXT NOT NULL CHECK (confidence IN ('certain', 'probable')),
  tokens_attributed INTEGER NOT NULL DEFAULT 0,
  cost_attributed_micro_usd INTEGER,
  own_tokens INTEGER NOT NULL DEFAULT 0,
  own_cost_micro_usd INTEGER,
  own_cost_approx INTEGER NOT NULL DEFAULT 0,
  cost_approx INTEGER NOT NULL DEFAULT 0,
  req_seq INTEGER,
  branch TEXT,
  pr_number INTEGER,
  commit_sha TEXT,
  UNIQUE (project_id, type, ref)
);
CREATE INDEX IF NOT EXISTS events_session ON activity_events(session_id);
CREATE TABLE IF NOT EXISTS pull_requests (
  project_id INTEGER NOT NULL REFERENCES projects(id),
  ref TEXT NOT NULL,
  number INTEGER,
  url TEXT,
  title TEXT,
  branch TEXT,
  created_session_id TEXT,
  created_at TEXT,
  state TEXT NOT NULL DEFAULT 'unknown' CHECK (state IN ('open', 'merged', 'closed', 'unknown')),
  merged_at TEXT,
  reviews_count INTEGER NOT NULL DEFAULT 0,
  fixes_count INTEGER NOT NULL DEFAULT 0,
  cost_micro_usd INTEGER,
  platform_reviews INTEGER,
  PRIMARY KEY (project_id, ref)
);
CREATE TABLE IF NOT EXISTS session_commits (
  session_id TEXT NOT NULL,
  sha TEXT NOT NULL,
  PRIMARY KEY (session_id, sha)
);
CREATE TABLE IF NOT EXISTS git_commits (
  project_id INTEGER NOT NULL REFERENCES projects(id),
  sha TEXT NOT NULL,
  authored_at TEXT,
  session_id TEXT,
  is_claude INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (project_id, sha)
);
CREATE TABLE IF NOT EXISTS client_usage (
  session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE,
  model TEXT NOT NULL,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cache_write_5m INTEGER NOT NULL DEFAULT 0,
  cache_write_1h INTEGER NOT NULL DEFAULT 0,
  cache_read INTEGER NOT NULL DEFAULT 0,
  cost_micro_usd INTEGER NOT NULL,
  req_seq INTEGER NOT NULL,
  as_of TEXT,
  PRIMARY KEY (session_id, model)
);
CREATE TABLE IF NOT EXISTS statusline_costs (
  session_id TEXT PRIMARY KEY,
  cost_micro_usd INTEGER NOT NULL,
  updated_at TEXT NOT NULL
);
`

// ── Windows : ACL ────────────────────────────────────────────────────────────
// chmod n'a pas d'effet réel sous Windows. On retire l'héritage du dossier de la base et on y donne le
// contrôle total à l'utilisateur courant (hérité par les fichiers : base, -journal, -wal, -shm, journal,
// cache statusline), puis on relit l'ACL avec icacls. SYSTEM et Administrators gardent l'accès qu'ils
// avaient : ce sont des comptes normaux de Windows. Tout autre compte qui a accès est signalé.
// Si le dossier n'est pas celui de Token Ledger (TOKEN_LEDGER_DB ailleurs), seul le fichier de
// la base est restreint (les fichiers -journal/-wal ne sont alors pas couverts : avertissement).

type Exec = (file: string, args: readonly string[]) => string

const defaultExec: Exec = (file, args) => String(execProgram(file, args, { encoding: 'utf8', timeout: 10_000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }))

export function windowsPrincipal(env: NodeJS.ProcessEnv = process.env): string | null {
  const user = env['USERNAME']
  if (!user || /[\\/:*?"<>|]/.test(user)) return null
  const domain = env['USERDOMAIN']
  return domain && !/[\\/:*?"<>|]/.test(domain) ? `${domain}\\${user}` : user
}

// icacls écrit dans la page de codes de la console : lu en UTF-8, chaque accent devient « \uFFFD ».
const fold = (s: string): string => s.replace(/[^\x20-\x7e]/g, '\uFFFD').toLowerCase()

// Entrées d'ACL lues dans la sortie d'icacls : [principal, droits].
export function parseIcacls(output: string, target: string): [string, string][] {
  const aces: [string, string][] = []
  for (const raw of output.split(/\r?\n/)) {
    let line = raw.trim()
    if (fold(line).startsWith(fold(target))) line = line.slice(target.length).trim()
    const m = /^(.+?):((?:\([^)]*\))+)$/.exec(line)
    if (m?.[1] && m[2]) aces.push([m[1].trim(), m[2]])
  }
  return aces
}

// SYSTEM et Administrators : SID fixes, alors que leurs noms changent avec la langue de Windows.
const STANDARD_SIDS: Record<string, string> = { SY: 'S-1-5-18', 'S-1-5-18': 'S-1-5-18', BA: 'S-1-5-32-544', 'S-1-5-32-544': 'S-1-5-32-544' }

// SID standard de chaque entrée d'une ACL au format SDDL (icacls /save), dans l'ordre d'icacls ; null : autre compte.
export function standardSids(sddl: string): (string | null)[] {
  const dacl = sddl.slice(sddl.indexOf('D:') + 2)
  return [...dacl.matchAll(/\(([^()]*)\)/g)].map(m => STANDARD_SIDS[m[1]?.split(';')[5] ?? ''] ?? null)
}

const denied = (rights: string): boolean => rights.includes('(DENY)') || rights.includes('(N)')

// Entrées qui donnent un accès à un compte autre que l'utilisateur, SYSTEM et Administrators.
export function otherAccounts(aces: readonly [string, string][], principal: string, sids: readonly (string | null)[] = []): string[] {
  const user = fold(principal)
  const short = user.includes('\\') ? user.slice(user.indexOf('\\') + 1) : user
  // Listes de longueurs différentes : la correspondance n'est pas sûre, aucun compte n'est reconnu comme standard.
  const known = sids.length === aces.length ? sids : []
  return aces.filter(([who, rights], i) => !denied(rights) && fold(who) !== user && fold(who) !== short && !known[i]).map(a => a[0])
}

// Vrai si aucun autre compte n'a accès (et, pour un dossier, sans héritage).
export function aclRestricted(aces: readonly [string, string][], principal: string, isDir: boolean, sids: readonly (string | null)[] = []): boolean {
  return aces.length > 0 && otherAccounts(aces, principal, sids).length === 0 && (!isDir || aces.every(a => !a[1].includes('(I)')))
}

type Acl = { aces: [string, string][]; sids: (string | null)[] }

function readAcl(exec: Exec, icacls: string, target: string, principal: string): Acl {
  const aces = parseIcacls(exec(icacls, [target]), target)
  if (otherAccounts(aces, principal).length === 0) return { aces, sids: [] } // cas courant : pas de second appel
  const dir = mkdtempSync(path.join(os.tmpdir(), 'token-ledger-acl-lue-'))
  try {
    const saved = path.join(dir, 'acl.txt')
    exec(icacls, [target, '/save', saved, '/q'])
    return { aces, sids: standardSids(readFileSync(saved, 'utf16le')) }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const secured = new Set<string>()

export function restrictWindowsAcl(target: string, isDir: boolean, exec: Exec = defaultExec, env: NodeJS.ProcessEnv = process.env): { ok: boolean; warning: string | null } {
  const principal = windowsPrincipal(env)
  if (!principal) return { ok: false, warning: 'USERNAME absent ou invalide : ACL non restreinte' }
  const icacls = env['TOKEN_LEDGER_ICACLS'] || 'icacls'
  try {
    const before = readAcl(exec, icacls, target, principal)
    if (aclRestricted(before.aces, principal, isDir, before.sids)) return { ok: true, warning: null }
    // /inheritance:r retire les entrées héritées : celles de SYSTEM et d'Administrators sont remises à l'identique.
    const sameLength = before.sids.length === before.aces.length
    const kept = before.aces.flatMap(([, rights], i) => (sameLength && before.sids[i] && rights.includes('(I)') && !denied(rights) ? [`*${before.sids[i]}:${rights.replace('(I)', '')}`] : []))
    exec(icacls, [target, '/inheritance:r', '/grant:r', `${principal}:${isDir ? '(OI)(CI)F' : 'F'}`, ...kept])
    const after = readAcl(exec, icacls, target, principal)
    const others = otherAccounts(after.aces, principal, after.sids)
    if (others.length > 0) return { ok: false, warning: `ACL de ${target} : accès encore donné à ${others.join(', ')}` }
    if (!aclRestricted(after.aces, principal, isDir, after.sids)) return { ok: false, warning: `ACL de ${target} non restreinte après icacls` }
    return { ok: true, warning: null }
  } catch (e) {
    return { ok: false, warning: `icacls a échoué sur ${target} : ${e instanceof Error ? e.message.split('\n')[0] : String(e)}` }
  }
}

function secure(file: string): void {
  if (process.platform === 'win32') {
    const dir = path.dirname(file)
    const ownDir = path.resolve(dir).toLowerCase() === path.resolve(ledgerHome()).toLowerCase()
    const target = ownDir ? dir : file
    if (secured.has(target)) return
    const r = restrictWindowsAcl(target, ownDir)
    if (r.warning) appendLog(`permissions : ${r.warning} (la base reste utilisable)`)
    else if (!ownDir) appendLog(`permissions : ${file} restreint, mais pas son dossier (TOKEN_LEDGER_DB hors du dossier token-ledger) : -journal/-wal non couverts`)
    if (r.ok) secured.add(target)
    return
  }
  for (const f of [file, `${file}-journal`, `${file}-wal`, `${file}-shm`]) {
    try {
      if (existsSync(f)) chmodSync(f, 0o600)
    } catch {
      // système de fichiers sans permissions Unix
    }
  }
}

export function openDb(file: string): DB {
  if (file !== ':memory:') mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(file)
  db.exec('PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;')
  const hasMeta = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'meta'").get()
  const version = hasMeta ? (db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as { value: string } | undefined)?.value : undefined
  const upgrade = version !== undefined && UPGRADABLE.has(version)
  if (version !== undefined && version !== SCHEMA_VERSION && !upgrade) {
    db.close()
    // Version du mod plus ancienne, encore ouverte après une mise à jour : la base est bonne, ne pas la renommer.
    if (Number(version) > Number(SCHEMA_VERSION)) throw new Error(`base créée par une version plus récente de token-ledger (schéma ${version}, ici ${SCHEMA_VERSION}) : redémarrez Claude Code ou mettez le mod à jour ; la base n’est pas modifiée`)
    throw new Error(`base au schéma ${version}, attendu ${SCHEMA_VERSION} (montants en micro-dollars) : renommez ${file} puis relancez « token-ledger ingest --all »`)
  }
  if (upgrade) {
    // Table et numéro de version dans la même transaction : jamais de migration à moitié faite.
    tx(db, () => {
      db.exec(SCHEMA)
      db.prepare("UPDATE meta SET value = ? WHERE key = 'schema_version'").run(SCHEMA_VERSION)
    })
  } else db.exec(SCHEMA)
  db.prepare('INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING').run('schema_version', SCHEMA_VERSION)
  if (file !== ':memory:') secure(file)
  return db
}

export function tx<T>(db: DB, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE')
  try {
    const r = fn()
    db.exec('COMMIT')
    return r
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }
}

export function upsertProject(db: DB, projectPath: string): number {
  const name = path.basename(projectPath.replace(/[\\/]+$/, '')) || projectPath
  db.prepare('INSERT INTO projects(path, name) VALUES (?, ?) ON CONFLICT(path) DO NOTHING').run(projectPath, name)
  const row = db.prepare('SELECT id FROM projects WHERE path = ?').get(projectPath) as { id: number } | undefined
  if (!row) throw new Error('projet introuvable après insertion')
  return row.id
}

export function syncPricing(db: DB, pricing: Pricing): void {
  tx(db, () => {
    db.exec('DELETE FROM pricing')
    const ins = db.prepare('INSERT OR REPLACE INTO pricing VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    for (const p of pricing.entries) {
      const fast = p.fast ? { ...p.rates, ...p.fast } : null
      const rows: [string, typeof p.rates, number | null][] = [['standard', p.rates, null]]
      if (fast) rows.push(['fast', fast, null])
      if (p.longContext) rows.push(['long_context', p.longContext.rates, p.longContext.aboveTokens])
      for (const [variant, r, above] of rows) ins.run(p.model, variant, r.input, r.output, r.cacheWrite5m, r.cacheWrite1h, r.cacheRead, above, p.effectiveFrom)
    }
  })
}

// Valeur de la statusline (cost.total_cost_usd, en dollars) déjà convertie en micro-dollars.
export function recordStatuslineCost(db: DB, sessionId: string, costMicro: number): void {
  const now = new Date().toISOString()
  db.prepare('INSERT INTO statusline_costs VALUES (?, ?, ?) ON CONFLICT(session_id) DO UPDATE SET cost_micro_usd = excluded.cost_micro_usd, updated_at = excluded.updated_at').run(sessionId, costMicro, now)
  db.prepare('UPDATE sessions SET statusline_cost_micro_usd = ? WHERE session_id = ?').run(costMicro, sessionId)
}
