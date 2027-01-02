// Base SQLite locale (node:sqlite, intégré à Node ≥ 22.13).
// Montants : entiers en micro-dollars (colonnes *_micro_usd). Tarifs : µ$ par million de tokens.
// Permissions : 600 / dossier 700 (Unix) ; sous Windows, ACL du dossier restreinte à l'utilisateur (icacls).
import { randomUUID } from 'node:crypto'
import { chmodSync, closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { ledgerHome, logPath } from './config.mts'
import { appendLog } from './log.mts'
import type { Pricing } from './pricing.mts'
import { execProgram } from './program.mts'
import { DatabaseSync } from './sqlite.mts'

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
// chmod n'a pas d'effet réel sous Windows. On retire l'héritage du dossier de la base et on n'y
// laisse que l'utilisateur courant (contrôle total, hérité par les fichiers : base, -journal,
// -wal, -shm, journal, cache statusline), puis on relit l'ACL avec « icacls /save » pour le vérifier.
// Les comptes sont comparés par SID : les noms affichés par icacls sont illisibles s'ils ont un accent.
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

// SID de l'utilisateur courant. whoami est pris dans System32 : Git Bash en place un autre, sans /user, dans le PATH.
export function userSid(exec: Exec = defaultExec, env: NodeJS.ProcessEnv = process.env): string {
  const whoami = env['SystemRoot'] ? path.join(env['SystemRoot'], 'System32', 'whoami.exe') : 'whoami'
  const sid = /"(S-1-[\d-]+)"\s*$/.exec(exec(whoami, ['/user', '/fo', 'csv', '/nh']))?.[1]
  if (!sid) throw new Error('SID absent de la réponse de whoami')
  return sid
}

// allow : autorisation (sinon refus) ; mask : droits ; toChildren : vaut pour le dossier et pour tout ce qu'il contient.
type Ace = { sid: string; inherited: boolean; allow: boolean; mask: number; toChildren: boolean }
// isProtected : héritage coupé, un partage ultérieur du parent est sans effet.
type Acl = { isProtected: boolean; aces: Ace[] }

const MODIFY = 0x1301bf // « Modification » : lire, écrire, supprimer
const RIGHTS: Readonly<Record<string, number>> = { FA: 0x1f01ff, GA: 0x1f01ff, FR: 0x120089, FW: 0x120116, FX: 0x1200a0 }

// Entrées d'ACL lues dans un fichier « icacls /save » : nom de la cible, puis droits en SDDL, par exemple
// D:PAI(A;OICI;FA;;;S-1-5-21-…)(A;OICIID;FA;;;SY). sid : SID, ou alias de deux lettres (SY, BA, BU…).
// Tout ce qui n'est pas compris en entier est une erreur : un accès ignoré passerait pour des droits corrects.
export const parseIcacls = (text: string): Acl => parseSddl(text.split(/\r?\n/)[1] ?? '')

function parseSddl(sddl: string): Acl {
  const [, control = '', list] = /^D:([A-Z_]*)((?:\([^()]*\))*)$/.exec(sddl) ?? []
  if (list === undefined) throw new Error('format inattendu du fichier icacls /save')
  const aces = [...list.matchAll(/\(([^()]*)\)/g)].map(m => {
    const [type, flags = '', rights = '', , , sid] = (m[1] ?? '').split(';')
    if (!sid) throw new Error('format inattendu du fichier icacls /save')
    const has = (flag: string): boolean => new RegExp(`^(?:..)*${flag}`).test(flags)
    // Droits inconnus : 0, donc insuffisants.
    const mask = /^0x[\da-f]+$/i.test(rights) ? Number(rights) : (RIGHTS[rights] ?? 0)
    return { sid, inherited: has('ID'), allow: type === 'A', mask, toChildren: has('OI') && has('CI') && !has('IO') && !has('NP') }
  })
  return { isProtected: control.startsWith('P'), aces }
}

// Texte de « icacls /save », par un fichier temporaire du dossier token-ledger (sans dépendre de TEMP), supprimé aussitôt.
function saveAcl<T>(icacls: string, target: string, dir: string, exec: Exec, parse: (text: string) => T): T {
  const name = `acl-${randomUUID()}.tmp`
  const file = path.join(dir, name)
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    exec(icacls, [target, '/save', file])
    return parse(readFileSync(file, 'utf16le'))
  } catch (e) {
    // Nom aléatoire retiré du message : l'avertissement doit rester identique d'une ouverture à l'autre.
    throw new Error((e instanceof Error ? e.message : String(e)).replaceAll(name, 'acl.tmp'))
  } finally {
    try {
      rmSync(file, { force: true, maxRetries: 3, retryDelay: 50 })
    } catch {
      // verrouillé (antivirus) : il ne contient que des droits, sans incidence sur le résultat
    }
  }
}

