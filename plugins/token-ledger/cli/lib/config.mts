// Chemins et configuration (tarifs, motifs d'activité).
// Ordre de recherche d'un fichier de config :
//   1. variable d'environnement (TOKEN_LEDGER_PRICING / TOKEN_LEDGER_ACTIVITY)
//   2. ~/.claude/token-ledger/<fichier>
//   3. le fichier d'exemple livré avec le mod
import { existsSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { parsePricing, type Pricing } from './pricing.mts'
import { parseYaml, type YamlValue } from './yaml.mts'

export const MOD_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

export function claudeHome(): string {
  return process.env['CLAUDE_CONFIG_DIR'] || path.join(os.homedir(), '.claude')
}

export function ledgerHome(): string {
  return process.env['TOKEN_LEDGER_HOME'] || path.join(claudeHome(), 'token-ledger')
}

export function dbPath(): string {
  return process.env['TOKEN_LEDGER_DB'] || path.join(ledgerHome(), 'ledger.db')
}

export function logPath(): string {
  return path.join(ledgerHome(), 'token-ledger.log')
}

export function projectsDir(): string {
  return process.env['TOKEN_LEDGER_PROJECTS_DIR'] || path.join(claudeHome(), 'projects')
}

function locate(envVar: string, file: string): string {
  const fromEnv = process.env[envVar]
  if (fromEnv) return fromEnv
  const user = path.join(ledgerHome(), file)
  if (existsSync(user)) return user
  return path.join(MOD_ROOT, file)
}

export const pricingPath = (): string => locate('TOKEN_LEDGER_PRICING', 'token-ledger.pricing.yaml')
export const activityPath = (): string => locate('TOKEN_LEDGER_ACTIVITY', 'token-ledger.activity.yaml')

// Nombres lus en texte : conversion décimale exacte en micro-dollars (aucun flottant).
export function loadPricing(file = pricingPath()): Pricing {
  return parsePricing(parseYaml(readFileSync(file, 'utf8'), { rawNumbers: true }))
}

// Une copie personnelle des tarifs masque ceux livrés avec le mod : signalée si elle est plus ancienne
// (checked_on), jamais remplacée.
export function stalePricingNotice(): string | null {
  const shippedFile = path.join(MOD_ROOT, 'token-ledger.pricing.yaml')
  const file = pricingPath()
  if (path.resolve(file) === shippedFile) return null
  try {
    const mine = loadPricing(file).checkedOn
    const shipped = loadPricing(shippedFile).checkedOn
    if (shipped === null || (mine !== null && mine >= shipped)) return null
    return `⚠ Tarifs : votre fichier ${file} (${mine ? `relevé le ${mine}` : 'sans checked_on'}) est plus ancien que celui du mod (${shipped}). Comparez-le à ${shippedFile}, mettez-le à jour ou supprimez-le, puis lancez « token-ledger reprice ».`
  } catch {
    return null // fichier illisible : signalé par les commandes qui s'en servent
  }
}

// Un motif est une sous-chaîne (insensible à la casse) ou une regex écrite « /…/flags ».
export type Pattern = { source: string; test: (s: string) => boolean }

export function toPattern(source: string): Pattern {
  const m = /^\/(.+)\/([a-z]*)$/.exec(source)
  if (m) {
    const re = new RegExp(m[1] ?? '', (m[2] ?? '').includes('i') ? m[2] : `${m[2] ?? ''}i`)
    return { source, test: s => re.test(s) }
  }
  const needle = source.toLowerCase()
  return { source, test: s => s.toLowerCase().includes(needle) }
}

export type ActivityConfig = {
  prCreate: Pattern[]
  prFailureMarkers: Pattern[]
  prIgnore: ReadonlySet<string> // URL en minuscules, sans barre finale
  reviewSkills: Pattern[]
  reviewAgents: Pattern[]
  reviewSlash: Pattern[]
  reviewComments: Pattern[]
  fixCommitPrefixes: string[]
  fixAfterReview: boolean
  fixAfterTestFailure: boolean
  testCommands: Pattern[]
  claudeTrailers: Pattern[]
  sessionWindowMinutes: number
  platformEnabled: boolean
  platformTool: 'gh' | 'glab' | 'auto'
  detachedImport: boolean
  catchUp: boolean
}

const isMap = (v: YamlValue | undefined): v is { [k: string]: YamlValue } => typeof v === 'object' && v !== null && !Array.isArray(v)
const strings = (v: YamlValue | undefined): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x !== '') : [])
const section = (doc: YamlValue, key: string): { [k: string]: YamlValue } => {
  const v = isMap(doc) ? doc[key] : undefined
  return isMap(v) ? v : {}
}

function ignoredUrl(raw: string): string {
  const url = raw.trim().toLowerCase().replace(/\/$/, '')
  if (!/^https:\/\/[^\s/]+\/\S+\/(?:pull|-\/merge_requests)\/\d+$/.test(url)) throw new Error(`activity : pr_create.ignore_urls attend l'URL complète d'une PR, pas « ${raw} »`)
  return url
}

export function parseActivity(doc: YamlValue): ActivityConfig {
  const pr = section(doc, 'pr_create')
  const review = section(doc, 'review')
  const fix = section(doc, 'fix')
  const git = section(doc, 'git')
  const platform = section(doc, 'platform')
  const background = section(doc, 'background')
  const tool = platform['tool']
  const prefixes = strings(fix['commit_prefixes'])
  for (const p of prefixes) if (!/^[\w-]+$/.test(p)) throw new Error(`activity : préfixe de commit invalide « ${p} » (lettres, chiffres, - et _)`)
  return {
    prCreate: strings(pr['commands']).map(toPattern),
    prFailureMarkers: strings(pr['failure_markers']).map(toPattern),
    prIgnore: new Set(strings(pr['ignore_urls']).map(ignoredUrl)),
    reviewSkills: strings(review['skills']).map(toPattern),
    reviewAgents: strings(review['agent_patterns']).map(toPattern),
    reviewSlash: strings(review['slash_commands']).map(toPattern),
    reviewComments: strings(review['comment_commands']).map(toPattern),
    fixCommitPrefixes: prefixes,
    fixAfterReview: fix['after_review'] !== false,
    fixAfterTestFailure: fix['after_test_failure'] !== false,
    testCommands: strings(fix['test_commands']).map(toPattern),
    claudeTrailers: strings(git['claude_trailers']).map(toPattern),
    sessionWindowMinutes: typeof git['session_window_minutes'] === 'number' ? git['session_window_minutes'] : 10,
    platformEnabled: platform['enabled'] === true,
    platformTool: tool === 'gh' || tool === 'glab' ? tool : 'auto',
    detachedImport: background['detached_import'] !== false,
    catchUp: background['catch_up'] !== false,
  }
}

export function loadActivity(file = activityPath()): ActivityConfig {
  return parseActivity(parseYaml(readFileSync(file, 'utf8')))
}

// Import détaché (session) et rattrapage (catchup) : actifs par défaut. La variable d'environnement
// l'emporte sur le fichier. Fichier illisible : désactivé, l'import attaché signalera l'erreur.
export function backgroundEnabled(mode: 'session' | 'catchup'): boolean {
  const raw = process.env[mode === 'session' ? 'TOKEN_LEDGER_DETACHED_IMPORT' : 'TOKEN_LEDGER_CATCH_UP']?.trim().toLowerCase()
  if (raw) return !['0', 'false', 'off', 'no', 'non'].includes(raw)
  try {
    const cfg = loadActivity()
    return mode === 'session' ? cfg.detachedImport : cfg.catchUp
  } catch {
    return false
  }
}
