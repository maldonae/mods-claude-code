import type { CommandRunInput, ProcessRunResult } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

// Les hooks du test répondent à la place de l'hôte : la CLI n'est pas lancée, rien n'est écrit sur le disque.
const SESSION = 'abcd1234-0000-4000-8000-000000000000'

const ran = (exitCode: number, stdout: string, stderr = ''): { value: ProcessRunResult } => ({ value: { exitCode, stdout, stderr, isStdoutTruncated: false, isStderrTruncated: false } })
const command = (name: string, args = ''): CommandRunInput => ({ command: name, args, origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } })

test('/ledger importe la session puis affiche session et projet', async ($, on) => {
  const calls: string[][] = []
  on('session.id', () => ({ value: SESSION }))
  on('session.info', () => ({ value: { transcriptPath: '' } as never }))
  on('process.run', (_, e) => {
    calls.push(e.argv.slice(2))
    const sub = e.argv[2]
    return ran(0, sub === 'ingest' ? '' : `sortie ${sub}`)
  })

  const r = await $.command.run(command('ledger'))

  expect(calls[0]).toEqual(['ingest', '--session', SESSION, '--quiet', '--log-errors', '--show-interrupted'])
  expect(calls.slice(1)).toEqual([['session', SESSION], ['project', '.']])
  expect(r.text).toBe('sortie session\n\nsortie project')
})

test('/ledger-history refuse une option hors liste blanche sans lancer de rendu', async ($, on) => {
  const calls: string[][] = []
  on('session.id', () => ({ value: SESSION }))
  on('session.info', () => ({ value: { transcriptPath: '' } as never }))
  on('process.run', (_, e) => {
    calls.push(e.argv.slice(2))
    return ran(0, '')
  })

  const r = await $.command.run(command('ledger-history', '--out /tmp/x'))

  expect(r.text).toContain('Option non reconnue')
  expect(calls.every(c => c[0] === 'ingest')).toBe(true)
})

test('/ledger, transcript absent : « pas encore enregistrée », sans ⚠, projet affiché quand même', async ($, on) => {
  const calls: string[] = []
  const written: string[] = []
  on('session.id', () => ({ value: SESSION }))
  on('session.info', () => ({ value: { transcriptPath: '' } as never }))
  on('fs.write', (_, e) => {
    written.push(e.path)
    return { value: undefined as never }
  })
  on('process.run', (_, e) => {
    const sub = e.argv[2] ?? ''
    calls.push(sub)
    return sub === 'ingest' ? ran(3, 'session pas encore enregistrée') : ran(0, `sortie ${sub}`)
  })

  const r = await $.command.run(command('ledger'))

  expect(r.text).toBe('Session pas encore enregistrée.\n\nsortie project')
  expect(calls).toEqual(['ingest', 'project'])
  expect(written).toEqual([])
})

test('/ledger, vrai échec : ⚠ conservé, journalisé par la CLI et non par le mod', async ($, on) => {
  const written: string[] = []
  on('session.id', () => ({ value: SESSION }))
  on('session.info', () => ({ value: { transcriptPath: '' } as never }))
  on('fs.write', (_, e) => {
    written.push(e.path)
    return { value: undefined as never }
  })
  on('process.run', (_, e) => (e.argv[2] === 'ingest' ? ran(1, '', 'token-ledger : base verrouillée') : ran(0, 'ok')))

  const r = await $.command.run(command('ledger'))

  expect(r.text).toContain('⚠ Import incomplet : token-ledger : base verrouillée')
  expect(written).toEqual([])
})

test('import lent : 5 min accordées ; délai dépassé annoncé comme tel, sans accuser Node', async ($, on) => {
  const written: string[] = []
  const timeouts: (number | undefined)[] = []
  let clock = 0
  on('session.id', () => ({ value: SESSION }))
  on('session.info', () => ({ value: { transcriptPath: '' } as never }))
  on('env.get', (_, e) => ({ value: (e.name === 'TOKEN_LEDGER_HOME' ? '/faux-dossier' : undefined) as never }))
  on('clock.now', () => ({ value: clock }))
  on('fs.exists', () => ({ value: false }))
  on('fs.write', (_, e) => {
    written.push(JSON.stringify(e))
    return { value: { isSet: true, version: 1 } as never }
  })
  on('process.run', (_, e) => {
    if (e.argv[2] !== 'ingest') return ran(0, `sortie ${e.argv[2]}`)
    timeouts.push(e.init?.timeoutMs)
    clock += e.init?.timeoutMs ?? 0
    throw new Error('processus arrêté')
  })

  const r = await $.command.run(command('ledger-prs'))

  expect(timeouts).toEqual([300_000])
  expect(r.text).toBe('⚠ Import incomplet : délai de 300 s dépassé, chiffres du dernier import. Relancez la commande.\n\nsortie prs')
  expect(written.length).toBe(1)
  expect(written[0]).toContain('délai de 300 s dépassé')
})

