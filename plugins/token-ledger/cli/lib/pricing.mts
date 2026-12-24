// Tarifs (chargés depuis token-ledger.pricing.yaml) et calcul du coût d'une requête.
// Aucun prix n'est codé en dur : sans tarif, le coût est « inconnu » (null), jamais 0.
// Tous les tarifs sont des entiers en micro-dollars par million de tokens (voir money.mts).
import { costMicro, decimalToMicro, multiplyRate } from './money.mts'
import type { YamlValue } from './yaml.mts'

export type Rates = {
  input: number
  output: number
  cacheWrite5m: number
  cacheWrite1h: number
  cacheRead: number
}

export type PriceEntry = {
  model: string
  match: string[]
  effectiveFrom: string // AAAA-MM-JJ, jour UTC
  rates: Rates
  // Tarif appliqué quand le prompt d'une requête (entrée + cache écrit + cache lu) dépasse aboveTokens.
  longContext?: { aboveTokens: number; rates: Rates }
  // Tarif du mode rapide (usage.speed === "fast") ; champs absents = tarif standard.
  fast?: Partial<Rates>
}

export type CacheTtl = '5m' | '1h'

export type Pricing = {
  entries: PriceEntry[]
  // Durée de cache appliquée aux écritures dont la répartition 5 min / 1 h est absente (coût alors « approximatif »).
  defaultCacheTtl: CacheTtl
  // Jour où les tarifs ont été relevés, et page consultée ; null si le fichier ne le dit pas.
  checkedOn: string | null
  source: string | null
}

export type Usage = {
  input: number
  output: number
  cacheWrite5m: number
  cacheWrite1h: number
  cacheWriteUnknown: number // écriture de cache sans répartition 5 min / 1 h dans le transcript
  cacheRead: number
}

export const emptyUsage = (): Usage => ({ input: 0, output: 0, cacheWrite5m: 0, cacheWrite1h: 0, cacheWriteUnknown: 0, cacheRead: 0 })

export function addUsage(a: Usage, b: Usage): Usage {
  return {
    input: a.input + b.input,
    output: a.output + b.output,
    cacheWrite5m: a.cacheWrite5m + b.cacheWrite5m,
    cacheWrite1h: a.cacheWrite1h + b.cacheWrite1h,
    cacheWriteUnknown: a.cacheWriteUnknown + b.cacheWriteUnknown,
    cacheRead: a.cacheRead + b.cacheRead,
  }
}

export const totalTokens = (u: Usage): number => u.input + u.output + u.cacheWrite5m + u.cacheWrite1h + u.cacheWriteUnknown + u.cacheRead

const RATE_KEYS = [
  ['input', 'input'],
  ['output', 'output'],
  ['cache_write_5m', 'cacheWrite5m'],
  ['cache_write_1h', 'cacheWrite1h'],
  ['cache_read', 'cacheRead'],
] as const

// Un nombre du YAML lu en texte (option rawNumbers) ; les guillemets sont aussi acceptés.
const text = (v: YamlValue | undefined): string | undefined => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : undefined)

function readRates(o: { [k: string]: YamlValue }, where: string, base?: Rates): Rates {
  // Multiplicateur optionnel (mode rapide, long contexte) : appliqué en entiers aux tarifs de base.
  const mult = text(o['multiplier'])
  const out = {} as Rates
  for (const [k, key] of RATE_KEYS) {
    const t = text(o[k])
    if (t !== undefined) out[key] = decimalToMicro(t, `pricing, ${where}, ${k}`)
    else if (base && mult !== undefined) out[key] = multiplyRate(base[key], mult, `pricing, ${where}, ${k}`)
    else if (base) out[key] = base[key]
    else throw new Error(`pricing, ${where} : tarif « ${k} » manquant`)
  }
  return out
}

const isMap = (v: YamlValue | undefined): v is { [k: string]: YamlValue } => typeof v === 'object' && v !== null && !Array.isArray(v)

