// Fonctions pures de qa-guardian : aucune ne reçoit `$`, toutes se testent seules.
import type { CheckId, Finding, Level, Report, Scope } from '../types'

export const REPORT_FILE = 'qa-report.md'

/** Fichiers interdits au commit : leur contenu n'est jamais lu (exclus du diff). */
export const FORBIDDEN_PATHSPECS = [
  ':(exclude,glob)**/.env',
  ':(exclude,glob)**/.env.*',
  ':(exclude,glob)**/*.key',
  ':(exclude,glob)**/*.pem',
]

const ENV_TEMPLATE = /^\.env\.(example|sample|template|dist)$/i

export function baseOf(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1)
}

export function isForbiddenFile(path: string): boolean {
  const base = baseOf(path)
  if (/^\.env(\..+)?$/i.test(base)) return !ENV_TEMPLATE.test(base)
  return /\.(key|pem)$/i.test(base)
}

/** Fichiers qui ne devraient presque jamais partir dans un commit. */
const UNINTENDED: readonly [RegExp, string][] = [
  [/(^|\/)node_modules\//, 'dépendances installées'],
  [/(^|\/)(dist|build|out|\.next|coverage)\//, 'sortie de build ou de couverture'],
  [/\.log$/i, 'fichier de log'],
  [/(^|\/)(\.DS_Store|Thumbs\.db|desktop\.ini)$/i, 'fichier système'],
  [/\.(tmp|swp|swo|bak|orig)$/i, 'fichier temporaire'],
  [/(^|\/)qa-report\.md$/, 'rapport qa-guardian'],
]

export const LARGE_COMMIT = 30

// Les crochets ([D], [M]) évitent que ce fichier se signale lui-même.
const TODO = /\b(TO[D]O|FIX[M]E)\b/

type SecretRule = { re: RegExp; label: string; level: Level }

const SECRETS: readonly SecretRule[] = [
  { re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/, label: 'clé privée', level: 'block' },
  { re: /\bAKIA[0-9A-Z]{16}\b/, label: 'clé AWS', level: 'block' },
  { re: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/, label: 'jeton GitHub', level: 'block' },
  { re: /\bsk-(ant-)?[A-Za-z0-9_-]{20,}/, label: 'clé API (sk-…)', level: 'block' },
  { re: /\b[rs]k_live_[A-Za-z0-9]{16,}/, label: 'clé Stripe live', level: 'block' },
  { re: /\bxox[abprs]-[A-Za-z0-9-]{10,}/, label: 'jeton Slack', level: 'block' },
  { re: /\bAIza[0-9A-Za-z_-]{35}\b/, label: 'clé Google API', level: 'block' },
  {
    re: /(api[_-]?key|secret|passw(or)?d|token)["']?\s*[:=]\s*["'][^"'\s]{12,}["']/i,
    label: 'secret en clair (affectation)',
    level: 'block',
  },
  // Les clés anon Supabase sont des JWT publics : avertissement seulement.
  { re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/, label: 'JWT', level: 'warn' },
]

export type AddedLine = { file: string; line: number; text: string }

/** Lignes ajoutées d'un `git diff -U0`, avec leur fichier et leur numéro. */
export function parseDiff(diff: string): AddedLine[] {
  const added: AddedLine[] = []
  let file = ''
  let line = 0
  // Un `+++ ` n'est un en-tête qu'entre `diff --git` et le premier `@@` : ailleurs, c'est une ligne ajoutée.
  let isHeader = false
  for (const raw of diff.split('\n')) {
    if (raw.startsWith('diff --git ')) {
      isHeader = true
      file = ''
      continue
    }
    if (isHeader && raw.startsWith('+++ ')) {
      const path = raw.slice(4).replace(/^"(.*)"$/, '$1')
      file = path.startsWith('b/') ? path.slice(2) : ''
      continue
    }
    const hunk = /^@@ -\S+ \+(\d+)/.exec(raw)
    if (hunk) {
      isHeader = false
      line = Number(hunk[1])
      continue
    }
    if (!isHeader && file && raw.startsWith('+')) {
      added.push({ file, line, text: raw.slice(1) })
      line += 1
    }
  }
  return added
}

/** Toutes les lignes d'un fichier non suivi, comme si elles étaient ajoutées. */
export function linesOf(file: string, text: string): AddedLine[] {
  return text.split('\n').map((t, i) => ({ file, line: i + 1, text: t }))
}

/** Secrets et TODO dans les lignes ajoutées. La valeur trouvée n'est jamais recopiée. */
export function scanLines(lines: readonly AddedLine[]): Finding[] {
  const found: Finding[] = []
  for (const { file, line, text } of lines) {
    const rule = SECRETS.find(s => s.re.test(text))
    if (rule) found.push({ check: 'secrets', level: rule.level, message: `${file}:${line} — ${rule.label}` })
    const todo = TODO.exec(text)
    if (todo) found.push({ check: 'todo', level: 'warn', message: `${file}:${line} — ${todo[1]} non résolu` })
  }
  return found
}

export function checkFiles(files: readonly string[], unstaged: readonly string[] = []): Finding[] {
  const found: Finding[] = []
  for (const file of files) {
    if (isForbiddenFile(file)) {
      found.push({ check: 'secrets', level: 'block', message: `${file} — fichier sensible (.env, *.key, *.pem)` })
      continue
    }
    const hit = UNINTENDED.find(([re]) => re.test(file))
    if (hit) found.push({ check: 'files', level: 'warn', message: `${file} — ${hit[1]}` })
  }
  if (files.length > LARGE_COMMIT) {
    found.push({ check: 'files', level: 'warn', message: `${files.length} fichiers dans le commit : vérifier qu'ils sont tous voulus` })
  }
  if (unstaged.length > 0) {
    const list = unstaged.slice(0, 5).join(', ') + (unstaged.length > 5 ? '…' : '')
    found.push({ check: 'files', level: 'info', message: `${unstaged.length} fichier(s) modifié(s) hors commit : ${list}` })
  }
  return found
}

/** Noms de fichiers de `git diff --name-only` / `git ls-files`, une ligne chacun. */
export function splitNames(stdout: string): string[] {
  return stdout
    .split('\n')
    .map(s => s.trim())
    .filter(s => s !== '')
}

/** Dernières lignes utiles d'une sortie de test ou de lint, pour le rapport. */
export function tail(output: string, count = 3): string {
  const lines = output
    .replace(/\x1b\[[0-9;]*m/g, '')
    .split('\n')
    .map(s => s.trim())
    .filter(s => s !== '')
  return lines.slice(-count).join(' │ ').slice(0, 300)
}

export function worst(findings: readonly Finding[]): Report['level'] {
  if (findings.some(f => f.level === 'block')) return 'block'
  return findings.some(f => f.level === 'warn') ? 'warn' : 'ok'
}

export type Shell = 'Bash' | 'PowerShell'

/** `nested` : textes entre guillemets ou `$(…)`, qui peuvent contenir eux-mêmes une commande (`bash -c "…"`). */
/** `hasCode` : contient `$(…)` ou des accents graves, exécutés quelle que soit la commande. */
type Word = { text: string; nested: string[]; hasCode: boolean }
/** Une commande simple, ou le début / la fin d'un sous-shell. */
type Item = Word[] | '(' | ')'
/** Texte donné en entrée à une commande ; `isDocument` : rien n'indique qu'il soit exécuté. */
type Body = { text: string; isDocument: boolean }
type Tokens = { items: Item[]; bodies: Body[]; isOpen: boolean }

const ESCAPE: Record<Shell, string> = { Bash: '\\', PowerShell: '`' }
// En Bash, « \ » n'échappe ici que ces caractères : `cd D:\projets` garde ses séparateurs.
const BASH_ESCAPABLE = /[\s"'`$&|;<>(){}\\#*?!~]/
// Début d'un heredoc Bash : `<<EOF`, `<<-'EOF'`, `<<\EOF`.
const HEREDOC = /(?<!<)<<(?!<)-?[ \t]*\\?(?:"([^"]+)"|'([^']+)'|([^\s"'\\;|&<>()$`]+))/g

/** Ce qui suit le mot de fin d'un heredoc sur sa ligne (rien, ou `)…`) ; `null` si la ligne n'est pas cette fin. */
function afterDelimiter(line: string, delimiter: string): string | null {
  const text = line.trimStart()
  if (!text.startsWith(delimiter)) return null
  const rest = text.slice(delimiter.length).trimStart()
  return rest === '' || rest.startsWith(')') ? rest : null
}

/** Retire les heredocs : leur texte n'est pas du code pour la ligne qui les porte. */
function takeHeredocs(command: string): { code: string; bodies: Body[] } {
  const lines = command.split('\n')
  const code: string[] = []
  const bodies: Body[] = []
  let next = 0
  while (next < lines.length) {
    let line = lines[next] ?? ''
    next += 1
    let from = 0
    while (from >= 0) {
      HEREDOC.lastIndex = from
      const m = HEREDOC.exec(line)
      if (!m) break
      const delimiter = m[1] ?? m[2] ?? m[3] ?? ''
      const end = lines.findIndex((l, i) => i >= next && afterDelimiter(l, delimiter) !== null)
      if (end < 0) {
        from = HEREDOC.lastIndex // jamais fermé : ce n'est pas un heredoc
        continue
      }
      line = line.slice(0, m.index) + line.slice(m.index + m[0].length)
      bodies.push({ text: lines.slice(next, end).join('\n'), isDocument: !RUNS_INPUT.test(line) })
      line += afterDelimiter(lines[end] ?? '', delimiter) ?? ''
      next = end + 1
      from = 0
    }
    code.push(line)
  }
  return { code: code.join('\n'), bodies }
}

/** Fin du commentaire qui commence en `i` (`#`, ou `<# … #>` en PowerShell) ; `i` si ce n'en est pas un. */
function endOfComment(s: string, i: number, shell: Shell, isWordStart: boolean): number {
  if (shell === 'PowerShell' && s.startsWith('<#', i)) {
    const end = s.indexOf('#>', i + 2)
    return end < 0 ? s.length : end + 2
  }
  // `$(date)#1` : au milieu d'un mot, `#` est un caractère ordinaire.
  if (s[i] !== '#' || !isWordStart) return i
  const eol = s.indexOf('\n', i)
  return eol < 0 ? s.length : eol
}

/** Position du guillemet double fermant, ou -1. `from` : juste après l'ouvrant. */
function endOfDouble(s: string, from: number, shell: Shell): number {
  let i = from
  while (i < s.length) {
    if (s[i] === ESCAPE[shell]) {
      i += 2
    } else if (s[i] === '"') {
      if (shell !== 'PowerShell' || s[i + 1] !== '"') return i
      i += 2
    } else if (s.startsWith('$(', i)) {
      const end = endOfParens(s, i + 2, shell)
      if (end < 0) return -1
      i = end + 1
    } else {
      i += 1
    }
  }
  return -1
}

/** Position de la parenthèse fermante, ou -1. `from` : juste après l'ouvrante. */
function endOfParens(s: string, from: number, shell: Shell): number {
  let depth = 1
  let i = from
  let escapedTo = -1 // une espace échappée ne termine pas le mot
  while (i < s.length) {
    const c = s[i]
    if (c === ESCAPE[shell]) {
      i += 2
      escapedTo = i
      continue
    }
    const afterComment = endOfComment(s, i, shell, i !== escapedTo && /[\s;&|(]/.test(s[i - 1] ?? ''))
    if (afterComment > i) {
      i = afterComment
      continue
    }
    if (c === "'" || c === '"') {
      const quoted = readQuoted(s, i, s.slice(from, i), shell)
      if (quoted.isOpen) return -1
      i = quoted.next
      continue
    }
    if (c === '(') {
      depth += 1
    } else if (c === ')') {
      depth -= 1
      if (depth === 0) return i
    }
    i += 1
  }
  return -1
}

type Quoted = { text: string; next: number; isOpen: boolean }

/** Texte entre guillemets qui commence en `at` ; `before` est le début du mot (`@` ou `$` changent la règle). */
function readQuoted(s: string, at: number, before: string, shell: Shell): Quoted {
  const q = s[at] ?? ''
  const slice = (end: number, width = 1): Quoted =>
    end < 0
      ? { text: s.slice(at + 1), next: s.length, isOpen: true }
      : { text: s.slice(at + 1, end), next: end + width, isOpen: false }
  // Here-string PowerShell : @' … '@, la fermeture est seule en début de ligne.
  if (shell === 'PowerShell' && before.endsWith('@') && /^[ \t]*\r?\n/.test(s.slice(at + 1, at + 80))) {
    return slice(s.indexOf(`\n${q}@`, at + 1), 3)
  }
  if (q === '"') {
    const r = slice(endOfDouble(s, at + 1, shell))
    const text = shell === 'Bash' ? r.text.replace(/\\([\\"$`])/g, '$1') : r.text.replace(/`(.)|"(")/g, '$1$2')
    return { ...r, text }
  }
  // $'…' de Bash : seul cas où une apostrophe s'échappe.
  if (shell === 'Bash' && before.endsWith('$')) {
    const m = /^(?:[^'\\]|\\[\s\S])*'/.exec(s.slice(at + 1))
    return slice(m ? at + m[0].length : -1)
  }
  return slice(s.indexOf("'", at + 1))
}

// Commandes qui exécutent leur entrée : `bash <<EOF`, `cat <<EOF | sh`.
const RUNS_INPUT = /\b(ba|z|da|k|fi)?sh\b|\b(ssh|eval|source|xargs|pwsh|powershell|cmd|wsl|docker|python3?|node)\b/i
// Mots suivis d'une parenthèse qui n'est pas une valeur.
const PS_BLOCK = /^(if|elseif|while|until|for|foreach|switch|catch|param|function)$/i

/** Découpe une ligne en commandes et en mots, guillemets résolus, redirections retirées. */
function tokenize(command: string, shell: Shell): Tokens {
  const { code: s, bodies } = shell === 'Bash' ? takeHeredocs(command) : { code: command, bodies: [] }
  const items: Item[] = []
  let words: Word[] = []
  let word: Word | null = null
  let isTarget = false // le prochain mot est la cible d'une redirection
  let isOpen = false
  let i = 0

  const add = (text: string, nested?: string, hasCode = false): void => {
    word ??= { text: '', nested: [], hasCode: false }
    word.hasCode ||= hasCode
    word.text += text
    if (nested !== undefined) word.nested.push(nested)
  }
  const endWord = (): void => {
    if (word === null) return
    // `"git com"'mit'` : les morceaux ne disent rien, l'ensemble si.
    if (word.nested.length > 1) word.nested.push(word.text)
    // `bash <<< "…"` : la cible n'est pas un argument, mais peut être une commande.
    if (isTarget) bodies.push(...word.nested.map(text => ({ text, isDocument: false })))
    else words.push(word)
    isTarget = false
    word = null
  }
  const endCommand = (): void => {
    endWord()
    isTarget = false
    if (words.length > 0) items.push(words)
    words = []
  }
  const textSoFar = (): string | null => (word === null ? null : word.text)

  /** Ajoute `s[i..end]` d'un bloc au mot en cours, sans le découper ; `skip` : taille de l'ouverture. */
  const addBlock = (end: number, skip: number): void => {
    isOpen ||= end < 0
    const stop = end < 0 ? s.length : end
    add(s.slice(i, stop + 1), s.slice(i + skip, stop), true)
    i = stop + 1
  }
  // PowerShell : `-m (…)` est une valeur, `if (…)` une condition suivie d'autres commandes.
  const isArgument = (): boolean => {
    const first = words[0]?.text ?? textSoFar()
    return shell === 'PowerShell' && first !== null && !PS_BLOCK.test(first)
  }

  while (i < s.length) {
    const c = s[i] ?? ''
    const afterComment = endOfComment(s, i, shell, textSoFar() === null)
    if (afterComment > i) {
      i = afterComment
      continue
    }
    const following = s[i + 1] ?? ''
    if (c === ESCAPE[shell]) {
      const lineBreak = /^\r?\n/.exec(s.slice(i + 1, i + 3))
      if (lineBreak) {
        endWord()
        i += 1 + lineBreak[0].length
      } else if (shell === 'PowerShell' || BASH_ESCAPABLE.test(following)) {
        add(following)
        i += 2
      } else {
        add(c)
        i += 1
      }
    } else if (c === '"' || c === "'") {
      const r = readQuoted(s, i, textSoFar() ?? '', shell)
      add(r.text, r.text, c === '"' && /\$\(|`/.test(s.slice(i, r.next)))
      isOpen ||= r.isOpen
      i = r.next
    } else if (c === '$' && following === '(') {
      addBlock(endOfParens(s, i + 2, shell), 2)
    } else if (c === '(' && isArgument()) {
      addBlock(endOfParens(s, i + 1, shell), 1)
    } else if (c === '`') {
      // Bash seulement : en PowerShell, c'est l'échappement traité plus haut.
      addBlock(s.indexOf('`', i + 1), 1)
    } else if (c === '=' && shell === 'PowerShell' && words.length === 0 && /^\$[\w:]+\+?$/.test(textSoFar() ?? '')) {
      // `$out=git commit` : la commande commence après le signe égal.
      add(c)
      endWord()
      i += 1
    } else if ((c === '$' || c === '@') && following === '{' && s.includes('}', i)) {
      const stop = s.indexOf('}', i) + 1
      add(s.slice(i, stop))
      i = stop
    } else if (c === '&' && following === '>') {
      endWord()
      i += 1
    } else if (c === '>' || c === '<') {
      // `2>` ou `*>` : le numéro de flux n'est pas un argument.
      if (/^(\d+|\*)$/.test(textSoFar() ?? '')) word = null
      endWord()
      isTarget = true
      i += /^[<>]+[|&]?/.exec(s.slice(i))?.[0].length ?? 1
    } else if (c === '(' || c === ')') {
      endCommand()
      items.push(c)
      i += 1
    } else if (
      /[;|&\n]/.test(c) ||
      (/[{}]/.test(c) && (shell === 'PowerShell' || (textSoFar() === null && (c === '}' || /\s/.test(following)))))
    ) {
      endCommand()
      i += 1
    } else if (/\s/.test(c)) {
      endWord()
      i += 1
    } else {
      add(c)
      i += 1
    }
  }
  endCommand()
  return { items, bodies, isOpen }
}

/**
 * `gitArgs` : `--git-dir` / `--work-tree` de la commande, relatifs à `cwd`.
 * `unclear` : il y a un commit, mais impossible de savoir ce qu'il emporterait.
 */
export type CommitIntent = { scope: Scope; cwd?: string; gitArgs?: string[] } | { unclear: string } | null

/** Dossier courant : `undefined` = celui de la session, `null` = inconnu. */
type Cwd = string | undefined | null

const isAbsolute = (p: string): boolean => /^([A-Za-z]:)?[\\/]/.test(p)
const joinPath = (base: Cwd, p: string): Cwd => {
  if (base === undefined || isAbsolute(p)) return p
  return base === null ? null : `${base}/${p}`
}

// Mots qui peuvent précéder une commande : `if cd x; then …`.
const KEYWORD = /^(if|then|elif|else|while|until|do|!|command|builtin)$/
// `cd` et ses équivalents PowerShell (insensibles à la casse).
const CD = /^(cd|chdir|sl|Set-Location|Push-Location|pushd)$/i
const POPD = /^(popd|Pop-Location)$/i
const PS_PATH = /^(path|literalpath|lp|pspath)$/i
const PS_SWITCH = /^(passthru|verbose|vb|debug|db)$/i
const PS_WITH_VALUE =
  /^(erroraction|ea|warningaction|wa|informationaction|infa|progressaction|proga|errorvariable|ev|warningvariable|wv|informationvariable|iv|outvariable|ov|outbuffer|ob|pipelinevariable|pv|stackname)$/i

/** Dossier visé par les arguments d'un `cd`, ou `null` si on ne sait pas les lire. */
function cdTarget(args: readonly string[]): string | null {
  let target: string | null = null
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? ''
    if (arg === '--' || /^-[PLe@]+$/.test(arg)) continue
    let path = arg
    if (arg.startsWith('-')) {
      const [, name = '', attached = ''] = /^-(\w+)(?::(.*))?$/.exec(arg) ?? []
      if (PS_SWITCH.test(name)) continue
      const isPath = PS_PATH.test(name)
      if (!isPath && !PS_WITH_VALUE.test(name)) return null
      if (attached === '') i += 1
      if (!isPath) continue
      path = attached === '' ? (args[i] ?? '') : attached
    }
    if (target !== null || path === '') return null
    target = path
  }
  return target
}

const GIT = /(^|[\\/])git(\.exe)?$/i
const STAGES = new Set(['add', 'rm', 'mv', 'stage'])
// Options globales de git dont la valeur est le mot suivant, sans effet sur ce qui est committé.
const GIT_WITH_VALUE = new Set(['-c', '--namespace', '--super-prefix', '--config-env', '--attr-source'])
const GIT_FLAGS = new Set([
  '-p', '-P', '--paginate', '--no-pager', '--no-replace-objects', '--no-lazy-fetch', '--no-optional-locks', '--no-advice',
  '--bare', '--literal-pathspecs', '--glob-pathspecs', '--noglob-pathspecs', '--icase-pathspecs', '--exec-path',
  '--html-path', '--man-path', '--info-path', '--version', '--help', '-v', '-h',
])

type GitCall = { sub: string; rest: string[]; dirs: string[]; gitArgs: string[]; hasUnknown: boolean }

/** Lit `git [options globales] sous-commande …`, à partir du mot qui suit `git`. */
function parseGit(args: readonly string[]): GitCall {
  const dirs: string[] = []
  const gitArgs: string[] = []
  let hasUnknown = false
  let i = 0
  for (; i < args.length; i += 1) {
    const arg = args[i] ?? ''
    if (!arg.startsWith('-')) break
    const [, place = '', attached] = /^(--git-dir|--work-tree)(?:=([\s\S]*))?$/.exec(arg) ?? []
    if (place !== '') {
      if (attached === undefined) i += 1
      gitArgs.push(place, attached ?? args[i] ?? '')
    } else if (arg === '-C') {
      i += 1
      dirs.push(args[i] ?? '')
    } else if (GIT_WITH_VALUE.has(arg)) {
      i += 1
    } else if (!arg.includes('=') && !GIT_FLAGS.has(arg)) {
      hasUnknown = true
    }
  }
  return { sub: args[i] ?? '', rest: args.slice(i + 1), dirs, gitArgs, hasUnknown }
}

// Options de `git commit` dont la valeur est le mot suivant (pas un chemin).
const LONG_WITH_VALUE = new Set([
  '--message', '--file', '--author', '--date', '--template', '--reuse-message', '--reedit-message',
  '--fixup', '--squash', '--cleanup', '--trailer', '--pathspec-from-file',
])
const SHORT_WITH_VALUE = 'mFCct'

type CommitArgs = { isAll: boolean; hasPaths: boolean }

function commitArgs(args: readonly string[]): CommitArgs {
  let isAll = false
  let hasPaths = false
  let isValueNext = false
  let isAfterDashes = false
  for (const t of args) {
    if (isValueNext) {
      isValueNext = false
    } else if (isAfterDashes) {
      hasPaths = true
    } else if (t === '--') {
      isAfterDashes = true
    } else if (t.startsWith('--')) {
      if (t === '--all') isAll = true
      if (t === '--include' || t === '--only' || t.startsWith('--pathspec-from-file')) hasPaths = true
      isValueNext = LONG_WITH_VALUE.has(t)
    } else if (t.startsWith('-') && t.length > 1) {
      for (const [i, ch] of [...t.slice(1)].entries()) {
        if (ch === 'a') isAll = true
        if (SHORT_WITH_VALUE.includes(ch)) {
          isValueNext = i === t.length - 2
          break
        }
      }
    } else {
      hasPaths = true
    }
  }
  return { isAll, hasPaths }
}

/** `isRun` : le texte analysé vient d'une ligne qui peut exécuter ce qu'elle affiche ou écrit. */
type State = { cwd: Cwd; hasStaged: boolean; isRun: boolean }

// Commandes dont les arguments sont du texte : `sed 's/a/git commit/' f.md` ne committe rien.
const TEXT_ONLY = /^(sed|grep|egrep|fgrep|rg|echo|printf)$/
// Commandes qui n'exécutent pas ce qu'elles lisent ou écrivent.
const HARMLESS =
  /^(sed|grep|egrep|fgrep|rg|echo|printf|cat|head|tail|wc|sort|uniq|cut|tr|tee|diff|ls|pwd|cd|pushd|popd|mkdir|touch|cp|mv|rm|chmod|date|sleep|test|\[|\[\[|true|false|:|exit|fi|done|git|gh)$/

/** Nom de la commande, après les mots-clés et les affectations (`if A=1 grep …`) ; `undefined` s'il n'y en a pas. */
const commandName = (words: readonly Word[]): string | undefined =>
  words.find(w => !KEYWORD.test(w.text) && !/^\w+=/.test(w.text))?.text

/**
 * La ligne peut-elle exécuter un texte affiché ou écrit par une de ses commandes (`echo … | sh`, `time ./script`) ?
 * Dans le doute (commande inconnue, `$(…)`), oui.
 */
function canRunText(items: readonly Item[]): boolean {
  return items.some(item => {
    if (typeof item === 'string') return false
    if (item.some(w => w.hasCode)) return true
    const name = commandName(item)
    return name !== undefined && !HARMLESS.test(name)
  })
}

function intentOf(call: GitCall, state: State): CommitIntent {
  if (call.sub !== 'commit') {
    return call.hasUnknown && call.rest.includes('commit') ? { unclear: 'option git inconnue avant commit' } : null
  }
  const cwd = call.dirs.reduce((base: Cwd, dir) => joinPath(base, dir), state.cwd)
  if (cwd === null) return { unclear: 'dossier du commit inconnu (cd sans chemin lisible)' }
  const args = commitArgs(call.rest)
  const scope: Scope = state.hasStaged ? 'worktree' : args.isAll || args.hasPaths ? 'all' : 'staged'
  return {
    scope,
    ...(cwd === undefined ? {} : { cwd }),
    ...(call.gitArgs.length === 0 ? {} : { gitArgs: call.gitArgs }),
  }
}

/** `size` : longueur du texte d'où viennent les jetons ; un texte imbriqué est plus court, la recherche s'arrête donc. */
function findCommit({ items, bodies }: Tokens, shell: Shell, state: State, size: number): CommitIntent {
  const pushed: Cwd[] = []
  const subshells: Cwd[] = []
  const isRun = state.isRun || canRunText(items)
  // Commit trouvé dans un texte (`bash -c "…"`) : ne sert que si la ligne n'en contient pas un vrai.
  let inText: CommitIntent = null
  const search = (text: string, isDocument = false): void => {
    if (text.length >= size || !/\bgit\b/i.test(text)) return
    const inner: State = { ...state, isRun }
    const found = findCommit(tokenize(text, shell), shell, inner, text.length)
    // Un heredoc est souvent un document qui cite un commit : illisible, on vérifie l'index plutôt que de refuser.
    inText ??= isDocument && found && 'unclear' in found ? { scope: 'staged' } : found
    state.hasStaged ||= inner.hasStaged
  }

  for (const item of items) {
    if (item === '(' || item === ')') {
      // Un sous-shell Bash ne change pas le dossier de la suite ; en PowerShell, si.
      if (shell === 'PowerShell') continue
      if (item === '(') subshells.push(state.cwd)
      else if (subshells.length > 0) state.cwd = subshells.pop()
      continue
    }
    const words = item.map(w => w.text)
    while (words.length > 0 && KEYWORD.test(words[0] ?? '')) words.shift()
    const [name = '', ...args] = words
    if (CD.test(name)) {
      const isPush = /^push/i.test(name)
      if (isPush) pushed.push(state.cwd)
      // `Push-Location` seul empile le dossier courant sans en changer.
      if (isPush && shell === 'PowerShell' && args.length === 0) continue
      const target = cdTarget(args)
      state.cwd = target === null ? null : joinPath(state.cwd, target)
    } else if (POPD.test(name)) {
      if (pushed.length > 0) state.cwd = pushed.pop()
    } else {
      for (const [i, word] of words.entries()) {
        if (!GIT.test(word)) continue
        const call = parseGit(words.slice(i + 1))
        const intent = intentOf(call, state)
        if (intent) return intent
        if (STAGES.has(call.sub)) state.hasStaged = true
      }
    }
    if (shell === 'Bash' && !isRun && TEXT_ONLY.test(commandName(item) ?? '')) continue
    for (const word of item) for (const text of word.nested) search(text)
  }
  for (const { text, isDocument } of bodies) search(text, isDocument)
  return inText
}

/**
 * Ce que `command` committerait : `staged` (l'index), `all` (`-a` ou des chemins nommés),
 * `worktree` (un `git add`/`rm`/`mv` le précède dans la même ligne, l'index n'est pas encore rempli).
 * `cwd` suit `cd dir &&`, `pushd dir … popd` et `git -C dir`.
 */
export function commitIntent(command: string, shell: Shell = 'Bash'): CommitIntent {
  const tokens = tokenize(command, shell)
  if (tokens.isOpen) {
    return /\bgit\b[\s\S]*\bcommit\b/i.test(command) ? { unclear: 'guillemet ou parenthèse jamais fermé' } : null
  }
  return findCommit(tokens, shell, { cwd: undefined, hasStaged: false, isRun: false }, command.length)
}

/** Chemin Git Bash (`/d/projet`) en chemin Windows (`D:/projet`) ; les autres sont rendus tels quels. */
export function fromGitBash(path: string): string {
  return path.replace(/^\/([a-z])(?:\/|$)/i, (_, drive: string) => `${drive.toUpperCase()}:/`)
}

export function unclearText(why: string): string {
  return [
    `qa-guardian a bloqué le commit : commande non analysable, ${why}.`,
    'Lance le commit seul, avec un chemin complet (ex. git -C "D:/projet" commit -m "…"), ou /qa off pour désactiver le garde.',
  ].join('\n')
}

export type Pm = 'pnpm' | 'yarn' | 'npm'

export function packageManager(has: { pnpm: boolean; yarn: boolean }): Pm {
  if (has.pnpm) return 'pnpm'
  return has.yarn ? 'yarn' : 'npm'
}

/** Scripts `test` et `lint` d'un package.json ; le stub `npm init` ne compte pas. */
export function scriptsOf(json: string): { test: boolean; lint: boolean } {
  try {
    const parsed: unknown = JSON.parse(json)
    const scripts =
      typeof parsed === 'object' && parsed !== null && 'scripts' in parsed ? parsed.scripts : undefined
    if (typeof scripts !== 'object' || scripts === null) return { test: false, lint: false }
    const s = scripts as Record<string, unknown>
    const test = typeof s.test === 'string' && !/no test specified/.test(s.test)
    return { test, lint: typeof s.lint === 'string' }
  } catch {
    return { test: false, lint: false }
  }
}

export type Parsed = { kind: 'run'; report: boolean } | { kind: 'toggle'; on: boolean } | { kind: 'help' }

export function parseCommand(args: string): Parsed {
  const words = args.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return { kind: 'run', report: false }
  if (words.length === 1 && (words[0] === '--report' || words[0] === 'report')) return { kind: 'run', report: true }
  if (words.length === 1 && (words[0] === 'on' || words[0] === 'off')) return { kind: 'toggle', on: words[0] === 'on' }
  return { kind: 'help' }
}

const LABEL: Record<CheckId, string> = {
  tests: 'Tests',
  lint: 'Lint',
  todo: 'TODO / FIXME',
  secrets: 'Secrets',
  files: 'Fichiers',
  git: 'Git',
}

const ICON: Record<Level, string> = { block: '✖', warn: '⚠', info: 'ℹ' }

export function headline(report: Report): string {
  const blocks = report.findings.filter(f => f.level === 'block').length
  const warns = report.findings.filter(f => f.level === 'warn').length
  if (report.level === 'ok' && report.isEmpty) return 'ℹ rien à vérifier (aucune modification git, pas de script test ni lint)'
  if (report.level === 'ok') return `✓ QA OK (${report.files} fichier(s))`
  if (report.level === 'warn') return `⚠ ${warns} avertissement(s)`
  return `✖ ${blocks} problème(s) bloquant(s)` + (warns > 0 ? `, ${warns} avertissement(s)` : '')
}

export function denyText(report: Report): string {
  const lines = report.findings.filter(f => f.level === 'block').map(f => `- ${f.message}`)
  return [`qa-guardian a bloqué le commit :`, ...lines, 'Corrige puis relance (ou /qa off pour désactiver le garde).'].join(
    '\n',
  )
}

function stamp(ms: number): string {
  const d = new Date(ms)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

const SCOPE: Record<Scope, string> = {
  staged: 'fichiers indexés (git add)',
  all: 'tous les fichiers suivis modifiés (commit -a)',
  worktree: 'modifications depuis HEAD',
}

export function toMarkdown(report: Report): string {
  const out = [
    '# Rapport qa-guardian',
    '',
    `- Date : ${stamp(report.at)}`,
    `- Périmètre : ${SCOPE[report.scope]} — ${report.files} fichier(s)`,
    `- Résultat : **${headline(report)}**`,
    '',
  ]
  for (const check of Object.keys(LABEL) as CheckId[]) {
    const items = report.findings.filter(f => f.check === check)
    if (check === 'git' && items.length === 0) continue
    out.push(`## ${LABEL[check]}`, '')
    if (items.length === 0) out.push('- ✓ rien à signaler')
    for (const f of items) out.push(`- ${ICON[f.level]} ${f.message.replaceAll('|', '\\|')}`)
    out.push('')
  }
  out.push('> Les valeurs des secrets ne sont jamais recopiées dans ce rapport.', '')
  return out.join('\n')
}
