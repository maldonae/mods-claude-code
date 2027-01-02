// Détection des PR et des sujets de commit : formes de commande, signal de Claude Code, PR ignorées (issues #41 à #44).
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, describe, test } from 'node:test'

import { commitSubject, isPrCreate, prCreateCount, prCreateOutcome } from '../cli/lib/activity.mts'
import { loadActivity, loadPricing, MOD_ROOT, parseActivity, type ActivityConfig } from '../cli/lib/config.mts'
import { openDb, type DB } from '../cli/lib/db.mts'
import { ingestFiles } from '../cli/lib/ingest.mts'
import { parseTranscript } from '../cli/lib/transcript.mts'

const cfg = loadActivity(path.join(MOD_ROOT, 'token-ledger.activity.yaml'))
const prices = loadPricing(path.join(MOD_ROOT, 'token-ledger.pricing.yaml'))
const tmp = mkdtempSync(path.join(os.tmpdir(), 'token-ledger-detection-'))
after(() => rmSync(tmp, { recursive: true, force: true }))

const url = (n: number): string => `https://github.com/a/b/pull/${n}`
const created = (n: number): { pr: { number: number; url: string; action: string } } => ({ pr: { number: n, url: url(n), action: 'created' } })

type Step = [command: string, output: string, gitOperation?: unknown]
function transcript(id: string, steps: readonly Step[], tool = 'Bash'): string {
  const at = path.join(tmp, `${id}.jsonl`)
  const lines = steps.flatMap(([command, content, gitOperation], n) => [
    { type: 'assistant', sessionId: id, cwd: tmp, timestamp: `2026-12-20T09:0${n}:00.000Z`, message: { id: `${id}${n}`, content: [{ type: 'tool_use', id: `t${n}`, name: tool, input: { command } }] } },
    { type: 'user', sessionId: id, cwd: tmp, timestamp: `2026-12-20T09:0${n}:05.000Z`, toolUseResult: { gitOperation }, message: { content: [{ type: 'tool_result', tool_use_id: `t${n}`, content }] } },
  ])
  writeFileSync(at, lines.map(o => `${JSON.stringify(o)}\n`).join(''))
  return at
}
const prsOf = async (steps: readonly Step[], config: ActivityConfig = cfg): Promise<(number | null)[]> =>
  (await parseTranscript(transcript('une', steps), prices, config)).events.filter(e => e.type === 'pr').map(e => e.prNumber)