function validDay(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false
  const d = new Date(`${s}T00:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s
}

// Attend un document lu avec parseYaml(src, { rawNumbers: true }).
export function parsePricing(doc: YamlValue): Pricing {
  if (!isMap(doc) || !Array.isArray(doc['models'])) throw new Error('pricing : clé « models » (liste) attendue')
  const ttl = text(doc['default_cache_ttl']) ?? '5m'
  if (ttl !== '5m' && ttl !== '1h') throw new Error(`pricing : default_cache_ttl doit valoir 5m ou 1h (lu : « ${ttl} »)`)
  const checkedOn = text(doc['checked_on']) ?? null
  if (checkedOn !== null && !validDay(checkedOn)) throw new Error(`pricing : checked_on invalide : « ${checkedOn} » (format AAAA-MM-JJ)`)
  const entries = doc['models'].map((raw, i) => {
    if (!isMap(raw)) throw new Error(`pricing : entrée ${i + 1} invalide`)
    const model = raw['model']
    if (typeof model !== 'string' || model === '') throw new Error(`pricing : entrée ${i + 1} sans « model »`)
    const effRaw = raw['effective_from']
    if (effRaw === undefined || effRaw === null || effRaw === '') throw new Error(`pricing : effective_from manquant pour ${model} (obligatoire, format AAAA-MM-JJ, jour UTC)`)
    const eff = String(effRaw)
    if (!validDay(eff)) throw new Error(`pricing : effective_from invalide pour ${model} : « ${eff} » (format AAAA-MM-JJ)`)
    const match = Array.isArray(raw['match']) ? raw['match'].filter((m): m is string => typeof m === 'string') : []
    const rates = readRates(raw, model)
    const entry: PriceEntry = { model, match: match.length ? match : [model], effectiveFrom: eff, rates }
    const lc = raw['long_context']
    if (isMap(lc)) {
      const aboveText = text(lc['above_tokens'])
      if (aboveText === undefined || !/^\d+$/.test(aboveText)) throw new Error(`pricing : long_context.above_tokens manquant ou non entier pour ${model}`)
      entry.longContext = { aboveTokens: Number(aboveText), rates: readRates(lc, `${model} (long_context)`, rates) }
    }
    const fast = raw['fast']
    if (isMap(fast)) {
      const full = readRates(fast, `${model} (fast)`, rates)
      // Seuls les champs donnés (ou dérivés d'un multiplicateur) remplacent le tarif standard.
      const hasMult = text(fast['multiplier']) !== undefined
      entry.fast = {}
      for (const [k, key] of RATE_KEYS) if (hasMult || text(fast[k]) !== undefined) entry.fast[key] = full[key]
    }
    return entry
  })
  return { entries, defaultCacheTtl: ttl, checkedOn, source: text(doc['source']) ?? null }
}

// Normalise un id de modèle : suffixe de contexte « [1m] » retiré, minuscules.
// Sans regex : le nom vient du transcript, sa longueur n'est pas bornée.
export function normalizeModel(model: string): string {
  const open = model.endsWith(']') ? model.indexOf('[', model.lastIndexOf(']', model.length - 2) + 1) : -1
  return (open < 0 ? model : model.slice(0, open)).trim().toLowerCase()
}

// Un motif correspond à l'id exact, ou à l'id suivi d'un suffixe daté (« -20251001 »).
function matches(model: string, pattern: string): boolean {
  const p = pattern.toLowerCase()
  return model === p || (model.startsWith(p + '-') && /^-\d{6,8}$/.test(model.slice(p.length)))
}

// Tarif en vigueur le jour donné (AAAA-MM-JJ, UTC) : la plus récente entrée dont effective_from ≤ jour.
// Sans jour connu : aucun tarif (jamais « le plus récent par défaut »).
export function findPrice(entries: readonly PriceEntry[], model: string, day: string | null): PriceEntry | null {
  if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return null
  const m = normalizeModel(model)
  let best: PriceEntry | null = null
  for (const p of entries) {
    if (!p.match.some(pat => matches(m, pat))) continue
    if (p.effectiveFrom > day) continue
    if (!best || p.effectiveFrom > best.effectiveFrom) best = p
  }
  return best
}

// Le modèle est-il connu du fichier, quelle que soit la date ?
export const knownModel = (entries: readonly PriceEntry[], model: string): boolean => entries.some(p => p.match.some(pat => matches(normalizeModel(model), pat)))

export type RequestCost = { micro: number | null; approx: boolean }

// Coût d'une requête en micro-dollars (null : inconnu). approx : écriture de cache sans répartition,
// tarifée à default_cache_ttl.
export function requestCost(pricing: Pricing, model: string, day: string | null, u: Usage, speed?: string | null): RequestCost {
  const approx = u.cacheWriteUnknown > 0
  const p = findPrice(pricing.entries, model, day)
  if (!p) return { micro: null, approx }
  const promptTokens = u.input + u.cacheWrite5m + u.cacheWrite1h + u.cacheWriteUnknown + u.cacheRead
  let r = p.longContext && promptTokens > p.longContext.aboveTokens ? p.longContext.rates : p.rates
  if (speed === 'fast' && p.fast) r = { ...r, ...p.fast }
  const unknownRate = pricing.defaultCacheTtl === '1h' ? r.cacheWrite1h : r.cacheWrite5m
  return {
    micro: costMicro([
      [u.input, r.input],
      [u.output, r.output],
      [u.cacheWrite5m, r.cacheWrite5m],
      [u.cacheWrite1h, r.cacheWrite1h],
      [u.cacheWriteUnknown, unknownRate],
      [u.cacheRead, r.cacheRead],
    ]),
    approx,
  }
}

// Jour UTC (AAAA-MM-JJ) d'un horodatage ISO, ou null.
export function utcDay(iso: string | null | undefined): string | null {
  if (!iso) return null
  const t = Date.parse(iso)
  return Number.isNaN(t) ? null : new Date(t).toISOString().slice(0, 10)
}