test('Node absent (faux chemin d’exécutable) : message clair, ligne ajoutée au journal sans l’effacer', async ($, on) => {
  const written: { path: string; text: string }[] = []
  on('session.id', () => ({ value: SESSION }))
  on('session.info', () => ({ value: { transcriptPath: '' } as never }))
  on('env.get', (_, e) => ({ value: (e.name === 'TOKEN_LEDGER_HOME' ? '/faux-dossier' : undefined) as never }))
  on('clock.now', () => ({ value: Date.UTC(2026, 11, 22) }))
  on('fs.exists', () => ({ value: true }))
  on('fs.stat', () => ({ value: { kind: 'file', size: 9, mtimeMs: 0, isLink: false, version: 7 } as never }))
  on('fs.read', () => ({ value: 'ancienne\n' as never }))
  on('fs.write', (_, e) => {
    written.push({ path: e.path, text: JSON.stringify(e) })
    return { value: { isSet: true, version: 8 } as never }
  })
  // Le vrai lancement est tenté, avec un exécutable qui n'existe pas.
  on('process.run', (_, e, next) => next({ ...e, argv: ['/faux-dossier/node-absent', ...e.argv.slice(1)] }))

  const r = await $.command.run(command('ledger-prs'))

  expect(r.text).toContain('token-ledger indisponible')
  expect(written.length).toBe(1)
  expect(written[0]?.path.replace(/\\/g, '/')).toContain('/faux-dossier/token-ledger.log')
  expect(written[0]?.text).toContain('ancienne\\n2026-12-22T00:00:00.000Z import échoué')
  expect(written[0]?.text).toContain(`session ${SESSION} : Node non démarré ou arrêté avant la fin (`)
  expect(written[0]?.text.includes('node-absent')).toBe(false)
})

test('Node trop ancien : la CLI ne démarre pas, le mod journalise le code sans la sortie', async ($, on) => {
  const written: string[] = []
  on('session.id', () => ({ value: SESSION }))
  on('session.info', () => ({ value: { transcriptPath: '' } as never }))
  on('env.get', (_, e) => ({ value: (e.name === 'TOKEN_LEDGER_HOME' ? '/faux-dossier' : undefined) as never }))
  on('clock.now', () => ({ value: 0 }))
  on('fs.exists', () => ({ value: false }))
  on('fs.write', (_, e) => {
    written.push(JSON.stringify(e))
    return { value: { isSet: true, version: 1 } as never }
  })
  on('process.run', () => ran(9, '', 'node: bad option SORTIE-DU-PROCESSUS'))

  await $.command.run(command('ledger-prs'))

  expect(written.length).toBe(1)
  expect(written[0]).toContain('CLI non démarrée, code 9')
  expect(written[0]?.includes('SORTIE-DU-PROCESSUS')).toBe(false)
})

test('/ledger affiche les imports interrompus ; les autres commandes ne les demandent pas', async ($, on) => {
  const asked: boolean[] = []
  let code = 0
  on('session.id', () => ({ value: SESSION }))
  on('session.info', () => ({ value: { transcriptPath: '' } as never }))
  on('process.run', (_, e) => {
    if (e.argv[2] !== 'ingest') return ran(0, `sortie ${e.argv[2]}`)
    asked.push(e.argv.includes('--show-interrupted'))
    return ran(code, `${code === 3 ? 'session pas encore enregistrée\n' : ''}⚠ Import interrompu, session x : relancez`)
  })

  expect((await $.command.run(command('ledger'))).text).toBe('⚠ Import interrompu, session x : relancez\n\nsortie session\n\nsortie project')
  code = 3
  expect((await $.command.run(command('ledger'))).text).toBe('⚠ Import interrompu, session x : relancez\n\nSession pas encore enregistrée.\n\nsortie project')
  code = 0
  await $.command.run(command('ledger-prs'))
  expect(asked).toEqual([true, true, false])
})

const END = { reason: 'prompt_input_exit', sessionId: SESSION, resume: { id: SESSION } } as never

test('fermeture : seul le lanceur détaché est appelé', async ($, on) => {
  const calls: string[][] = []
  on('session.end', (_, e) => ({ sessionId: e.sessionId }))
  on('process.run', (_, e) => {
    calls.push([(e.argv[1] ?? '').split(/[\\/]/).at(-1) ?? '', ...e.argv.slice(2)])
    return ran(0, '1234')
  })
  await $.session.end(END)
  expect(calls).toEqual([['launch.mts', 'session', SESSION]])
})

test('fermeture, import détaché désactivé (code 4) : import attaché', async ($, on) => {
  const calls: string[][] = []
  on('session.end', (_, e) => ({ sessionId: e.sessionId }))
  on('process.run', (_, e) => {
    calls.push([(e.argv[1] ?? '').split(/[\\/]/).at(-1) ?? '', ...e.argv.slice(2)])
    return calls.length === 1 ? ran(4, '') : ran(0, '')
  })
  await $.session.end(END)
  expect(calls[1]).toEqual(['token-ledger.mts', 'ingest', '--session', SESSION, '--quiet', '--log-errors'])
  expect(calls.length).toBe(2)
})

test('démarrage : rattrapage lancé pour la session courante, sans retarder ni casser le démarrage', async ($, on) => {
  const calls: string[][] = []
  const clock = mock.clock(on, { now: 0 })
  on('command.register', () => ({ value: undefined as never }))
  on('session.id', () => ({ value: SESSION }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('process.run', (_, e) => {
    calls.push([(e.argv[1] ?? '').split(/[\\/]/).at(-1) ?? '', ...e.argv.slice(2)])
    throw new Error('spawn node ENOENT')
  })
  const r = await $.session.start({ cwd: '/projet', surface: 'terminal', isInteractive: true })
  expect(r.cwd).toBe('/projet')
  expect(calls).toEqual([]) // le démarrage n'a pas attendu
  await clock.advance(1)
  expect(calls).toEqual([['launch.mts', 'catchup', SESSION]])
})
