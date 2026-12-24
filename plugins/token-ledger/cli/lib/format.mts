// Formatage lisible : tokens en k/M, dollars à 2 décimales, durées, tableaux alignés.
import { fmtMicroUsd } from './money.mts'

export function fmtTokens(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—'
  const a = Math.abs(n)
  if (a >= 1e9) return `${trim(n / 1e9)}B`
  if (a >= 1e6) return `${trim(n / 1e6)}M`
  if (a >= 1e3) return `${trim(n / 1e3)}k`
  return String(Math.round(n))
}

// Une décimale, sauf si elle vaut 0 au-delà de 100 (« 301M » plutôt que « 301.0M »).
function trim(x: number): string {
  const s = x.toFixed(1)
  return Math.abs(x) >= 100 && s.endsWith('.0') ? s.slice(0, -2) : s
}

// Montant en micro-dollars (entier) → « $12.35 » ; null → « inconnu ».
export function fmtUsd(micro: number | null | undefined): string {
  return fmtMicroUsd(micro === null || micro === undefined ? micro : Math.round(micro))
}

// Coût éventuellement approximatif (répartition de cache absente, requête sans horodatage).
export function fmtCost(micro: number | null | undefined, approx: boolean): string {
  const s = fmtUsd(micro)
  return approx && s !== 'inconnu' ? `≈${s}` : s
}

export const APPROX_NOTE = '≈ : coût approximatif (écriture de cache sans répartition 5 min / 1 h, tarifée à default_cache_ttl, ou requête sans horodatage tarifée au jour du début de session).'

export function fmtDuration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) return '—'
  const h = Math.floor(seconds / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  if (h > 0) return `${h}h${String(m).padStart(2, '0')}`
  if (m > 0) return `${m} min`
  return `${Math.round(seconds)} s`
}

// Date et heure locales, en AAAA-MM-JJ et HH:MM.
export function fmtDate(iso: string | null | undefined): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '—'
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export function fmtTime(iso: string | null | undefined): string {
  if (!iso) return '--:--'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '--:--'
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

export const shortId = (id: string): string => (id.length > 8 ? `${id.slice(0, 8)}…` : id)

const width = (s: string): number => [...s].length

export function table(headers: readonly string[], rows: readonly (readonly string[])[], align?: readonly ('l' | 'r')[]): string {
  const w = headers.map((h, i) => Math.max(width(h), ...rows.map(r => width(r[i] ?? ''))))
  const pad = (s: string, i: number): string => {
    const fill = ' '.repeat(Math.max(0, (w[i] ?? 0) - width(s)))
    return align?.[i] === 'r' ? fill + s : s + fill
  }
  const line = (r: readonly string[]): string => r.map((c, i) => pad(c, i)).join('  ').trimEnd()
  return [line(headers), w.map(x => '─'.repeat(x)).join('  '), ...rows.map(line)].join('\n')
}

export const DISCLAIMER =
  'Coût équivalent API estimé (tarifs du fichier pricing) — pas la facture d’un abonnement Pro/Max. Il ne correspond à une facturation réelle que pour l’usage facturé à l’API ou aux crédits d’usage.'

// Ajoute la mention à une sortie (y compris vide).
export const withDisclaimer = (text: string): string => `${text}\n\n${DISCLAIMER}`
