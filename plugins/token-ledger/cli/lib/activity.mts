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

// « gh -R org/depot pr create » → « gh pr create » : le dépôt visé ne change pas ce que fait la commande.
function withoutRepo(command: string): string {
  const words = command.split(' ')
  if (words[0] !== 'gh' && words[0] !== 'glab') return command
  const kept: string[] = []
  for (let i = 0; i < words.length; i++) {
    const w = words[i] ?? ''
    if (w === '-R' || w === '--repo') i++
    else if (!w.startsWith('--repo=')) kept.push(w)
  }
  return kept.join(' ')
}

const isLoop = (c: string): boolean => /^(?:for|foreach|foreach-object|%)(?:\s|$)/i.test(c)

// Combien de PR la commande peut-elle créer ? Un motif doit être en début de commande ; une regex s'applique
// à la commande entière, sans le contenu des guillemets. Dans une boucle, le nombre n'est pas connu : Infinity.
export function prCreateCount(cfg: ActivityConfig, command: string, shell: Shell = 'bash'): number {
  const mayCreate = /\b(?:gh|glab)\b/i.test(command) || cfg.prCreate.some(isRegex) || anyMatch(cfg.prCreate, command.replace(/\s+/g, ' '))
  if (!mayCreate) return 0 // cas courant : rien à découper
  const starts = (p: Pattern, c: string): boolean => (isRegex(p) ? p.test(c) : `${c.toLowerCase()} `.startsWith(`${p.source.trim().toLowerCase()} `))
  const commands = simpleCommands(command, shell)
  const count = commands.filter(c => cfg.prCreate.some(p => starts(p, c) || starts(p, withoutRepo(c))) && !createsNothing(c)).length
  return count > 0 && commands.some(isLoop) ? Infinity : count
}
export const isPrCreate = (cfg: ActivityConfig, command: string, shell: Shell = 'bash'): boolean => prCreateCount(cfg, command, shell) > 0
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

// Outil qui lance une commande → son langage ; null pour tout autre outil.
export const shellOf = (tool: string): Shell | null => (tool === 'Bash' ? 'bash' : tool === 'PowerShell' ? 'powershell' : null)

// Texte sur plusieurs lignes donné à une commande : lignes d'ouverture et de fermeture, et sujet (première ligne non vide).
type TextBlock = { open: number; close: number; subject: string | null }

const blockAt = (lines: readonly string[], open: number, close: number): TextBlock => {
  for (let i = open + 1; i < close; i++) if (lines[i]?.trim()) return { open, close, subject: lines[i]?.trim() ?? null }
  return { open, close, subject: null }
}

const firstWord = (line: string): string | undefined => /^[\w-]+/.exec(line.trimStart())?.[0]