// Compte Administrateur intégré (RID 500) : icacls l'écrit LA, alias de celui de la machine, pas du domaine.
export function resolveLocalAdmin(acl: Acl, sid: string | null, env: NodeJS.ProcessEnv = process.env): Acl {
  const isLocalAdmin = sid !== null && sid.endsWith('-500') && env['USERDOMAIN'] !== undefined && env['USERDOMAIN'] === env['COMPUTERNAME']
  return isLocalAdmin ? { ...acl, aces: acl.aces.map(a => (a.sid === 'LA' ? { ...a, sid } : a)) } : acl
}

// Vrai si l'héritage est coupé, si seul l'utilisateur a accès, et s'il peut au moins modifier. isDir : dossier
// token-ledger, dont les fichiers héritent ; sinon, fichier de base placé ailleurs.
export function aclRestricted(acl: Acl, sid: string, isDir: boolean): boolean {
  return aclProblems(acl, sid, isDir).length === 0
}

const ALIASES: Readonly<Record<string, string>> = { SY: 'SYSTEM', BA: 'Administrators', BU: 'Users', AU: 'Authenticated Users', WD: 'Everyone' }

// Ce qui empêche les droits d'être corrects ; l'accès normal de l'utilisateur n'y est pas cité.
function aclProblems({ isProtected, aces }: Acl, sid: string, isDir: boolean): string[] {
  if (aces.length === 0) return ['liste d’accès vide ou absente']
  const own = aces.filter(a => a.sid === sid)
  const others = new Set(aces.filter(a => a.sid !== sid).map(a => `${ALIASES[a.sid] ?? a.sid}${a.inherited ? ' (hérité)' : ''}`))
  const granted = own.filter(a => a.allow && (!isDir || a.toChildren)).reduce((mask, a) => mask | a.mask, 0)
  const problems: string[] = []
  if (others.size > 0) problems.push(`accès en trop : ${[...others].join(', ')}`)
  if (!isProtected || own.some(a => a.inherited)) problems.push('héritage non coupé')
  if ((granted & MODIFY) !== MODIFY || own.some(a => !a.allow)) problems.push('droits de l’utilisateur insuffisants')
  return problems
}

function attempt<T>(fn: () => T): T | null {
  try {
    return fn()
  } catch {
    return null
  }
}

// Accès donnés directement sur la base ou un fichier de même début (-wal, -shm, -journal, copies .bak), dans le dossier
// token-ledger. Seulement signalés : l'utilisateur a pu les ajouter. Ceux hérités du dossier sont traités avec lui ; un
// fichier déplacé garde ceux de son ancien dossier, marqués « hérités » eux aussi : ils sont signalés.
function fileAccessWarning(icacls: string, db: string, exec: Exec, readable: (acl: Acl) => Acl, sid: string, dirAcl: Acl): string | null {
  const fromDir = new Set(dirAcl.aces.filter(a => a.allow).map(a => a.sid))
  const name = path.basename(db)
  const parse = (text: string): string[] => {
    const lines = text.split(/\r?\n/).filter(l => l !== '')
    if (lines.length === 0 || lines.length % 2 !== 0) throw new Error('format inattendu du fichier icacls /save')
    return lines.flatMap((file, i) => {
      if (i % 2 !== 0) return []
      const { aces } = readable(parseSddl(lines[i + 1] ?? ''))
      const extra = aces.filter(a => a.allow && a.sid !== sid && !(a.inherited && fromDir.has(a.sid)))
      const names = extra.map(a => `${ALIASES[a.sid] ?? a.sid}${a.inherited ? ' (hérité)' : ''}`)
      const others = aces.length === 0 ? ['Everyone'] : [...new Set(names)] // sans liste d'accès : ouvert à tous
      return others.length > 0 ? [`accès en trop sur ${file} : ${others.join(', ')}`] : []
    })
  }
  // Chemin normalisé : avec « * », icacls refuse les « / ».
  const read = (): string[] => saveAcl(icacls, `${path.resolve(db)}*`, path.dirname(db), exec, parse)
  try {
    return (attempt(read) ?? read()).join(' ; ') || null // second essai : un fichier -wal a pu disparaître pendant la lecture
  } catch (e) {
    return `droits de ${name}* non lus : ${e instanceof Error ? e.message.split('\n')[0] : String(e)}`
  }
}

const secured = new Set<string>()

type Restriction = { ok: boolean; warning: string | null }

