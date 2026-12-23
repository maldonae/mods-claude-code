// install / uninstall : statusline (et hook SessionEnd avec --hook) dans settings.json.
// La commande inscrite passe par le lanceur stable (stable.mts) : elle survit aux mises à jour.
// Jamais d'écrasement : sauvegarde datée de settings.json, confirmation explicite (ou --yes),
// mode simulation (--dry-run). Seules les commandes exactes d'une version de token-ledger sont
// réparées ou retirées ; ledger.db, l'historique et les autres réglages ne sont pas touchés.
import { closeSync, copyFileSync, existsSync, openSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { createInterface } from 'node:readline/promises'

import { claudeHome, MOD_ROOT } from './config.mts'
import { launcherCurrent, launcherInstalled, launcherPath, removeLauncher, writeLauncher } from './stable.mts'

type Settings = Record<string, unknown> & { hooks?: Record<string, unknown>; statusLine?: unknown }
type HookEntry = { type?: string; command?: string; timeout?: number }
type HookGroup = { matcher?: string; hooks?: HookEntry[] }

export const HOOK_TIMEOUT_S = 15

type Kind = 'hook' | 'statusline'
type Origin = 'current' | 'old' | 'edited' | 'other'

const q = (p: string): string => `"${p.replace(/"/g, '\\"')}"`

export const stableCommand = (kind: Kind): string => `node ${q(launcherPath())} ${kind}`

// Chemin écrit par une version de token-ledger : lanceur d'un autre dossier personnel, dossier versionné
// du cache des plugins (…/cache/<marketplace>/token-ledger/<version>), ou copie nommée token-ledger.
function ownPath(file: string, arg: string | undefined, kind: Kind): boolean {
  const p = file.split(/[\\/]/)
  if (arg !== undefined) return arg === kind && p.at(-1) === 'lanceur.mjs' && p.at(-2) === 'token-ledger'
  if (p.at(-1) !== `${kind}.mts` || p.at(-2) !== 'cli') return false
  return p.at(-3) === 'token-ledger' || (p.at(-4) === 'token-ledger' && p.at(-6) === 'cache') || path.resolve(file) === path.join(MOD_ROOT, 'cli', `${kind}.mts`)
}

// current : commande actuelle. old : commande exacte d'une autre version, réparable.
// edited : token-ledger y figure, mais avec autre chose. other : sans rapport.
export function origin(entry: unknown, kind: Kind): Origin {
  const { type, command } = (typeof entry === 'object' && entry !== null ? entry : {}) as HookEntry
  if (typeof command !== 'string') return 'other'
  if (type === 'command') {
    if (command === stableCommand(kind)) return 'current'
    const m = /^node "([^"]+)"(?: (\w+))?$/.exec(command)
    if (m && ownPath(m[1] ?? '', m[2], kind)) return 'old'
  }
  return /token-ledger/i.test(command) && (command.includes(`${kind}.mts`) || command.includes('lanceur.mjs')) ? 'edited' : 'other'
}

// Calcule les réglages proposés par install. changes : modifications ; notes : entrées laissées telles quelles.
export function plan(settings: Settings, withHook: boolean): { next: Settings; changes: string[]; notes: string[] } {
  const next: Settings = structuredClone(settings)
  const changes: string[] = []
  const notes: string[] = []
  // Réparation : seule la commande change ; timeout, padding, etc. sont conservés.
  const repair = (entry: HookEntry, kind: Kind, label: string): void => {
    const o = origin(entry, kind)
    if (o === 'old') {
      changes.push(`${label} : ancien chemin réparé\n      avant : ${entry.command}\n      après : ${stableCommand(kind)}`)
      entry.command = stableCommand(kind)
    } else if (o === 'edited') notes.push(`${label} : « ${entry.command} » modifié à la main, laissé tel quel (commande stable : ${stableCommand(kind)})`)
  }

  const hooks = (typeof next.hooks === 'object' && next.hooks !== null ? next.hooks : {}) as Record<string, unknown>
  const groups = (Array.isArray(hooks['SessionEnd']) ? hooks['SessionEnd'] : []) as (HookGroup | null)[]
  const ours = groups.flatMap(g => (Array.isArray(g?.hooks) ? g.hooks : [])).filter(h => origin(h, 'hook') !== 'other')
  for (const h of ours) repair(h, 'hook', 'hooks.SessionEnd')
  if (withHook && ours.length === 0) {
    hooks['SessionEnd'] = [...groups, { hooks: [{ type: 'command', command: stableCommand('hook'), timeout: HOOK_TIMEOUT_S }] }]
    next.hooks = hooks
    changes.push(`hooks.SessionEnd += ${stableCommand('hook')} (timeout ${HOOK_TIMEOUT_S} s)`)
  }

  if (next.statusLine === undefined) {
    next.statusLine = { type: 'command', command: stableCommand('statusline'), padding: 0 }
    changes.push(`statusLine = ${stableCommand('statusline')}`)
  } else if (origin(next.statusLine, 'statusline') === 'other') {
    notes.push(`statusLine personnelle laissée telle quelle. Pour y ajouter token-ledger, appelez depuis votre script : ${stableCommand('statusline')}`)
  } else repair(next.statusLine as HookEntry, 'statusline', 'statusLine')
  return { next, changes, notes }
}

