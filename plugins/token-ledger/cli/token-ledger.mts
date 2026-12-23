#!/usr/bin/env node
// Token Ledger — CLI. Node ≥ 22.18 (TypeScript exécuté nativement, node:sqlite intégré).
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'

import { activityPath, dbPath, loadActivity, loadPricing, pricingPath, projectsDir, stalePricingNotice } from './lib/config.mts'
import { openDb, syncPricing, type DB } from './lib/db.mts'
import { DISCLAIMER, fmtUsd, withDisclaimer } from './lib/format.mts'
import { filesForSession, ingestFiles, ingestGit, ingestPlatform, listTranscripts, recomputeProject, reprice } from './lib/ingest.mts'
import { confirm, install, uninstall } from './lib/install.mts'
import { beginImport, clearInterrupted, EXIT_NOT_RECORDED, interruptedSessions, interruptedWarnings, logImportFailure, reportInterrupted, safeCause, safeName, SessionNotRecordedError, setup } from './lib/journal.mts'
import { utcDay } from './lib/pricing.mts'
import { exportData, renderActivity, renderList, renderPricing, renderProject, renderPrs, renderSession, resolveProject, resolveSession, toCsv, toMarkdown } from './lib/reports.mts'

const HELP = `token-ledger — tokens, coûts et activité de Claude Code, par session et par projet

  ingest [--all | --session <id> [--transcript <chemin>]] [--force] [--no-git] [--platform] [--quiet] [--log-errors] [--show-interrupted]
  session [<id> | --current] [--subagents]
  list [--project <chemin>] [--since <date|7d>] [--sort cost|date|tokens] [--limit N]
  project [<chemin>]
  activity [--project <chemin>] [--since <date|7d>] [--type review|pr|fix] [--by-session]
  prs [--project <chemin>] [--state open|merged|closed|unknown]
  export --format csv|json|md [--out <fichier>]
  pricing [--check]
  reprice [--since <date|7d>] [--dry-run] [--yes]   (jours en UTC)
  install [--hook] [--dry-run] [--yes] [--settings <chemin>]
  uninstall [--dry-run] [--yes] [--settings <chemin>]

Base : ${'$'}TOKEN_LEDGER_DB ou ~/.claude/token-ledger/ledger.db
${DISCLAIMER}`

export function parseSince(v: string | undefined, now = Date.now()): string | undefined {
  if (!v) return undefined
  const rel = /^(\d+)\s*([dhw])$/.exec(v.trim())
  if (rel) {
    const k = { h: 3_600_000, d: 86_400_000, w: 604_800_000 }[rel[2] as 'h' | 'd' | 'w']
    return new Date(now - Number(rel[1]) * k).toISOString()
  }
  const t = Date.parse(v)
  if (Number.isNaN(t)) throw new Error(`date invalide « ${v} » (AAAA-MM-JJ ou 7d, 24h, 2w)`)
  return new Date(t).toISOString()
}

function projectIdOf(db: DB, arg: string | undefined): number | undefined {
  if (!arg) return undefined
  const p = resolveProject(db, arg)
  if (!p) throw new Error(`projet inconnu « ${arg} » (lancez d’abord « token-ledger ingest --all »)`)
  return p.id
}

type IngestOptions = { all?: boolean; session?: string; transcript?: string; force?: boolean; git?: boolean; platform?: boolean }

export const runIngest = async (db: DB, opts: IngestOptions): Promise<string> => (await ingest(db, opts)).text

// text : compte rendu affiché. causes : échecs partiels, sans contenu de transcript (journal).
async function ingest(db: DB, opts: IngestOptions): Promise<{ text: string; causes: string[] }> {
  const pricing = setup('tarifs', () => loadPricing())
  const cfg = setup('motifs d’activité', () => loadActivity())
  if (opts.platform !== undefined) cfg.platformEnabled = opts.platform // false : jamais de gh/glab (arrière-plan)
  syncPricing(db, pricing)
  const files = opts.session ? filesForSession(projectsDir(), opts.session, opts.transcript) : listTranscripts(projectsDir())
  if (opts.session && files.length === 0) {
    clearInterrupted(opts.session) // plus de transcript : rien à réimporter
    throw new SessionNotRecordedError(opts.session)
  }
  const cut = interruptedSessions().filter(id => !opts.session || id === opts.session)
  const { report, projects } = await ingestFiles(db, files, pricing, cfg, { force: opts.force })
  // Import coupé après le dernier transcript : les fichiers sont inchangés, mais le recalcul manque.
  const projectOf = db.prepare('SELECT project_id FROM sessions WHERE session_id = ?')
  for (const id of cut) {
    const row = projectOf.get(id) as { project_id: number } | undefined
    if (row) projects.add(row.project_id)
  }
  // Les projets touchés sont recalculés (git, plateforme, coûts des PR).
  const notes: string[] = []
  let gitMissing = false
  for (const pid of projects) {
    if (opts.git !== false && ingestGit(db, pid, cfg).missing) gitMissing = true
    const pf = ingestPlatform(db, pid, cfg)
    if (pf) notes.push(pf)
    recomputeProject(db, pid, cfg)
  }
  if (report.errors.length === 0) for (const id of cut) clearInterrupted(id)
  const lines = [`${report.files} transcript(s) : ${report.ingested} importé(s), ${report.skipped} inchangé(s)${report.warnings ? `, ${report.warnings} ligne(s) illisible(s) ignorée(s)` : ''}`]
  if (report.unknownModels.size) lines.push(`⚠ Modèles sans tarif : ${[...report.unknownModels].join(', ')} (coût inconnu, complétez ${pricingPath()})`)
  for (const e of report.errors) lines.push(`⚠ ${e}`)
  lines.push(...notes.map(n => `⚠ ${n}`))
  // Affiché mais pas journalisé : les sessions, elles, sont bien importées.
  if (gitMissing) lines.push('⚠ git introuvable dans le PATH : commits non lus, le reste est importé')
  const causes = [...report.causes, ...notes]
  if (report.unknownModels.size) causes.push(`modèles sans tarif : ${[...report.unknownModels].map(safeName).join(', ')}`)
  return { text: lines.join('\n'), causes }
}

