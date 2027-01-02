import { expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import { commitIntent, isForbiddenFile, parseDiff, scanLines, toMarkdown } from '../hooks/checks'

// Les tests et le lint tournent en parallèle : l'ordre des appels n'est pas garanti.

const BAND = {
  plugin: 'qa-guardian',
  component: 'AbovePrompt',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 10,
    bodyColumns: 140,
    scroll: { offset: 0, bodyRows: 10 },
    view: {},
  },
} as const

const run = (args: string) =>
  ({
    command: 'qa',
    args,
    origin: { kind: 'composer' },
    presentation: { isFullscreen: false, columns: 140 },
  }) as const

// Assemblé à l'exécution pour que ce fichier ne contienne pas lui-même de clé.
const FAKE_AWS = 'AKIA' + 'ABCDEFGHIJKLMNOP'

type Repo = {
  staged: string[]
  diff: string
  unstaged?: string[]
  testExit?: number
  lintExit?: number
  pkg?: string
  isNotGit?: boolean
  untracked?: Record<string, string>
  isDiffTruncated?: boolean
  /** Réponse de git à la résolution de --git-dir / --work-tree. */
  resolved?: string
}

const PKG = JSON.stringify({ scripts: { test: 'vitest run', lint: 'oxlint' } })

const out = (stdout: string, exitCode = 0) => ({
  value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
})

const diffOf = (file: string, ...lines: string[]) =>
  [`diff --git a/${file} b/${file}`, `--- a/${file}`, `+++ b/${file}`, `@@ -0,0 +1,${lines.length} @@`, ...lines.map(l => `+${l}`)].join(
    '\n',
  )

function engine(on: On, repo: Repo) {
  const writes = new Map<string, string>()
  const ran: string[] = []
  const raw: string[] = []
  const base = (p: string) => p.replace(/\\/g, '/').split('/').pop() ?? p

  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'qa' } }))
  on('tool.call', () => ({ result: {} }))
  on('ui.toast', () => ({ value: undefined }) as never)
  on('clock.now', () => ({ value: new Date(2026, 9, 26, 14, 32).getTime() }))
  on('fs.exists', (_$, e) => ({ value: ['package.json', 'pnpm-lock.yaml'].includes(base(e.path)) }) as never)
  on('fs.read', (_$, e) => {
    const name = base(e.path)
    if (name === 'package.json') return { value: repo.pkg ?? PKG } as never
    const text = repo.untracked?.[name]
    if (text === undefined) throw new Error(`fs.read inattendu : ${name}`)
    return { value: text } as never
  })
  on('fs.write', (_$, e) => {
    writes.set(base(e.path), e.text)
    return { value: undefined } as never
  })
  on('process.run', (_$, e) => {
    raw.push(e.argv.join(' '))
    const argv = e.argv.join(' ').replace(' -c core.quotePath=false', '').replace(/ (-C|--git-dir|--work-tree) \S+/g, '')
    ran.push(argv)
    if (argv.endsWith('--absolute-git-dir')) return out(repo.resolved ?? '', repo.resolved ? 0 : 128) as never
    if (argv.startsWith('git rev-parse')) return (repo.isNotGit ? out('', 128) : out('true')) as never
    if (argv.includes('--name-only') && /--cached|HEAD/.test(argv)) return out(repo.staged.join('\n')) as never
    if (argv === 'git diff --name-only') return out((repo.unstaged ?? []).join('\n')) as never
    if (argv.startsWith('git ls-files')) return out(Object.keys(repo.untracked ?? {}).join('\n')) as never
    if (/^git diff (--cached|HEAD) -U0/.test(argv)) {
      const r = out(repo.diff)
      return { value: { ...r.value, isStdoutTruncated: repo.isDiffTruncated ?? false } } as never
    }
    if (argv === 'pnpm run test') return out('Tests: 3 failed', repo.testExit ?? 0) as never
    if (argv === 'pnpm run lint') return out('2 errors', repo.lintExit ?? 0) as never
    return out('') as never
  })
  // L'autre bande, sous qa-guardian.
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>moteur</Text>
  })
  return { writes, ran, raw }
}

test('détecte un git commit, y compris -am et git -C', () => {
  expect(commitIntent('git commit -m "x"')).toEqual({ scope: 'staged' })
  expect(commitIntent('git commit -am "x"')).toEqual({ scope: 'all' })
  expect(commitIntent('git -C sub commit --all')).toEqual({ scope: 'all', cwd: 'sub' })
  expect(commitIntent('git log --grep commit')).toBeNull()
  expect(commitIntent('git status')).toBeNull()
})

