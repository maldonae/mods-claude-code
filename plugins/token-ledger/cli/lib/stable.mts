// Lanceur à chemin stable : ~/.claude/token-ledger/lanceur.mjs et racine.json (dossier de la version
// à lancer). Le dossier d'un plugin change à chaque version : settings.json ne doit pas le contenir.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { ledgerHome, MOD_ROOT } from './config.mts'
import { appendLog } from './log.mts'

export const launcherPath = (): string => path.resolve(ledgerHome(), 'lanceur.mjs')
export const rootPath = (): string => path.resolve(ledgerHome(), 'racine.json')

const launcherText = (): string => readFileSync(path.join(MOD_ROOT, 'cli', 'lanceur.mjs'), 'utf8')
const rootText = (): string => `${JSON.stringify({ root: MOD_ROOT }, null, 2)}\n`

const same = (file: string, text: string): boolean => {
  try {
    return readFileSync(file, 'utf8') === text
  } catch {
    return false
  }
}

// Écriture puis renommage : la statusline ne lit jamais un fichier à moitié écrit.
function write(file: string, text: string): void {
  if (same(file, text)) return
  const tmp = `${file}.${process.pid}.tmp`
  try {
    writeFileSync(tmp, text, { mode: 0o600 })
    renameSync(tmp, file)
  } catch (e) {
    rmSync(tmp, { force: true })
    throw e
  }
}

export const launcherInstalled = (): boolean => existsSync(launcherPath()) || existsSync(rootPath())
export const launcherCurrent = (): boolean => same(launcherPath(), launcherText()) && same(rootPath(), rootText())

export function writeLauncher(): void {
  mkdirSync(ledgerHome(), { recursive: true, mode: 0o700 })
  write(launcherPath(), launcherText())
  write(rootPath(), rootText())
}

export function removeLauncher(): void {
  rmSync(launcherPath(), { force: true })
  rmSync(rootPath(), { force: true })
}

// Au démarrage du mod : suit la version chargée. Sans « install » préalable, n'écrit rien.
export function refreshLauncher(): void {
  try {
    if (existsSync(launcherPath())) writeLauncher()
  } catch {
    appendLog('lanceur : racine.json non mis à jour, nouvel essai au prochain démarrage')
  }
}
