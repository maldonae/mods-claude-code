#!/usr/bin/env node
// Lanceur stable de token-ledger. « token-ledger install » le copie dans ~/.claude/token-ledger/ :
// settings.json pointe vers cette copie, dont le chemin ne change pas avec la version du mod.
// Le dossier de la version à lancer est lu dans racine.json, à côté de lui ; le mod le met à jour
// à chaque démarrage. Fichier remplacé à chaque version : ne pas le modifier.
//   lanceur.mjs statusline | hook
// racine.json absent, illisible ou dossier supprimé : aucune sortie, code 0 (le hook le journalise).
import { appendFileSync, readFileSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const home = path.dirname(fileURLToPath(import.meta.url))
const mode = process.argv[2]

async function run() {
  const { root } = JSON.parse(readFileSync(path.join(home, 'racine.json'), 'utf8'))
  if (typeof root !== 'string' || !path.isAbsolute(root)) throw new Error('racine.json invalide')
  const target = realpathSync(path.join(root, 'cli', `${mode}.mts`))
  process.argv[1] = target // le script se lance comme s'il avait été appelé directement
  await import(pathToFileURL(target).href)
}

if (mode === 'statusline' || mode === 'hook') {
  run().catch(() => {
    if (mode !== 'hook') return
    try {
      appendFileSync(path.join(home, 'token-ledger.log'), `${new Date().toISOString()} hook : version de token-ledger introuvable (racine.json absent, illisible ou périmé), session non importée\n`, { mode: 0o600 })
    } catch {
      // le journal ne doit jamais faire échouer la session
    }
  })
}