test('git add avant le commit, cd, chemins nommés, -a dans le message', () => {
  expect(commitIntent('git add -A && git commit -m "feat"')).toEqual({ scope: 'worktree' })
  expect(commitIntent('cd packages/api && git commit -m x')).toEqual({ scope: 'staged', cwd: 'packages/api' })
  expect(commitIntent('git commit -m "use -a flag"')).toEqual({ scope: 'staged' })
  expect(commitIntent('git commit src/a.ts -m x')).toEqual({ scope: 'all' })
  expect(commitIntent('git commit --amend --no-edit')).toEqual({ scope: 'staged' })
  expect(commitIntent('git commit -m x 2>&1')).toEqual({ scope: 'staged' })
})

test('parseDiff : « +++ » dans un bloc est une ligne ajoutée, chemins entre guillemets lus', () => {
  const diff = [
    'diff --git "a/réunion.md" "b/réunion.md"',
    '--- "a/réunion.md"',
    '+++ "b/réunion.md"',
    '@@ -0,0 +1,2 @@',
    '+++ counter',
    `+key = "${FAKE_AWS}"`,
  ].join('\n')
  expect(parseDiff(diff)).toEqual([
    { file: 'réunion.md', line: 1, text: '++ counter' },
    { file: 'réunion.md', line: 2, text: `key = "${FAKE_AWS}"` },
  ])
})

test('reconnaît les fichiers sensibles, pas les modèles', () => {
  expect(isForbiddenFile('.env')).toBe(true)
  expect(isForbiddenFile('app/.env.local')).toBe(true)
  expect(isForbiddenFile('certs/server.pem')).toBe(true)
  expect(isForbiddenFile('id.key')).toBe(true)
  expect(isForbiddenFile('.env.example')).toBe(false)
  expect(isForbiddenFile('src/env.ts')).toBe(false)
})

test('signale secret et TODO avec fichier:ligne, sans recopier la valeur', () => {
  const lines = parseDiff(diffOf('src/a.ts', 'const ok = 1', `const k = "${FAKE_AWS}"`, '// TODO finir'))
  const found = scanLines(lines)
  expect(found.map(f => f.message)).toEqual(['src/a.ts:2 — clé AWS', 'src/a.ts:3 — TODO non résolu'])
  const md = toMarkdown({ level: 'block', scope: 'staged', trigger: 'command', at: 0, files: 1, findings: found })
  expect(md).toContain('clé AWS')
  expect(md.includes(FAKE_AWS)).toBe(false)
})

test('bloque un commit qui contient un .env, et la bande passe au rouge', async ($, on) => {
  engine(on, { staged: ['.env', 'src/a.ts'], diff: diffOf('src/a.ts', 'export const a = 1') })
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })

  const ran = await $.tool.call({ tool: 'Bash', command: 'git commit -m "feat"' })
  expect(ran).toMatchObject({ deny: expect.stringContaining('.env') })

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /bloquant/ }))?.text).toContain('1 problème(s) bloquant(s)')
  expect(await ui.find({ type: 'Text', text: 'moteur' })).toBeDefined()
  await ui.unmount()
})

test("git add -A && git commit : le secret d'un fichier non suivi bloque", async ($, on) => {
  engine(on, { staged: [], diff: '', untracked: { 'config.ts': `export const k = "${FAKE_AWS}"` } })
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })

  const ran = await $.tool.call({ tool: 'Bash', command: 'git add -A && git commit -m "feat"' })
  expect(ran).toMatchObject({ deny: expect.stringContaining('config.ts:1 — clé AWS') })
})

test('un diff tronqué bloque au lieu de passer pour « OK »', async ($, on) => {
  engine(on, { staged: ['big.json'], diff: diffOf('big.json', '{}'), isDiffTruncated: true })
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })

  const ran = await $.tool.call({ tool: 'Bash', command: 'git commit -m "x"' })
  expect(ran).toMatchObject({ deny: expect.stringContaining('analyse incomplète') })
})

test('bloque un commit quand les tests échouent', async ($, on) => {
  engine(on, { staged: ['src/a.ts'], diff: diffOf('src/a.ts', 'export const a = 1'), testExit: 1 })
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })

  const ran = await $.tool.call({ tool: 'Bash', command: 'git commit -m "feat"' })
  expect(ran).toMatchObject({ deny: expect.stringContaining('pnpm run test a échoué') })
})

