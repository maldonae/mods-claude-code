// Slash commands du mod et traduction de leurs arguments en appels de la CLI (helpers purs).

export const COMMANDS = [
  { name: 'ledger', description: 'Token Ledger : session courante + coût total du projet' },
  { name: 'ledger-history', description: 'Token Ledger : historique des sessions (--sort cost|date|tokens, --since 7d)' },
  { name: 'ledger-project', description: 'Token Ledger : coût de revient du projet (sous-agents inclus)' },
  { name: 'ledger-activity', description: 'Token Ledger : reviews, PR et corrections (--type, --since, --by-session)' },
  { name: 'ledger-prs', description: 'Token Ledger : PR avec sessions, reviews, corrections et coût (--state)' },
] as const

export type LedgerCommand = (typeof COMMANDS)[number]['name']

// Seules ces options passent de la slash command à la CLI.
const ALLOWED: Record<LedgerCommand, readonly string[]> = {
  ledger: ['--subagents'],
  'ledger-history': ['--sort', '--since', '--limit', '--all-projects'],
  'ledger-project': [],
  'ledger-activity': ['--type', '--since', '--by-session', '--all-projects'],
  'ledger-prs': ['--state', '--all-projects'],
}
const FLAGS = new Set(['--subagents', '--by-session', '--all-projects'])
const SAFE = /^[\w.:\-]{1,40}$/

export function cliArgs(command: LedgerCommand, raw: string, sessionId: string): string[][] | { error: string } {
  const tokens = raw.trim() === '' ? [] : raw.trim().split(/\s+/)
  const opts: string[] = []
  let allProjects = false
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i] ?? ''
    if (!ALLOWED[command].includes(t)) return { error: `Option non reconnue « ${t} ». Options : ${ALLOWED[command].join(', ') || 'aucune'}` }
    if (t === '--all-projects') {
      allProjects = true
      continue
    }
    if (FLAGS.has(t)) {
      opts.push(t)
      continue
    }
    const v = tokens[++i]
    if (!v || !SAFE.test(v)) return { error: `Valeur manquante ou invalide pour ${t}` }
    opts.push(t, v)
  }
  // Par défaut, le projet du dossier courant (la CLI tourne dans le cwd de la session).
  const scope = allProjects ? [] : ['--project', '.']
  switch (command) {
    case 'ledger':
      return [['session', sessionId, ...opts], ['project', '.']]
    case 'ledger-history':
      return [['list', ...scope, ...(opts.includes('--limit') ? [] : ['--limit', '30']), ...opts]]
    case 'ledger-project':
      return [['project', '.']]
    case 'ledger-activity':
      return [['activity', ...scope, ...opts]]
    case 'ledger-prs':
      return [['prs', ...scope, ...opts]]
  }
}

export const describe = (name: LedgerCommand): string => COMMANDS.find(c => c.name === name)?.description ?? name