// Import complet : marqueur pendant l'import, échecs journalisés (cause sans contenu de transcript).
// Une session sans transcript n'est pas un échec : SessionNotRecordedError, jamais journalisée.
export async function loggedIngest(opts: IngestOptions): Promise<string> {
  const end = opts.session ? beginImport(opts.session) : () => undefined
  try {
    const db = setup('ouverture de la base', () => openDb(dbPath()))
    try {
      const { text, causes } = await ingest(db, opts)
      for (const c of causes) logImportFailure(opts.session, c)
      return text
    } finally {
      db.close()
    }
  } catch (e) {
    if (!(e instanceof SessionNotRecordedError)) logImportFailure(opts.session, safeCause(e))
    throw e
  } finally {
    end()
  }
}

const ingestOptions = (v: { all?: boolean; session?: string; transcript?: string; force?: boolean; 'no-git'?: boolean; platform?: boolean }): IngestOptions => ({
  all: v.all,
  session: v.session,
  transcript: v.transcript,
  force: v.force,
  git: !v['no-git'],
  platform: v.platform,
})

// Session sans transcript : message neutre et code dédié ; toute autre erreur suit son cours.
function notRecorded(e: unknown, out: (s: string) => void): number {
  if (!(e instanceof SessionNotRecordedError)) throw e
  out(e.message)
  return EXIT_NOT_RECORDED
}