test('laisse passer avec avertissements (TODO, lint) : bande orange', async ($, on) => {
  engine(on, { staged: ['src/a.ts'], diff: diffOf('src/a.ts', '// FIXME plus tard'), lintExit: 1 })
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })

  const ran = await $.tool.call({ tool: 'Bash', command: 'git commit -m "wip"' })
  expect(ran).toMatchObject({ result: {} })

  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface })
    expect((await ui.find({ type: 'Text', text: /avertissement/ }))?.text).toContain('2 avertissement(s)')
    expect(await ui.find({ type: 'Text', text: /FIXME non résolu/ })).toBeDefined()
    await ui.unmount()
  }
})

test('tout est vert : commit autorisé, bande verte', async ($, on) => {
  engine(on, { staged: ['src/a.ts'], diff: diffOf('src/a.ts', 'export const a = 1') })
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })

  expect(await $.tool.call({ tool: 'Bash', command: 'git commit -m "ok"' })).toMatchObject({ result: {} })
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /QA OK/ }))?.text).toContain('1 fichier(s)')
  await ui.unmount()
})

test('/qa --report écrit qa-report.md', async ($, on) => {
  const { writes } = engine(on, { staged: ['src/a.ts', 'debug.log'], diff: diffOf('src/a.ts', 'export const a = 1') })
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })

  const res = await $.command.run(run('--report'))
  expect(res?.text).toContain('qa-report.md')
  const md = writes.get('qa-report.md') ?? ''
  expect(md).toContain('# Rapport qa-guardian')
  expect(md).toContain('debug.log — fichier de log')
})

test('hors dépôt git et sans script test/lint : « rien à vérifier »', async ($, on) => {
  engine(on, { staged: [], diff: '', pkg: '{"scripts":{}}', isNotGit: true })
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })

  expect((await $.command.run(run('')))?.text).toContain('rien à vérifier')
  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /rien à vérifier/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /QA OK/ })).toBeUndefined()
  await ui.unmount()
})

test('/qa off laisse passer les commits sans rien lancer', async ($, on) => {
  const { ran } = engine(on, { staged: ['.env'], diff: '' })
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })

  expect((await $.command.run(run('off')))?.text).toContain('désactivé')
  expect(await $.tool.call({ tool: 'Bash', command: 'git commit -m "x"' })).toMatchObject({ result: {} })
  expect(ran).toEqual([])
})

test('syntaxe PowerShell : Set-Location, git.exe, if ($?), chemins avec espaces', () => {
  expect(commitIntent('Set-Location packages\\api; git commit -m x')).toEqual({ scope: 'staged', cwd: 'packages\\api' })
  expect(commitIntent('Set-Location -LiteralPath "D:\\Mes projets\\api"; git commit -m x')).toEqual({
    scope: 'staged',
    cwd: 'D:\\Mes projets\\api',
  })
  // `cd` vers un chemin Windows absolu, sans puis avec guillemets.
  expect(commitIntent('cd D:\\projets\\api; git commit -m "x"')).toEqual({ scope: 'staged', cwd: 'D:\\projets\\api' })
  expect(commitIntent('cd "D:\\projets\\api"; git commit -m "x"')).toEqual({ scope: 'staged', cwd: 'D:\\projets\\api' })
  expect(commitIntent('& git.exe commit -m "x"')).toEqual({ scope: 'staged' })
  expect(commitIntent('git add -A; if ($?) { git commit -m "x" }')).toEqual({ scope: 'worktree' })
  expect(commitIntent('if ($?) { git commit -m "x" }')).toEqual({ scope: 'staged' })
  expect(commitIntent('git -C "D:\\Mes projets\\api" commit -m x')).toEqual({ scope: 'staged', cwd: 'D:\\Mes projets\\api' })
  expect(commitIntent("git commit -m @'\nfeat: x\n'@")).toEqual({ scope: 'staged' })
})

test('casse de git, chemin complet, ligne coupée', () => {
  expect(commitIntent('Git commit -m x')).toEqual({ scope: 'staged' })
  expect(commitIntent('GIT.EXE commit -m x')).toEqual({ scope: 'staged' })
  expect(commitIntent('& "C:\\Program Files\\Git\\cmd\\git.exe" commit -m x')).toEqual({ scope: 'staged' })
  expect(commitIntent('git `\n  commit -m x', 'PowerShell')).toEqual({ scope: 'staged' })
  expect(commitIntent('cd D:\\projet\\\ngit commit -m x', 'PowerShell')).toEqual({ scope: 'staged', cwd: 'D:\\projet\\' })
  expect(commitIntent('git commit \\\n  -m x')).toEqual({ scope: 'staged' })
})