// Calcule les réglages après retrait des seules entrées posées par install, quelle que soit la version.
// Une entrée qui ressemble à token-ledger mais a été modifiée à la main est laissée en place et signalée.
export function unplan(settings: Settings): { next: Settings; removed: string[]; kept: string[] } {
  const next: Settings = structuredClone(settings)
  const removed: string[] = []
  const kept: string[] = []
  const drop = (entry: unknown, kind: Kind, label: string): boolean => {
    const o = origin(entry, kind)
    if (o === 'other') return false
    const { command } = entry as HookEntry
    if (o === 'edited') {
      kept.push(`${label} : « ${command} » modifié à la main, laissé en place (à retirer vous-même si besoin)`)
      return false
    }
    removed.push(`${label} -= ${command}`)
    return true
  }
  const hooks = typeof next.hooks === 'object' && next.hooks !== null ? (next.hooks as Record<string, unknown>) : null
  if (hooks && Array.isArray(hooks['SessionEnd'])) {
    const groups: HookGroup[] = []
    for (const g of hooks['SessionEnd'] as HookGroup[]) {
      if (!g || typeof g !== 'object' || !Array.isArray(g.hooks)) {
        groups.push(g)
        continue
      }
      const rest = g.hooks.filter(h => !drop(h, 'hook', 'hooks.SessionEnd'))
      // Groupe vidé par le retrait : supprimé ; groupe qui contient d'autres hooks : conservé.
      if (rest.length > 0 || g.hooks.length === 0) groups.push({ ...g, hooks: rest })
    }
    if (groups.length > 0) hooks['SessionEnd'] = groups
    else delete hooks['SessionEnd']
    if (Object.keys(hooks).length === 0 && removed.length > 0) delete next.hooks
  }
  if (drop(next.statusLine, 'statusline', 'statusLine')) delete next.statusLine
  return { next, removed, kept }
}

type Opts = { yes: boolean; dryRun?: boolean; settings?: string }

function readSettings(file: string, out: (s: string) => void): Settings | null {
  if (!existsSync(file)) return {}
  let value: unknown
  try {
    value = JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    out(`✗ ${file} n’est pas un JSON valide : rien n’est modifié.`)
    return null
  }
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) return value as Settings
  out(`✗ ${file} ne contient pas un objet JSON : rien n’est modifié.`)
  return null
}

// Vérifié avant toute écriture : un échec ne doit laisser ni lanceur ni sauvegarde orphelins.
function writable(file: string, out: (s: string) => void): boolean {
  if (!existsSync(file)) return true
  try {
    closeSync(openSync(file, 'r+'))
    return true
  } catch {
    out(`✗ ${file} est non modifiable (lecture seule, droits insuffisants ou fichier verrouillé) : rien n’est modifié.`)
    return false
  }
}

