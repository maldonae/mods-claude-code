<p align="center">
  <img src="assets/marketplace/maldonae-mods-icon.png" alt="Icône de la marketplace maldonae-mods" width="192" height="192">
</p>

<h1 align="center">maldonae-mods</h1>

<p align="center">Mods pour <a href="https://code.claude.com/docs">Claude Code</a> : de petites bandes au-dessus du champ de saisie pour suivre l'usage, voir la progression, enchaîner les actions, mieux écrire ses prompts, passer le relais avant que le contexte sature, contrôler la qualité avant chaque commit et refactoriser pas à pas.</p>

Ce dépôt est une **marketplace de plugins Claude Code**. Ajoutez-la une fois, puis installez seulement les mods qui vous intéressent.

## Ajouter la marketplace

Dans une session Claude Code (terminal) :

```
/plugin marketplace add maldonae/mods-claude-code
```

Depuis un shell, sans session ouverte :

```
claude plugin marketplace add maldonae/mods-claude-code
```

## Les mods

| | Mod | Ce qu'il fait | Installation |
|---|---|---|---|
| <img src="assets/plugins/cap/cap-icon.png" alt="" width="96" height="96"> | [**cap**](plugins/cap) | Après chaque réponse, 3 actions suivantes cliquables ; un clic remplit le champ sans l'envoyer. | `/plugin install cap@maldonae-mods` |
| <img src="assets/plugins/fil/fil-icon.png" alt="" width="96" height="96"> | [**fil**](plugins/fil) | Barres de progression du tour en cours et des sous-agents. | `/plugin install fil@maldonae-mods` |
| <img src="assets/plugins/jauge/jauge-icon.png" alt="" width="96" height="96"> | [**jauge**](plugins/jauge) | Contexte utilisé, fenêtre 5 h, limite 7 jours, tokens du dernier tour. | `/plugin install jauge@maldonae-mods` |
| <img src="assets/plugins/pen/pen-icon.png" alt="" width="96" height="96"> | [**pen**](plugins/pen) | Bouton « Améliorer le prompt » : réécrit le brouillon en prompt clair et structuré, sans l'envoyer. | `/plugin install pen@maldonae-mods` |
| <img src="assets/plugins/relay/relay-icon.png" alt="" width="96" height="96"> | [**relay**](plugins/relay) | Fiche de reprise markdown et prompt prêt à coller dans une nouvelle session. | `/plugin install relay@maldonae-mods` |
| <img src="assets/plugins/qa-guardian/qa-guardian-icon.png" alt="" width="96" height="96"> | [**qa-guardian**](plugins/qa-guardian) | Avant chaque `git commit` de Claude : tests, lint, TODO, secrets, fichiers suspects ; bande verte, orange ou rouge, commit bloqué si secret ou test en échec. `/qa --report` écrit `qa-report.md`. | `/plugin install qa-guardian@maldonae-mods` |
| <img src="assets/plugins/refactor/refactor-icon.png" alt="" width="96" height="96"> | [**refactor**](plugins/refactor) | `/refactor <chemin>` : (pas encore testé) analyse, plan classé par priorité et risque, validé avant toute modification, puis une étape à la fois avec diff et tests ; nettoyages Knip confirmés un par un. `--plan-only` ne modifie rien. | `/plugin install refactor@maldonae-mods` |
| <img src="assets/plugins/token-ledger/token-ledger-icon.png" alt="" width="96" height="96"> | [**token-ledger**](plugins/token-ledger) | Tokens, coût estimé (équivalent API) et activité par session et par projet, dans une base SQLite locale : `/ledger`, `/ledger-history`, `/ledger-project`, `/ledger-activity`, `/ledger-prs`. Nécessite Node.js ≥ 22.18. | `/plugin install token-ledger@maldonae-mods` |

## Les skills

| | Skill | Ce qu'il fait | Installation |
|---|---|---|---|
| <img src="assets/plugins/motion-design/motion-design-icon.png" alt="" width="96" height="96"> | [**motion-design**](plugins/motion-design) | Vidéos motion design Remotion pour LinkedIn, Instagram, TikTok, YouTube… : musique originale générée par Tone.js (9 thèmes) et synchronisée au beat, thème visuel assorti, zones de sécurité par plateforme, export MP4 automatique. Nécessite Node.js et npm. | `/plugin install motion-design@maldonae-mods` |

