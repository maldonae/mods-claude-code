// Tests Node des fonctions pures. Dans le dépôt de développement, scripts/coverage.mjs les exécute pour mesurer leur couverture.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import type { Report } from '../types'
import {
  LARGE_COMMIT,
  baseOf,
  checkFiles,
  commitIntent,
  denyText,
  fromGitBash,
  headline,
  isForbiddenFile,
  linesOf,
  packageManager,
  parseCommand,
  parseDiff,
  scanLines,
  scriptsOf,
  splitNames,
  tail,
  toMarkdown,
  worst,
} from '../hooks/checks.ts'

// Assemblés à l'exécution : ce fichier ne contient pas lui-même de secret.
const FAKE_SK = 'sk-' + 'x'.repeat(24)
const FAKE_AWS = 'AKIA' + 'A'.repeat(16)
const FAKE_JWT = ['eyJ', 'eyJ', ''].map(p => p + 'a'.repeat(12)).join('.')
const MARK = 'TO' + 'DO'
const ESC = String.fromCharCode(27)

const report = (over: Partial<Report>): Report => ({
  level: 'ok',
  scope: 'staged',
  trigger: 'command',
  at: new Date(2026, 9, 27, 9, 5).getTime(),
  files: 2,
  findings: [],
  ...over,
})

