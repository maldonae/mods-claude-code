// Détecteurs d'activité, purs : ils lisent un appel d'outil ou son résultat
// et ne gardent que des métadonnées (numéro, URL, titre tronqué).
import type { ActivityConfig, Pattern } from './config.mts'
import { cleanRef, cleanTitle } from './sanitize.mts'
import { simpleCommands, type Shell } from './shell.mts'

export type PrInfo = { number: number | null; url: string | null; action: string | null }

const anyMatch = (patterns: readonly Pattern[], s: string): boolean => patterns.some(p => p.test(s))

const isRegex = (p: Pattern): boolean => /^\/.+\/[a-z]*$/.test(p.source)

// Aide, essai à blanc ou formulaire ouvert dans le navigateur : aucune PR créée. (-h de hub désigne une branche.)
function createsNothing(command: string): boolean {
  const words = command.split(' ')
  const short = words[0] === 'gh' || words[0] === 'glab'
  return words.some(w => w === '--help' || w === '--dry-run' || w === '--web' || (short && (w === '-h' || w === '-w')))
}

// Une des commandes lancées crée-t-elle une PR ? Un motif doit être en début de commande ; une regex
// s'applique à la commande entière, sans le contenu des guillemets.
export function isPrCreate(cfg: ActivityConfig, command: string, shell: Shell = 'bash'): boolean {
  if (!anyMatch(cfg.prCreate, command.replace(/\s+/g, ' ')) && !cfg.prCreate.some(isRegex)) return false // cas courant : rien à découper
  const starts = (p: Pattern, c: string): boolean => (isRegex(p) ? p.test(c) : `${c.toLowerCase()} `.startsWith(`${p.source.trim().toLowerCase()} `))
  return simpleCommands(command, shell).some(c => cfg.prCreate.some(p => starts(p, c)) && !createsNothing(c))
}
export const isReviewComment = (cfg: ActivityConfig, command: string): boolean => anyMatch(cfg.reviewComments, command)
export const isTestCommand = (cfg: ActivityConfig, command: string): boolean => anyMatch(cfg.testCommands, command)
export const isGitCommit = (command: string): boolean => /(^|[\s;&|(])git\s+(-[cC]\s+\S+\s+)*commit\b/.test(command)

export function isReviewSkill(cfg: ActivityConfig, skill: string): boolean {
  return anyMatch(cfg.reviewSkills, skill)
}

export function isReviewAgent(cfg: ActivityConfig, ...fields: (string | undefined)[]): boolean {
  return fields.some(f => typeof f === 'string' && f !== '' && anyMatch(cfg.reviewAgents, f))
}

export function isReviewSlash(cfg: ActivityConfig, command: string): boolean {
  // Nom exact (« /code-review ») ou regex « /…/ » appliquée au nom.
  const name = (command.trim().split(/\s+/)[0] ?? '').toLowerCase()
  return cfg.reviewSlash.some(p => p.source.toLowerCase() === name || (/^\/.+\/[a-z]*$/.test(p.source) && p.test(name)))
}

// Valeur d'une option (--title "x", --title=x, -t 'x') dans une ligne de commande.
export function optionValue(command: string, names: readonly string[]): string | null {
  for (const n of names) {
    const esc = n.replace(/-/g, '\\-')
    const re = new RegExp(`(?:^|\\s)${esc}(?:=|\\s+)(?:"((?:[^"\\\\]|\\\\.)*)"|'([^']*)'|([^\\s"'][^\\s]*))`)
    const m = re.exec(command)
    if (m) return m[1] ?? m[2] ?? m[3] ?? null
  }
  return null
}

// Corps du premier heredoc fermé, ligne par ligne : le temps reste proportionnel à la longueur de la commande.
function heredocBody(command: string): string[] | null {
  const lines = command.split('\n')
  const lastAt = new Map<string, number>() // dernier endroit où une ligne commence par ce mot
  for (const [i, l] of lines.entries()) {
    const word = /^\w+/.exec(l.trimStart())?.[0]
    if (word) lastAt.set(word, i)
  }
  for (const [i, l] of lines.entries()) {
    for (const m of l.matchAll(/<<-?[ \t]*['"]?(\w+)/g)) {
      const tag = m[1] ?? ''
      if ((lastAt.get(tag) ?? -1) <= i) continue // jamais refermé
      const body = lines.slice(i + 1)
      return body.slice(0, body.findIndex(b => /^\w+/.exec(b.trimStart())?.[0] === tag))
    }
  }
  return null
}

// Outil qui lance une commande → son langage ; null pour tout autre outil.
export const shellOf = (tool: string): Shell | null => (tool === 'Bash' ? 'bash' : tool === 'PowerShell' ? 'powershell' : null)

// Corps de la première here-string PowerShell fermée : @' ou @" en fin de ligne, fermée par '@ ou "@ en début de ligne.
function hereStringBody(command: string): string[] | null {
  const lines = command.split('\n')
  const start = lines.findIndex(l => /@['"]$/.test(l.trimEnd()))
  if (start < 0) return null
  const close = `${lines[start]?.trimEnd().at(-1) ?? ''}@`
  const end = lines.findIndex((l, i) => i > start && l.startsWith(close))
  return end < 0 ? null : lines.slice(start + 1, end)
}

// Sujet d'un commit à partir de la commande : heredoc (cat <<'EOF'), here-string PowerShell ou -m "…".
export function commitSubject(command: string, shell: Shell = 'bash'): string | null {
  const body = shell === 'powershell' ? hereStringBody(command) : heredocBody(command)
  const first = body?.map(l => l.trim()).find(l => l !== '')
  if (first) return first
  const m = optionValue(command, ['-m', '--message']) ?? optionValue(command, ['-am', '-asm', '-sam'])
  if (m) return m.split(/\\n|\n/)[0]?.trim() || null
  return null
}

export function isFixSubject(cfg: ActivityConfig, subject: string | null): boolean {
  if (!subject || cfg.fixCommitPrefixes.length === 0) return false
  const re = new RegExp(`^(${cfg.fixCommitPrefixes.join('|')})(\\([^)]*\\))?!?(:|\\s)`, 'i')
  return re.test(subject.trim())
}

export function hasClaudeTrailer(cfg: ActivityConfig, body: string): boolean {
  return anyMatch(cfg.claudeTrailers, body)
}

const PR_URL = /https:\/\/[^\s/]+\/[^\s]+?\/(?:pull|-\/merge_requests)\/(\d+)/

export function prFromText(text: string): PrInfo | null {
  const m = PR_URL.exec(text)
  if (!m) return null
  return { number: Number(m[1]), url: cleanRef(m[0]), action: null }
}

type GitOp = { pr?: { number?: unknown; url?: unknown; action?: unknown }; commit?: { sha?: unknown; branch?: unknown } }

export function gitOperation(toolUseResult: unknown): GitOp | null {
  if (typeof toolUseResult !== 'object' || toolUseResult === null) return null
  const op = (toolUseResult as { gitOperation?: unknown }).gitOperation
  return typeof op === 'object' && op !== null ? (op as GitOp) : null
}

export function prFromGitOp(op: GitOp | null): PrInfo | null {
  const pr = op?.pr
  if (!pr) return null
  return {
    number: typeof pr.number === 'number' ? pr.number : null,
    url: typeof pr.url === 'string' ? cleanRef(pr.url) : null,
    action: typeof pr.action === 'string' ? pr.action : null,
  }
}

export function commitFromGitOp(op: GitOp | null): { sha: string; branch: string | null } | null {
  const c = op?.commit
  if (!c || typeof c.sha !== 'string' || !/^[0-9a-f]{7,40}$/i.test(c.sha)) return null
  return { sha: c.sha.toLowerCase(), branch: typeof c.branch === 'string' ? cleanRef(c.branch) : null }
}

// Lit la sortie ligne par ligne. existing : PR citées par le message d'échec de gh (« a pull request for
// branch … already exists: », URL sur la même ligne ou la suivante) ou de glab (« … already exists …: !12 »).
// created : première autre URL de PR.
function readPrOutput(text: string): { isExisting: boolean; existing: Set<number>; created: PrInfo | null } {
  const existing = new Set<number>()
  const others: PrInfo[] = []
  let isExisting = false
  let isUrlNext = false
  for (const raw of text.split('\n')) {
    const line = raw.trim().toLowerCase()
    const isGh = line.startsWith('a pull request for branch') && line.includes('already exists')
    const isGlab = line.includes('another open merge request already exists')
    const pr = prFromText(raw)
    if (isGh || isGlab) isExisting = true
    if (pr?.number != null && (isGh || isGlab || isUrlNext)) existing.add(pr.number)
    else if (pr) others.push(pr)
    if (isGlab) for (const m of line.matchAll(/!(\d{1,9})/g)) existing.add(Number(m[1]))
    isUrlNext = isGh && !pr
  }
  return { isExisting, existing, created: others.find(p => p.number === null || !existing.has(p.number)) ?? null }
}

// Une création de PR a-t-elle réussi ? Erreur d'outil ou PR déjà existante = échec ; sinon une URL ou
// une opération git « created » prouve le succès ; à défaut, les marqueurs d'échec tranchent (pr : null, sans preuve).
export function prCreateOutcome(cfg: ActivityConfig, isError: boolean, text: string, op: GitOp | null): { ok: boolean; pr: PrInfo | null } {
  if (isError) return { ok: false, pr: null }
  const out = readPrOutput(text)
  const fromOp = prFromGitOp(op)
  const isOld = fromOp?.number != null && out.existing.has(fromOp.number)
  if (fromOp && !isOld && (fromOp.action === 'created' || fromOp.action === null)) return { ok: true, pr: fromOp }
  if (out.created) return { ok: true, pr: out.created }
  if (out.isExisting) return { ok: false, pr: null }
  if (anyMatch(cfg.prFailureMarkers, text)) return { ok: false, pr: null }
  return { ok: true, pr: null }
}

export function prTitle(command: string): string | null {
  return cleanTitle(optionValue(command, ['--title', '-t']))
}

// Numéro de PR visé par « gh pr review 12 » / « gh pr comment 12 ».
export function prNumberArg(command: string): number | null {
  const m = /\b(?:pr|mr)\s+(?:review|comment|note)\s+#?(\d+)\b/.exec(command)
  return m ? Number(m[1]) : null
}
