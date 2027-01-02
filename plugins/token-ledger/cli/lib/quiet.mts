// Node 22 annonce node:sqlite comme expérimental sur stderr. Le hook et la statusline doivent rester muets : cet
// avertissement seul est masqué, tous les autres passent. À appeler avant le chargement de node:sqlite (voir sqlite.mts).

const isSqliteNotice = (warning: unknown, type: unknown): boolean => {
  const name = typeof type === 'object' && type !== null ? (type as { type?: unknown }).type : type
  return name === 'ExperimentalWarning' && typeof warning === 'string' && warning.startsWith('SQLite is an experimental feature')
}

export function silenceSqliteNotice(target: Pick<NodeJS.Process, 'emitWarning'> = process): void {
  const emit = target.emitWarning
  target.emitWarning = ((warning: unknown, ...rest: unknown[]): void => {
    if (!isSqliteNotice(warning, rest[0])) Reflect.apply(emit, target, [warning, ...rest])
  }) as NodeJS.Process['emitWarning']
}
