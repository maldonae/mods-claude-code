// Seul point de chargement de node:sqlite. Un « import » le chargerait avant tout autre code : l'avertissement
// de Node 22 serait déjà écrit. getBuiltinModule le charge ici, une fois cet avertissement masqué.
import type { DatabaseSync as Database } from 'node:sqlite'

import { silenceSqliteNotice } from './quiet.mts'

silenceSqliteNotice()

export const { DatabaseSync } = process.getBuiltinModule('node:sqlite')
export type DatabaseSync = Database
