// Tests unitaires : YAML, tarifs et coûts, formatage, détecteurs d'activité, nettoyage, arguments du mod.
import assert from 'node:assert/strict'
import path from 'node:path'
import { describe, test } from 'node:test'

import { cliArgs } from '../hooks/commands.ts'
import { commitSubject, hasClaudeTrailer, isFixSubject, isGitCommit, isPrCreate, isReviewAgent, isReviewSkill, isReviewSlash, optionValue, prCreateOutcome, prFromText, prNumberArg, shellOf } from '../cli/lib/activity.mts'
import { loadActivity, loadPricing, MOD_ROOT, parseActivity, toPattern } from '../cli/lib/config.mts'
import { fmtCost, fmtDuration, fmtTokens, fmtUsd, table } from '../cli/lib/format.mts'
import { attribute } from '../cli/lib/ingest.mts'
import { costMicro, decimalToMicro, fmtMicroUsd, fmtRate, multiplyRate, usdToMicro } from '../cli/lib/money.mts'
import { plan, unplan } from '../cli/lib/install.mts'
import { emptyUsage, findPrice, normalizeModel, parsePricing, requestCost, utcDay, type Pricing, type Usage } from '../cli/lib/pricing.mts'
import { cleanRef, cleanTitle, maskSecrets } from '../cli/lib/sanitize.mts'
import { commitShaFromOutput, usageOf } from '../cli/lib/transcript.mts'
import { parseYaml } from '../cli/lib/yaml.mts'
import { parseSince } from '../cli/token-ledger.mts'

const U = (p: Partial<Usage>): Usage => ({ input: 0, output: 0, cacheWrite5m: 0, cacheWrite1h: 0, cacheWriteUnknown: 0, cacheRead: 0, ...p })

describe('yaml', () => {
  test('mappings, listes, scalaires, commentaires', () => {
    const doc = parseYaml(`
# commentaire
a: 1
b: "x # pas un commentaire"
c: [x, 'y', 3]
d:
  - un
  - "deux"
e:
  - model: m
    input: 0.5
    nested:
      k: true
  - model: n
f: ~
g: { input: 8, output: "a, b" }
h: {}
`)
    assert.deepEqual(doc, { a: 1, b: 'x # pas un commentaire', c: ['x', 'y', 3], d: ['un', 'deux'], e: [{ model: 'm', input: 0.5, nested: { k: true } }, { model: 'n' }], f: null, g: { input: 8, output: 'a, b' }, h: {} })
  })
  test('refuse les clés dangereuses et les indentations incohérentes', () => {
    assert.throws(() => parseYaml('__proto__: 1'), /interdite/)
    assert.throws(() => parseYaml('a: 1\n   b: 2'), /indentation/)
  })
  test('les fichiers d’exemple livrés se chargent', () => {
    const pricing = loadPricing()
    assert.ok(pricing.entries.length >= 10)
    assert.equal(pricing.defaultCacheTtl, '5m')
    assert.ok(pricing.entries.every(e => /^\d{4}-\d{2}-\d{2}$/.test(e.effectiveFrom)))
    const cfg = loadActivity()
    assert.equal(cfg.platformEnabled, false)
    assert.deepEqual(cfg.fixCommitPrefixes, ['fix', 'hotfix', 'bugfix'])
  })
  test('option rawNumbers : nombres gardés en texte', () => {
    assert.deepEqual(parseYaml('a: 0.125\nb: [1, 2.50]\nc: { d: 0.1 }', { rawNumbers: true }), { a: '0.125', b: ['1', '2.50'], c: { d: '0.1' } })
  })
})

const P = (yaml: string): Pricing => parsePricing(parseYaml(yaml, { rawNumbers: true }))