// Reprend l'indentation, les fins de ligne et le saut de ligne final du fichier existant.
function serialize(next: Settings, before: string | null): string {
  if (before === null) return `${JSON.stringify(next, null, 2)}\n`
  const compact = !before.trim().includes('\n') && !/^\{\s*\}$/.test(before.trim())
  const indent = compact ? undefined : (/\n([ \t]+)"/.exec(before)?.[1] ?? 2)
  const text = `${JSON.stringify(next, null, indent)}${/\n$/.test(before) ? '\n' : ''}`
  return before.includes('\r\n') ? text.replace(/\n/g, '\r\n') : text
}

export async function confirm(question: string, out: (s: string) => void): Promise<boolean> {
  if (!process.stdin.isTTY) {
    out('Pas de terminal interactif : relancez avec --yes pour appliquer. Rien n’est modifié.')
    return false
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  const answer = (await rl.question(`${question} (o/N) `)).trim().toLowerCase()
  rl.close()
  const ok = ['o', 'oui', 'y', 'yes'].includes(answer)
  if (!ok) out('Annulé : rien n’est modifié.')
  return ok
}

// Sauvegarde datée, puis écriture.
function writeSettings(file: string, next: Settings, out: (s: string) => void): void {
  const before = existsSync(file) ? readFileSync(file, 'utf8') : null
  if (before !== null) {
    const backup = `${file}.bak-${new Date().toISOString().replace(/[:.]/g, '-')}`
    copyFileSync(file, backup)
    out(`Sauvegarde : ${backup}`)
  }
  writeFileSync(file, serialize(next, before), 'utf8')
}

export async function install(opts: Opts & { hook: boolean }, out: (s: string) => void): Promise<number> {
  const file = opts.settings ?? path.join(claudeHome(), 'settings.json')
  const settings = readSettings(file, out)
  if (!settings) return 1
  const { next, changes, notes } = plan(settings, opts.hook)
  const launcher = !launcherCurrent()
  for (const c of changes) out(`  • ${c}`)
  if (launcher) out(`  • lanceur : ${launcherPath()}`)
  for (const n of notes) out(`  ⚠ ${n}`)
  if (changes.length === 0 && !launcher) {
    out('Rien à modifier : la configuration est déjà en place.')
    return 0
  }
  if (changes.length > 0) out(`\nFichier : ${file}`)
  if (opts.dryRun) {
    out('Simulation (--dry-run) : rien n’est écrit.')
    return 0
  }
  if (changes.length > 0 && !writable(file, out)) return 1
  if (!opts.yes && !(await confirm('Appliquer ces changements ?', out))) return 0
  writeLauncher() // avant settings.json, qui ne doit jamais pointer vers un fichier absent
  if (changes.length > 0) writeSettings(file, next, out)
  out('✓ Configuration appliquée. Elle prend effet à la prochaine session Claude Code.')
  return 0
}

// Le lanceur est partagé : gardé si une entrée laissée en place, ou le settings.json personnel, s'en sert.
function launcherStillUsed(file: string, kept: string[]): boolean {
  if (kept.length > 0) return true
  const personal = path.join(claudeHome(), 'settings.json')
  return path.resolve(file) !== path.resolve(personal) && existsSync(personal) && readFileSync(personal, 'utf8').includes('lanceur.mjs')
}

export async function uninstall(opts: Opts, out: (s: string) => void): Promise<number> {
  const file = opts.settings ?? path.join(claudeHome(), 'settings.json')
  const settings = readSettings(file, out)
  if (!settings) return 1
  const { next, removed, kept } = unplan(settings)
  for (const r of removed) out(`  • ${r}`)
  for (const k of kept) out(`  ⚠ ${k}`)
  const launcher = launcherInstalled() && !launcherStillUsed(file, kept)
  if (launcher) out(`  • lanceur retiré : ${launcherPath()} (si votre propre script l’appelle, retirez aussi cet appel)`)
  if (removed.length === 0 && !launcher) {
    out('Rien à retirer : aucune entrée posée par « token-ledger install ».')
    return 0
  }
  out(`${removed.length > 0 ? `\nFichier : ${file}\n` : ''}L’historique (ledger.db), les tarifs et les autres réglages ne sont pas touchés.`)
  if (opts.dryRun) {
    out('Simulation (--dry-run) : rien n’est écrit.')
    return 0
  }
  if (removed.length > 0 && !writable(file, out)) return 1
  if (!opts.yes && !(await confirm('Retirer ces entrées ?', out))) return 0
  if (removed.length > 0) writeSettings(file, next, out)
  if (launcher) removeLauncher()
  out('✓ Configuration retirée. Elle prend effet à la prochaine session Claude Code.')
  return 0
}