Depuis un shell, remplacez `/plugin install` par `claude plugin install` (par exemple `claude plugin install pen@maldonae-mods`). Choisissez la portée **user** pour retrouver le mod dans toutes vos sessions.

Après l'installation, fermez la session Claude Code **et** VS Code, puis rouvrez-les ; si un mod n'apparaît toujours pas, redémarrez complètement le PC.

## Prérequis

- **Claude Code** en terminal, récent : ces plugins sont des *mods* (modules de hooks TypeScript chargés par Claude Code). Testés avec Claude Code **2.1.310** sous Windows 11.
- `git`, pour que Claude Code clone la marketplace. Dépôt public : aucun compte GitHub nécessaire. Sans clé SSH GitHub, si l'ajout échoue, définissez `CLAUDE_CODE_PLUGIN_PREFER_HTTPS=1`.
- **Aucune clé d'API, aucune variable d'environnement, aucun serveur MCP** : cap, pen, relay et refactor utilisent le modèle de votre session Claude Code.
- **Node.js** dans le `PATH`, pour token-ledger seulement (testé avec Node.js 24 et Claude Code 2.1.357 sous Windows 11) :
  - **Minimum pour fonctionner** : Node.js 22.18.0.
  - **Recommandé pour la sécurité** : 22.24.0, 24.24.0 ou 26.15.1, ou plus récent dans la même branche. Avec Node 26, n'utilisez pas de version antérieure à 26.15.1.