describe('#42 : la commande crée une PR, quelle que soit sa forme', () => {
  const bash = [
    'gh -R org/depot pr create --fill',
    'gh --repo=org/depot pr create --fill',
    'gh pr -R org/depot create --fill',
    'glab -R g/p mr create -t x',
    'env -u GH_TOKEN gh pr create --fill',
    'env -i A=1 gh pr create --fill',
    'sudo -E gh pr create --fill',
    'sudo -u moi -- gh pr create --fill',
    "cat > b.md <<'PR-BODY'\nTexte\nPR-BODY\ngh pr create -t x -F b.md",
    "cat > b.md <<\\EOF\nl'essai\nEOF\ngh pr create -t x -F b.md",
    "git commit -m $'docs: don\\'t retry' && gh pr create --fill",
    'bash -c "gh pr create --fill"',
    "bash -lc 'cd x && gh pr create --fill'",
    'timeout 60 /bin/bash -c "cd \\"a b\\" && gh pr create --fill"',
    'eval "gh pr create --fill"',
    'URL="`gh pr create --fill`"',
    'URL=`gh pr create --fill`',
    'echo "PR : `gh pr create -t "a b"`" && ls',
    'bash -euo pipefail -c "gh pr create --fill"',
    'gh -Rorg/depot pr create --fill',
    'gh.exe pr create --fill',
    '/usr/bin/gh pr create --fill',
    '"/c/Program Files/GitHub CLI/gh.exe" pr create --fill',
    'gh pr new --fill',
    "bash <<'EOF'\ncd x\ngh pr create --fill\nEOF",
  ]
  const powershell = [
    '$url=gh pr create --fill',
    '$env:PR_URL = gh pr create --fill',
    '$env:PR_URL=gh pr create --fill',
    '$script:url = gh pr create --fill',
    'pwsh -NoProfile -Command "gh pr create --fill"',
    "bash -c 'gh pr create --fill'",
    "<# l'essai #> gh pr create --fill",
    'pwsh -NoProfile -ExecutionPolicy Bypass -Command "gh pr create --fill"',
    '& "C:\\Program Files\\GitHub CLI\\gh.exe" pr create --fill',
    'Invoke-Expression "gh pr create --fill"',
    '[string]$u = gh pr create --fill',
  ]
  for (const c of bash) test(`Bash : ${c}`, () => assert.ok(isPrCreate(cfg, c)))
  for (const c of powershell) test(`PowerShell : ${c}`, () => assert.ok(isPrCreate(cfg, c, 'powershell')))

  const quoted = [
    'grep "gh pr create" .',
    'git commit -m "docs: gh pr create"',
    "git commit -m $'docs: l\\'option\\ngh pr create'",
    'echo bash -c "gh pr create"',
    'bash -c "echo gh pr create"',
    'bash -c "gh pr create --help"',
    'bash script.sh "gh pr create"',
    'bash -x script.sh "gh pr create"',
    'cat "/c/outils/gh" pr create',
    "bash script.sh <<'EOF'\ngh pr create\nEOF",
    'git commit -m "docs: \\`gh pr create\\`"',
    "cat > b.md <<'PR-BODY'\ngh pr create\nPR-BODY",
    'cat > b.md <<\\EOF\ngh pr create\nEOF',
    'gh -R org/depot pr view 3',
    'sudo -u gh pr create',
  ]
  for (const c of quoted) test(`citée seulement : ${c}`, () => assert.ok(!isPrCreate(cfg, c)))
  test('citée dans un commentaire PowerShell', () => assert.ok(!isPrCreate(cfg, '<#\ngh pr create\n#> ls', 'powershell')))
  test('nombre de créations : une par commande lancée, illimité dans une boucle', () => {
    const count = (c: string, shell?: 'powershell'): number => prCreateCount(cfg, c, shell)
    assert.equal(count('ls'), 0)
    assert.equal(count('gh pr create --fill || gh pr view 12'), 1)
    assert.equal(count('bash -c "URL=$(gh pr create --fill)"'), 1)
    assert.equal(count('gh pr create -H a; gh pr create -H b'), 2)
    assert.equal(count('for b in a b; do gh pr create -H $b; done'), Infinity)
    assert.equal(count('foreach ($b in 1,2) { gh pr create -H $b }', 'powershell'), Infinity)
    assert.equal(count('1,2 | % { gh pr create -H $_ }', 'powershell'), Infinity)
    assert.equal(count('while read b; do gh pr create -H $b; done < l.txt'), Infinity)
    assert.equal(count('bash -c "for b in a b; do gh pr create -H $b; done"', 'powershell'), Infinity)
  })
  test('nombre de créations : boucle sans rapport, branches exclusives', () => {
    const count = (c: string, shell?: 'powershell'): number => prCreateCount(cfg, c, shell)
    assert.equal(count('for f in a b; do cat $f; done; gh pr create --fill'), 1)
    assert.equal(count('for f in {a,b}; do cat $f; done; gh pr create --fill'), 1)
    assert.equal(count('foreach ($f in 1,2) { cat $f }; gh pr create --fill', 'powershell'), 1)
    assert.equal(count('if x; then gh pr create -t a; else gh pr create -t b; fi'), 1)
    assert.equal(count('if x; then gh pr create -t a; elif y; then gh pr create -t b; else ls; fi; gh pr create -t c'), 2)
    assert.equal(count('if ($x) { gh pr create -t a } elseif ($y) { gh pr create -t b } else { gh pr create -t c }', 'powershell'), 1)
    assert.equal(count('if ($x) { gh pr create -t a }; if ($y) { gh pr create -t b }', 'powershell'), 2)
  })
})