export async function main(argv: string[], out: (s: string) => void = s => process.stdout.write(`${s}\n`)): Promise<number> {
  const [command, ...rest] = argv
  const { values, positionals } = parseArgs({
    args: rest,
    allowPositionals: true,
    strict: true,
    options: {
      all: { type: 'boolean' },
      session: { type: 'string' },
      transcript: { type: 'string' },
      current: { type: 'boolean' },
      force: { type: 'boolean' },
      'no-git': { type: 'boolean' },
      platform: { type: 'boolean' },
      quiet: { type: 'boolean', short: 'q' },
      'log-errors': { type: 'boolean' },
      'show-interrupted': { type: 'boolean' },
      subagents: { type: 'boolean' },
      project: { type: 'string' },
      since: { type: 'string' },
      sort: { type: 'string' },
      limit: { type: 'string' },
      type: { type: 'string' },
      'by-session': { type: 'boolean' },
      state: { type: 'string' },
      format: { type: 'string' },
      out: { type: 'string' },
      check: { type: 'boolean' },
      hook: { type: 'boolean' },
      yes: { type: 'boolean', short: 'y' },
      'dry-run': { type: 'boolean' },
      settings: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  })
  if (!command || command === 'help' || values.help) {
    out(HELP)
    return 0
  }
  if (command === 'install') return install({ hook: values.hook === true, yes: values.yes === true, dryRun: values['dry-run'] === true, settings: values.settings }, out)
  if (command === 'uninstall') return uninstall({ yes: values.yes === true, dryRun: values['dry-run'] === true, settings: values.settings }, out)

  if (command === 'ingest') reportInterrupted()
  const showInterrupted = (): void => {
    if (values['show-interrupted']) for (const w of interruptedWarnings()) out(w)
  }
  if (command === 'ingest' && values['log-errors']) {
    try {
      const r = await loggedIngest(ingestOptions(values))
      if (!values.quiet) out(r)
      showInterrupted()
      return 0
    } catch (e) {
      const code = notRecorded(e, out)
      showInterrupted()
      return code
    }
  }

  const warnStalePricing = (): void => {
    const notice = stalePricingNotice()
    if (notice) out(notice)
  }

  const db = openDb(dbPath())
  try {
    switch (command) {
      case 'ingest': {
        try {
          const r = await runIngest(db, ingestOptions(values))
          if (!values.quiet) out(r)
          showInterrupted()
          return 0
        } catch (e) {
          const code = notRecorded(e, out)
          showInterrupted()
          return code
        }
      }
      case 'session': {
        const s = resolveSession(db, positionals[0] ?? values.session ?? null, process.cwd())
        if (!s) {
          out(withDisclaimer('Session introuvable. Lancez « token-ledger ingest » ou précisez un identifiant.'))
          return 1
        }
        out(renderSession(db, s, { subagents: values.subagents }))
        warnStalePricing()
        return 0
      }
      case 'list': {
        const sort = values.sort
        if (sort && !['cost', 'date', 'tokens'].includes(sort)) throw new Error('--sort : cost, date ou tokens')
        out(renderList(db, { projectId: projectIdOf(db, values.project), since: parseSince(values.since), sort: sort as 'cost' | 'date' | 'tokens' | undefined, limit: values.limit ? Number(values.limit) : undefined }))
        return 0
      }
      case 'project': {
        const p = resolveProject(db, positionals[0] ?? values.project ?? process.cwd())
        if (!p) {
          out(withDisclaimer('Projet inconnu. Lancez « token-ledger ingest --all » depuis n’importe où, puis réessayez.'))
          return 1
        }
        out(renderProject(db, p))
        return 0
      }
      case 'activity': {
        const type = values.type
        if (type && !['review', 'pr', 'fix'].includes(type)) throw new Error('--type : review, pr ou fix')
        out(renderActivity(db, { projectId: projectIdOf(db, values.project), since: parseSince(values.since), type: type as 'review' | 'pr' | 'fix' | undefined, bySession: values['by-session'] }))
        return 0
      }
      case 'prs': {
        const state = values.state
        if (state && !['open', 'merged', 'closed', 'unknown'].includes(state)) throw new Error('--state : open, merged, closed ou unknown')
        out(renderPrs(db, { projectId: projectIdOf(db, values.project), state }))
        return 0
      }
      case 'export': {
        const format = values.format ?? 'json'
        const data = exportData(db)
        const text = format === 'csv' ? toCsv(data) : format === 'md' ? toMarkdown(data) : format === 'json' ? JSON.stringify({ disclaimer: DISCLAIMER, ...data }, null, 2) : null
        if (text === null) throw new Error('--format : csv, json ou md')
        if (values.out) {
          writeFileSync(values.out, text, { encoding: 'utf8', mode: 0o600 })
          out(`Export écrit : ${values.out}`)
        } else out(text)
        return 0
      }
      case 'reprice': {
        // Jour UTC : --since 2026-12-01 → requêtes du 1er décembre (UTC) et après.
        const sinceDay = values.since ? utcDay(parseSince(values.since)) : null
        const pricing = loadPricing()
        const cfg = loadActivity()
        const sim = reprice(db, pricing, cfg, { sinceDay, dryRun: true })
        out(
          [
            `Tarifs : ${pricingPath()}`,
            `Requêtes concernées : ${sim.requests}${sinceDay ? ` (jour UTC ≥ ${sinceDay})` : ''} — dont ${sim.changed} à recalculer, dans ${sim.sessions} session(s)`,
            `Total des requêtes concernées : ${fmtUsd(sim.beforeMicro)} → ${fmtUsd(sim.afterMicro)} (coûts inconnus : ${sim.unknownBefore} → ${sim.unknownAfter})`,
          ].join('\n'),
        )
        if (sim.changed === 0) {
          out(`Rien à recalculer.\n${DISCLAIMER}`)
          return 0
        }
        if (values['dry-run']) {
          out(`Simulation (--dry-run) : rien n’est écrit.\n${DISCLAIMER}`)
          return 0
        }
        if (!values.yes && !(await confirm(`Écrire les ${sim.changed} coût(s) recalculé(s) ?`, out))) return 0
        const done = reprice(db, pricing, cfg, { sinceDay, dryRun: false })
        out(`✓ ${done.changed} requête(s) recalculée(s), ${done.sessions} session(s), ${done.projects.size} projet(s) mis à jour.\n${DISCLAIMER}`)
        return 0
      }
      case 'pricing': {
        out(renderPricing(db, loadPricing(), pricingPath(), values.check === true))
        out(`Motifs d’activité : ${activityPath()}`)
        warnStalePricing()
        return 0
      }
      default:
        out(`Commande inconnue « ${command} ».\n\n${HELP}`)
        return 1
    }
  } finally {
    db.close()
  }
}


const isMain = process.argv[1] !== undefined && path.resolve(process.argv[1]) === import.meta.filename
if (isMain) {
  main(process.argv.slice(2)).then(
    code => process.exit(code),
    (e: unknown) => {
      process.stderr.write(`token-ledger : ${e instanceof Error ? e.message : String(e)}\n`)
      process.exit(1)
    },
  )
}
