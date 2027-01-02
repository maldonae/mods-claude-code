<img src="icon.png" alt="" width="128" height="128">

# qa-guardian

Mod Claude Code qui vérifie la qualité **avant chaque `git commit` lancé par Claude**, et à la demande avec `/qa`.

## Vérifications

| Vérification | Niveau |
| --- | --- |
| Script `test` du package.json en échec | ✖ bloquant |
| Fichier `.env`, `.env.*`, `*.key`, `*.pem` dans le commit (sauf `.env.example`…) | ✖ bloquant |
| Secret dans les lignes ajoutées (clé privée, AWS, GitHub, `sk-…`, Stripe live, Slack, Google, `password = "…"`) | ✖ bloquant |
| Script `lint` en échec | ⚠ avertissement |
| `TODO` / `FIXME` ajoutés | ⚠ avertissement |
| JWT ajouté (clé anon Supabase possible) | ⚠ avertissement |
| Fichiers non voulus : `node_modules/`, `dist/`, `build/`, `coverage/`, `*.log`, `.DS_Store`, temporaires, plus de 30 fichiers | ⚠ avertissement |
| Fichiers modifiés laissés hors du commit | ℹ info |

Le résultat s'affiche dans une bande au-dessus du prompt : **vert** si tout est OK, **orange** pour les avertissements, **rouge** si c'est bloquant. Un commit bloqué est refusé à Claude avec la liste des problèmes.

## Commandes

| Commande | Effet |
| --- | --- |
| `/qa` | lance les vérifications (fichiers indexés, sinon toutes les modifications) |
| `/qa --report` | idem, et écrit `qa-report.md` dans le dossier courant |
| `/qa off` / `/qa on` | désactive / réactive le garde avant commit |

## Sécurité

- Le contenu des fichiers `.env`, `*.key`, `*.pem` n'est jamais lu : ils sont exclus du diff analysé.
- Les valeurs des secrets ne sont jamais recopiées (bande, rapport, message de refus) : seulement `fichier:ligne — type`.
- Tests et lint passent par le gestionnaire détecté (pnpm, yarn, npm), sans shell, avec `CI=1`.
- Si le dépôt du commit est introuvable (`cd $dossier`, `~`, `git init` dans la même commande), le commit est bloqué : Claude doit donner le chemin complet.
- Les chemins Git Bash sont compris : `/d/projet` est cherché dans `D:/projet`.
- Un commit dont la commande n'est pas analysable (guillemet non fermé, `cd -`, option git inconnue) est bloqué aussi.
- `--git-dir` et `--work-tree` sont suivis : c'est le dépôt visé par la commande qui est vérifié. Les variables `GIT_DIR` et `GIT_WORK_TREE` ne le sont pas.
- Si une même ligne contient plusieurs commits, un seul est vérifié.
- Un commit seulement cité dans un texte donné à `sed`, `grep`, `rg`, `echo` ou `printf` (Bash) n'est pas pris pour un commit, sauf si la ligne peut l'exécuter (`echo … | sh`, `./script`, `$(…)` ou toute commande que le garde ne connaît pas).
- Seuls les commits lancés par Claude (outils Bash et PowerShell) sont vérifiés, pas ceux tapés dans votre terminal.

## Installation

Aucune configuration ni clé d'API. Il faut `git` et, pour les tests et le lint, un `package.json` avec des scripts `test` / `lint` (pnpm, yarn ou npm détecté automatiquement). Dans une session Claude Code (terminal) :

```
/plugin marketplace add maldonae/mods-claude-code
/plugin install qa-guardian@maldonae-mods
```

Depuis un shell : `claude plugin install qa-guardian@maldonae-mods`.

Après l'installation, fermez la session Claude Code **et** VS Code, puis rouvrez-les ; si le mod n'apparaît toujours pas, redémarrez complètement le PC.

## Licence

MIT, voir [LICENSE](LICENSE).