describe('#41 : le signal « created » ne compte que si la commande crée une PR', () => {
  const cited: Step[] = [
    ['grep -rn "gh pr create" tests', `tests/x.mts: ${url(3)}`, created(3)],
    ['cat README.md # gh pr create', url(3), created(3)],
    ['gh pr create --help', url(3), created(3)],
  ]
  for (const s of cited) test(`non comptée : ${s[0]}`, async () => assert.deepEqual(await prsOf([s]), []))
  test('vraie création : comptée', async () => assert.deepEqual(await prsOf([['gh pr create --fill', url(3), created(3)]]), [3]))
  test('un commit dont la sortie cite une PR reste un commit', async () => {
    const s = await parseTranscript(transcript('commit', [['git commit -m "fix: gh pr create"', `[main abc1234] fix: gh pr create\n${url(3)}`, created(3)]]), prices, cfg)
    assert.deepEqual(s.events.map(e => [e.type, e.commitSha]), [['fix', 'abc1234']])
  })
})

describe('#41 : PR ignorée durablement', () => {
  const ignoring = (...urls: string[]): ActivityConfig => ({ ...cfg, prIgnore: parseActivity({ pr_create: { ignore_urls: urls } }).prIgnore })
  const refs = (db: DB): string[] => (db.prepare('SELECT ref FROM pull_requests ORDER BY ref').all() as { ref: string }[]).map(r => r.ref)
  const events = (db: DB): number => (db.prepare("SELECT COUNT(*) AS n FROM activity_events WHERE type = 'pr'").get() as { n: number }).n

  test('retirée au réimport, et jamais recréée', async () => {
    const files = [transcript('ignore', [['gh pr create -H a', url(3)], ['gh pr create -H b', url(4)]])]
    const db = openDb(':memory:')
    try {
      await ingestFiles(db, files, prices, cfg)
      assert.deepEqual(refs(db), ['pr:#3', 'pr:#4'])
      for (let i = 0; i < 2; i++) {
        await ingestFiles(db, files, prices, ignoring(url(3)), { force: true })
        assert.deepEqual([refs(db), events(db)], [['pr:#4'], 1])
      }
      await ingestFiles(db, files, prices, cfg, { force: true }) // plus ignorée : elle revient
      assert.deepEqual(refs(db), ['pr:#3', 'pr:#4'])
    } finally {
      db.close()
    }
  })
  test('les autres PR de la branche ne gardent pas son coût', async () => {
    const gone = transcript('branche', [['gh pr create -H a', url(3)], ['gh pr create -H b', url(4)]])
    const db = openDb(':memory:')
    try {
      const first = await ingestFiles(db, [gone], prices, cfg)
      const again = await ingestFiles(db, [], prices, ignoring(url(3)))
      assert.deepEqual([...again.projects], [...first.projects])
    } finally {
      db.close()
    }
  })
  test('signal sans URL : reconnue par l’URL de la sortie', async () => {
    const step: Step = ['gh pr create --fill', url(3), { pr: { number: 3, action: 'created' } }]
    assert.deepEqual([await prsOf([step], ignoring(url(3))), await prsOf([step])], [[], [3]])
  })
  test('citée avant une nouvelle PR : la nouvelle est comptée', async () => {
    const output = `Suite de ${url(3)}\n${url(15)}`
    for (const op of [undefined, created(3), created(15)]) assert.deepEqual(await prsOf([['git log -1 --format=%b; gh pr create --fill', output, op]], ignoring(url(3))), [15])
  })
  test('retirée même si le transcript de sa session a disparu', async () => {
    const gone = transcript('disparue', [['gh pr create -H a', url(3)], ['gh pr merge 3', 'ok', { pr: { number: 3, action: 'merged' } }]])
    const db = openDb(':memory:')
    try {
      await ingestFiles(db, [gone], prices, cfg)
      rmSync(gone)
      await ingestFiles(db, [], prices, ignoring(url(3)), { force: true })
      assert.deepEqual([refs(db), events(db)], [[], 0])
    } finally {
      db.close()
    }
  })
  test('casse et barre finale sans importance ; autre dépôt ou autre numéro : gardés', async () => {
    const steps: Step[] = [['gh pr create -H a', url(3)], ['gh pr create -H b', url(33)], ['gh pr create -H c', 'https://github.com/a/autre/pull/4']]
    assert.deepEqual(await prsOf(steps, ignoring('https://GitHub.com/A/b/pull/3/', url(4))), [33, 4])
  })
  test('valeur qui n’est pas une URL de PR : refusée avec un message', () => {
    for (const bad of ['#3', '3', 'https://github.com/a/b']) assert.throws(() => ignoring(bad), /ignore_urls/)
  })
})

