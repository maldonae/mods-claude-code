// Nettoyage des titres stockés : secrets évidents masqués, 150 caractères au plus,
// caractères de contrôle retirés (pas d'injection dans le terminal).

const SECRET_PATTERNS: RegExp[] = [
  /\b(sk|pk|rk)[-_](live|test|ant|proj)?[-_]?[A-Za-z0-9_-]{16,}/g, // clés Stripe, Anthropic, OpenAI…
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g, // jetons GitHub
  /\bgithub_pat_\w{20,}/g,
  /\bglpat-[A-Za-z0-9_-]{20,}/g, // GitLab
  /\bxox[abpr]-[A-Za-z0-9-]{10,}/g, // Slack
  /\bAKIA[0-9A-Z]{16}\b/g, // AWS
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/g, // JWT
  /\b(password|passwd|pwd|secret|token|api[_-]?key)\s*[:=]\s*\S+/gi,
  /\/\/[^/\s:@]+:[^/\s@]+@/g, // identifiants dans une URL
]

export function maskSecrets(s: string): string {
  let out = s
  for (const re of SECRET_PATTERNS) out = out.replace(re, '[masqué]')
  return out
}

export function cleanTitle(s: string | null | undefined, max = 150): string | null {
  if (s === null || s === undefined) return null
  // eslint-disable-next-line no-control-regex
  const flat = maskSecrets(s.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').replace(/\s+/g, ' ').trim())
  if (flat === '') return null
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}

// Références (branches, URLs) : jeu de caractères restreint.
export function cleanRef(s: string | null | undefined, max = 200): string | null {
  if (!s) return null
  const out = s.replace(/[^\w./:#@+~-]/g, '_').slice(0, max)
  return out === '' ? null : out
}
