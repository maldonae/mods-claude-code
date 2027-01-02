// Détecteurs d'activité, purs : ils lisent un appel d'outil ou son résultat
// et ne gardent que des métadonnées (numéro, URL, titre tronqué).
import type { ActivityConfig, Pattern } from './config.mts'
import { cleanRef, cleanTitle } from './sanitize.mts'
import { countRuns, shellTokens, type Shell } from './shell.mts'

export type PrInfo = { number: number | null; url: string | null; action: string | null }

const anyMatch = (patterns: readonly Pattern[], s: string): boolean => patterns.some(p => p.test(s))

const isRegex = (p: Pattern): boolean => /^\/.+\/[a-z]*$/.test(p.source)

// Aide, essai à blanc ou formulaire ouvert dans le navigateur : aucune PR créée. (-h de hub désigne une branche.)
function createsNothing(command: string): boolean {
  const words = command.split(' ')
  const short = words[0] === 'gh' || words[0] === 'glab'
  return words.some(w => w === '--help' || w === '--dry-run' || w === '--web' || (short && (w === '-h' || w === '-w')))
}

// « /usr/bin/gh -R org/depot pr create » → « gh pr create » : le chemin du programme et le dépôt visé ne changent
// pas ce que fait la commande.
function canonical(command: string): string {
  const words = command.split(' ')
  const tool = /^(?:.*[\\/])?(gh|glab)(?:\.exe)?$/i.exec(words[0] ?? '')?.[1]
  if (!tool) return command
  const kept = [tool.toLowerCase()]
  for (let i = 1; i < words.length; i++) {
    const w = words[i] ?? ''
    if (w === '-R' || w === '--repo') i++
    else if (!w.startsWith('--repo=') && !w.startsWith('-R')) kept.push(w)
  }
  return kept.join(' ')
}