describe('#43 : sortie qui contient « already exists »', () => {
  const exists = 'a pull request for branch "a" into branch "main" already exists:'
  const graphql = 'pull request create failed: GraphQL: A pull request already exists for acme:x. (createPullRequest)'
  const two = 'gh pr create -H a; gh pr create -H b'
  const cases: [name: string, step: Step, expected: number[]][] = [
    ['A : existante puis créée', [two, `${exists}\n${url(12)}\n${url(15)}`], [15]],
    ['A : créée puis existante', [two, `${url(15)}\n${exists}\n${url(12)}`], [15]],
    ['A : fins de ligne Windows', [two, `${exists}\r\n${url(12)}\r\n${url(15)}\r\n`], [15]],
    ['A : message sans URL', [two, `${graphql}\n${url(15)}`], [15]],
    ['A : boucle', ['for b in a b; do gh pr create -H $b; done', `${exists}\n${url(12)}\n${url(15)}`], [15]],
    ['A : avec le signal', [two, `${exists}\n${url(12)}\n${url(15)}`, created(15)], [15]],
    ['les deux existaient', [two, `${exists}\n${url(12)}\n${exists}\n${url(13)}`], []],
    ['deux URL possibles : aucune n’est devinée', [two, `${exists}\n${url(12)}\n${url(15)}\n${url(16)}`], []],
    ['URL citée dans une phrase', [two, `${exists}\n${url(12)}\nSuite de ${url(9)}`], []],
    ['B : signal faux sur la PR existante', ['gh pr create --fill || gh pr view 12', `${exists}\n${url(12)}\nurl: ${url(12)}`, created(12)], []],
    ['B : message sans URL', ['gh pr create --fill || gh pr view 12', `${graphql}\n${url(12)}`, created(12)], []],
    ['B : deux créations, signal sur l’existante', [two, `${exists}\n${url(12)}`, created(12)], []],
    ['B : deux créations, signal sur l’existante, l’autre créée', [two, `${exists}\n${url(12)}\n${url(15)}`, created(12)], [15]],
    ['corps de la PR existante : URL seule sur sa ligne', ['gh pr create --fill || gh pr view 12', `${exists}\n${url(12)}\n${url(9)}`], []],
  ]
  const psError = 'At line:1 char:1\n+ gh pr create -H a 2>&1\n+ ~~~~\n    + CategoryInfo          : NotSpecified: (:) [], RemoteException\n    + FullyQualifiedErrorId : NativeCommandError'
  cases.push(
    ['PowerShell 5.1 : existante, puis échec', [two, `gh : ${exists}\n${psError}\n${url(12)}\nNo commits between main and b`], []],
    ['PowerShell 5.1 : existante, puis créée', [two, `gh : ${exists}\n${psError}\n${url(12)}\n${url(15)}`], [15]],
    ['boucle while', ['while read b; do gh pr create -H $b; done < l.txt', `${exists}\n${url(12)}\n${url(15)}`, created(15)], [15]],
    ['titre de commit qui cite la phrase', ['git log --oneline -1 && gh pr create --fill', `abc1234 fix: a pull request already exists for x\n${url(15)}`, created(15)], [15]],
    ['boucle sans rapport', ['for f in a b; do cat $f; done; gh pr create --fill || gh pr view 12 --json url -q .url', `${graphql}\n${url(12)}`], []],
    ['branches exclusives', ['if x; then gh pr create -t a; else gh pr create -t b; fi || gh pr view 12', `${graphql}\n${url(12)}`], []],
  )
  for (const [name, step, expected] of cases) test(name, async () => assert.deepEqual(await prsOf([step]), expected))
  test('sans compte fourni, une seule création est supposée', () => {
    assert.deepEqual(prCreateOutcome(cfg, false, `${exists}\n${url(12)}\n${url(15)}`, null), { ok: false, pr: null })
  })
})

