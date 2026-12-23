// Montants en entiers : micro-dollars (1 $ = 1 000 000 µ$). Aucun flottant pour un montant stocké.
//
// Tarifs : « $ par million de tokens » lus en texte décimal (6 décimales au plus) et convertis
// exactement en micro-dollars par million de tokens (µ$/MTok, entier).
//
// RÈGLE D'ARRONDI UNIQUE (appliquée une fois par requête, nulle part ailleurs) :
//   coût_µ$ = arrondi_demi_supérieur( Σ tokens_i × tarif_i_µ$/MTok / 1 000 000 )
// Le numérateur est calculé exactement (BigInt) ; « demi supérieur » : 0,5 µ$ → 1 µ$.
// Les totaux (session, projet, événement, PR) sont des sommes d'entiers, donc exacts.
// L'affichage arrondit au cent selon la même règle (demi supérieur).

export const MICRO = 1_000_000
const MICRO_N = 1_000_000n

// « 0.125 » → 125 000. Refuse plus de 6 décimales, les signes et les exposants.
export function decimalToMicro(text: string, where: string): number {
  const s = text.trim()
  const m = /^(\d+)(?:\.(\d+))?$/.exec(s)
  if (!m) throw new Error(`${where} : « ${text} » n’est pas un nombre décimal positif (ex. 3, 0.30, 18.75)`)
  const frac = m[2] ?? ''
  if (frac.length > 6) throw new Error(`${where} : « ${text} » a ${frac.length} décimales ; 6 au plus (précision : 1 micro-dollar par million de tokens)`)
  const v = BigInt(m[1] ?? '0') * MICRO_N + BigInt(frac.padEnd(6, '0') || '0')
  if (v > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error(`${where} : « ${text} » trop grand`)
  return Number(v)
}

// Division entière avec arrondi demi supérieur (valeurs ≥ 0).
function divRoundHalfUp(num: bigint, den: bigint): bigint {
  return (num + den / 2n) / den
}

// Coût d'une requête : Σ tokens × tarif (µ$/MTok) / 1e6, un seul arrondi.
export function costMicro(parts: readonly (readonly [tokens: number, rateMicroPerMTok: number])[]): number {
  let num = 0n
  for (const [tokens, rate] of parts) num += BigInt(Math.trunc(tokens)) * BigInt(rate)
  return Number(divRoundHalfUp(num, MICRO_N))
}

// Tarif × multiplicateur (texte décimal, 6 décimales au plus), en entiers ; refusé s'il n'est pas exact.
export function multiplyRate(rateMicro: number, multiplierText: string, where: string): number {
  const mult = BigInt(decimalToMicro(multiplierText, where))
  const prod = BigInt(rateMicro) * mult
  if (prod % MICRO_N !== 0n) throw new Error(`${where} : tarif × ${multiplierText} n’est pas exact au micro-dollar ; indiquez le tarif explicitement`)
  return Number(prod / MICRO_N)
}

// Dollars reçus en JSON (statusline, cost-state de Claude Code) → micro-dollars, à l'ingestion.
// Conversion par le texte décimal du nombre (pas de multiplication flottante), arrondi demi supérieur.
export function usdToMicro(usd: number): number | null {
  if (!Number.isFinite(usd) || usd < 0) return null
  const s = String(usd)
  const m = /^(\d+)(?:\.(\d+))?$/.exec(s)
  if (!m) return Math.round(usd * MICRO) // notation exponentielle (montant infime ou énorme)
  const frac = m[2] ?? ''
  const head = BigInt(m[1] ?? '0') * MICRO_N + BigInt(frac.slice(0, 6).padEnd(6, '0') || '0')
  const roundUp = frac.length > 6 && Number(frac[6]) >= 5 ? 1n : 0n
  return Number(head + roundUp)
}

// µ$ → « $12.35 » (arrondi au cent, demi supérieur), ou « inconnu ».
export function fmtMicroUsd(micro: number | null | undefined): string {
  if (micro === null || micro === undefined || !Number.isFinite(micro)) return 'inconnu'
  const neg = micro < 0
  const cents = divRoundHalfUp(BigInt(Math.abs(Math.trunc(micro))), 10_000n)
  return `${neg ? '-' : ''}$${cents / 100n}.${String(cents % 100n).padStart(2, '0')}`
}

// µ$/MTok → « 0.125 » (texte exact, zéros inutiles retirés).
export function fmtRate(micro: number): string {
  const whole = Math.trunc(micro / MICRO)
  const frac = String(micro % MICRO).padStart(6, '0').replace(/0+$/, '')
  return frac ? `${whole}.${frac}` : String(whole)
}