describe('montants exacts (micro-dollars)', () => {
  test('tarifs lus en décimal exact', () => {
    assert.equal(decimalToMicro('0.1', 't'), 100_000)
    assert.equal(decimalToMicro('0.125', 't'), 125_000)
    assert.equal(decimalToMicro('18.75', 't'), 18_750_000)
    assert.equal(decimalToMicro('0.000001', 't'), 1)
    assert.equal(decimalToMicro('3', 't'), 3_000_000)
  })
  test('plus de 6 décimales refusé avec un message clair', () => {
    assert.throws(() => decimalToMicro('0.1234567', 'pricing, x, input'), /pricing, x, input : « 0\.1234567 » a 7 décimales ; 6 au plus/)
    assert.throws(() => P('models:\n  - model: x\n    effective_from: 2026-01-01\n    input: 0.0000001\n    output: 1\n    cache_write_5m: 1\n    cache_write_1h: 1\n    cache_read: 1'), /7 décimales/)
    assert.throws(() => decimalToMicro('-1', 't'), /décimal positif/)
    assert.throws(() => decimalToMicro('1e3', 't'), /décimal positif/)
  })
  test('précision : 0.1 $ × 3 = 0.3 $ exactement (là où le flottant donne 0.30000000000000004)', () => {
    const rate = decimalToMicro('0.1', 't')
    assert.equal(costMicro([[1_000_000, rate], [1_000_000, rate], [1_000_000, rate]]), 300_000)
    assert.notEqual(0.1 + 0.1 + 0.1, 0.3) // rappel : le flottant ne tombe pas juste
  })
  test('arrondi unique demi supérieur, par requête', () => {
    // 1 token × 0.5 µ$/token = 0.5 µ$ → 1 µ$ ; 1 token × 0.4 µ$ → 0.
    assert.equal(costMicro([[1, 500_000]]), 1)
    assert.equal(costMicro([[1, 400_000]]), 0)
    // L'arrondi porte sur la somme de la requête, pas sur chaque composante : 0.4 + 0.4 = 0.8 → 1.
    assert.equal(costMicro([[1, 400_000], [1, 400_000]]), 1)
  })
  test('grands nombres sans perte (BigInt)', () => {
    assert.equal(costMicro([[2_000_000_000, 75_000_000]]), 150_000_000_000)
  })
  test('multiplicateur en entiers, refusé s’il n’est pas exact', () => {
    assert.equal(multiplyRate(125_000, '2', 't'), 250_000)
    assert.equal(multiplyRate(10_000, '1.5', 't'), 15_000)
    assert.throws(() => multiplyRate(1, '1.5', 't'), /pas exact/)
  })
  test('dollars de la statusline convertis en micro-dollars', () => {
    assert.equal(usdToMicro(71.69), 71_690_000)
    assert.equal(usdToMicro(0.1), 100_000)
    assert.equal(usdToMicro(1.0000005), 1_000_001)
    assert.equal(usdToMicro(1.0000004), 1_000_000)
    assert.equal(usdToMicro(0), 0)
    assert.equal(usdToMicro(-1), null)
    assert.equal(usdToMicro(Number.NaN), null)
  })
  test('affichage à 2 décimales, demi supérieur', () => {
    assert.equal(fmtMicroUsd(71_689_000), '$71.69')
    assert.equal(fmtMicroUsd(5_000), '$0.01')
    assert.equal(fmtMicroUsd(4_999), '$0.00')
    assert.equal(fmtMicroUsd(null), 'inconnu')
    assert.equal(fmtRate(125_000), '0.125')
    assert.equal(fmtRate(18_750_000), '18.75')
  })
})