describe('#44 : sujet du commit', () => {
  type Case = [name: string, command: string, subject: string | null]
  const powershell: Case[] = [
    ['le premier -m l’emporte sur la here-string', 'git commit -m "fix: crash" -m @\'\nDetails\n\'@', 'fix: crash'],
    ['here-string écrite dans un autre fichier', '@\'\nNotes\n\'@ | Set-Content notes.md; git commit -m "fix: crash"', 'fix: crash'],
    ['here-string du sujet après une autre', "Set-Content notes.md @'\nNotes\n'@\ngit commit -m @'\nfix: crash\n\ncorps\n'@", 'fix: crash'],
    ['fichier du message, here-string avant', "@'\nfix: crash\n'@ | Set-Content msg.txt; git commit -F msg.txt", 'fix: crash'],
    ['fichier du message parmi deux here-strings', "@'\nNotes\n'@ | Set-Content notes.md\n@'\nfix: crash\n'@ | Set-Content msg.txt\ngit commit -F msg.txt", 'fix: crash'],
    ['variable', "$notes = @'\nNotes\n'@\n$msg = @'\nfix: crash\n'@\ngit commit -m $msg", 'fix: crash'],
    ['entrée standard', "@'\nfix: crash\n'@ | git commit -F -", 'fix: crash'],
    ['fichier relu', "@'\nfix: crash\n'@ | Set-Content msg.txt; git commit -m (Get-Content msg.txt -Raw)", 'fix: crash'],
    ['variable entre parenthèses', "$msg = @'\nfix: crash\n'@\ngit commit -m ($msg)", 'fix: crash'],
    ['méthode sur une variable', "$msg = @'\nfix: crash\n'@\ngit commit -m $msg.Trim()", 'fix: crash'],
    ['commande sur plusieurs lignes, CRLF', 'git commit `\r\n  -m "fix: crash"', 'fix: crash'],
    ['sans message : pas de sujet inventé', "Set-Content notes.md @'\nfix: notes\n'@; git commit --amend --no-edit", null],
  ]
  const bash: Case[] = [
    ['heredoc écrit dans un autre fichier', 'cat > notes.md <<\'EOF\'\nNotes\nEOF\ngit commit -m "fix: crash"', 'fix: crash'],
    ['heredoc en second -m', 'git commit -m "fix: crash" -m "$(cat <<\'EOF\'\nDetails\nEOF\n)"', 'fix: crash'],
    ['heredoc en premier -m', 'git commit -m "$(cat <<\'EOF\'\nfix: "crash"\n\ncorps\nEOF\n)"', 'fix: "crash"'],
    ['heredoc du sujet après un autre', "cat > n.md <<'A'\nNotes\nA\ngit commit -q -F - <<'B'\nfix: option -m\nB", 'fix: option -m'],
    ['mot de fin avec tiret', "git commit -F - <<'FIN-MSG'\nfix: crash\nFIN-MSG", 'fix: crash'],
    ['mot de fin échappé', 'git commit -F - <<\\EOF\nfix: crash\nEOF', 'fix: crash'],
    ['fichier du message', "cat > msg.txt <<'EOF'\nfix: crash\nEOF\ngit add . && git commit -F msg.txt", 'fix: crash'],
    ['apostrophe échappée', "git commit -m $'fix: don\\'t crash\\n\\ncorps'", "fix: don't crash"],
    ['options groupées', 'git commit -qam "fix: crash"', 'fix: crash'],
    ['--message=', 'git commit --message="fix: crash"', 'fix: crash'],
    ['fichier relu', "cat > msg.txt <<'EOF'\nfix: crash\nEOF\ngit commit -m \"$(cat msg.txt)\"", 'fix: crash'],
    ['expression inconnue : aucun sujet', "cat > n.md <<'EOF'\nNotes\nEOF\ngit commit -m \"$(date)\"", null],
    ['variable suivie de texte', 'git commit -m "$TYPE: crash"', '$TYPE: crash'],
    ['séparateur entre guillemets avant -m', 'git commit --author="A & B <a@b.c>" -m "fix: crash"', 'fix: crash'],
    ['-m cité dans une autre option', "git commit --trailer \"A; -m B\" -m 'fix: crash'", 'fix: crash'],
    ['commande sur plusieurs lignes, CRLF', 'git commit \\\r\n  -m "fix: crash"', 'fix: crash'],
    ['nom de fichier entier', "cat > msg <<'A'\nfix: crash\nA\ncat > msg-long.txt <<'B'\nNotes\nB\ngit commit -F msg", 'fix: crash'],
    ['fichier réécrit après le commit', "cat > m.txt <<'A'\nfix: crash\nA\ngit commit -F m.txt\ncat > m.txt <<'B'\ndocs: suite\nB\ngit commit -F m.txt", 'fix: crash'],
    ['fichier inconnu : aucun sujet', "cat > n.md <<'EOF'\nNotes\nEOF\ngit commit -F msg.txt", null],
    ['commit cité dans un script écrit avant', "cat > t.mjs <<'EOF'\nlance('git commit -m x')\nEOF\ngit commit -m \"fix: crash\"", 'fix: crash'],
    ['commit seulement cité dans un script', "cat > t.mjs <<'EOF'\ngit commit -m x\nEOF", null],
    ['-m d’une autre commande', 'git commit --amend --no-edit && python -m build', null],
    ['-m avant le commit', 'python -m build && git commit -m "fix: crash"', 'fix: crash'],
  ]
  for (const [name, command, subject] of powershell) test(`PowerShell : ${name}`, () => assert.equal(commitSubject(command, 'powershell'), subject))
  for (const [name, command, subject] of bash) test(`Bash : ${name}`, () => assert.equal(commitSubject(command), subject))
  test('la correction est comptée', async () => {
    const s = await parseTranscript(transcript('hs', [['git commit -m "fix: crash" -m @\'\nDetails\n\'@', '[main abc1234] fix: crash']], 'PowerShell'), prices, cfg)
    assert.deepEqual(s.events.map(e => [e.type, e.title]), [['fix', '"fix: crash"']])
  })
})

test('temps proportionnel à la longueur sur des commandes hostiles', () => {
  const n = 50_000
  const parts = ['bash -c "', "bash -c '", 'bash -c "bash -c \\"', 'eval "`', '"`', "$'\\'", '$x=', 'env -u ', 'sudo -u x ', 'gh -R x ', '<<A-B\n', '<<\\A\n', '<# ', 'git commit ', 'git commit -F - ', "-m @'\n", 'GraphQL: a pull request already exists for\n', 'if x; then ', 'while x; do { ', 'bash <<A\n', '& "a/gh" ', 'git commit "', 'git commit \\"', `${url(1)}\n`, `${url(1)} `]
  const start = performance.now()
  for (const p of parts) {
    const s = p.repeat(Math.ceil(n / p.length))
    for (const shell of ['bash', 'powershell'] as const) {
      prCreateCount(cfg, `gh pr create;${s}`, shell)
      commitSubject(`git commit ${s}`, shell)
    }
    prCreateOutcome(cfg, false, `GraphQL: a pull request already exists for x\n${s}`, null, 2)
  }
  const ms = performance.now() - start
  assert.ok(ms < 5_000, `${Math.round(ms)} ms`)
})