- Facultatif pour refactor : [Knip](https://knip.dev) dans le projet (`npm install -D knip`).

## Comportements à connaître

| Mod | Appels au modèle | Fichiers | Processus lancés | Stockage local du mod |
|---|---|---|---|---|
| cap | 1 appel Haiku par tour principal (demande + fin de réponse), seulement lorsque cap est activé avec `/cap` | aucun | aucun | état activé |
| fil | aucun | aucun | signal sonore en fin de tâche longue (`powershell` beep, `afplay` ou `paplay`) | état activé, progression des sessions ouvertes |
| jauge | aucun | aucun | aucun | non |
| pen | 1 appel Sonnet par clic sur le bouton | aucun | aucun | état activé |
| relay | 1 appel (copie de la conversation, sans outils) par relais confirmé | écrit `.claude/relay/relay-AAAA-MM-JJ-HHMM.md` dans le dossier courant, sans jamais écraser | aucun | seuil, état activé |
| qa-guardian | aucun | lit `package.json` ; écrit `qa-report.md` uniquement sur `/qa --report` ; ne lit jamais `.env`, `*.key`, `*.pem` | `git` (lecture : diff, status), scripts `test` et `lint` du projet via pnpm, yarn ou npm, avant chaque `git commit` lancé par Claude et sur `/qa` | non |
| refactor | aucun appel direct : `/refactor` soumet l'analyse puis chaque étape comme un message à votre session (tours ordinaires) | lit `package.json` et les fichiers modifiés (recherche de secrets) ; n'écrit rien lui-même | aucun (Claude lance `npx knip` et les tests par Bash) | non |
| token-ledger | aucun | lit les transcripts de `~/.claude/projects` ; écrit dans `~/.claude/token-ledger/` (base SQLite, journal, verrou), dont les accès hérités par d'autres comptes sont retirés (limites sous Windows dans son README) | `node` (CLI du mod), dont un processus détaché à la fermeture (import) et au démarrage (rattrapage) ; `git log` en lecture ; `icacls` sous Windows ; `gh`/`glab` seulement si vous l'activez | non (base séparée, conservée après désinstallation) |

- Les appels au modèle consomment votre quota Claude Code ; aucune donnée n'est envoyée ailleurs.
- Rien n'est jamais envoyé à votre place : cap et pen **remplissent** le champ, vous validez avec Entrée.
- Garde-fous anti-injection dans le code de cap, pen et relay : caractères invisibles retirés ; suggestions ou réécritures rejetées si elles ajoutent une URL, une adresse, un bloc encodé ou une action sensible absents du texte d'origine ; secrets reconnaissables masqués dans les fiches de relay. Détails dans le README de chaque mod.
- Pensez à ajouter `.claude/relay/` au `.gitignore` de vos projets si les fiches ne doivent pas être versionnées.

### Hooks utilisés

Chaque mod déclare un seul module, `hooks/hooks.json` → `hooks/register.tsx`, qui s'abonne aux événements de session de Claude Code :

- cap : `session.start`, `command.run`, `turn.start`, `turn.complete`, `ui.render` (bande au-dessus du prompt)
- fil : `session.start`, `session.end`, `command.run`, `prompt.submit`, `turn.start`, `turn.complete`, `tool.call`, `agent.spawn`, `ui.render` (bande et panneau)
- jauge : `session.start`, `command.run`, `session.measure`, `tool.call` (relecture après l'appel, sans le modifier), `turn.complete`, `ui.render`
- pen : `session.start`, `command.run`, `ui.render`
- relay : `session.start`, `command.run`, `session.measure`, `ui.render`
- qa-guardian : `session.start`, `command.run`, `tool.call` (Bash et PowerShell, sur `git commit` uniquement), `ui.render`
- refactor : `session.start`, `command.run`, `tool.call` (ses outils `mcp__refactor__plan` et `mcp__refactor__step` ; Edit, Write, NotebookEdit, Bash, PowerShell), `turn.start`, `turn.complete`, `ui.render` (bande et panneau)
- token-ledger : `session.start`, `session.end`, `command.run`

Deux mods peuvent bloquer un appel d'outil :

- qa-guardian : un `git commit` lancé par Claude, quand un secret ou un test en échec est détecté (désactivable avec `/qa off`) ;
- refactor : pendant un `/refactor` seulement, toute écriture avant validation du plan, hors du périmètre ou sur un fichier sensible, et `git commit` / `push` / `reset --hard`, les suppressions et les écritures par le shell ; `npx knip --fix` est refusé à tout moment.

Aucun mod ne modifie un appel d'outil.

## Mettre à jour

Les mods sont versionnés : vous recevez une nouvelle version quand son numéro change.

```
/plugin marketplace update maldonae-mods
```

ou, depuis un shell : `claude plugin update pen@maldonae-mods`. Pour la mise à jour automatique : `/plugin` → **Marketplaces** → **maldonae-mods** → **Enable auto-update**.

## Désinstaller

```
/plugin uninstall pen@maldonae-mods
```

Pour retirer la marketplace et tous ses mods : `/plugin marketplace remove maldonae-mods` (ou `claude plugin marketplace remove maldonae-mods`).

## Développement

```powershell
npm install            # Installe TypeScript et les types Node déclarés
npm run quality        # copies de guard.ts identiques, tests Node, claude plugin validate
npm run test:mods      # tests du harnais de chaque mod (claude plugin test)
```

Node.js `^22.18.0 || >=24.3.0` (champ `engines` de `package.json`) : les tests Node exécutent directement des fichiers `.mts`, ce qui suppose le retrait de types activé par défaut, et `test:node` utilise un motif glob. Version testée : v24.22.1 sous Windows 11 ; les autres versions et plateformes (Linux, macOS) ne sont pas vérifiées.

La vérification de types (par exemple `tsc -p plugins/pen`) nécessite aussi les types du moteur dans `plugins/pen/.claude-plugin/types/`.

### Vérification des types

`npm run quality` exécute `check:guard`, `test:node` et `validate`. Il ne lance pas de vérification TypeScript. L'exécution des tests Node ne remplace pas une vérification de types.

Les configurations TypeScript des plugins dépendent de fichiers locaux sous `.claude-plugin/types/`, non suivis par Git et non fournis par les dépendances déclarées du dépôt. Un `npm install` fournit TypeScript et les types Node déclarés, mais ne suffit donc pas à rendre ces configurations utilisables sur un clone neuf.

Les vérifications TypeScript sont actuellement effectuées dans l'environnement de développement, qui dispose de ces fichiers. La procédure pour obtenir les types du moteur dans un clone neuf reste à établir.

## Licence

[MIT](LICENSE) © 2026 Eric Maldonado, pour le code et les icônes. Aucun composant tiers n'est redistribué ; la provenance des visuels est détaillée dans [assets/README.md](assets/README.md).
