// Lecture seule de l'historique git (git log), sans shell : arguments passés en tableau.
import { hasClaudeTrailer, isFixSubject } from './activity.mts'
import type { ActivityConfig } from './config.mts'
import { execProgram, ProgramNotFoundError, type Exec } from './program.mts'
import { cleanRef, cleanTitle } from './sanitize.mts'

export type GitCommit = { sha: string; authoredAt: string; subject: string; isClaude: boolean; isFix: boolean; branches: string[] }

const RS = '\x1e'
const US = '\x1f'

export function parseGitLog(raw: string, cfg: ActivityConfig): GitCommit[] {
  const out: GitCommit[] = []
  for (const rec of raw.split(RS)) {
    const parts = rec.replace(/^\s+/, '').split(US)
    if (parts.length < 4) continue
    const [sha, authoredAt, refs, subject, ...rest] = parts
    if (!sha || !/^[0-9a-f]{40}$/.test(sha) || !authoredAt || Number.isNaN(Date.parse(authoredAt))) continue
    const body = rest.join(US)
    const cleanSubject = cleanTitle(subject ?? '') ?? ''
    out.push({
      sha,
      authoredAt: new Date(Date.parse(authoredAt)).toISOString(),
      subject: cleanSubject,
      isClaude: hasClaudeTrailer(cfg, body),
      isFix: isFixSubject(cfg, subject ?? ''),
      branches: (refs ?? '')
        .split(',')
        .map(r => r.trim().replace(/^HEAD -> /, '').replace(/^origin\//, ''))
        .filter(r => r !== '' && r !== 'HEAD' && !r.startsWith('tag:'))
        .map(r => cleanRef(r) ?? '')
        .filter(r => r !== ''),
    })
  }
  return out
}

export function readGitCommits(repo: string, since: string | null, cfg: ActivityConfig, run: Exec = execProgram): { commits: GitCommit[]; error: string | null; missing: boolean } {
  // --no-show-signature : sinon log.showSignature et gpg.program du dépôt feraient lancer un programme de son choix.
  const args = ['-C', repo, 'log', '--all', '--no-color', '--no-show-signature', `--format=%H${US}%aI${US}%D${US}%s${US}%B${RS}`]
  if (since && !Number.isNaN(Date.parse(since))) args.push(`--since=${new Date(Date.parse(since) - 86_400_000).toISOString()}`)
  // Clone partiel : sans GIT_NO_LAZY_FETCH, un objet absent serait téléchargé, avec le core.sshCommand du dépôt.
  const env = { ...process.env, GIT_NO_LAZY_FETCH: '1' }
  try {
    const raw = run('git', args, { env, encoding: 'utf8', timeout: 15_000, maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
    return { commits: parseGitLog(String(raw), cfg), error: null, missing: false }
  } catch (e) {
    // Pas un dépôt git, dépôt sans commit : on continue sans erreur. git absent (missing) : signalé à l'import.
    return { commits: [], error: e instanceof Error ? e.message.split('\n')[0] ?? 'git indisponible' : 'git indisponible', missing: e instanceof ProgramNotFoundError }
  }
}
