// Parseur YAML minimal, sans dépendance : le sous-ensemble utilisé par les
// fichiers de configuration de Token Ledger.
// Pris en charge : mappings imbriqués par indentation, listes « - x » de
// scalaires ou de mappings, scalaires (chaînes entre guillemets ou non,
// nombres, booléens, null), commentaires « # », listes en ligne [a, b].
// Non pris en charge : ancres, blocs « | » / « > », documents multiples.
// Option rawNumbers : les nombres sont rendus sous forme de texte (« 0.125 »),
// pour une conversion décimale exacte (tarifs), sans passer par un flottant.

export type YamlValue = string | number | boolean | null | YamlValue[] | { [k: string]: YamlValue }

type Line = { indent: number; text: string; lineNo: number }

export type YamlOptions = { rawNumbers?: boolean }

export class YamlError extends Error {
  constructor(message: string, lineNo: number) {
    super(`YAML ligne ${lineNo} : ${message}`)
  }
}

function stripComment(raw: string): string {
  let inSingle = false
  let inDouble = false
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i]
    if (c === "'" && !inDouble) inSingle = !inSingle
    else if (c === '"' && !inSingle && raw[i - 1] !== '\\') inDouble = !inDouble
    else if (c === '#' && !inSingle && !inDouble && (i === 0 || /\s/.test(raw[i - 1] ?? ''))) return raw.slice(0, i)
  }
  return raw
}

function splitInline(body: string): string[] {
  const out: string[] = []
  let cur = ''
  let quote = ''
  for (const c of body) {
    if (quote) {
      cur += c
      if (c === quote) quote = ''
    } else if (c === '"' || c === "'") {
      quote = c
      cur += c
    } else if (c === ',') {
      out.push(cur.trim())
      cur = ''
    } else cur += c
  }
  if (cur.trim() !== '') out.push(cur.trim())
  return out
}

export function parseScalar(raw: string, opts: YamlOptions = {}): YamlValue {
  const s = raw.trim()
  if (s === '' || s === '~' || s === 'null') return null
  if (s === 'true') return true
  if (s === 'false') return false
  if (s.startsWith('"') && s.endsWith('"') && s.length >= 2) {
    return s.slice(1, -1).replace(/\\(["\\nt])/g, (_, ch: string) => (ch === 'n' ? '\n' : ch === 't' ? '\t' : ch))
  }
  if (s.startsWith("'") && s.endsWith("'") && s.length >= 2) return s.slice(1, -1).replace(/''/g, "'")
  if (s.startsWith('[') && s.endsWith(']')) return splitInline(s.slice(1, -1)).map(x => parseScalar(x, opts))
  if (s.startsWith('{') && s.endsWith('}')) {
    const obj: { [k: string]: YamlValue } = {}
    for (const part of splitInline(s.slice(1, -1))) {
      const kv = splitKey(part)
      if (!kv || kv[0] === '__proto__' || kv[0] === 'constructor' || kv[0] === 'prototype') return s
      obj[kv[0]] = parseScalar(kv[1], opts)
    }
    return obj
  }
  if (/^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/.test(s)) return opts.rawNumbers ? s : Number(s)
  return s
}

// Sépare « clé: valeur » en tenant compte des guillemets autour de la clé.
function splitKey(text: string): [string, string] | null {
  const m = /^("(?:[^"\\]|\\.)*"|'[^']*'|[^:"'][^:]*?)\s*:(?:\s+(.*)|$)/.exec(text)
  if (!m) return null
  const key = m[1] ?? ''
  const unquoted = /^["']/.test(key) ? key.slice(1, -1) : key
  return [unquoted.trim(), (m[2] ?? '').trim()]
}

function toLines(src: string): Line[] {
  const lines: Line[] = []
  src.split(/\r?\n/).forEach((raw, i) => {
    if (raw.includes('\t') && /^\s*\t/.test(raw)) throw new YamlError('tabulation interdite pour l’indentation', i + 1)
    const text = stripComment(raw).trimEnd()
    if (text.trim() === '' || text.trim() === '---') return
    lines.push({ indent: text.length - text.trimStart().length, text: text.trim(), lineNo: i + 1 })
  })
  return lines
}

export function parseYaml(src: string, opts: YamlOptions = {}): YamlValue {
  const lines = toLines(src)
  let pos = 0

  function parseBlock(indent: number): YamlValue {
    const first = lines[pos]
    if (!first || first.indent < indent) return null
    if (first.text.startsWith('- ') || first.text === '-') return parseList(first.indent)
    return parseMap(first.indent)
  }

  function parseList(indent: number): YamlValue[] {
    const out: YamlValue[] = []
    while (pos < lines.length) {
      const line = lines[pos]
      if (!line || line.indent < indent) break
      if (line.indent > indent) throw new YamlError('indentation inattendue', line.lineNo)
      if (!(line.text.startsWith('- ') || line.text === '-')) break
      const rest = line.text === '-' ? '' : line.text.slice(2).trim()
      pos++
      if (rest === '') {
        out.push(parseBlock(indent + 1))
      } else if (splitKey(rest) && !/^["'[]/.test(rest)) {
        // « - clé: valeur » ouvre un mapping dont les clés suivantes sont indentées de 2.
        const childIndent = indent + 2
        const obj: { [k: string]: YamlValue } = {}
        const kv = splitKey(rest)
        if (kv) assignKey(obj, kv[0], kv[1], childIndent, line.lineNo)
        while (pos < lines.length) {
          const next = lines[pos]
          if (!next || next.indent !== childIndent || next.text.startsWith('- ')) break
          const nkv = splitKey(next.text)
          if (!nkv) throw new YamlError('clé attendue', next.lineNo)
          pos++
          assignKey(obj, nkv[0], nkv[1], childIndent, next.lineNo)
        }
        out.push(obj)
      } else out.push(parseScalar(rest, opts))
    }
    return out
  }

  function assignKey(obj: { [k: string]: YamlValue }, key: string, value: string, indent: number, lineNo: number): void {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') throw new YamlError(`clé interdite « ${key} »`, lineNo)
    if (value !== '') {
      obj[key] = parseScalar(value, opts)
      return
    }
    const next = lines[pos]
    if (next && (next.indent > indent || (next.indent === indent && next.text.startsWith('- ')))) obj[key] = parseBlock(next.indent)
    else obj[key] = null
  }

  function parseMap(indent: number): { [k: string]: YamlValue } {
    const obj: { [k: string]: YamlValue } = {}
    while (pos < lines.length) {
      const line = lines[pos]
      if (!line || line.indent < indent) break
      if (line.indent > indent) throw new YamlError('indentation inattendue', line.lineNo)
      if (line.text.startsWith('- ')) break
      const kv = splitKey(line.text)
      if (!kv) throw new YamlError('clé attendue', line.lineNo)
      pos++
      assignKey(obj, kv[0], kv[1], indent, line.lineNo)
    }
    return obj
  }

  if (lines.length === 0) return null
  const value = parseBlock(lines[0]?.indent ?? 0)
  if (pos < lines.length) throw new YamlError('contenu inattendu', lines[pos]?.lineNo ?? 0)
  return value
}