// Heredocs fermés, dans l'ordre : le temps reste proportionnel à la longueur de la commande.
function heredocs(lines: readonly string[]): TextBlock[] {
  const lastAt = new Map<string, number>() // dernier endroit où une ligne commence par ce mot
  for (const [i, l] of lines.entries()) {
    const word = firstWord(l)
    if (word) lastAt.set(word, i)
  }
  const out: TextBlock[] = []
  for (let i = 0; i < lines.length; i++) {
    for (const m of (lines[i] ?? '').matchAll(/<<-?[ \t]*['"\\]?([\w-]+)/g)) {
      const tag = m[1] ?? ''
      if ((lastAt.get(tag) ?? -1) <= i) continue // jamais refermé
      let end = i + 1
      while (firstWord(lines[end] ?? '') !== tag) end++
      out.push(blockAt(lines, i, end))
      i = end
      break
    }
  }
  return out
}

// Here-strings PowerShell fermées : @' ou @" en fin de ligne, fermées par '@ ou "@ en début de ligne.
function hereStrings(lines: readonly string[]): TextBlock[] {
  const out: TextBlock[] = []
  let open = -1
  for (const [i, l] of lines.entries()) {
    if (open >= 0 && l.startsWith(`${lines[open]?.trimEnd().at(-1) ?? ''}@`)) {
      out.push(blockAt(lines, open, i))
      open = -1
    }
    if (open < 0 && /@['"]$/.test(l.trimEnd())) open = i
  }
  return out
}

const MAX_COMMITS = 20 // nombre de « git commit » examinés dans une même commande

type MessageOption = { isFile: boolean; value: string; line: number }

// Première option de message (-m, -am, --message, -F, --file) d'un « git commit », avec le texte qui la suit.
// Un commit cité dans un heredoc ou une here-string n'est pas lancé : il est ignoré.
function messageOption(command: string, blocks: readonly TextBlock[]): MessageOption | null {
  let seen = 0
  let line = 0
  let counted = 0 // position jusqu'à laquelle les lignes sont comptées
  let next = 0 // premier bloc qui n'est pas entièrement avant le commit
  for (const commit of command.matchAll(/(?:^|[\s;&|(])git\s+(?:-[cC]\s+\S+\s+)*commit\b/g)) {
    const from = commit.index + commit[0].length
    for (; counted < from; counted++) if (command[counted] === '\n') line++
    while ((blocks[next]?.close ?? Infinity) < line) next++
    const block = blocks[next]
    if (block && block.open < line && line < block.close) continue
    if (++seen > MAX_COMMITS) return null
    const rest = command.slice(from)
    const option = /\s(?:-[a-zA-Z]*([mF])|--(message|file))(?:=|\s+|(?=["'@$-]))/.exec(rest)
    // Une autre commande commence avant l'option (hors fin de ligne échappée) : elle n'est pas à ce commit.
    if (!option || /[;&|]|(?<![\\`])\r?\n/.test(rest.slice(0, option.index))) continue
    const at = from + option.index + option[0].length
    return { isFile: option[1] === 'F' || option[2] === 'file', value: command.slice(at), line: command.slice(0, at).split('\n').length - 1 }
  }
  return null
}

const firstLine = (s: string): string | null => s.split(/\\n|\n/)[0]?.trim() || null

// Sujet du bloc écrit dans ce fichier ou cette variable, sinon celui du seul bloc de la commande.
function blockFor(lines: readonly string[], blocks: readonly TextBlock[], name: string): string | null {
  const named = blocks.findLast(b => lines[b.open]?.includes(name) || lines[b.close]?.includes(name))
  return (named ?? (blocks.length === 1 ? blocks[0] : undefined))?.subject ?? null
}

// Sujet d'un commit à partir de la commande : premier -m, ou heredoc / here-string donné comme message (-m, -F).
export function commitSubject(command: string, shell: Shell = 'bash'): string | null {
  const lines = command.split('\n')
  const blocks = shell === 'powershell' ? hereStrings(lines) : heredocs(lines)
  const option = messageOption(command, blocks)
  if (!option) return null
  const { value, line } = option
  const word = /^["']?([^\s"';|&)]+)/.exec(value)?.[1] ?? ''
  if (option.isFile) {
    // « -F - » : le bloc est sur la ligne du commit, qu'il l'ouvre (<<) ou la précède ('@ | git commit).
    const piped = word === '-' ? blocks.find(b => b.open === line || b.close === line) : undefined
    return piped ? piped.subject : blockFor(lines, blocks, word === '-' ? 'git' : (word.split(/[\\/]/).at(-1) ?? word))
  }
  const opensBlock = shell === 'powershell' ? /^\(?\s*@['"][ \t]*\r?\n/ : /^"?\$\(\s*cat\s*<</
  if (opensBlock.test(value)) return blocks.find(b => b.open >= line)?.subject ?? null
  const ansi = /^\$'((?:[^'\\]|\\.)*)'/.exec(value)
  if (ansi) return firstLine((ansi[1] ?? '').replace(/\\(['"\\])/g, '$1'))
  const variable = /^"?\$\{?(\w+)\}?"?(?:\s|$|[;&|])/.exec(value)?.[1]
  const fromVariable = variable ? blocks.findLast(b => b.open < line && new RegExp(`(?:^|[\\s$])${variable}\\s*=`).test(lines[b.open] ?? ''))?.subject : null
  if (fromVariable) return fromVariable
  const text = /^(?:"((?:[^"\\]|\\.)*)"|'([^']*)'|([^\s"']\S*))/.exec(value)
  return text ? firstLine(text[1] ?? text[2] ?? text[3] ?? '') : null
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

// Message « already exists » de gh (« a pull request for branch … already exists »), de GitHub (« A pull request
// already exists for … ») ou de glab, n'importe où dans la ligne : un texte peut le précéder (« gh : » de PowerShell).
function saysPrExists(raw: string): boolean {
  const line = raw.toLowerCase()
  const at = line.indexOf('a pull request for branch')
  return (at >= 0 && line.includes('already exists', at)) || line.includes('a pull request already exists for') || line.includes('another open merge request already exists')
}

const ONLY_URL = new RegExp(`^${PR_URL.source}$`)

// Lecture d'une sortie qui contient au moins un message « already exists » : nombre de messages, numéros des PR
// existantes (URL seule sur la ligne après le message de gh ou de glab) et URL qui sont seules sur leur ligne ailleurs.
function readExisting(text: string): { messages: number; existing: Set<number>; others: Map<string, PrInfo> } {
  const existing = new Set<number>()
  const others = new Map<string, PrInfo>()
  let messages = 0
  let isNext = false // la ligne précédente annonce une URL de PR existante
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (saysPrExists(line)) {
      messages++
      isNext = /already exists(?::|.*: !\d+)$/i.test(line)
      continue
    }
    const pr = line.length <= 500 && ONLY_URL.test(line) ? prFromText(line) : null
    if (pr?.number != null && isNext) existing.add(pr.number)
    else if (pr) others.set(line.toLowerCase(), pr)
    if (line !== '') isNext = false
  }
  return { messages, existing, others }
}

// Une création de PR a-t-elle réussi ? Erreur d'outil = échec. Une opération git « created » ou une URL prouve le
// succès ; à défaut, les marqueurs d'échec tranchent (pr : null, sans preuve).
// Après un message « already exists », il faut qu'une autre création ait pu réussir (creates : voir prCreateCount) ;
// la PR créée est celle du signal si elle n'existait pas, sinon la seule autre URL qui est seule sur sa ligne.
export function prCreateOutcome(cfg: ActivityConfig, isError: boolean, text: string, op: GitOp | null, creates = 1): { ok: boolean; pr: PrInfo | null } {
  const failed = { ok: false, pr: null }
  if (isError) return failed
  const fromOp = prFromGitOp(op)
  const { messages, existing, others } = readExisting(text)
  if (messages > 0) {
    if (creates <= messages) return failed
    if (fromOp?.action === 'created' && fromOp.number !== null && !existing.has(fromOp.number)) return { ok: true, pr: fromOp }
    const fresh = [...others.values()].filter(p => p.number !== null && !existing.has(p.number))
    return fresh.length === 1 ? { ok: true, pr: fresh[0] ?? null } : failed
  }
  if (fromOp?.action === 'created' || (fromOp && fromOp.action === null)) return { ok: true, pr: fromOp }
  const fromText = prFromText(text)
  if (fromText) return { ok: true, pr: fromText }
  if (anyMatch(cfg.prFailureMarkers, text)) return failed
  return { ok: true, pr: null }
}

// PR que l'utilisateur a demandé d'ignorer (pr_create.ignore_urls) : même URL, à la casse près.
export const isIgnoredPr = (cfg: ActivityConfig, url: string | null): boolean => url !== null && cfg.prIgnore.has(url.toLowerCase())

export function prTitle(command: string): string | null {
  return cleanTitle(optionValue(command, ['--title', '-t']))
}

// Numéro de PR visé par « gh pr review 12 » / « gh pr comment 12 ».
export function prNumberArg(command: string): number | null {
  const m = /\b(?:pr|mr)\s+(?:review|comment|note)\s+#?(\d+)\b/.exec(command)
  return m ? Number(m[1]) : null
}