// Restreint target à l'utilisateur. db : base du dossier target, dont les fichiers sont relus ensuite.
export function restrictWindowsAcl(target: string, isDir: boolean, exec: Exec = defaultExec, env: NodeJS.ProcessEnv = process.env, db: string | null = null): Restriction {
  const icacls = env['TOKEN_LEDGER_ICACLS'] || 'icacls'
  // Vérification impossible (whoami ou /save en échec) : le dossier est restreint quand même, puis signalé.
  const sid = attempt(() => userSid(exec, env))
  // Droits accordés par SID ; par nom seulement si whoami n'a rien donné.
  const principal = sid === null ? windowsPrincipal(env) : `*${sid}`
  if (!principal) return { ok: false, warning: 'SID introuvable et USERNAME absent ou invalide : ACL non restreinte' }
  const read = (): Acl => resolveLocalAdmin(saveAcl(icacls, target, isDir ? target : ledgerHome(), exec, parseIcacls), sid, env)
  const own = restrictTarget(target, isDir, exec, icacls, principal, sid, read)
  // Sans droits lisibles sur le dossier, ceux des fichiers ne le seraient pas non plus : un seul avertissement.
  if (db === null || sid === null || own.acl === undefined) return { ok: own.ok, warning: own.warning }
  const files = fileAccessWarning(icacls, db, exec, acl => resolveLocalAdmin(acl, sid, env), sid, own.acl)
  return files === null ? { ok: own.ok, warning: own.warning } : { ok: false, warning: own.warning === null ? files : `${own.warning} ; ${files}` }
}

// acl : droits lus en dernier ; absente si icacls ou whoami a échoué.
function restrictTarget(target: string, isDir: boolean, exec: Exec, icacls: string, principal: string, sid: string | null, read: () => Acl): Restriction & { acl?: Acl } {
  try {
    const before = sid === null ? null : attempt(read)
    if (sid !== null && before !== null && aclRestricted(before, sid, isDir)) return { ok: true, warning: null, acl: before }
    exec(icacls, [target, '/inheritance:r', '/grant:r', `${principal}:${isDir ? '(OI)(CI)F' : 'F'}`])
    if (sid === null) return { ok: false, warning: `ACL de ${target} non vérifiée : whoami n’a pas donné le SID de l’utilisateur` }
    const after = read()
    const problems = aclProblems(after, sid, isDir)
    if (problems.length > 0) return { ok: false, warning: `ACL de ${target} non restreinte après icacls, ${problems.join(' ; ')}`, acl: after }
    return { ok: true, warning: null, acl: after }
  } catch (e) {
    return { ok: false, warning: `icacls a échoué sur ${target} : ${e instanceof Error ? e.message.split('\n')[0] : String(e)}` }
  }
}

// Dernier avertissement de droits écrit dans le journal (ce texte seulement) : le même n'est pas répété
// à chaque ouverture de la base, tant qu'il est encore lisible à la fin du journal ou du précédent (.1).
const LOG_TAIL_BYTES = 65_536
const warnedPath = (): string => path.join(ledgerHome(), 'droits-avertis.txt')

// Vrai si la ligne figure dans les derniers 64 Kio du fichier. Absent ou illisible : faux.
function inLogTail(file: string, message: string): boolean {
  try {
    const fd = openSync(file, 'r')
    try {
      const size = fstatSync(fd).size
      const tail = Buffer.alloc(Math.min(size, LOG_TAIL_BYTES))
      const read = readSync(fd, tail, 0, tail.length, size - tail.length)
      return tail.subarray(0, read).includes(` ${message}\n`)
    } finally {
      closeSync(fd)
    }
  } catch {
    return false
  }
}

function warnOnce(message: string): void {
  const file = warnedPath()
  try {
    if (readFileSync(file, 'utf8') === message && (inLogTail(logPath(), message) || inLogTail(`${logPath()}.1`, message))) return
  } catch {
    // aucun avertissement en cours
  }
  appendLog(message)
  if (!inLogTail(logPath(), message)) return // écriture échouée (appendLog ne le dit pas) : nouvel essai à la prochaine ouverture
  try {
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    writeFileSync(file, message, { mode: 0o600 })
  } catch {
    // non mémorisé : l'avertissement sera répété
  }
}

function clearWarned(): void {
  try {
    rmSync(warnedPath(), { force: true })
  } catch {
    // rien : au pire, le même avertissement ne sera pas réécrit
  }
}

const inLedgerHome = (file: string): boolean => path.resolve(path.dirname(file)).toLowerCase() === path.resolve(ledgerHome()).toLowerCase()

function secure(file: string): void {
  if (process.platform === 'win32') {
    const dir = path.dirname(file)
    const ownDir = inLedgerHome(file)
    const target = ownDir ? dir : file
    if (secured.has(target)) return
    const r = restrictWindowsAcl(target, ownDir, defaultExec, process.env, ownDir && existsSync(file) ? file : null)
    if (r.warning) warnOnce(`permissions : ${r.warning} (la base reste utilisable)`)
    else if (!ownDir) warnOnce(`permissions : ${file} restreint, mais pas son dossier (TOKEN_LEDGER_DB hors du dossier token-ledger) : -journal/-wal non couverts`)
    else clearWarned()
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
  // Windows : droits vérifiés avant l'ouverture, sinon une base en lecture seule échoue avant d'être réparée.
  // Une base hors du dossier token-ledger doit d'abord exister : elle est restreinte après sa création.
  const early = process.platform === 'win32' && file !== ':memory:' && (inLedgerHome(file) || existsSync(file))
  if (early) secure(file)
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
  if (file !== ':memory:' && !early) secure(file)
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
