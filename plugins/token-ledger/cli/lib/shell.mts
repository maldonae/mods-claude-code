// Découpe une ligne de commande Bash ou PowerShell en commandes simples, pour savoir ce qui est vraiment
// lancé : « grep "gh pr create" » ne crée pas de PR. Le texte entre guillemets, les heredocs, les
// here-strings et les commentaires sont retirés ; les substitutions $(…) et `…` sont des commandes à part,
// comme le texte donné à « bash -c », « pwsh -Command » ou « eval ».
// Analyse approchée, en une passe : le temps reste proportionnel à la longueur.
export type Shell = 'bash' | 'powershell'

const SEPARATORS = new Set([';', '|', '&', '\n', '{', '}'])
// Mots qui précèdent une commande sans la changer.
const PREFIXES = new Set(['if', 'then', 'elif', 'else', 'do', 'while', 'until', 'time', 'command', 'exec', 'nohup', '!'])

// Options suivies d'une valeur séparée, pour les préfixes qui en acceptent.
const VALUE_OPTIONS: Readonly<Record<string, ReadonlySet<string>>> = {
  env: new Set(['-u', '--unset', '-C', '--chdir']),
  sudo: new Set(['-u', '--user', '-g', '--group', '-h', '--host', '-p', '--prompt', '-C', '-D', '--chdir', '-R', '--chroot', '-T', '-U', '-r', '-t']),
  timeout: new Set(['-k', '--kill-after', '-s', '--signal']),
}
// Début de commande dont le texte entre guillemets qui suit est lui-même une commande.
const RUNS_TEXT = /^(?:eval|iex|invoke-expression|(?:\S*[\\/])?(bash|sh|zsh|dash|pwsh|powershell)(?:\.exe)?(?: -\S+(?: [^-\s]\S*)?)*? -(?:[a-z]*c|command))$/i
// Shell qui lit ses commandes dans un heredoc : bash <<'EOF', bash -s <<EOF.
const READS_HEREDOC = /^(?:\S*[\\/])?(?:bash|sh|zsh|dash)(?:\.exe)?(?: -\S+)*$/i
// gh ou glab lancé par son chemin entre guillemets : & "C:\Program Files\GitHub CLI\gh.exe" pr create.
const QUOTED_TOOL = /^(["'])(?:[^"'\n]{0,300}[\\/])?(gh|glab)(?:\.exe)?\1(?=\s|$)/i
const MAX_RUNNER = 200 // au-delà, ce n'est pas un simple « bash -c »
const MAX_DEPTH = 3 // « bash -c » dans « bash -c »

// Commandes dans l'ordre, avec ce qu'il faut pour savoir lesquelles sont dans une boucle ou une branche :
// accolades, et début / fin d'un texte lancé par un autre shell.
export type Token = { kind: 'command'; text: string } | { kind: 'open' | 'close' | 'leave' } | { kind: 'enter'; shell: Shell }

type Frame = { close: ')' | '"' | '`'; saved: string }

class Splitter {
  readonly out: Token[] = []
  private readonly src: string
  private readonly shell: Shell
  private readonly escape: string
  private readonly depth: number
  private readonly stack: Frame[] = []
  private readonly lastLine = new Map<string, number>() // dernière position d'une ligne réduite à ce texte
  private tags: { word: string; isRun: boolean }[] = [] // heredocs ouverts sur la ligne courante
  private cur = ''
  private i = 0

  constructor(src: string, shell: Shell, depth = 0) {
    this.depth = depth
    this.src = src.replaceAll('\r\n', '\n')
    this.shell = shell
    this.escape = shell === 'bash' ? '\\' : '`'
    let at = 0
    for (const line of this.src.split('\n')) {
      this.lastLine.set(line.trim(), at)
      at += line.length + 1
    }
  }

  run(): Token[] {
    while (this.i < this.src.length) {
      if (this.stack.at(-1)?.close === '"') this.inQuotes()
      else this.inCode()
    }
    this.flush()
    for (const f of this.stack) this.push(f.saved) // substitution jamais refermée
    return this.out
  }

  private push(text: string): void {
    const words = text.split(/\s+/).filter(w => w !== '')
    if (words.length > 0) this.out.push({ kind: 'command', text: words.join(' ') })
  }

  private flush(): void {
    this.push(this.cur)
    this.cur = ''
  }

  private open(close: Frame['close'], length: number): void {
    this.stack.push({ close, saved: this.cur })
    this.cur = ''
    this.i += length
  }

  private inQuotes(): void {
    const c = this.src[this.i]
    if (c === this.escape) this.i += 2
    else if (c === '"') {
      this.cur = `${this.stack.pop()?.saved ?? ''}""`
      this.i++
    } else if (c === '$' && this.src[this.i + 1] === '(') this.open(')', 2)
    else if (c === '`') this.open('`', 1) // Bash : en PowerShell, c'est le caractère d'échappement
    else this.i++
  }

  private inCode(): void {
    const c = this.src[this.i] ?? ''
    if (c === this.escape) this.escaped()
    else if ((c === '"' || c === "'") && (this.runsText(c) || this.quotedTool())) return
    else if (c === '"') this.open('"', 1)
    else if (c === "'") this.skipTo("'", 1, "''")
    else if (c === '$' && this.shell === 'bash' && this.src[this.i + 1] === "'") this.skipQuoted("'", this.i + 2)
    else if (c === '<' && this.shell === 'powershell' && this.src[this.i + 1] === '#') this.skipTo('#>', 2, ' ')
    else if (c === '@' && this.shell === 'powershell' && /^@['"][ \t]*\n/.test(this.src.slice(this.i, this.i + 20))) this.skipTo(`\n${this.src[this.i + 1]}@`, 2, "''")
    else if (c === '#' && /^\s?$/.test(this.cur.at(-1) ?? '')) this.comment()
    else if (c === '$' && this.src[this.i + 1] === '{') this.skipTo('}', 2, '$')
    else if (c === '(') this.open(')', 1)
    else if (c === ')' || (c === '`' && this.stack.at(-1)?.close === '`')) this.closeParen()
    else if (c === '<' && this.shell === 'bash' && this.src[this.i + 1] === '<') this.heredoc()
    else if (c === '&' && this.cur.endsWith('>')) this.keep(c) // 2>&1
    else if (SEPARATORS.has(c) || (c === '`' && this.shell === 'bash')) this.separator(c)
    else this.keep(c)
  }

  private keep(c: string): void {
    this.cur += c
    this.i++
  }

  // Fin de ligne protégée : la commande continue ; sinon le caractère suivant est du texte.
  private escaped(): void {
    const next = this.src[this.i + 1] ?? ''
    this.cur += next === '\n' ? ' ' : next
    this.i += 2
  }

  // Saute jusqu'à la fermeture (ou jusqu'au bout) et laisse un repère à la place du texte.
  private skipTo(close: string, from: number, mark: string): void {
    const end = this.src.indexOf(close, this.i + from)
    this.i = end < 0 ? this.src.length : end + close.length
    this.cur += mark
  }

  // Position du guillemet fermant, sans tenir compte de ceux qui sont échappés ; fin du texte s'il n'y en a pas.
  private endOfQuote(quote: string, from: number, escape: string): number {
    let at = from
    while (at < this.src.length && this.src[at] !== quote) at += this.src[at] === escape ? 2 : 1
    return Math.min(at, this.src.length)
  }

  private skipQuoted(quote: string, from: number): void {
    this.i = this.endOfQuote(quote, from, this.escape) + 1
    this.cur += "''"
  }

  // « bash -c "…" » : le texte est découpé à son tour. Renvoie false si la commande en cours ne lance pas ce texte.
  private runsText(quote: '"' | "'"): boolean {
    if (this.depth >= MAX_DEPTH || this.cur.length > MAX_RUNNER) return false
    const m = RUNS_TEXT.exec(stripPrefixes(this.cur.trim().replace(/\s+/g, ' ')))
    if (!m || !/\s$/.test(this.cur)) return false
    const end = this.endOfQuote(quote, this.i + 1, quote === '"' ? this.escape : '')
    const text = this.src.slice(this.i + 1, end)
    const plain = quote === "'" ? text : text.replace(this.escape === '\\' ? /\\(["\\$`])/g : /`(.)/g, '$1')
    const name = m[1]?.toLowerCase()
    const inner = name === undefined ? this.shell : name === 'pwsh' || name === 'powershell' ? 'powershell' : 'bash'
    this.runNested(plain, inner)
    this.cur += "''"
    this.i = end + 1
    return true
  }

  private runNested(text: string, shell: Shell): void {
    this.out.push({ kind: 'enter', shell })
    for (const t of new Splitter(text, shell, this.depth + 1).run()) this.out.push(t)
    this.out.push({ kind: 'leave' })
  }

  private quotedTool(): boolean {
    if (this.cur.length > MAX_RUNNER || this.cur.trim() !== '') return false
    const m = QUOTED_TOOL.exec(this.src.slice(this.i, this.i + 320))
    if (!m) return false
    this.cur += m[2] ?? ''
    this.i += m[0].length
    return true
  }

  private comment(): void {
    const end = this.src.indexOf('\n', this.i)
    this.i = end < 0 ? this.src.length : end
  }

  private closeParen(): void {
    this.flush()
    this.cur = this.stack.pop()?.saved ?? ''
    this.i++
  }

  private separator(c: string): void {
    this.flush()
    this.i++
    if (c === '{') this.out.push({ kind: 'open' })
    if (c === '}') this.out.push({ kind: 'close' })
    if (c !== '\n') return
    for (const tag of this.tags) this.skipBody(tag.word, tag.isRun)
    this.tags = []
  }

  private heredoc(): void {
    const m = /^<<-?[ \t]{0,20}['"\\]?([\w-]{1,100})['"]?/.exec(this.src.slice(this.i, this.i + 130))
    if (this.src[this.i + 2] !== '<' && m?.[1]) {
      const isRun = this.depth < MAX_DEPTH && this.cur.length <= MAX_RUNNER && READS_HEREDOC.test(stripPrefixes(this.cur.trim().replace(/\s+/g, ' ')))
      this.tags.push({ word: m[1], isRun })
      this.i += m[0].length
    } else this.i += this.src[this.i + 2] === '<' ? 3 : 2
  }

  // Corps d'un heredoc ; jamais refermé : ce n'en était pas un, rien n'est sauté.
  // Donné à un shell, il est découpé comme une commande.
  private skipBody(tag: string, isRun: boolean): void {
    if ((this.lastLine.get(tag) ?? -1) < this.i) return
    const start = this.i
    while (this.i < this.src.length) {
      const end = this.src.indexOf('\n', this.i)
      const line = this.src.slice(this.i, end < 0 ? undefined : end)
      const at = this.i
      this.i = end < 0 ? this.src.length : end + 1
      if (line.trim() !== tag) continue
      if (isRun) this.runNested(this.src.slice(start, at), 'bash')
      return
    }
  }
}

// Première position après les options qui commencent à « from » ; certaines sont suivies d'une valeur.
function skipOptions(words: readonly string[], from: number, withValue: ReadonlySet<string>): number {
  let i = from
  while (words[i]?.startsWith('-')) {
    if (words[i] === '--') return i + 1
    i += withValue.has(words[i] ?? '') ? 2 : 1
  }
  return i
}

// Retire ce qui précède la commande : mots-clés, affectations (A=1, $x = …, $env:X=…), env, sudo et timeout avec leurs options.
export function stripPrefixes(command: string): string {
  const words = command.split(' ')
  let i = 0
  while (i < words.length) {
    const w = words[i] ?? ''
    const options = Object.hasOwn(VALUE_OPTIONS, w) ? VALUE_OPTIONS[w] : undefined
    const assigned = /^(?:\[[\w.]+\])?(?:\$[\w:]+=)+/.exec(w)?.[0] // $url=gh pr create
    if (options) i = skipOptions(words, i + 1, options) + (w === 'timeout' ? 1 : 0) // timeout : puis sa durée
    else if (PREFIXES.has(w) || /^[A-Za-z_]\w*\+?=/.test(w)) i++
    else if (/^(?:\[[\w.]+\])?\$[\w:]+$/.test(w) && words[i + 1] === '=') i += 2
    else if (assigned) {
      if (assigned.length < w.length) words[i] = w.slice(assigned.length)
      else i++
    } else break
  }
  return words.slice(i).join(' ')
}

export const shellTokens = (command: string, shell: Shell = 'bash'): Token[] => new Splitter(command, shell).run()

type Branch = { kind: 'root' | 'loop' | 'if' | 'block'; shell: Shell; isBrace: boolean; total: number; best: number; lastIf: number }

const LOOPS: Readonly<Record<Shell, ReadonlySet<string>>> = {
  bash: new Set(['for', 'while', 'until', 'select']),
  powershell: new Set(['for', 'foreach', 'while', 'do', '%', 'foreach-object']),
}

// Combien de commandes choisies par « wanted » peuvent s'exécuter ? Une boucle qui en contient : Infinity.
// Des branches exclusives (if / else) : la plus fournie seulement.
export function countRuns(tokens: readonly Token[], shell: Shell, wanted: (command: string) => boolean): number {
  const frame = (kind: Branch['kind'], of: Shell, isBrace = false): Branch => ({ kind, shell: of, isBrace, total: 0, best: 0, lastIf: 0 })
  const stack: Branch[] = [frame('root', shell)]
  const top = (): Branch => stack.at(-1) ?? frame('root', shell)
  let head = '' // premier mot de la dernière commande : ce qu'une accolade PowerShell ouvre
  const nextBranch = (b: Branch): void => {
    b.best = Math.max(b.best, b.total)
    b.total = 0
  }
  const pop = (): void => {
    const b = stack.pop()
    if (!b) return
    nextBranch(b)
    const runs = b.kind === 'loop' && b.best > 0 ? Infinity : b.best
    const parent = top()
    if (b.kind !== 'if' || !b.isBrace) {
      parent.total += runs
      return
    }
    // PowerShell : if {…} elseif {…} else {…} sont des blocs voisins ; seul le surplus compte.
    if (runs > parent.lastIf) {
      parent.total += parent.lastIf === 0 ? runs : runs - parent.lastIf
      parent.lastIf = runs
    }
  }
  for (const t of tokens) {
    if (t.kind === 'enter') stack.push(frame('root', t.shell))
    else if (t.kind === 'leave') {
      while (stack.length > 2 && top().kind !== 'root') pop()
      pop()
    } else if (t.kind === 'open') {
      const isPs = top().shell === 'powershell'
      if (isPs && head === 'if') top().lastIf = 0
      const kind = !isPs ? 'block' : LOOPS.powershell.has(head) ? 'loop' : ['if', 'elseif', 'else'].includes(head) ? 'if' : 'block'
      stack.push(frame(kind, top().shell, true))
      head = ''
    } else if (t.kind === 'close') {
      if (top().isBrace) pop()
      head = ''
    } else if (t.kind === 'command') {
      head = (/^\S+/.exec(t.text)?.[0] ?? '').toLowerCase()
      const b = top()
      if (b.shell === 'bash') {
        if (LOOPS.bash.has(head)) stack.push(frame('loop', 'bash'))
        else if (head === 'if') stack.push(frame('if', 'bash'))
        else if ((head === 'elif' || head === 'else') && b.kind === 'if') nextBranch(b)
        else if ((head === 'done' && b.kind === 'loop') || (head === 'fi' && b.kind === 'if')) pop()
      }
      const command = stripPrefixes(t.text)
      if (command !== '' && wanted(command)) top().total++
    }
  }
  while (stack.length > 1) pop()
  const root = top()
  return Math.max(root.best, root.total)
}