describe('qa-guardian/hooks/checks.ts', () => {
  test('fichiers interdits', () => {
    assert.equal(baseOf('a/b/.env'), '.env')
    assert.equal(isForbiddenFile('a/.env'), true)
    assert.equal(isForbiddenFile('.env.local'), true)
    assert.equal(isForbiddenFile('.env.example'), false)
    assert.equal(isForbiddenFile('certs/server.pem'), true)
    assert.equal(isForbiddenFile('id.key'), true)
    assert.equal(isForbiddenFile('src/env.ts'), false)
  })

  test('parseDiff : lignes ajoutées, en-têtes, chemins entre guillemets', () => {
    const diff = [
      'diff --git a/x.ts b/x.ts',
      '+++ b/x.ts',
      '@@ -1,0 +3,2 @@',
      '+un',
      '++++ pas un en-tête',
      'diff --git "a/é.ts" "b/é.ts"',
      '+++ "b/é.ts"',
      '@@ -0,0 +1 @@',
      '+deux',
      'diff --git a/del.ts b/del.ts',
      '+++ /dev/null',
      '@@ -1 +0,0 @@',
      '+ignoré',
    ].join('\n')
    assert.deepEqual(parseDiff(diff), [
      { file: 'x.ts', line: 3, text: 'un' },
      { file: 'x.ts', line: 4, text: '+++ pas un en-tête' },
      { file: 'é.ts', line: 1, text: 'deux' },
    ])
  })

  test('linesOf numérote toutes les lignes', () => {
    assert.deepEqual(linesOf('f', 'a\nb'), [
      { file: 'f', line: 1, text: 'a' },
      { file: 'f', line: 2, text: 'b' },
    ])
  })

  test('scanLines : secrets bloquants, JWT et marqueur en avertissement, valeur jamais recopiée', () => {
    const found = scanLines([
      { file: 'a.ts', line: 1, text: `const k = '${FAKE_SK}'` },
      { file: 'a.ts', line: 2, text: FAKE_AWS },
      { file: 'a.ts', line: 3, text: FAKE_JWT },
      { file: 'a.ts', line: 4, text: `// ${MARK} plus tard` },
      { file: 'a.ts', line: 5, text: 'rien' },
    ])
    assert.deepEqual(
      found.map(f => [f.check, f.level]),
      [
        ['secrets', 'block'],
        ['secrets', 'block'],
        ['secrets', 'warn'],
        ['todo', 'warn'],
      ],
    )
    assert.ok(found.every(f => !f.message.includes(FAKE_SK)))
  })

  test('checkFiles : sensibles, non voulus, gros commit, hors commit', () => {
    const found = checkFiles(['.env', 'dist/a.js', 'src/a.ts'], ['b.ts'])
    assert.deepEqual(
      found.map(f => f.level),
      ['block', 'warn', 'info'],
    )
    const many = Array.from({ length: LARGE_COMMIT + 1 }, (_, i) => `f${i}.ts`)
    const big = checkFiles(many, ['1', '2', '3', '4', '5', '6'])
    assert.ok(big.some(f => f.message.startsWith(`${LARGE_COMMIT + 1} fichiers`)))
    assert.ok(big.some(f => f.message.endsWith('1, 2, 3, 4, 5…')))
  })

  test('splitNames et tail', () => {
    assert.deepEqual(splitNames(' a \n\nb\n'), ['a', 'b'])
    assert.equal(tail(`${ESC}[31mun${ESC}[0m\ndeux\n\ntrois\nquatre`), 'deux │ trois │ quatre')
    assert.equal(tail('x'.repeat(400), 1).length, 300)
  })

  test('worst', () => {
    assert.equal(worst([]), 'ok')
    assert.equal(worst([{ check: 'files', level: 'info', message: '' }]), 'ok')
    assert.equal(worst([{ check: 'todo', level: 'warn', message: '' }]), 'warn')
    assert.equal(
      worst([
        { check: 'todo', level: 'warn', message: '' },
        { check: 'tests', level: 'block', message: '' },
      ]),
      'block',
    )
  })

  test('commitIntent', () => {
    assert.deepEqual(commitIntent('git commit -m "use -a"'), { scope: 'staged' })
    assert.deepEqual(commitIntent('git commit -am "x"'), { scope: 'all' })
    assert.deepEqual(commitIntent('git commit --all'), { scope: 'all' })
    assert.deepEqual(commitIntent('git commit -m x src/a.ts'), { scope: 'all' })
    assert.deepEqual(commitIntent('git commit -- a.ts'), { scope: 'all' })
    assert.deepEqual(commitIntent('git commit --only a.ts'), { scope: 'all' })
    assert.deepEqual(commitIntent('git commit --author "A <a@b>" -m x'), { scope: 'staged' })
    assert.deepEqual(commitIntent('git commit -m x > out.txt'), { scope: 'staged' })
    assert.deepEqual(commitIntent('git add -A && git commit -m x'), { scope: 'worktree' })
    assert.deepEqual(commitIntent('cd "mon dossier" && cd sub && git commit'), {
      scope: 'staged',
      cwd: 'mon dossier/sub',
    })
    assert.deepEqual(commitIntent('cd /abs; git -C rel commit'), { scope: 'staged', cwd: '/abs/rel' })
    assert.equal(commitIntent('git log --grep commit'), null)
    assert.equal(commitIntent('ls'), null)
  })

  test('commitIntent : valeur entre guillemets après -c', () => {
    assert.deepEqual(commitIntent('git -c user.name="E M" commit -m x'), { scope: 'staged' })
    assert.deepEqual(commitIntent(`git -c 'user.name=E M' -c a.b=c commit -am x`, 'PowerShell'), { scope: 'all' })
    assert.deepEqual(commitIntent('git -c user.name="E M" add . && git commit -m x'), { scope: 'worktree' })
  })

  test('commitIntent : --git-dir et --work-tree, collés ou séparés, sont transmis', () => {
    assert.deepEqual(commitIntent('git --git-dir x commit'), { scope: 'staged', gitArgs: ['--git-dir', 'x'] })
    assert.deepEqual(commitIntent('git -C a --git-dir="D:/m p/.git" --work-tree w commit'), {
      scope: 'staged',
      cwd: 'a',
      gitArgs: ['--git-dir', 'D:/m p/.git', '--work-tree', 'w'],
    })
    assert.deepEqual(commitIntent('git --namespace n commit'), { scope: 'staged' })
  })

  test('commitIntent : Set-Location avec paramètres', () => {
    const inX = { scope: 'staged', cwd: 'x' }
    for (const cd of [
      'Set-Location x -ErrorAction Stop',
      'Set-Location -ErrorAction Stop -LiteralPath x',
      'sl -Path:x -EA:Stop -PassThru',
      'cd x 2>$null',
      'Set-Location x | Out-Null',
    ]) {
      assert.deepEqual(commitIntent(`${cd}; git commit -m x`, 'PowerShell'), inX, cd)
    }
    assert.deepEqual(commitIntent('try { Set-Location x -EA Stop } catch { exit 1 }; git commit', 'PowerShell'), inX)
    assert.deepEqual(commitIntent('cd -- x 2>/dev/null && git commit'), inX)
  })

  test('commitIntent : commande non analysable = refus motivé', () => {
    const unclear = (command: string, shell?: 'Bash' | 'PowerShell') => {
      const intent = commitIntent(command, shell)
      assert.ok(intent !== null && 'unclear' in intent, command)
    }
    unclear('cd - && git commit -m x')
    unclear('cd && git commit -m x')
    unclear('cd a b; git commit -m x')
    unclear('Set-Location x -Inconnu y; git commit', 'PowerShell')
    unclear('git --option-inconnue x commit -m y')
    unclear('git commit -m "jamais fermé')
    // Un chemin absolu rend le dossier de nouveau connu.
    assert.deepEqual(commitIntent('cd - && git -C /abs commit'), { scope: 'staged', cwd: '/abs' })
    // Sans commit, rien n'est refusé.
    assert.equal(commitIntent('cd - && git status'), null)
    assert.equal(commitIntent('echo "jamais fermé'), null)
  })

  test('commitIntent : séparateurs et guillemets dans le message', () => {
    assert.deepEqual(commitIntent('git commit -m "a; b && c | d" -a'), { scope: 'all' })
    assert.deepEqual(commitIntent(`git commit -m "$(cat <<'EOF'\nfix: l'état "a" (b\n\ncd ailleurs && -a\nEOF\n)"`), {
      scope: 'staged',
    })
    assert.deepEqual(commitIntent(`git commit -F - <<EOF\nl'objet\nEOF`), { scope: 'staged' })
    assert.deepEqual(commitIntent(`git commit -m @'\nl'état "a\n'@ -a`, 'PowerShell'), { scope: 'all' })
    assert.deepEqual(commitIntent('git commit -m "dit `"oui`" ; ""ok"""', 'PowerShell'), { scope: 'staged' })
    assert.deepEqual(commitIntent('git commit -m "dit \\"oui\\" ; ok"'), { scope: 'staged' })
    assert.deepEqual(commitIntent("# l'essai\ngit commit -m x"), { scope: 'staged' })
    assert.deepEqual(commitIntent("git commit -m $'l\\'état'"), { scope: 'staged' })
    assert.deepEqual(commitIntent('git commit -m "$(echo "a b") c" -a'), { scope: 'all' })
  })

  test('commitIntent : sous-shell, commande imbriquée, formes déjà couvertes', () => {
    assert.deepEqual(commitIntent('(cd sub && npm test); git commit -m x'), { scope: 'staged' })
    assert.deepEqual(commitIntent('(cd sub && git commit -m x)'), { scope: 'staged', cwd: 'sub' })
    assert.deepEqual(commitIntent('bash -c "cd sub && git add . && git commit -m x"'), { scope: 'worktree', cwd: 'sub' })
    assert.deepEqual(commitIntent(`bash <<'EOF'\ngit commit -am x\nEOF`), { scope: 'all' })
    assert.deepEqual(commitIntent('out=$(git commit -m x 2>&1)'), { scope: 'staged' })
    assert.deepEqual(commitIntent('GIT_EDITOR=true /usr/bin/git commit --amend'), { scope: 'staged' })
    assert.deepEqual(commitIntent('cd Mes\\ projets && git commit'), { scope: 'staged', cwd: 'Mes projets' })
    assert.deepEqual(commitIntent('if($?){git commit -m x}', 'PowerShell'), { scope: 'staged' })
    assert.deepEqual(commitIntent('git commit -m x &> out.txt'), { scope: 'staged' })
    assert.equal(commitIntent('git commit-tree abc'), null)
  })

  test('commitIntent : expression entre parenthèses ou accents graves en argument', () => {
    const ps = (command: string) => commitIntent(command, 'PowerShell')
    assert.deepEqual(ps('git commit -m (Get-Content m.txt -Raw) -a'), { scope: 'all' })
    assert.deepEqual(ps('git commit -m ("a" + "b") -- src/a.ts'), { scope: 'all' })
    assert.deepEqual(commitIntent('git commit -m `cat m.txt` -a'), { scope: 'all' })
    // Dossier non résolu : détecté, puis bloqué car introuvable.
    assert.deepEqual(ps('git -C (Get-Location).Path commit -m x'), { scope: 'staged', cwd: '(Get-Location).Path' })
    assert.deepEqual(ps('Push-Location ($r); git commit -m x'), { scope: 'staged', cwd: '($r)' })
    assert.deepEqual(commitIntent('git -C `pwd` commit -m x'), { scope: 'staged', cwd: '`pwd`' })
    assert.deepEqual(ps('$r = (git commit -m x)'), { scope: 'staged' })
    assert.deepEqual(ps('foreach ($d in $l) { git commit -am x }'), { scope: 'all' })
    assert.deepEqual(ps('if (Test-Path a) { cd a } elseif ($b) { cd b }; git -C D:/p commit'), { scope: 'staged', cwd: 'D:/p' })
  })

  test('commitIntent : commit caché dans une affectation, une here-string ou des textes collés', () => {
    assert.deepEqual(commitIntent('$out=git commit -m "x" 2>&1; $out', 'PowerShell'), { scope: 'staged' })
    assert.deepEqual(commitIntent('bash <<< "git commit -am x"'), { scope: 'all' })
    assert.deepEqual(commitIntent(`bash -c "git com"'mit -am x'`), { scope: 'all' })
    assert.equal(commitIntent('echo $(git status)$(git log)'), null)
  })

  test('commitIntent : apostrophes sans rapport avec le commit', () => {
    const staged = { scope: 'staged' }
    assert.deepEqual(commitIntent("<#\n l'étape\n#>\ngit commit -m x", 'PowerShell'), staged)
    assert.deepEqual(commitIntent("git commit -m @' \nl'x\n'@", 'PowerShell'), staged)
    assert.deepEqual(commitIntent("$m = $(@'\nl'x\n'@)\ngit commit -m $m", 'PowerShell'), staged)
    assert.deepEqual(commitIntent("X=$(\n# l'essai\necho 1)\ngit commit -m x"), staged)
    assert.deepEqual(commitIntent("X=$(echo $'l\\'x')\ngit commit -m x"), staged)
    assert.deepEqual(commitIntent("cat <<'FIN DE MSG' > m\nl'x\nFIN DE MSG\ngit commit -F m"), staged)
    assert.deepEqual(commitIntent("cat <<A <<B\na\nA\nb's\nB\ngit commit -m x"), staged)
  })

  test('commitIntent : un document qui cite un commit n\'est pas refusé', () => {
    assert.deepEqual(commitIntent("cat > d.md <<'EOF'\ncd mon dossier\ngit commit -m x\nEOF"), { scope: 'staged' })
  })

  test('commitIntent : un texte donné à sed, grep, echo… n\'est pas un commit', () => {
    for (const command of [
      "sed -i 's/a/via Bash : `git -c user.name=\"E M\" commit` ok/' f.md",
      "R=C:/x\ngit -C $R log\nsed -i 's/a/cd - ; git commit -m x/' f.md",
      "grep -n 'git commit' f.md | head",
      'echo "lance git commit" >> f.md',
      `if true; then printf '%s' "git com"'mit'; fi`,
      "cd D:/p && A=1 grep -c 'git commit' f.md | sort | tail -3",
    ]) {
      assert.equal(commitIntent(command), null, command)
    }
    // Un vrai commit sur la même ligne reste vu.
    assert.deepEqual(commitIntent("sed -i 's/a/git commit/' f.md && git commit -am x"), { scope: 'all' })
  })

  test('commitIntent : un texte cité puis exécuté reste un commit', () => {
    for (const command of [
      "echo 'git commit -am x' | sh",
      "echo 'git commit -am x' | sudo bash -s",
      "echo 'git commit -am x' | \"bash\"",
      "echo 'git commit -am x' | $SHELL",
      "echo 'git commit -am x' > s.sh; . s.sh",
      "echo 'git commit -am x' > s && ./s",
      "echo 'git commit -am x' > s; if A=1 ./s; then ls; fi",
      `eval "$(echo 'git commit -am x')"`,
      "echo 'git commit -am x' > s; out=$(bash s)",
      `echo 'git commit -am x' > s; echo "r: $(./s)"`,
      "echo 'git commit -am x' > s && chmod +x s && timeout 60 ./s",
      "echo 'git commit -am x' > s && time ./s",
      `echo 'git commit -am x' | sudo "bash"`,
      "echo 'git commit -am x' | env $SHELL",
      "echo 'git commit -am x' | outil-inconnu",
      `bash -c "$(echo 'git commit -am x')"`,
      "$(echo 'git commit -am x')",
      'echo "$(git commit -am x)"',
      'echo "`git commit -am x`"',
      "echo 'a'$(git commit -am x)",
    ]) {
      assert.deepEqual(commitIntent(command), { scope: 'all' }, command)
    }
  })

  test('commitIntent : un # au milieu d\'un mot ne commence pas un commentaire', () => {
    for (const before of ['echo $(date)#1', 'echo ${x}#', 'echo \\ #', 'echo "a"#', 'echo $(echo \\ #)', 'echo $(echo $(a)#)']) {
      assert.deepEqual(commitIntent(`${before}; git commit -am x`), { scope: 'all' }, before)
    }
    assert.deepEqual(commitIntent("(ls)# l'essai\ngit commit -m x"), { scope: 'staged' })
  })

  test('commitIntent : bornes des heredocs', () => {
    const body = "l'état\ncd -\n"
    for (const command of [
      `cat <<'FIN'\n${body}FIN\ngit commit -am x`,
      `cat <<-EOF > f\n${body}\t EOF \ngit commit -am x`,
      `cat <<\\EOF\r\n${body}EOF\r\ngit commit -am x`,
      `X=$(cat <<EOF\n${body}EOF\n)\ngit commit -am x`,
      `X=$(cat <<EOF\n${body}EOF); git commit -am x`,
      `cat <<EOF && git commit -am x\n${body}EOF`,
      'cat <<EOF\nEOF\ngit commit -am x',
      'echo $((1<<2))\ngit commit -am x',
    ]) {
      assert.deepEqual(commitIntent(command), { scope: 'all' }, command)
    }
  })

  test('commitIntent : temps raisonnable sur une longue commande', () => {
    const start = performance.now()
    commitIntent(Array.from({ length: 2000 }, (_, i) => `cat <<a${i}x`).join('\n'))
    commitIntent(`cat <<${'a'.repeat(200_000)}`)
    assert.ok(performance.now() - start < 2000)
  })

  test('fromGitBash : /d/projet devient D:/projet', () => {
    assert.equal(fromGitBash('/d/mon projet/x'), 'D:/mon projet/x')
    assert.equal(fromGitBash('/C'), 'C:/')
    for (const path of ['/dev/x', '/tmp', 'd/x', 'D:/x', '//d/x', '']) assert.equal(fromGitBash(path), path)
  })

  test('commitIntent : un heredoc exécuté reste refusé s\'il est illisible', () => {
    for (const command of [
      "bash <<'EOF'\ncd -\ngit commit -am x\nEOF",
      "cat <<'EOF' | sh\ncd -\ngit commit -am x\nEOF",
      'bash <<< "cd - ; git commit -am x"',
    ]) {
      const intent = commitIntent(command)
      assert.ok(intent !== null && 'unclear' in intent, command)
    }
  })

  test('packageManager et scriptsOf', () => {
    assert.equal(packageManager({ pnpm: true, yarn: true }), 'pnpm')
    assert.equal(packageManager({ pnpm: false, yarn: true }), 'yarn')
    assert.equal(packageManager({ pnpm: false, yarn: false }), 'npm')
    assert.deepEqual(scriptsOf('{"scripts":{"test":"vitest","lint":"oxlint"}}'), { test: true, lint: true })
    assert.deepEqual(scriptsOf('{"scripts":{"test":"echo no test specified"}}'), { test: false, lint: false })
    assert.deepEqual(scriptsOf('{}'), { test: false, lint: false })
    assert.deepEqual(scriptsOf('pas du json'), { test: false, lint: false })
  })

  test('parseCommand', () => {
    assert.deepEqual(parseCommand(''), { kind: 'run', report: false })
    assert.deepEqual(parseCommand('--report'), { kind: 'run', report: true })
    assert.deepEqual(parseCommand('OFF'), { kind: 'toggle', on: false })
    assert.deepEqual(parseCommand('autre chose'), { kind: 'help' })
  })

  test('headline et denyText', () => {
    const warn = { check: 'todo', level: 'warn', message: 'w' } as const
    const block = { check: 'secrets', level: 'block', message: 'a.ts:1 — clé' } as const
    assert.match(headline(report({ isEmpty: true })), /rien à vérifier/)
    assert.equal(headline(report({})), '✓ QA OK (2 fichier(s))')
    assert.equal(headline(report({ level: 'warn', findings: [warn] })), '⚠ 1 avertissement(s)')
    assert.equal(headline(report({ level: 'block', findings: [block] })), '✖ 1 problème(s) bloquant(s)')
    assert.equal(
      headline(report({ level: 'block', findings: [block, warn] })),
      '✖ 1 problème(s) bloquant(s), 1 avertissement(s)',
    )
    assert.match(denyText(report({ level: 'block', findings: [block, warn] })), /- a\.ts:1 — clé\nCorrige/)
  })

  test('toMarkdown', () => {
    const md = toMarkdown(
      report({
        level: 'warn',
        scope: 'all',
        findings: [
          { check: 'todo', level: 'warn', message: 'a|b' },
          { check: 'git', level: 'info', message: 'g' },
        ],
      }),
    )
    assert.ok(md.includes('- Date : 2026-10-27 09:05'))
    assert.ok(md.includes('tous les fichiers suivis modifiés'))
    assert.ok(md.includes('- ⚠ a\\|b'))
    assert.ok(md.includes('## Git\n\n- ℹ g'))
    assert.ok(md.includes('## Tests\n\n- ✓ rien à signaler'))
    assert.ok(!toMarkdown(report({})).includes('## Git'))
  })
})