test('pushd / popd : le commit est vérifié dans le bon dossier', () => {
  expect(commitIntent('pushd sub; npm test; popd; git commit -m x')).toEqual({ scope: 'staged' })
  expect(commitIntent('pushd sub; popd | Out-Null; git commit -m x', 'PowerShell')).toEqual({ scope: 'staged' })
  expect(commitIntent('pushd sub; popd & git commit -m x')).toEqual({ scope: 'staged' })
  expect(commitIntent('cd a && pushd b && popd && git commit -m x')).toEqual({ scope: 'staged', cwd: 'a' })
  expect(commitIntent('Push-Location sub; git commit -m x; Pop-Location')).toEqual({ scope: 'staged', cwd: 'sub' })
})

test('dossier non résolu : le commit est bloqué, pas laissé passer', async ($, on) => {
  engine(on, { staged: [], diff: '', isNotGit: true })
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })

  expect(await $.tool.call({ tool: 'PowerShell', command: 'git commit -m "x"' })).toMatchObject({
    deny: expect.stringContaining('dépôt git introuvable'),
  })
})

test('PowerShell : un commit est vérifié comme avec Bash', async ($, on) => {
  const { ran } = engine(on, { staged: ['.env'], diff: '' })
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })

  expect(await $.tool.call({ tool: 'PowerShell', command: 'git status' })).toMatchObject({ result: {} })
  expect(ran).toEqual([])
  expect(await $.tool.call({ tool: 'PowerShell', command: 'git commit -m "x"' })).toMatchObject({
    deny: expect.stringContaining('.env'),
  })
})

test('--git-dir / --work-tree : le dépôt visé par la commande est celui vérifié', async ($, on) => {
  const { raw } = engine(on, { staged: ['.env'], diff: '', resolved: 'D:/autre\nD:/depots/x.git\n' })
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })

  const done = await $.tool.call({ tool: 'Bash', command: 'git --git-dir x.git --work-tree ../autre commit -m "x"' })
  expect(done).toMatchObject({ deny: expect.stringContaining('.env') })
  expect(raw[0]).toContain('--git-dir x.git --work-tree ../autre')
  const diffs = raw.filter(a => a.includes(' diff '))
  expect(diffs.length > 0 && diffs.every(a => a.startsWith('git -C D:/autre --git-dir D:/depots/x.git --work-tree D:/autre '))).toBe(true)
})

test('chemin Git Bash /d/… : le dépôt de D:/ est vérifié', async ($, on) => {
  const { raw } = engine(on, { staged: ['.env'], diff: '', resolved: 'D:/projet\nD:/projet/.git\n' })
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })

  const diffs = () => raw.splice(0).filter(a => a.includes(' diff '))
  for (const command of ['cd /d/projet && git commit -m "x"', 'git -C /d/projet commit -m "x"']) {
    expect(await $.tool.call({ tool: 'Bash', command })).toMatchObject({ deny: expect.stringContaining('.env') })
    const ran = diffs()
    expect(ran.length > 0 && ran.every(a => a.startsWith('git -C D:/projet -c '))).toBe(true)
  }
  const gitDir = 'git --git-dir /d/projet/.git --work-tree /d/projet commit -m "x"'
  expect(await $.tool.call({ tool: 'Bash', command: gitDir })).toMatchObject({ deny: expect.stringContaining('.env') })
  expect(raw[0]).toContain('--git-dir D:/projet/.git --work-tree D:/projet')
  raw.length = 0
  // En PowerShell, /d/projet est un vrai chemin du lecteur courant.
  await $.tool.call({ tool: 'PowerShell', command: 'cd /d/projet; git commit -m "x"' })
  expect(diffs().every(a => a.startsWith('git -C /d/projet -c '))).toBe(true)
})

test('chemin /d/… qui n\'est pas un lecteur (Linux, macOS) : gardé tel quel', async ($, on) => {
  const { raw } = engine(on, { staged: ['.env'], diff: '' })
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })

  expect(await $.tool.call({ tool: 'Bash', command: 'cd /d/projet && git commit -m "x"' })).toMatchObject({
    deny: expect.stringContaining('.env'),
  })
  const diffs = raw.filter(a => a.includes(' diff '))
  expect(diffs.length > 0 && diffs.every(a => a.startsWith('git -C /d/projet -c '))).toBe(true)
})

test('commande non analysable : commit refusé sans rien lancer, sauf /qa off', async ($, on) => {
  const { ran } = engine(on, { staged: ['src/a.ts'], diff: '' })
  await $.session.start({ cwd: '/repo', surface: 'terminal', isInteractive: true })

  const call = { tool: 'Bash', command: 'cd - && git commit -m "x"' } as const
  expect(await $.tool.call(call)).toMatchObject({ deny: expect.stringContaining('commande non analysable') })
  expect(ran).toEqual([])
  await $.command.run(run('off'))
  expect(await $.tool.call(call)).toMatchObject({ result: {} })
})
