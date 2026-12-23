#!/usr/bin/env node
// Statusline optionnelle : tokens par tour et coût estimé de la session, en direct.
// Lecture incrémentale du transcript (seules les lignes nouvelles sont lues), compteurs
// gardés dans ~/.claude/token-ledger/statusline/<session>.json. Enregistre aussi
// cost.total_cost_usd (estimation de Claude Code, en dollars) comme référence dans la base,
// converti en micro-dollars à l'ingestion. Montants internes : micro-dollars entiers.
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { dbPath, ledgerHome, loadPricing } from './lib/config.mts'
import { openDb, recordStatuslineCost } from './lib/db.mts'
import { fmtCost, fmtTokens, fmtUsd } from './lib/format.mts'
import { usdToMicro } from './lib/money.mts'
import { requestCost, totalTokens, utcDay, type Pricing } from './lib/pricing.mts'
import { usageOf } from './lib/transcript.mts'

export type LiveState = {
  offset: number
  tokens: number
  cost: number // micro-dollars
  unknown: boolean
  approx: boolean
  turns: number
  lastPromptId: string | null
  recentIds: string[]
  turnTokens: number
  recordedClientCost: number | null // micro-dollars
  startDay: string | null
}

export const freshState = (): LiveState => ({ offset: 0, tokens: 0, cost: 0, unknown: false, approx: false, turns: 0, lastPromptId: null, recentIds: [], turnTokens: 0, recordedClientCost: null, startDay: null })

// Applique les lignes complètes de `chunk` à l'état ; renvoie le nombre d'octets consommés.
export function applyChunk(state: LiveState, chunk: Buffer, pricing: Pricing): number {
  const end = chunk.lastIndexOf(0x0a)
  if (end < 0) return 0
  for (const line of chunk.subarray(0, end).toString('utf8').split('\n')) {
    if (!line.trim()) continue
    let o: Record<string, unknown>
    try {
      o = JSON.parse(line) as Record<string, unknown>
    } catch {
      continue
    }
    const day = utcDay(typeof o['timestamp'] === 'string' ? o['timestamp'] : null)
    state.startDay ??= day
    if (o['type'] === 'user' && o['isSidechain'] !== true && typeof o['promptId'] === 'string' && o['promptId'] !== state.lastPromptId) {
      state.lastPromptId = o['promptId']
      state.turns++
      state.turnTokens = 0
    }
    const msg = o['message'] as Record<string, unknown> | undefined
    if (o['type'] !== 'assistant' || !msg || typeof msg['usage'] !== 'object') continue
    const id = typeof msg['id'] === 'string' ? msg['id'] : null
    if (id && state.recentIds.includes(id)) continue // doublon (les lignes d'un même message se suivent)
    if (id) state.recentIds = [...state.recentIds.slice(-49), id]
    const u = usageOf(msg['usage'])
    const t = totalTokens(u)
    state.tokens += t
    state.turnTokens += t
    const usage = msg['usage'] as Record<string, unknown>
    // Même règle qu'à l'import : jour UTC de la requête, sinon début de session (approximatif), sinon inconnu.
    const c = requestCost(pricing, String(msg['model'] ?? ''), day ?? state.startDay, u, typeof usage['speed'] === 'string' ? usage['speed'] : null)
    if (c.micro === null) {
      if (t > 0) state.unknown = true
    } else {
      state.cost += c.micro
      if (c.approx || !day) state.approx = true
    }
  }
  return end + 1
}

// clientCost en micro-dollars. Ligne prévue pour 80 colonnes ; « estimé » reste en dernier pour que les montants survivent à une coupure.
export function render(state: LiveState, clientCost: number | null): string {
  const perTurn = state.turns > 0 ? fmtTokens(state.tokens / state.turns) : '—'
  const cost = state.unknown ? `${fmtCost(state.cost, state.approx)}+?` : fmtCost(state.cost, state.approx)
  const ref = clientCost !== null ? ` (Claude Code ${fmtUsd(clientCost)})` : ''
  return `Récent ${fmtTokens(state.turnTokens)} · ${perTurn}/tour · session ${cost}${ref} · estimé`
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = []
  for await (const c of process.stdin) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(String(c)))
  return Buffer.concat(chunks).toString('utf8')
}

async function run(): Promise<void> {
  const input = JSON.parse((await readStdin()) || '{}') as { session_id?: unknown; transcript_path?: unknown; cost?: { total_cost_usd?: unknown } }
  const sid = typeof input.session_id === 'string' && /^[\w-]{1,100}$/.test(input.session_id) ? input.session_id : null
  const transcript = typeof input.transcript_path === 'string' ? input.transcript_path : null
  // cost.total_cost_usd (dollars) → micro-dollars, une fois, à l'entrée.
  const clientCost = typeof input.cost?.total_cost_usd === 'number' ? usdToMicro(input.cost.total_cost_usd) : null
  if (!sid || !transcript || !existsSync(transcript)) {
    process.stdout.write('token-ledger : en attente du transcript')
    return
  }
  const cacheDir = path.join(ledgerHome(), 'statusline')
  mkdirSync(cacheDir, { recursive: true, mode: 0o700 })
  const cacheFile = path.join(cacheDir, `${sid}.json`)
  let state = freshState()
  try {
    state = { ...freshState(), ...(JSON.parse(readFileSync(cacheFile, 'utf8')) as Partial<LiveState>) }
  } catch {
    // premier appel
  }
  const size = statSync(transcript).size
  if (state.offset > size) state = freshState() // fichier réécrit : on repart de zéro
  const pricing = loadPricing()
  const fd = openSync(transcript, 'r')
  try {
    let pending = Buffer.alloc(0)
    const buf = Buffer.alloc(1 << 20)
    let pos = state.offset
    while (pos < size) {
      const n = readSync(fd, buf, 0, buf.length, pos)
      if (n <= 0) break
      pos += n
      pending = Buffer.concat([pending, buf.subarray(0, n)])
      const used = applyChunk(state, pending, pricing)
      state.offset += used
      pending = pending.subarray(used)
    }
  } finally {
    closeSync(fd)
  }
  if (clientCost !== null && (state.recordedClientCost === null || Math.abs(clientCost - state.recordedClientCost) >= 10_000)) {
    try {
      const db = openDb(dbPath())
      recordStatuslineCost(db, sid, clientCost)
      db.close()
      state.recordedClientCost = clientCost
    } catch {
      // base occupée : on réessaiera au prochain rafraîchissement
    }
  }
  writeFileSync(cacheFile, JSON.stringify(state), { mode: 0o600 })
  process.stdout.write(render(state, clientCost))
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === import.meta.filename) {
  run().catch(() => process.stdout.write('token-ledger : indisponible'))
}