// Combien de PR la commande peut-elle créer ? Un motif doit être en début de commande ; une regex s'applique
// à la commande entière, sans le contenu des guillemets. Dans une boucle, le nombre n'est pas connu : Infinity.
export function prCreateCount(cfg: ActivityConfig, command: string, shell: Shell = 'bash'): number {
  const mayCreate = /\b(?:gh|glab)\b/i.test(command) || cfg.prCreate.some(isRegex) || anyMatch(cfg.prCreate, command.replace(/\s+/g, ' '))
  if (!mayCreate) return 0 // cas courant : rien à découper
  const starts = (p: Pattern, c: string): boolean => (isRegex(p) ? p.test(c) : `${c.toLowerCase()} `.startsWith(`${p.source.trim().toLowerCase()} `))
  return countRuns(shellTokens(command, shell), shell, c => {
    const same = canonical(c)
    return cfg.prCreate.some(p => starts(p, c) || starts(p, same)) && !createsNothing(same)
  })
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
  let i = 0
  while (i < lines.length) {
    const open = i
    const tags = [...(lines[open] ?? '').matchAll(/<<-?[ \t]*['"\\]?([\w-]+)/g)].map(m => m[1] ?? '')
    const tag = tags.find(t => (lastAt.get(t) ?? -1) > open) // les autres ne sont jamais refermés
    if (tag !== undefined) {
      i++
      while (firstWord(lines[i] ?? '') !== tag) i++
      out.push(blockAt(lines, open, i))
    }
    i++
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

const OPTION = /(?:-[a-zA-Z]*([mF])|--(message|file))(?:=|\s+|(?=["'@$(-]))/y

// Position juste après le guillemet fermant ; seuls les guillemets doubles ont un caractère d'échappement.
function afterQuote(s: string, open: number, escape: string): number {
  const quote = s[open]
  let i = open + 1
  while (i < s.length && s[i] !== quote) i += quote === '"' && s[i] === escape ? 2 : 1
  return i + 1
}

// Position de l'option de message dans la suite d'un « git commit », hors guillemets ; null si une autre commande
// commence avant elle.
function findOption(rest: string, shell: Shell): { end: number; isFile: boolean } | null {
  const escape = shell === 'bash' ? '\\' : '`'
  let i = 0
  while (i < rest.length) {
    const c = rest[i] ?? ''
    const isBlank = c === ' ' || c === '\t'
    if (/[;|\n)]/.test(c) || (c === '&' && rest[i - 1] !== '>')) return null
    if (isBlank || rest[i - 1] === '\n') {
      OPTION.lastIndex = isBlank ? i + 1 : i
      const m = OPTION.exec(rest)
      if (m) return { end: OPTION.lastIndex, isFile: m[1] === 'F' || m[2] === 'file' }
    }
    if (c === '"' || c === "'") i = afterQuote(rest, i, escape)
    else i += c === escape ? 2 : 1
  }
  return null
}

// Première option de message (-m, -am, --message, -F, --file) d'un « git commit », avec le texte qui la suit.
// Un commit cité dans un heredoc ou une here-string n'est pas lancé : il est ignoré.
function messageOption(command: string, blocks: readonly TextBlock[], shell: Shell): MessageOption | null {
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
    const option = findOption(command.slice(from), shell)
    if (!option) continue
    const at = from + option.end
    return { isFile: option.isFile, value: command.slice(at), line: command.slice(0, at).split('\n').length - 1 }
  }
  return null
}

const firstLine = (s: string): string | null => s.split(/\\n|\n/)[0]?.trim() || null

// Mots d'une lecture de fichier qui ne sont pas le nom du fichier.
const READERS = new Set(['cat', 'type', 'gc', 'get-content', 'raw', 'path', 'encoding', 'utf8', 'trim', 'out-string', 'join'])
const namesIn = (s: string): string[] => (s.match(/[\p{L}\p{N}_][\p{L}\p{N}_.-]*/gu) ?? []).map(w => w.toLowerCase())

// Sujet du dernier bloc écrit, avant le commit, dans un de ces fichiers ou variables. Nom entier : « msg » n'est pas « msg-long.txt ».
function blockFor(lines: readonly string[], blocks: readonly TextBlock[], line: number, names: readonly string[]): string | null {
  const wanted = new Set(names.filter(n => !READERS.has(n)))
  if (wanted.size === 0) return null
  return blocks.findLast(b => b.close <= line && namesIn(`${lines[b.open] ?? ''} ${lines[b.close] ?? ''}`).some(n => wanted.has(n)))?.subject ?? null
}

// Sujet d'un commit à partir de la commande : premier -m, ou heredoc / here-string donné comme message (-m, -F).
export function commitSubject(command: string, shell: Shell = 'bash'): string | null {
  const source = command.replaceAll('\r\n', '\n')
  const lines = source.split('\n')
  const blocks = shell === 'powershell' ? hereStrings(lines) : heredocs(lines)
  const option = messageOption(source, blocks, shell)
  if (!option) return null
  const { value, line } = option
  if (option.isFile) {
    const word = /^(?:"([^"\n]*)"|'([^'\n]*)'|([^\s"';|&)]+))/.exec(value)
    const file = word?.[1] ?? word?.[2] ?? word?.[3] ?? ''
    if (file !== '-') return blockFor(lines, blocks, line, namesIn(file.split(/[\\/]/).at(-1) ?? ''))
    // « -F - » : le bloc est sur la ligne du commit, qu'il l'ouvre (<<) ou la précède ('@ | git commit) ; sinon le seul bloc.
    const piped = blocks.find(b => b.open === line || b.close === line) ?? (blocks.length === 1 ? blocks[0] : undefined)
    return piped?.subject ?? null
  }
  const opensBlock = shell === 'powershell' ? /^\(?\s*@['"][ \t]*\n/ : /^"?\$\(\s*cat\s*<</
  if (opensBlock.test(value)) return blocks.find(b => b.open >= line)?.subject ?? null
  const ansi = /^\$'((?:[^'\\]|\\.)*)'/.exec(value)
  if (ansi) return firstLine((ansi[1] ?? '').replace(/\\(['"\\])/g, '$1'))
  // Message calculé : variable, $(cat msg.txt), (Get-Content msg.txt). Sans bloc connu, il n'y a pas de sujet à lire.
  const computed = /^(?:"?\$\{?(\w+)\}?(?:"|(?=\s|$|[;&|.]))|("?\$\(|"?`|\()([^)`\n]{0,300}))/.exec(value)
  if (computed) return blockFor(lines, blocks, line, namesIn(computed[1] ?? computed[3] ?? ''))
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

// Message d'erreur « already exists » de gh (« a pull request for branch "x" into branch "main" already exists »), de GitHub
// (« GraphQL: A pull request already exists for … ») ou de glab. Un texte peut le précéder (« gh : » de PowerShell), mais
// un titre de commit qui cite seulement la phrase n'en est pas un.
function saysPrExists(raw: string): boolean {
  const line = raw.toLowerCase()
  const hasInOrder = (...parts: string[]): boolean => {
    let at = 0
    for (const p of parts) {
      const found = line.indexOf(p, at)
      if (found < 0) return false
      at = found + p.length
    }
    return true
  }
  return (
    hasInOrder('a pull request for branch', 'into branch', 'already exists') ||
    hasInOrder('graphql:', 'a pull request already exists for') ||
    hasInOrder('pull request create failed', 'a pull request already exists for') ||
    hasInOrder('another open merge request already exists')
  )
}

const ONLY_URL = new RegExp(`^${PR_URL.source}$`)
// Lignes que PowerShell 5.1 ajoute après un message d'erreur, avant la suite de la sortie.
const PS_ERROR_LINE = /^(?:\+|at .*:\d+|au caract)/i

// Lecture d'une sortie : nombre de messages « already exists », numéros des PR existantes (première URL seule sur sa
// ligne après le message de gh ou de glab) et URL qui sont seules sur leur ligne ailleurs.
function readOutput(text: string): { messages: number; existing: Set<number>; others: Map<string, PrInfo> } {
  const existing = new Set<number>()
  const others = new Map<string, PrInfo>()
  let messages = 0
  let isNext = false // un message vient d'annoncer l'URL d'une PR existante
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
    if (line !== '' && !PS_ERROR_LINE.test(line)) isNext = false
  }
  return { messages, existing, others }
}

// PR que l'utilisateur a demandé d'ignorer (pr_create.ignore_urls) : même URL, à la casse près.
export const isIgnoredPr = (cfg: ActivityConfig, url: string | null): boolean => url !== null && cfg.prIgnore.has(url.toLowerCase())

const prsIn = (text: string): PrInfo[] => [...text.matchAll(new RegExp(PR_URL.source, 'g'))].map(m => ({ number: Number(m[1]), url: cleanRef(m[0]), action: null }))

// Une création de PR a-t-elle réussi ? Erreur d'outil = échec. Une opération git « created » ou une URL prouve le
// succès ; à défaut, les marqueurs d'échec tranchent (pr : null, sans preuve). Une PR ignorée ne compte jamais.
// Après un message « already exists », il faut qu'une autre création ait pu réussir (creates : voir prCreateCount) ;
// la PR créée est celle du signal si elle n'existait pas, sinon la seule autre URL qui est seule sur sa ligne.
export function prCreateOutcome(cfg: ActivityConfig, isError: boolean, text: string, op: GitOp | null, creates = 1): { ok: boolean; pr: PrInfo | null } {
  const failed = { ok: false, pr: null }
  if (isError) return failed
  const { messages, existing, others } = readOutput(text)
  const isIgnored = (p: PrInfo): boolean => isIgnoredPr(cfg, p.url)
  const found = prsIn(text)
  let fromOp = prFromGitOp(op)
  // Signal sans URL : elle est dans la sortie.
  if (fromOp && fromOp.url === null && fromOp.number !== null) fromOp = { ...fromOp, url: found.find(p => p.number === fromOp?.number)?.url ?? null }
  if (fromOp && isIgnored(fromOp)) fromOp = null
  if (messages > 0) {
    if (creates <= messages) return failed
    if (fromOp?.action === 'created' && fromOp.number !== null && !existing.has(fromOp.number)) return { ok: true, pr: fromOp }
    const fresh = [...others.values()].filter(p => p.number !== null && !existing.has(p.number) && !isIgnored(p))
    return fresh.length === 1 ? { ok: true, pr: fresh[0] ?? null } : failed
  }
  if (fromOp?.action === 'created' || (fromOp && fromOp.action === null)) return { ok: true, pr: fromOp }
  // Une PR ignorée dont l'URL est seule sur sa ligne est celle que la commande vient de créer ; dans une phrase, elle est citée.
  if (creates === 1 && [...others.values()].some(isIgnored) && ![...others.values()].some(p => !isIgnored(p))) return failed
  const fromText = found.find(p => !isIgnored(p))
  if (fromText) return { ok: true, pr: fromText }
  if (found.length > 0 || anyMatch(cfg.prFailureMarkers, text)) return failed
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