describe('tarifs et coûts', () => {
  const pricing = P(`
default_cache_ttl: 5m
models:
  - model: opus
    match: [claude-opus-5-5]
    effective_from: 2026-01-01
    input: 4
    output: 20
    cache_write_5m: 5
    cache_write_1h: 8
    cache_read: 0.2
    fast:
      input: 8
      output: 40
  - model: opus
    match: [claude-opus-5-5]
    effective_from: 2026-12-01
    input: 2
    output: 10
    cache_write_5m: 2.5
    cache_write_1h: 4
    cache_read: 0.1
  - model: haiku
    match: [claude-haiku-5-5]
    effective_from: 2026-01-01
    input: 0.1
    output: 0.5
    cache_write_5m: 0.125
    cache_write_1h: 0.2
    cache_read: 0.01
    long_context:
      above_tokens: 100000
      input: 0.5
      output: 2.5
      cache_write_5m: 0.625
      cache_write_1h: 1
      cache_read: 0.05
  - model: sonnet
    match: [claude-sonnet-5-5]
    effective_from: 2026-01-01
    input: 2
    output: 10
    cache_write_5m: 2.5
    cache_write_1h: 4
    cache_read: 0.1
    fast:
      multiplier: 2
`)
  const cost = (model: string, day: string | null, u: Partial<Usage>, speed?: string): number | null => requestCost(pricing, model, day, U(u), speed).micro
  test('formule : entrée + cache 5 min + cache 1 h + lecture + sortie, en micro-dollars', () => {
    // 10×4 + 100×20 + 1000×5 + 2000×8 + 5000×0.2 = 24 040 tokens·$/MTok = 0.02404 $ = 24 040 µ$
    assert.equal(cost('claude-opus-5-5', '2026-06-01', { input: 10, output: 100, cacheWrite5m: 1000, cacheWrite1h: 2000, cacheRead: 5000 }), 24_040)
  })
  test('cache 5 min et 1 h ont des tarifs distincts', () => {
    assert.equal(cost('claude-opus-5-5', '2026-06-01', { cacheWrite5m: 1_000_000 }), 5_000_000)
    assert.equal(cost('claude-opus-5-5', '2026-06-01', { cacheWrite1h: 1_000_000 }), 8_000_000)
  })
  test('répartition de cache absente : tarif default_cache_ttl et coût approximatif', () => {
    const five = requestCost(pricing, 'claude-opus-5-5', '2026-06-01', U({ cacheWriteUnknown: 1_000_000 }))
    assert.deepEqual(five, { micro: 5_000_000, approx: true })
    const hourly = P(`default_cache_ttl: 1h\nmodels:\n  - model: claude-opus-5-5\n    effective_from: 2026-01-01\n    input: 4\n    output: 20\n    cache_write_5m: 5\n    cache_write_1h: 8\n    cache_read: 0.2`)
    assert.deepEqual(requestCost(hourly, 'claude-opus-5-5', '2026-06-01', U({ cacheWriteUnknown: 1_000_000 })), { micro: 8_000_000, approx: true })
    assert.equal(requestCost(pricing, 'claude-opus-5-5', '2026-06-01', U({ cacheWrite5m: 1 })).approx, false)
    assert.throws(() => P('default_cache_ttl: 2h\nmodels: []'), /5m ou 1h/)
  })
  test('date d’effet : tarif en vigueur au jour UTC de la requête', () => {
    assert.equal(cost('claude-opus-5-5', '2026-11-30', { input: 1e6 }), 4_000_000)
    assert.equal(cost('claude-opus-5-5', '2026-12-01', { input: 1e6 }), 2_000_000)
    assert.equal(cost('claude-opus-5-5', '2025-06-01', { input: 1e6 }), null) // avant toute entrée
  })
  test('sans jour : jamais le tarif le plus récent par défaut', () => {
    assert.equal(cost('claude-opus-5-5', null, { input: 1e6 }), null)
    assert.equal(findPrice(pricing.entries, 'claude-opus-5-5', ''), null)
    assert.equal(utcDay('2026-12-01T23:30:00-02:00'), '2026-12-02') // jour UTC, pas local
  })
  test('fichier livré : grille officielle du 2026-12-23, modèle par modèle', () => {
    const shipped = loadPricing()
    assert.equal(shipped.checkedOn, '2026-12-23')
    // entrée, écrit 5 min, écrit 1 h, lu, sortie ($/MTok)
    const grid: Record<string, readonly [string, string, string, string, string]> = {
      'claude-fable-5-2': ['8', '10', '16', '0.2', '40'],
      'claude-mythos-5-2': ['8', '10', '16', '0.2', '40'],
      'claude-fable-5-1': ['10', '12.5', '20', '0.25', '50'],
      'claude-mythos-5-1': ['10', '12.5', '20', '0.25', '50'],
      'claude-fable-5': ['10', '12.5', '20', '1', '50'],
      'claude-mythos-5': ['10', '12.5', '20', '1', '50'],
      'claude-opus-5-6': ['4', '5', '8', '0.2', '20'],
      'claude-opus-5-5': ['4', '5', '8', '0.2', '20'],
      'claude-opus-5': ['5', '6.25', '10', '0.5', '25'],
      'claude-opus-4-8': ['5', '6.25', '10', '0.5', '25'],
      'claude-opus-4-7': ['5', '6.25', '10', '0.5', '25'],
      'claude-opus-4-6': ['5', '6.25', '10', '0.5', '25'],
      'claude-opus-4-5': ['5', '6.25', '10', '0.5', '25'],
      'claude-opus-4-1': ['15', '18.75', '30', '1.5', '75'],
      'claude-opus-4': ['15', '18.75', '30', '1.5', '75'],
      'claude-sonnet-5-6': ['2', '2.5', '4', '0.1', '10'],
      'claude-sonnet-5-5': ['2', '2.5', '4', '0.1', '10'],
      'claude-sonnet-5': ['2', '2.5', '4', '0.2', '10'],
      'claude-sonnet-4-6': ['3', '3.75', '6', '0.3', '15'],
      'claude-sonnet-4-5': ['3', '3.75', '6', '0.3', '15'],
      'claude-sonnet-4': ['3', '3.75', '6', '0.3', '15'],
      'claude-haiku-5-5': ['0.1', '0.125', '0.2', '0.01', '0.5'],
      'claude-haiku-4-5': ['1', '1.25', '2', '0.1', '5'],
    }
    for (const [model, r] of Object.entries(grid)) {
      const [input, cacheWrite5m, cacheWrite1h, cacheRead, output] = r.map(x => decimalToMicro(x, model))
      assert.deepEqual(findPrice(shipped.entries, model, '2026-12-23')?.rates, { input, output, cacheWrite5m, cacheWrite1h, cacheRead }, model)
    }
  })
  test('fichier livré : lancement, baisse du cache lu de Sonnet 5.5, palier Haiku 5.5', () => {
    const shipped = loadPricing()
    const micro = (model: string, day: string, u: Partial<Usage>): number | null => requestCost(shipped, model, day, { ...emptyUsage(), ...u }).micro
    assert.equal(micro('claude-opus-5-6', '2026-12-20', { input: 1e6 }), null) // veille du lancement
    assert.equal(micro('claude-opus-5-6', '2026-12-21', { input: 1e6 }), 4_000_000)
    assert.equal(micro('claude-sonnet-5-5', '2026-10-06', { cacheRead: 1e6 }), 200_000)
    assert.equal(micro('claude-sonnet-5-5', '2026-10-07', { cacheRead: 1e6 }), 100_000)
    assert.equal(micro('claude-haiku-5-5', '2026-12-01', { input: 1, cacheRead: 99_999 }), 1000) // 100 000 : tarif de base
    assert.equal(micro('claude-haiku-5-5', '2026-12-01', { input: 1, cacheRead: 100_000 }), 5001) // 100 001 : toute la requête au palier
    assert.equal(micro('claude-opus-5-5', '2026-12-01', { cacheRead: 900_000 }), 180_000) // pas de supplément au-delà de 200 000
  })
  test('fichier livré : coût inconnu la veille du lancement, connu le jour même', () => {
    const shipped = loadPricing()
    assert.equal(shipped.source, 'https://platform.claude.com/docs/en/about-claude/pricing')
    // modèle : [veille, jour du lancement] (notes de version)
    const launch: Record<string, readonly [string, string]> = {
      'claude-fable-5-2': ['2026-11-08', '2026-11-09'],
      'claude-mythos-5-2': ['2026-11-08', '2026-11-09'],
      'claude-fable-5-1': ['2026-08-31', '2026-09-01'],
      'claude-mythos-5-1': ['2026-08-31', '2026-09-01'],
      'claude-fable-5': ['2026-06-08', '2026-06-09'],
      'claude-mythos-5': ['2026-06-08', '2026-06-09'],
      'claude-opus-5-6': ['2026-12-20', '2026-12-21'],
      'claude-opus-5-5': ['2026-09-21', '2026-09-22'],
      'claude-opus-5': ['2026-07-23', '2026-07-24'],
      'claude-opus-4-8': ['2026-05-27', '2026-05-28'],
      'claude-opus-4-7': ['2026-04-15', '2026-04-16'],
      'claude-opus-4-6': ['2026-02-04', '2026-02-05'],
      'claude-opus-4-5': ['2025-11-23', '2025-11-24'],
      'claude-opus-4-1': ['2025-08-04', '2025-08-05'],
      'claude-opus-4': ['2025-05-21', '2025-05-22'],
      'claude-sonnet-5-6': ['2026-12-20', '2026-12-21'],
      'claude-sonnet-5-5': ['2026-09-27', '2026-09-28'],
      'claude-sonnet-5': ['2026-06-29', '2026-06-30'],
      'claude-sonnet-4-6': ['2026-02-16', '2026-02-17'],
      'claude-sonnet-4-5': ['2025-09-28', '2025-09-29'],
      'claude-sonnet-4': ['2025-05-21', '2025-05-22'],
      'claude-haiku-5-5': ['2026-10-06', '2026-10-07'],
      'claude-haiku-4-5': ['2025-10-14', '2025-10-15'],
    }
    assert.deepEqual([...new Set(shipped.entries.map(e => e.model))].sort(), Object.keys(launch).sort())
    for (const [model, [eve, day]] of Object.entries(launch)) {
      assert.equal(findPrice(shipped.entries, model, eve), null, model)
      assert.equal(findPrice(shipped.entries, model, day)?.effectiveFrom, day, model)
    }
    const mythos = requestCost(shipped, 'claude-mythos-5-2', '2026-12-23', { ...emptyUsage(), input: 1e6, output: 1e6, cacheRead: 1e6 }, 'fast')
    assert.equal(mythos.micro, 96_400_000) // 16 + 80 + 0,40 $
  })
  test('checked_on : facultatif, mais valide', () => {
    const y = (head: string): string => `${head}models:\n  - model: x\n    effective_from: 2026-01-01\n    input: 1\n    output: 1\n    cache_write_5m: 1\n    cache_write_1h: 1\n    cache_read: 1`
    assert.equal(P(y('')).checkedOn, null)
    assert.equal(P(y('checked_on: 2026-12-23\n')).checkedOn, '2026-12-23')
    assert.throws(() => P(y('checked_on: 2026-02-30\n')), /checked_on invalide/)
  })
  test('effective_from obligatoire et valide', () => {
    assert.throws(() => P('models:\n  - model: x\n    input: 1\n    output: 1\n    cache_write_5m: 1\n    cache_write_1h: 1\n    cache_read: 1'), /effective_from manquant pour x \(obligatoire/)
    assert.throws(() => P('models:\n  - model: x\n    effective_from: 2026-02-30\n    input: 1\n    output: 1\n    cache_write_5m: 1\n    cache_write_1h: 1\n    cache_read: 1'), /effective_from invalide/)
  })
  test('modèle inconnu : null (jamais 0)', () => {
    assert.equal(cost('claude-mystery-9', '2026-06-01', { input: 1e6 }), null)
  })
  test('suffixe daté et [1m] reconnus, mais pas un autre modèle au même préfixe', () => {
    assert.ok(findPrice(pricing.entries, 'claude-haiku-5-5-20261001', '2026-06-01'))
    assert.ok(findPrice(pricing.entries, 'claude-opus-5-5[1m]', '2026-06-01'))
    assert.equal(findPrice(pricing.entries, 'claude-opus-5-5-mini', '2026-06-01'), null)
    assert.equal(normalizeModel('Claude-Opus-5-5[1m]'), 'claude-opus-5-5')
    for (const [raw, want] of [['m[a][b]', 'm[a]'], ['m[a[b]', 'm'], ['m]x]', 'm]x]'], [' M [1m]', 'm'], ['m[1m] ', 'm[1m]'], ['[x]', ''], [']', ']'], ['', '']] as const) assert.equal(normalizeModel(raw), want, raw)
  })
  test('long contexte : tarif supérieur au-delà du seuil, jugé par requête', () => {
    assert.equal(cost('claude-haiku-5-5', '2026-06-01', { input: 100_000, output: 1_000_000 }), 10_000 + 500_000)
    assert.equal(cost('claude-haiku-5-5', '2026-06-01', { input: 50_000, cacheRead: 60_000, output: 1_000_000 }), 25_000 + 3_000 + 2_500_000)
  })
  test('mode rapide : tarif explicite ou multiplicateur entier', () => {
    assert.equal(cost('claude-opus-5-5', '2026-06-01', { input: 1e6, output: 1e6, cacheRead: 1e6 }, 'fast'), 8_000_000 + 40_000_000 + 200_000)
    assert.equal(cost('claude-sonnet-5-5', '2026-06-01', { input: 1e6, cacheRead: 1e6 }, 'fast'), 4_000_000 + 200_000)
  })
  test('fichier livré : cache du mode rapide au prix rapide (×1.25, ×2, même ratio de lecture)', () => {
    // Page officielle : « Prompt caching multipliers […] apply on top of fast mode prices ».
    const shipped = loadPricing(path.join(MOD_ROOT, 'token-ledger.pricing.yaml'))
    const fast = shipped.entries.filter(e => e.fast)
    assert.deepEqual(fast.map(e => e.model).sort(), ['claude-fable-5-2', 'claude-mythos-5-2', 'claude-opus-5', 'claude-opus-5-5', 'claude-opus-5-6'])
    for (const e of fast) {
      const f = e.fast!
      assert.ok(f.input !== undefined && f.cacheWrite5m !== undefined && f.cacheWrite1h !== undefined && f.cacheRead !== undefined, e.model)
      assert.equal(f.cacheWrite5m * 4, f.input * 5, `${e.model} cache 5 min`)
      assert.equal(f.cacheWrite1h, f.input * 2, `${e.model} cache 1 h`)
      assert.equal(f.cacheRead * e.rates.input, e.rates.cacheRead * f.input, `${e.model} lecture de cache`)
    }
    // Une requête rapide Opus 5.5 : 1 MTok de chaque catégorie = 8 + 40 + 10 + 16 + 0.40 $.
    const c = requestCost(shipped, 'claude-opus-5-5', '2026-12-22', U({ input: 1e6, output: 1e6, cacheWrite5m: 1e6, cacheWrite1h: 1e6, cacheRead: 1e6 }), 'fast')
    assert.deepEqual(c, { micro: 74_400_000, approx: false })
    // Sans mode rapide, rien ne change : 4 + 20 + 5 + 8 + 0.20 $.
    assert.equal(requestCost(shipped, 'claude-opus-5-5', '2026-12-22', U({ input: 1e6, output: 1e6, cacheWrite5m: 1e6, cacheWrite1h: 1e6, cacheRead: 1e6 })).micro, 37_200_000)
  })
  test('fichier livré : Opus 5.6 et Sonnet 5.6 tarifés', () => {
    const shipped = loadPricing(path.join(MOD_ROOT, 'token-ledger.pricing.yaml'))
    assert.equal(requestCost(shipped, 'claude-opus-5-6', '2026-12-22', U({ input: 1e6, output: 1e6, cacheRead: 1e6 })).micro, 4_000_000 + 20_000_000 + 200_000)
    assert.equal(requestCost(shipped, 'claude-sonnet-5-6', '2026-12-22', U({ input: 1e6, output: 1e6, cacheRead: 1e6 })).micro, 2_000_000 + 10_000_000 + 100_000)
  })
  test('multi-modèles : coûts additionnés en entiers', () => {
    assert.equal((cost('claude-opus-5-5', '2026-06-01', { output: 1e6 }) ?? 0) + (cost('claude-haiku-5-5', '2026-06-01', { output: 1e6 }) ?? 0), 20_500_000)
  })
  test('tarif invalide refusé', () => {
    assert.throws(() => P('models:\n  - model: x\n    effective_from: 2026-01-01\n    input: -1'), /input/)
    assert.throws(() => P('foo: 1'), /models/)
  })
})

describe('usage', () => {
  test('champs absents = 0, détail du cache', () => {
    assert.deepEqual(usageOf({}), U({}))
    assert.deepEqual(usageOf(null), U({}))
    assert.deepEqual(usageOf({ input_tokens: 'x', output_tokens: -5 }), U({}))
    assert.deepEqual(usageOf({ cache_creation_input_tokens: 300, cache_creation: { ephemeral_5m_input_tokens: 100, ephemeral_1h_input_tokens: 200 } }), U({ cacheWrite5m: 100, cacheWrite1h: 200 }))
  })
  test('répartition absente ou partielle : le reste est « durée non précisée »', () => {
    assert.deepEqual(usageOf({ cache_creation_input_tokens: 300 }), U({ cacheWriteUnknown: 300 }))
    assert.deepEqual(usageOf({ cache_creation_input_tokens: 300, cache_creation: { ephemeral_1h_input_tokens: 100 } }), U({ cacheWrite1h: 100, cacheWriteUnknown: 200 }))
  })
})

describe('attribution des coûts', () => {
  test('requêtes entre l’événement précédent et l’événement', () => {
    const reqs = [
      { tokens: 10, costMicro: 100, approx: false },
      { tokens: 20, costMicro: 200, approx: true },
      { tokens: 30, costMicro: null, approx: false },
      { tokens: 40, costMicro: 400, approx: false },
    ]
    const r = attribute([{ reqSeq: 2 }, { reqSeq: 2 }, { reqSeq: 4 }, { reqSeq: 1 }], reqs)
    // Ordre par reqSeq : [1] → 1re requête ; [2] → 2e ; [2] → rien ; [4] → 3e et 4e (une sans tarif).
    assert.deepEqual(r[3], { tokens: 10, costMicro: 100, approx: false })
    assert.deepEqual(r[0], { tokens: 20, costMicro: 200, approx: true })
    assert.deepEqual(r[1], { tokens: 0, costMicro: 0, approx: false })
    assert.deepEqual(r[2], { tokens: 70, costMicro: null, approx: false })
  })
})

describe('formatage', () => {
  test('k / M', () => {
    assert.equal(fmtTokens(309_100), '309.1k')
    assert.equal(fmtTokens(1_800_000), '1.8M')
    assert.equal(fmtTokens(301_000_000), '301M')
    assert.equal(fmtTokens(950), '950')
    assert.equal(fmtTokens(null), '—')
  })
  test('dollars (micro-dollars) et durées', () => {
    assert.equal(fmtUsd(71_689_000), '$71.69')
    assert.equal(fmtUsd(null), 'inconnu')
    assert.equal(fmtCost(1_000_000, true), '≈$1.00')
    assert.equal(fmtCost(null, true), 'inconnu')
    assert.equal(fmtDuration(2 * 3600 + 14 * 60), '2h14')
    assert.equal(fmtDuration(125), '2 min')
  })
  test('tableau aligné', () => {
    const t = table(['A', 'Coût'], [['x', '$1.00'], ['long', '$10.00']], ['l', 'r'])
    const lines = t.split('\n')
    assert.equal(lines[2], 'x      $1.00')
    assert.equal(lines[3], 'long  $10.00')
  })
})

describe('détecteurs d’activité', () => {
  const cfg = loadActivity()
  test('création de PR', () => {
    assert.ok(isPrCreate(cfg, 'git push -u origin x && gh pr create --title "t"'))
    assert.ok(isPrCreate(cfg, 'glab mr create -t x'))
    assert.ok(!isPrCreate(cfg, 'gh pr view 3'))
  })
  test('création de PR : seulement si la commande est vraiment lancée', () => {
    const yes = [
      'cd "a b" && gh pr create -t x',
      'URL=$(gh pr create --title "x")',
      'echo "PR : $(gh pr create -t x)"',
      'gh pr  create \\\n  --title "gh --help"',
      'if ! A=1 timeout -k 5 60 gh pr create; then exit 1; fi',
      '(gh pr create -t x 2>&1) | tail -3',
      "git commit -F - <<'EOF'\nl'essai\nEOF\ngh pr create",
      'git push # l\'envoi\ngh pr create',
      'hub pull-request -h branche',
    ]
    for (const c of yes) assert.ok(isPrCreate(cfg, c), c)
    const no = [
      'grep -rn "gh pr create" .',
      "rg 'gh pr create' src",
      'echo gh pr create',
      'gh pr create --help',
      'gh pr create -h',
      'gh pr create --body "$(cat x)" --dry-run',
      'gh pr create --web',
      'git commit -m "docs: explain gh pr create"',
      "git commit -F - <<'EOF'\ndocs: PR\n\ngh pr create\nEOF",
      'ls # gh pr create',
      'gh pr created',
    ]
    for (const c of no) assert.ok(!isPrCreate(cfg, c), c)
    assert.ok(isPrCreate(cfg, '$url = gh pr create `\n --title "x"', 'powershell'))
    assert.ok(isPrCreate(cfg, 'cd C:\\x\\; gh pr create', 'powershell'))
    assert.ok(!isPrCreate(cfg, "git commit -m @'\ndocs: x\ngh pr create\n'@", 'powershell'))
    const custom = { ...cfg, prCreate: [toPattern('/^mon-outil .*--pr/')] }
    assert.deepEqual([isPrCreate(custom, 'cd x; mon-outil --pr'), isPrCreate(custom, 'echo "mon-outil --pr"')], [true, false])
  })
  test('succès / échec d’une création de PR', () => {
    const exists = 'a pull request for branch "x" into branch "main" already exists:\nhttps://github.com/a/b/pull/12\n'
    assert.deepEqual(prCreateOutcome(cfg, false, exists, null), { ok: false, pr: null })
    const op = (number: number): Parameters<typeof prCreateOutcome>[3] => ({ pr: { number, url: `https://github.com/a/b/pull/${number}`, action: 'created' } })
    // Un titre de commit qui parle de PR existante n'annule pas une vraie création.
    const quoted = 'abc1234 fix: handle pull request already exists\nhttps://github.com/a/b/pull/14'
    assert.equal(prCreateOutcome(cfg, false, quoted, null).pr?.number, 14)
    assert.equal(prCreateOutcome(cfg, false, quoted, op(14)).pr?.number, 14)
    // Après « already exists », rien ne compte si la commande ne lance qu'une création ; sinon, voir detection.node.mts.
    const two = `${exists}https://github.com/a/b/pull/15\n`
    for (const o of [null, { pr: { number: 15, url: 'https://github.com/a/b/pull/15' } }, { pr: { number: 15, action: 'merged' } }]) assert.deepEqual(prCreateOutcome(cfg, false, two, o), { ok: false, pr: null })
    assert.equal(prCreateOutcome(cfg, false, two, op(15)).ok, false)
    assert.equal(prCreateOutcome(cfg, false, two, op(15), 2).pr?.number, 15)
    assert.equal(prCreateOutcome(cfg, true, two, op(15)).ok, false)
    assert.equal(prCreateOutcome(cfg, false, 'Another open merge request already exists for this source branch: !5\nhttps://gitlab.com/g/p/-/merge_requests/5', null).ok, false)
    assert.equal(prCreateOutcome(cfg, false, "fatal: a branch named 'x' already exists\nhttps://github.com/a/b/pull/13", null).pr?.number, 13)
    assert.equal(prCreateOutcome(cfg, true, 'https://github.com/a/b/pull/3', null).ok, false)
    assert.deepEqual(prCreateOutcome(cfg, false, 'https://github.com/a/b/pull/3\n', null), { ok: true, pr: { number: 3, url: 'https://github.com/a/b/pull/3', action: null } })
    assert.equal(prCreateOutcome(cfg, false, 'a pull request for branch "x" already exists', null).ok, false)
    assert.equal(prCreateOutcome(cfg, false, '', { pr: { number: 9, action: 'created' } }).pr?.number, 9)
    assert.equal(prFromText('https://gitlab.com/g/p/-/merge_requests/17')?.number, 17)
  })
  test('revue : skill, sous-agent, slash command, commentaire', () => {
    assert.ok(isReviewSkill(cfg, 'code-review'))
    assert.ok(isReviewSkill(cfg, 'code-review:code-review'))
    assert.ok(!isReviewSkill(cfg, 'frontend-design'))
    assert.ok(isReviewAgent(cfg, 'general-purpose', 'Review the auth diff'))
    assert.ok(isReviewAgent(cfg, 'sonarqube:sonarqube-reviewer'))
    assert.ok(!isReviewAgent(cfg, 'general-purpose', 'Chercher des fichiers'))
    assert.ok(isReviewSlash(cfg, '/code-review'))
    assert.ok(!isReviewSlash(cfg, '/compact'))
    assert.equal(prNumberArg('gh pr review 42 --approve'), 42)
  })
  test('commits et corrections', () => {
    assert.ok(isGitCommit('git add . && git commit -m x'))
    assert.ok(isGitCommit('git -C repo commit -q -F -'))
    assert.ok(!isGitCommit('git log --grep commit'))
    assert.equal(commitSubject("git commit -q -F - <<'EOF'\nfix(auth): null check\n\ncorps\nEOF"), 'fix(auth): null check')
    assert.equal(commitSubject('git commit -m "fix: a" -m "b"'), 'fix: a')
    assert.equal(commitSubject('git commit -am "chore: x"'), 'chore: x')
    assert.ok(isFixSubject(cfg, 'fix(auth)!: x'))
    assert.ok(isFixSubject(cfg, 'Hotfix: x'))
    assert.ok(!isFixSubject(cfg, 'fixture: ajout'))
    assert.ok(!isFixSubject(cfg, 'feat: fix later'))
    assert.ok(hasClaudeTrailer(cfg, 'x\n\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>'))
    assert.equal(commitShaFromOutput('[main abc1234] x', null), 'abc1234')
    assert.equal(commitShaFromOutput('def5678 autre\nabc1234 fix: a', '"fix: a"'), 'abc1234')
    assert.equal(commitShaFromOutput('rien', null), null)
    assert.equal(commitShaFromOutput('[feat/x-1 (root-commit) ABC1234] x\n[main (root-commit) abc1234] x', null), 'abc1234')
  })
  test('heredoc : premier fermé, indenté ou non, sinon -m', () => {
    assert.equal(commitSubject('git commit -F - <<-"FIN"\n\n  feat: a\n\tFIN'), 'feat: a')
    assert.equal(commitSubject("echo $((1<<2)) && git commit -F - <<'EOF'\r\nfix: b\r\nEOF\r\n"), 'fix: b')
    assert.equal(commitSubject('git commit -F - <<EOF\nEOFX n’est pas la fin\nEOF'), 'EOFX n’est pas la fin')
    assert.equal(commitSubject('git commit -m "fix: c" # <<EOF\njamais fermé'), 'fix: c')
    assert.equal(commitSubject('git commit -F - <<A\nun\nA\ncat <<B\ndeux\nB'), 'un')
    assert.equal(commitSubject('cat <<A\nun\nA'), null) // aucun commit
  })
  test('PowerShell : sujet lu dans une here-string ou après -m', () => {
    assert.equal(commitSubject("git commit -m @'\r\nfix: a\r\n\r\ncorps\r\n'@\r\ngit log --oneline -1", 'powershell'), 'fix: a')
    assert.equal(commitSubject('@"\nfix: b\n"@ | git commit -F -', 'powershell'), 'fix: b')
    assert.equal(commitSubject('git add . ; git commit -m "fix: c"', 'powershell'), 'fix: c')
    assert.deepEqual(['Bash', 'PowerShell', 'Read'].map(shellOf), ['bash', 'powershell', null])
  })
  test('temps linéaire sur un texte hostile de 400 000 caractères', () => {
    const n = 400_000
    const hostile = [`<<A${'\n'.repeat(n)}`, '<<A\n'.repeat(n / 4), `<<${'A'.repeat(n)}`, '['.repeat(n), '[a ('.repeat(n / 4), `[a (${' '.repeat(n)}`]
    const start = performance.now()
    hostile.push('('.repeat(n), '"$('.repeat(n / 4), "'".repeat(n), 'A=1 '.repeat(n / 4), '@\'\n'.repeat(n / 4), '{ #'.repeat(n / 4))
    for (const s of hostile) {
      isPrCreate(cfg, `gh pr create;${s}`)
      isPrCreate(cfg, `${s};gh pr create`, 'powershell')
      commitSubject(s)
      commitShaFromOutput(s, null)
      normalizeModel(s)
      normalizeModel(`${s}]`)
    }
    const ms = performance.now() - start
    assert.ok(ms < 10_000, `${Math.round(ms)} ms`) // environ 1 à 2 s ; l'ancienne version dépassait 12 s sur une seule de ces entrées
  })
  test('options de commande', () => {
    assert.equal(optionValue('gh pr create --title "a \\"b\\"" --body x', ['--title']), 'a \\"b\\"')
    assert.equal(optionValue("gh pr create -t 'x y'", ['--title', '-t']), 'x y')
    assert.equal(optionValue('gh pr create --title=abc', ['--title']), 'abc')
    assert.equal(optionValue('x --dry-run-id 7', ['--dry-run-id']), '7') // plusieurs tirets
  })
  test('motifs : sous-chaîne ou regex', () => {
    assert.ok(toPattern('/^re/').test('Review'))
    assert.ok(toPattern('VIEW').test('review'))
    assert.throws(() => parseActivity(parseYaml('fix:\n  commit_prefixes: ["fix|.*"]')), /préfixe/)
  })
})

describe('sécurité des métadonnées', () => {
  test('titres tronqués à 150 et secrets masqués', () => {
    assert.equal(cleanTitle('x'.repeat(300))?.length, 150)
    assert.equal(cleanTitle('fix: token=abc123 ghp_' + 'a'.repeat(30)), 'fix: [masqué] [masqué]')
    assert.equal(maskSecrets(`x ${'github'}_pat_${'aZ0_'.repeat(5)} y`), 'x [masqué] y')
    assert.ok(!maskSecrets('clé sk-ant-api03-' + 'b'.repeat(30)).includes('bbbb'))
    assert.equal(cleanTitle('a\u001b[31mb\nc'), 'a [31mb c')
    assert.equal(cleanRef('feat/x; rm -rf ~'), 'feat/x__rm_-rf_~')
  })
})

describe('divers', () => {
  test('--since relatif ou absolu', () => {
    const now = Date.parse('2026-12-21T00:00:00Z')
    assert.equal(parseSince('7d', now), '2026-12-14T00:00:00.000Z')
    assert.equal(parseSince('2026-12-01'), '2026-12-01T00:00:00.000Z')
    assert.throws(() => parseSince('hier'))
  })
  test('arguments des slash commands : liste blanche', () => {
    assert.deepEqual(cliArgs('ledger', '', 'abc'), [['session', 'abc'], ['project', '.']])
    assert.deepEqual(cliArgs('ledger-history', '--sort cost', 's'), [['list', '--project', '.', '--limit', '30', '--sort', 'cost']])
    assert.deepEqual(cliArgs('ledger-prs', '--all-projects --state merged', 's'), [['prs', '--state', 'merged']])
    assert.ok('error' in cliArgs('ledger-history', '--out /etc/passwd', 's'))
    assert.ok('error' in cliArgs('ledger-activity', '--type $(rm)', 's'))
  })
  test('install : n’écrase rien, ne duplique pas', () => {
    const existing = { hooks: { SessionEnd: [{ hooks: [{ type: 'command', command: 'autre' }] }] }, statusLine: { type: 'command', command: 'mien' } }
    const p = plan(existing, true)
    const groups = (p.next.hooks as Record<string, unknown[]>)['SessionEnd'] ?? []
    assert.equal(groups.length, 2)
    assert.deepEqual(p.next.statusLine, { type: 'command', command: 'mien' })
    assert.equal(plan(p.next, false).changes.length, 0)
    assert.equal(existing.hooks.SessionEnd.length, 1) // l'original n'est pas modifié
  })
  test('uninstall : ne retire que les entrées exactes posées par install', () => {
    const installed = plan({ model: 'x', hooks: { SessionEnd: [{ hooks: [{ type: 'command', command: 'autre' }] }], Stop: [] } }, true).next
    const u = unplan(installed)
    assert.deepEqual(u.next, { model: 'x', hooks: { SessionEnd: [{ hooks: [{ type: 'command', command: 'autre' }] }], Stop: [] } })
    assert.equal(u.removed.length, 2)
    // Rien à retirer.
    assert.deepEqual(unplan({ model: 'x' }), { next: { model: 'x' }, removed: [], kept: [] })
    // Seule entrée de hooks : l'objet hooks vidé est retiré.
    assert.deepEqual(unplan(plan({}, false).next).next, {})
  })
  test('uninstall : entrée modifiée à la main laissée en place et signalée', () => {
    const installed = plan({}, true).next as { hooks: { SessionEnd: { hooks: { command: string }[] }[] }; statusLine: { command: string } }
    const group = installed.hooks.SessionEnd[0]
    if (group?.hooks[0]) group.hooks[0].command += ' --verbose'
    installed.statusLine.command = installed.statusLine.command.replace('node', 'node --no-warnings')
    const u = unplan(installed)
    assert.equal(u.removed.length, 0)
    assert.equal(u.kept.length, 2)
    assert.deepEqual(u.next, installed)
  })
  test('uninstall : groupe partagé avec un autre hook conservé', () => {
    const installed = plan({}, true).next as { hooks: { SessionEnd: { hooks: { type: string; command: string }[] }[] } }
    installed.hooks.SessionEnd[0]?.hooks.push({ type: 'command', command: 'mon-script' })
    assert.deepEqual(unplan(installed).next, { hooks: { SessionEnd: [{ hooks: [{ type: 'command', command: 'mon-script' }] }] } })
  })
})
