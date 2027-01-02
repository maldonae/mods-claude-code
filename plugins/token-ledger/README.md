<img src="icon.png" alt="" width="128" height="128">

# Token Ledger

Suivi de la consommation de Claude Code **par session et par projet** :

- tokens (entrée non cachée, écriture de cache 5 min et 1 h, lecture de cache, sortie) ;
- coût estimé (équivalent API, tarifs configurables) ;
- activité de Claude : code reviews, PR créées, corrections ;
- historique persistant dans une base SQLite locale, consultable à la demande.

```
Session a1b2c3d4… | 2026-01-15 | 1h30 | 20 tours | feat/demo
  Entrée (non cachée) : 1.0k
  Écriture cache      : 500.0k (5 min 400.0k, 1 h 100.0k)
  Lecture cache       : 12.0M
  Sortie              : 80.0k
  Moyenne             : 629.1k tok/tour
  Coût estimé         : $6.80 (référence Claude Code $7.00, écart -2.9 %)
  Modèles             : claude-opus-5-5 $6.80
  Sous-agents         : 2 (inclus : 1.2M, $0.70)
  Activité            : 1 review, 1 PR (#12), 1 correction
    00:20 review  skill code-review                                certain  $1.10
    00:35 fix     "fix(demo): exemple de correction"               probable $0.60
    00:50 pr      feat: exemple de PR                              certain  $0.40
```

> **Coût équivalent API estimé**, calculé avec les tarifs de votre fichier `pricing`.
> Ce n'est **pas** la facture d'un abonnement Pro/Max. Il ne correspond à une facturation réelle
> que pour l'usage facturé à l'API ou aux crédits d'usage. Cette mention figure dans toutes les sorties.

## Concept

| Élément | Rôle |
| --- | --- |
| `cli/token-ledger.mts` | CLI : import, rapports, export, recalcul (`reprice`), installation / désinstallation |
| `cli/hook.mts` | hook `SessionEnd` : import silencieux de la session qui se termine |
| `cli/launch.mts`, `cli/background.mts` | lanceur et processus d'arrière-plan : import à la fermeture, rattrapage au démarrage |
| `cli/statusline.mts` | statusline optionnelle : tokens/tour et coût de session en direct |
| `cli/lanceur.mjs` | lanceur stable, copié dans `~/.claude/token-ledger/` par `install` : `settings.json` ne contient aucun numéro de version |
| `hooks/register.tsx` | mod Claude Code : slash commands `/ledger*` et import en fin de session |
| `token-ledger.pricing.yaml` | tarifs par modèle (à vérifier) |
| `token-ledger.activity.yaml` | motifs de détection des reviews, PR et corrections |

Sources lues, **en lecture seule** :

1. les transcripts `~/.claude/projects/<projet>/<session>.jsonl` et ceux des sous-agents (`<session>/subagents/agent-*.jsonl` + `.meta.json`) ;
2. `git log` du projet (trailer `Co-Authored-By: Claude`, préfixes `fix:`) ;
3. optionnellement `gh` / `glab` pour l'état des PR (désactivé par défaut).

Aucune dépendance npm : Node ≥ 22.18 exécute le TypeScript directement et fournit `node:sqlite`.

## Installation

Prérequis : Node.js dans le `PATH`, sans clé d'API ni variable d'environnement.

- **Minimum pour fonctionner** : Node.js 22.18.0.
- **Recommandé pour la sécurité** : 22.24.0, 24.24.0 ou 26.15.1, ou plus récent dans la même branche. Avec Node 26, n'utilisez pas de version antérieure à 26.15.1.

Dans une session Claude Code (terminal) :

```
/plugin marketplace add maldonae/mods-claude-code
/plugin install token-ledger@maldonae-mods
```

Ou en une seule étape, avec Claude Code 2.1.275 ou plus récent :

```
/plugin install token-ledger --marketplace maldonae/mods-claude-code
```

Après l'installation, fermez la session Claude Code **et** VS Code, puis rouvrez-les ; si le mod n'apparaît toujours pas, redémarrez complètement le PC. Les commandes `/ledger*`, l'import à la fermeture et le rattrapage au démarrage fonctionnent alors sans autre réglage.

### Importer l'historique existant

La base est créée à la première commande `/ledger*` ou à la première fermeture de session. Au démarrage suivant, le rattrapage importe en arrière-plan **tout l'historique encore présent** dans `~/.claude/projects` (10 min au plus par démarrage). Pour l'éviter, désactivez `catch_up` (voir « Processus d'arrière-plan »).

Pour importer l'historique tout de suite, lancez la CLI. Son dossier est la valeur `installPath` de `token-ledger@maldonae-mods` dans :

```
claude plugin list --json
```

```
node "<installPath>/cli/token-ledger.mts" ingest --all
```

Dans la suite, `token-ledger` désigne `node "<installPath>/cli/token-ledger.mts"`. `<installPath>` contient le numéro de version : il change à chaque mise à jour du mod.

### Facultatif : statusline dans `settings.json`

```
token-ledger install --dry-run  # voir ce qui serait modifié, sans rien écrire
token-ledger install            # statusline, si aucune n'est définie
```

- Une **statusline personnelle n'est jamais écrasée** : `install` la laisse et affiche la commande à appeler depuis votre script.
- Le hook `SessionEnd` est **optionnel** (`--hook`) : avec le mod, l'import se fait déjà à la fermeture de la session. Les deux ensemble ne créent pas de doublon.
- `settings.json` pointe vers `~/.claude/token-ledger/lanceur.mjs`, dont le chemin ne change pas avec la version (voir « Mettre à jour »).
- `settings.json` est sauvegardé (copie datée) avant toute modification.

### Fichiers de configuration personnels

Les tarifs et les motifs livrés avec le mod suivent ses mises à jour. Pour les adapter, copiez `token-ledger.pricing.yaml` ou `token-ledger.activity.yaml` de `<installPath>` vers `~/.claude/token-ledger/` : **votre copie est prioritaire**, y compris après une mise à jour. Si le `checked_on` de votre copie des tarifs est plus ancien que celui du mod, `/ledger` et `token-ledger pricing` le signalent, sans rien remplacer.

### Mettre à jour

Dans Claude Code :

```
/plugin marketplace update maldonae-mods
```

puis, dans un terminal :

```
claude plugin update token-ledger@maldonae-mods
```

La nouvelle version est chargée à la prochaine session. Pour la mise à jour automatique, désactivée par défaut pour cette marketplace : `/plugin` → **Marketplaces** → **maldonae-mods** → **Enable auto-update**.

**Numéro de version** : il est déclaré dans `plugin.json` (et répété dans `package.json`), pas dans le catalogue de la marketplace. Il augmente **à chaque publication** : Claude Code garde la copie installée tant que ce numéro ne change pas. Correctif : `0.1.0` → `0.1.1` ; nouveauté ou changement de comportement : `0.1.x` → `0.2.0`.

**Conservé** : tout `~/.claude/token-ledger/` (base, journal, fichiers personnels) est hors du dossier du mod. La base passe d'elle-même au nouveau schéma quand c'est possible. Si une session restée sur l'ancienne version rencontre une base plus récente, elle demande de redémarrer Claude Code et ne modifie rien.

**Statusline** : rien à refaire. À chaque démarrage, si `install` a été lancé, le mod note le dossier de sa version dans `~/.claude/token-ledger/racine.json`, que le lanceur lit :

| État de `racine.json` | Statusline | Hook facultatif |
| --- | --- | --- |
| à jour | version actuelle | importe la session |
| périmé, ancien dossier encore présent | ancienne version, jusqu'au prochain démarrage | importe avec l'ancienne version |
| absent, illisible, ou dossier supprimé | vide, sans erreur | n'importe rien, une ligne dans le journal |

Dans tous ces cas, le démarrage suivant de Claude Code avec le mod corrige `racine.json`. Claude Code supprime le dossier d'une ancienne version au moins 14 jours après la mise à jour, jamais tant qu'il voit une session s'en servir ([documentation, « Cleanup of previous versions »](https://code.claude.com/docs/en/plugins/loading#cleanup-of-previous-versions), lue le 2026-12-23).

**Ancien chemin dans `settings.json`** (configuration écrite à la main avec un numéro de version, par exemple) : relancez `token-ledger install`. Il ne remplace que la commande, et seulement si elle est **exactement** `node "<dossier de token-ledger>/cli/statusline.mts"` (ou `hook.mts`), sans rien avant ni après ; `padding`, `timeout` et les autres hooks sont conservés. Toute autre commande est laissée telle quelle, et signalée.

### Désinstallation

```
/plugin uninstall token-ledger@maldonae-mods
```

Si vous aviez lancé `install`, retirez **d'abord** ses entrées :

```
token-ledger uninstall --dry-run  # voir ce qui serait retiré
token-ledger uninstall            # sauvegarde datée de settings.json, puis confirmation (o/N)
```

`uninstall` ne retire **que** les entrées de Token Ledger, quelle que soit la version qui les a posées : la statusline et le hook `SessionEnd` (le groupe est supprimé s'il ne contient plus rien, conservé s'il contient d'autres hooks). Une entrée **modifiée à la main** est laissée en place et signalée. `lanceur.mjs` et `racine.json` sont supprimés, sauf si une entrée laissée en place s'en sert ; un script personnel qui appelle le lanceur n'est pas détecté. `ledger.db`, l'historique, les fichiers YAML et les autres réglages ne sont pas touchés. Sans terminal interactif, `--yes` est requis pour écrire.

Si `settings.json` n'existait pas avant `install`, `uninstall` ne le supprime pas : il reste un fichier contenant `{}`, sans effet.

### Le mod (slash commands)

| Commande | Affiche |
| --- | --- |
| `/ledger [--subagents]` | session courante + coût total du projet |
| `/ledger-history [--sort cost\|date\|tokens] [--since 7d] [--limit N] [--all-projects]` | sessions |
| `/ledger-project` | coût de revient du projet |
| `/ledger-activity [--type review\|pr\|fix] [--since 7d] [--by-session] [--all-projects]` | activité |
| `/ledger-prs [--state open\|merged\|closed\|unknown] [--all-projects]` | PR |

Chaque commande importe d'abord la session courante (rapide : les fichiers inchangés sont ignorés).

`/ledger` affiche une ligne « Hors transcript : ~$X » quand Claude Code a laissé un relevé détaillé (`cost-state`) dans le transcript : c'est ce qu'il a compté en plus des requêtes du transcript. Ce montant est une estimation, **jamais ajoutée** au coût estimé ni aux totaux. Si la session a continué après le dernier relevé, la comparaison s'arrête à ce relevé et la ligne le précise ; sans relevé, la ligne n'apparaît pas.

### Hook SessionEnd à la main

```json
{
  "hooks": {
    "SessionEnd": [
      { "hooks": [{ "type": "command", "command": "node \"<dossier personnel>/.claude/token-ledger/lanceur.mjs\" hook", "timeout": 15 }] }
    ]
  }
}
```

`token-ledger install --hook` écrit cette entrée et crée le lanceur. Le hook lit `session_id` et `transcript_path` sur stdin, ne produit aucune sortie, s'arrête de lui-même après 10 s (`TOKEN_LEDGER_HOOK_TIMEOUT_MS`) et **renvoie toujours 0**. Il n'importe que le transcript (pas `git log`, pour rester rapide) : les commits sont lus au prochain `token-ledger ingest` manuel. Ses erreurs vont dans `~/.claude/token-ledger/token-ledger.log` (voir « Journal des échecs »). Le même script convient au hook `Stop` (à chaque tour) : l'import est incrémental et idempotent.

### Processus d'arrière-plan

Le mod lance deux tâches hors de Claude Code, chacune dans un processus Node **détaché** et sans fenêtre :

| Quand | Tâche |
| --- | --- |
| fermeture d'une session | import de cette session, 2 s après la fermeture (Claude Code écrit encore quelques lignes dans le transcript) |
| démarrage d'une session | **rattrapage** : import des sessions dont un transcript a changé depuis leur dernier import, ou dont l'import a été coupé |

- **Lancement** : `cli/launch.mts` démarre le processus sans shell (arguments en tableau), avec seulement le nom de la tâche et l'identifiant de session validé, puis rend la main avant la fin du budget de 1,5 s. C'est nécessaire : un lanceur coupé par Claude Code emporte aussi le processus détaché.
- **Durée** : 10 min au plus, puis le processus s'arrête et le journalise.
- **Réseau** : aucune connexion. `gh` et `glab` ne sont jamais lancés en arrière-plan, même avec `platform.enabled: true`.
- **Vie privée** : aucun contenu de transcript dans la ligne de commande ni dans le journal.
- **Sessions actives** : le rattrapage ignore la session courante et toute session dont un transcript a été écrit il y a **moins de 10 min**. C'est la durée maximale d'une commande Bash de Claude Code (une session active peut rester silencieuse jusque-là) et celle d'un import détaché (on ne double pas une session qui vient de fermer). Une session ignorée est reprise à un démarrage suivant.
- **Un seul rattrapage à la fois** : verrou SQLite sur `~/.claude/token-ledger/rattrapage.lock`, libéré par le système même si le processus est tué. Un second rattrapage s'arrête sans rien faire ni journaliser.
- **Journal** : une ligne par rattrapage dans `token-ledger.log`, plus une par import en échec.
- **Base absente** : le rattrapage n'importe rien. Dès qu'elle existe, il importe aussi les sessions jamais importées.

**Désactiver** : dans `~/.claude/token-ledger/token-ledger.activity.yaml` (ou le fichier du mod s'il n'y a pas de copie) :

```yaml
background:
  detached_import: false   # l'import de fermeture redevient attaché, limité au budget de 1,5 s
  catch_up: false          # pas de rattrapage
```

ou par variable d'environnement, prioritaire sur le fichier : `TOKEN_LEDGER_DETACHED_IMPORT=0` et `TOKEN_LEDGER_CATCH_UP=0`.

**Testé le 23/12/2026** : fermeture d'une session et suppression directe du terminal dans VS Code, import effectué 2,5 s après la fin, sans marqueur ni échec.

**Non testé** : fermeture d'une fenêtre Windows Terminal par la croix, fermeture réelle d'une très longue session, arrêt ou mise en veille de Windows, fermeture de la session Windows, macOS et Linux. Un import coupé dans ces cas devrait laisser son marqueur et être repris par un rattrapage suivant ; un arrêt pendant les 2 s d'attente ne laisse pas de marqueur, mais le rattrapage voit que le transcript a changé.

### Budget de fin de session

Claude Code borne le temps laissé aux hooks `SessionEnd`. Page officielle : [Hooks reference, section SessionEnd](https://code.claude.com/docs/en/hooks#sessionend) (lue le 2026-12-22).

| Règle | Texte de la page |
| --- | --- |
| Budget **partagé** par tous les hooks `SessionEnd` | « `SessionEnd`: hooks share a 1.5-second budget » (même page, section [Timeouts](https://code.claude.com/docs/en/hooks#timeouts)) ; « `SessionEnd` hooks of any type share a 1.5-second budget. » ([guide des hooks, Limitations](https://code.claude.com/docs/en/hooks-guide#limitations)) |
| 1,5 s par défaut | « SessionEnd hooks have a default timeout of 1.5 seconds. » |
| Un `timeout` dans `settings.json` relève le budget, jusqu'à 60 s | « The overall budget rises automatically to match the highest per-hook `timeout` in your settings files, up to 60 seconds. » Un hook sans `timeout` propre garde la valeur par défaut. |
| Le `timeout` d'un hook de plugin ne le relève pas | « Timeouts set on plugin-provided hooks don't raise the budget. » |
| Une variable le fixe explicitement | « `CLAUDE_CODE_SESSIONEND_HOOKS_TIMEOUT_MS`: set this environment variable in milliseconds to override the budget explicitly. » |

Pour les mods, les types fournis par Claude Code disent la même chose : une seule borne (1,5 s par défaut) couvre tous les hooks `session.end`. Le mod n'y fait donc tenir que le lanceur (voir ci-dessus).

**Si l'import attaché dépasse le budget** (import détaché désactivé), il est coupé (observé le 2026-12-22 sous Windows, Claude Code 2.1.355) :

- le processus Node est tué ; il ne peut rien journaliser lui-même ;
- la transaction en cours est annulée par SQLite à l'ouverture suivante de la base. Il y a **une transaction par transcript** : ceux déjà validés (session, puis sous-agents) restent en base, les autres manquent ;
- les calculs de fin (commits git, coût des revues et des PR) ne sont pas faits ;
- le marqueur `~/.claude/token-ledger/imports-en-cours/<session>.<pid>` reste en place. Le prochain `ingest` écrit **une** ligne « import interrompu » dans le journal et renomme le marqueur en `<session>.interrompu`. `/ledger` affiche alors un avertissement avec la commande à relancer, jusqu'à un réimport réussi de cette session (ou la disparition de son transcript). Le rattrapage réimporte la session coupée à un démarrage suivant, s'il est actif.

Mesures indicatives sur un gros transcript (environ 30 Mo et une centaine de sous-agents, copie et base temporaires) : 0,5 s si rien n'a changé, 0,7 à 0,9 s si seul le transcript principal a changé, 2,3 à 3,6 s pour tout importer. Ces durées supposent des fichiers **déjà lus une fois** depuis leur dernière modification.

**Première lecture d'un gros transcript modifié : jusqu'à 106 s** sur le poste de développement (Windows), sans aucun code de Token Ledger (simple `readFileSync`), y compris après l'ajout d'une seule ligne ; la lecture suivante prend 10 ms. L'attente croît avec la taille (3 Mo : 1,2 s ; 8 Mo : 22 s ; 30 Mo : 106 s) et n'existe pas pour un fichier aléatoire de même taille (30 ms) : ce n'est donc pas le disque. Cause probable, non prouvée : l'analyse du contenu par l'antivirus. C'est la raison de l'import détaché. Les commandes `/ledger*` importent d'abord la session courante et attendent jusqu'à **5 min** ; au-delà, elles affichent les chiffres du dernier import et le signalent.

### Journal des échecs

`~/.claude/token-ledger/token-ledger.log` reçoit les échecs d'import de la CLI (avec `--log-errors`, que le mod passe toujours) et du hook, avec l'identifiant de session et la cause. Si Node ne démarre pas, le mod écrit la ligne lui-même. **Aucun contenu de transcript n'y est écrit** : la cause se limite à un code système ou SQLite, à un nom d'erreur, ou au message d'une étape qui ne lit pas de transcript (tarifs, motifs, ouverture de la base), avec au besoin le nom du fichier ou des modèles sans tarif (jeu de caractères restreint, sinon `?`).

Sous Windows, il reçoit aussi les avertissements de droits (voir « Sécurité et vie privée »). Un avertissement est écrit une fois, puis de nouveau seulement si sa cause change, s'il revient après des droits corrects, ou s'il ne figure plus dans les derniers 64 Kio de `token-ledger.log` ni de `token-ledger.log.1`. Si l'écriture échoue, elle est retentée à l'ouverture suivante de la base. Le dernier est gardé dans `~/.claude/token-ledger/droits-avertis.txt` : même texte que dans le journal, sans contenu de transcript.

Au-delà de 1 Mo, la CLI et le hook renomment `token-ledger.log` en `token-ledger.log.1` à l'écriture suivante (le `.1` précédent est remplacé) et commencent un journal neuf : les erreurs d'import récentes restent lisibles. Limites connues :

- Deux processus qui franchissent le seuil en même temps peuvent écraser le `.1` qu'ils viennent de créer : tout son contenu est perdu, y compris les erreurs d'import récentes, pas seulement un ancien journal.
- Quand Node ne démarre pas, la ligne écrite par le mod lui-même ne suit pas cette rotation : au-delà de 1 Mo, elle remplace encore le contenu de `token-ledger.log`.
- Si le renommage échoue en permanence (par exemple si `token-ledger.log.1` est un dossier ou reste verrouillé), les lignes continuent de s'ajouter à `token-ledger.log`, qui grossit alors sans limite.

`ingest --session` renvoie le code **3** quand la session n'a pas encore de transcript. Ce n'est pas un échec : rien n'est journalisé et les commandes `/ledger*` affichent « Session pas encore enregistrée. »

### Statusline

```json
{ "statusLine": { "type": "command", "command": "node \"<dossier personnel>/.claude/token-ledger/lanceur.mjs\" statusline" } }
```

```
Récent 640k · 629.1k/tour · session $6.80 (Claude Code $7.00) · estimé
```

Les deux montants portent sur la **même session** :

- **`session $6.80`** : coût calculé par Token Ledger, à partir du transcript principal et de vos tarifs (`token-ledger.pricing.yaml`).
- **`(Claude Code $7.00)`** : coût estimé par **Claude Code lui-même**. C'est la valeur `cost.total_cost_usd` qu'il transmet à la statusline ; elle sert de référence pour vérifier le calcul, et ne s'y ajoute pas. La mention est absente si Claude Code n'envoie pas cette valeur.

`estimé` rappelle que ce sont deux estimations en équivalent API, **pas une facture**. Un écart est possible (voir « Écart possible avec l'estimation de Claude Code » plus bas). `référence Claude Code` a le même sens dans les rapports de session, où la valeur peut aussi venir du `cost-state` écrit par Claude Code dans le transcript.

La ligne est prévue pour un terminal de **80 colonnes** : `629.1k/tour` est la moyenne de tokens par tour.

Seules les lignes nouvelles du transcript sont lues à chaque rafraîchissement (compteurs dans `~/.claude/token-ledger/statusline/`). La valeur `cost.total_cost_usd` envoyée par Claude Code (en dollars) est **convertie en micro-dollars** à l'entrée, enregistrée comme référence et comparée au calcul dans `token-ledger session`. `≈` signale un coût approximatif, `+?` un modèle sans tarif.

## Commandes

```
token-ledger ingest [--all | --session <id> [--transcript <chemin>]] [--force] [--no-git] [--platform] [--quiet] [--log-errors] [--show-interrupted]
token-ledger session [<id ou préfixe> | --current] [--subagents]
token-ledger list [--project <chemin>] [--since <date|7d>] [--sort cost|date|tokens] [--limit N]
token-ledger project [<chemin>]
token-ledger activity [--project <chemin>] [--since <date|7d>] [--type review|pr|fix] [--by-session]
token-ledger prs [--project <chemin>] [--state open|merged|closed|unknown]
token-ledger export --format csv|json|md [--out <fichier>]
token-ledger pricing [--check]
token-ledger reprice [--since <date|7d>] [--dry-run] [--yes]
token-ledger install [--hook] [--dry-run] [--yes] [--settings <chemin>]
token-ledger uninstall [--dry-run] [--yes] [--settings <chemin>]
```

- `ingest` sans option importe tout, en sautant les transcripts inchangés (taille + date). `--force` réimporte tout (après un changement de motifs d'activité).
- `reprice` recalcule les coûts **à partir des tokens stockés**, requête par requête, avec le fichier de tarifs actuel (voir plus bas). Il affiche d'abord le nombre de requêtes concernées et l'effet sur le total, puis demande confirmation ; `--dry-run` n'écrit rien.
- `session` sans identifiant : la dernière session du projet du dossier courant.
- `project` sans chemin : le projet du dossier courant (un sous-dossier convient).

Exemple de `token-ledger project` :

```
Projet : demo (C:\projets\demo)
  12 sessions (+6 sous-agents) | 2026-01-05 → 2026-01-20
  Total $42.00 | entrée 5.0k | sortie 500.0k | cache écrit 3.0M | cache lu 70.0M
  Code reviews : 4 | PR créées : 3 (2 mergées, 1 ouverte, 0 fermée, 0 état inconnu) | Corrections : 5 | Commits Claude (git) : 14
  Coût moyen par PR : $6.00 | par review : $1.50 | par correction : $1.20 | corrections par PR : 1.7
```

Variables d'environnement : `TOKEN_LEDGER_DB` (base), `TOKEN_LEDGER_HOME` (dossier de travail, défaut `~/.claude/token-ledger`), `TOKEN_LEDGER_PRICING`, `TOKEN_LEDGER_ACTIVITY`, `TOKEN_LEDGER_PROJECTS_DIR`, `CLAUDE_CONFIG_DIR`.

## Mettre à jour les tarifs

Éditez `~/.claude/token-ledger/token-ledger.pricing.yaml` ($ par million de tokens) :

```yaml
checked_on: 2026-12-23   # jour où les tarifs ont été relevés
source: https://platform.claude.com/docs/en/about-claude/pricing
default_cache_ttl: 5m   # écritures de cache sans répartition 5 min / 1 h (5m ou 1h)
models:
  - model: claude-opus-5-5
    effective_from: 2026-09-22
    input: 4
    output: 20
    cache_write_5m: 5
    cache_write_1h: 8
    cache_read: 0.20
    fast: { input: 8, output: 40, cache_write_5m: 10, cache_write_1h: 16, cache_read: 0.40 }   # ou en bloc indenté
```

- `checked_on` (`AAAA-MM-JJ`) et `source`, facultatifs : jour du dernier relevé complet des tarifs et page consultée, affichés par `token-ledger pricing` (« non précisé » si `checked_on` manque). Ils ne changent aucun calcul.
- Dans le fichier livré, `effective_from` est la date de lancement du modèle, ou du changement de prix, d'après les [notes de version](https://platform.claude.com/docs/en/release-notes/overview). La mention « prix non cité » signale les modèles dont la note de lancement ne donne pas le prix.
- `effective_from` est **obligatoire** (`AAAA-MM-JJ`, jour **UTC**) ; une entrée sans date est refusée avec un message clair. Un changement de prix = **une nouvelle entrée** avec sa date ; chaque requête est tarifée au tarif en vigueur le **jour UTC de son horodatage**. Lancez ensuite `token-ledger reprice`.
- Requête **sans horodatage** : tarifée au jour (UTC) du début de la session et marquée **approximative** ; sans aucune date dans la session, coût **inconnu**. Jamais « le tarif le plus récent » par défaut.
- `default_cache_ttl` (`5m` par défaut) : tarif appliqué aux écritures de cache dont la répartition 5 min / 1 h est absente du transcript ; le coût est alors marqué **approximatif** (`≈`).
- `match` liste les ids reconnus ; un suffixe daté (`-20261001`) et `[1m]` sont acceptés automatiquement.
- `long_context` : tarif appliqué quand le prompt **d'une requête** dépasse `above_tokens` (ex. Haiku 5.5 au-delà de 100k).
- `fast` : tarif du mode rapide (`usage.speed = "fast"`). Les champs absents reprennent le tarif standard du **même** modèle. Or, selon la page officielle des tarifs, les multiplicateurs de cache s'appliquent **au prix rapide** (« Prompt caching multipliers […] apply on top of fast mode prices ») : indiquez donc aussi les trois tarifs de cache du mode rapide, ou utilisez `multiplier`.
- `multiplier` (dans `fast` ou `long_context`) : dérive les champs absents du tarif standard du même modèle, **en entiers** ; refusé si le résultat n'est pas exact au micro-dollar. Aucun multiplicateur n'est déduit d'un autre modèle.
- Un modèle sans tarif a un coût **inconnu**, jamais 0 : `token-ledger pricing --check` liste les modèles sans tarif **à la date de leurs requêtes**. Après correction : `token-ledger reprice`.

### Montants et arrondi

- Les **tokens** sont la source de vérité : chaque requête (message dédupliqué) est stockée avec ses compteurs, son modèle, son jour UTC et son mode (`requests`).
- Les tarifs sont lus en **décimal exact** (texte, 6 décimales au plus, sinon refus) et convertis en **micro-dollars par million de tokens** (entiers). Aucun flottant n'intervient dans un montant stocké.
- **Règle d'arrondi unique**, appliquée **une fois par requête** : `coût (µ$) = arrondi demi supérieur de Σ tokens × tarif (µ$/MTok) / 1 000 000`, numérateur calculé exactement (BigInt). Les totaux (session, modèle, événement, PR, projet) sont des sommes d'entiers.
- Tous les montants stockés sont des **entiers en micro-dollars** (colonnes `*_micro_usd`) ; l'affichage arrondit au cent (demi supérieur). Les moyennes (coût moyen par PR…) sont calculées à l'affichage et jamais stockées.
- La valeur de la statusline et le `cost-state` de Claude Code (en dollars) sont convertis en micro-dollars à l'ingestion, par leur écriture décimale.

## Configurer les motifs d'activité

`~/.claude/token-ledger/token-ledger.activity.yaml` : rubriques `pr_create`, `review`, `fix`, `git`, `platform` (voir les commentaires du fichier). Après modification : `token-ledger ingest --all --force`.

Un motif est un texte, insensible à la casse, ou une regex `/…/i`. En général, un texte est cherché n'importe où (sous-chaîne). Trois rubriques sont plus strictes : `slash_commands` (nom exact), `commit_prefixes` (début du sujet) et `pr_create.commands`.

**Motifs de `pr_create.commands`** : un texte n'est pas une sous-chaîne. Il doit reprendre la commande telle qu'elle est lancée, **depuis son premier mot** ; seule la suite (options, titre…) est libre. Une regex est cherchée dans toute la commande, sans le contenu des guillemets.

| Motif | `gh pr create --fill` | `gh -R org/depot pr create --fill` |
| --- | --- | --- |
| `gh pr create` | reconnue | reconnue |
| `pr create` | non reconnue | non reconnue |
| `gh -R org/depot pr create` | non reconnue | reconnue |
| `/\bgh\b.*\bpr create\b/i` | reconnue | reconnue |

L'option `-R` / `--repo` de `gh` et `glab` est ignorée par la comparaison. La regex est plus large : elle compte aussi `echo gh pr create`.

**Ignorer une PR** : ajoutez son URL complète dans `pr_create.ignore_urls`, puis lancez `token-ledger ingest --all --force`. Elle est retirée de la base, même si le transcript de sa session a disparu, et ne revient pas aux imports suivants.

```yaml
pr_create:
  ignore_urls:
    - https://github.com/org/depot/pull/3
```

## Comment les événements sont détectés

Chaque événement a une **confiance** : `certain` (vu dans un appel d'outil ou une API) ou `probable` (déduit d'un motif de message ou d'un trailer).

| Événement | Signal | Confiance |
| --- | --- | --- |
| **PR créée** | appel Bash ou PowerShell `gh pr create` / `glab mr create` ou leur alias `new` (motifs configurables) dont le résultat n'est pas en erreur ; numéro et URL lus dans `toolUseResult.gitOperation.pr` ou dans la sortie. Une création échouée (erreur, « already exists »…) n'est pas comptée, ni une commande qui ne fait que citer `gh pr create` (recherche, message de commit) ou l'appelle avec `--help`, `--dry-run` ou `--web`. Un `gitOperation.pr` « created » ne compte que si la commande est reconnue : Claude Code l'envoie aussi pour une simple recherche. | certain ; probable sans numéro ni URL |
| **Code review** | outil `Skill` (`code-review`…), outil `Agent`/`Task` dont le type ou la description correspond, slash command `/code-review`, `gh pr review`/`gh pr comment` réussis. Une seule revue par tour (`/code-review` puis son Skill = 1). | certain |
| **Correction** | commit réussi (sha lu dans `gitOperation.commit`, `[branche sha]` ou `git log --oneline`) dont le sujet commence par `fix`, `hotfix`, `bugfix`, **ou** commit fait après une revue ou après un échec de tests/CI dans la même session ; commits git portant le trailer Claude et un préfixe `fix` absents des transcripts. | probable |
| **PR mergée** | `gitOperation.pr` « merged » (ex. `gh pr merge`), ou l'état lu par `gh`/`glab` si la plateforme est activée. | certain |

**Attribution des coûts** (approximative) : un événement reçoit les tokens et le coût consommés dans sa session **depuis l'événement précédent** (ou le début de la session). Les sous-agents de revue (méta `name`/`agentType`/`description` correspondant aux motifs) versent leur coût à la dernière revue de la session parente qui précède leur démarrage. Le coût d'une PR est la somme des coûts des événements liés : même numéro de PR, ou même branche (hors `main`/`master`).

**Écarts de schéma conservés** (par rapport aux tables décrites dans la spécification) :

| Écart | Justification |
| --- | --- |
| `pull_requests` a pour clé `(project_id, ref)` et non `(project_id, number)` | une PR créée dont le numéro n'apparaît pas dans la sortie (`gh pr create` sans URL) doit pouvoir être enregistrée ; `ref` vaut `pr:#N`, `pr:<url>` ou `pr:<session>:<outil>`. `number` reste une colonne. |
| `usage_by_model` : colonnes `cache_write_unknown_ttl`, `requests`, `approx_requests` | écritures de cache sans répartition (tarifées à `default_cache_ttl`), nombre de requêtes et de requêtes au coût approximatif. Ces totaux sont **recalculés depuis `requests`**. |
| table annexe `requests` (une ligne par requête : compteurs, modèle, jour UTC, mode, coût) | `reprice` doit réappliquer le tarif du **jour de chaque requête** avec **l'arrondi par requête** ; des totaux agrégés ne le permettraient pas (ni le seuil long contexte ni le mode rapide, jugés par requête). Aucun contenu n'y est stocké. |
| `pricing` : colonne `variant` (`standard`, `fast`, `long_context`) et `above_tokens`, montants `*_per_mtok_micro_usd` | trace des tarifs effectivement chargés, en entiers. |
| `activity_events` : `own_tokens`, `own_cost_micro_usd`, `own_cost_approx`, `cost_approx`, `req_seq`, `branch`, `pr_number`, `commit_sha` | coût propre (avant ajout des sous-agents de revue), position dans la suite des requêtes (pour `reprice`), liens avec les PR et commits. |
| `sessions` : `client_cost_micro_usd`, `undated_requests`, `git_branch`, `agent_*`, `unknown_models`, `warnings`, `file_*`, `ingested_at` | référence `cost-state` de Claude Code, requêtes sans horodatage, rattachement git, méta des sous-agents, import incrémental. |
| table annexe `client_usage` (session, modèle, entrée, sortie, cache écrit 5 min / 1 h, cache lu, coût ; `req_seq` et `as_of` : moment du relevé) | détail du dernier `cost-state` de Claude Code, pour mesurer les appels hors transcript par poste. Conservé même quand le transcript disparaît. |
| tables annexes `meta`, `session_commits`, `git_commits`, `statusline_costs` | version du schéma, commits vus dans les transcripts (anti-doublon git), commits lus par `git log`, dernière valeur de la statusline (conservée entre deux imports). |

Le schéma est versionné (`meta.schema_version` = 3). Une base en version 2 est mise à niveau à l'ouverture, sans perte (ajout de `client_usage`) ; une base plus ancienne est refusée avec un message (renommez-la puis relancez `token-ledger ingest --all`).

**Rattachement git** : un commit absent des transcripts est rattaché à la session du projet qui contient son horodatage d'auteur (± `session_window_minutes`), de préférence de même branche. Un commit déjà vu dans un transcript (même sha) ou réécrit par un rebase (même sujet, même heure ± fenêtre) n'est pas compté deux fois.

## Sécurité et vie privée

- Lecture seule des transcripts et du dépôt git (`git log` sans shell, arguments en tableau).
- `git`, `gh`, `glab` et `icacls` sont lancés par leur **chemin absolu**, trouvé dans le `PATH`. Le dossier courant, les chemins relatifs et `node_modules` sont ignorés : un faux `git.exe` placé dans un projet n'est pas exécuté. Programme introuvable : un message le dit, et l'import des sessions continue. `whoami` (Windows) est pris directement dans `System32` : Git Bash en place un autre, incompatible, dans le `PATH`.
- Seuls des **compteurs et métadonnées** sont stockés : ids, dates, modèles, tokens, coûts, types d'événements, références (n° de PR, sha, branche), titres tronqués à 150 caractères avec masquage des secrets évidents (clés `sk-…`, `ghp_…`, JWT, `password=…`, identifiants dans une URL). **Jamais** le contenu des prompts, réponses ou fichiers.
- **Unix / macOS** : base `~/.claude/token-ledger/ledger.db` et ses fichiers `-journal`/`-wal`/`-shm` en `600`, dossier en `700`.
- **Windows** (`chmod` n'y a pas d'effet réel) : à chaque ouverture de la base, `icacls` est lancé **sans shell** (arguments en tableau) sur le dossier `token-ledger` : héritage retiré (`/inheritance:r`) et contrôle total accordé au **seul utilisateur courant** (`/grant:r *<SID>:(OI)(CI)F`), puis l'ACL est **relue avec `icacls /save`** pour vérifier que l'héritage est coupé, qu'elle ne contient plus que cet utilisateur et qu'il a au moins le droit « Modification » (lire, écrire, supprimer), transmis aux fichiers du dossier. Si c'est déjà le cas, rien n'est modifié ; sinon, le contrôle total est accordé. Une base placée dans ce dossier hérite de ses droits. Les droits sont accordés et comparés par **SID** (celui de l'utilisateur est donné par `whoami /user`), et non par nom, sauf si `whoami` échoue (le nom vient alors de `USERNAME` et `USERDOMAIN`, et un avertissement est écrit) : un accent dans un nom ou un chemin ne gêne pas. `icacls /save` écrit un petit fichier `acl-….tmp` dans le dossier `token-ledger`, supprimé aussitôt.
  - **Garanti** quand la vérification réussit : le dossier et tous les fichiers qu'il contient (base, `-journal`, `-wal`, `-shm`, journal d'erreurs, cache de la statusline, copies des YAML), tant qu'ils n'ont pas de droits ajoutés à la main, ne sont accessibles qu'à l'utilisateur ; les accès hérités de `SYSTEM`, d'`Administrateurs` et des autres comptes sont retirés.
  - **Non garanti** : un administrateur peut toujours reprendre la propriété du dossier ; un logiciel de sauvegarde qui s'exécute en `SYSTEM` ne pourra plus lire la base ; si `TOKEN_LEDGER_DB` pointe **hors** du dossier `token-ledger`, seul le fichier de la base est restreint (pas ses `-journal`/`-wal`, créés plus tard) et un avertissement est journalisé ; son héritage est coupé, donc un partage du dossier parent, même volontaire, ne s'applique pas à la base ; si `icacls` ne peut pas modifier les droits, ils restent inchangés ; si les droits ou le SID de l'utilisateur ne peuvent pas être lus, le dossier est restreint quand même, sans vérification ; si la vérification ne passe pas, les accès hérités sont déjà retirés, mais les entrées explicites d'autres comptes restent. Dans tous ces cas d'échec, un avertissement est écrit dans `token-ledger.log` et la base est utilisée quand même.
- **Aucun appel réseau par défaut**, aucune télémétrie (voir « Accès réseau »).
- Identifiants de session validés (`[A-Za-z0-9_-]`), branches et URLs filtrées, requêtes SQL paramétrées, export CSV protégé contre l'injection de formules.
- Les slash commands n'acceptent qu'une liste blanche d'options.

### Accès réseau

Token Ledger n'ouvre lui-même aucune connexion, y compris pour les tarifs, lus dans un fichier local. Une seule option, **désactivée par défaut**, passe par le réseau : l'état des PR, demandé aux programmes `gh` ou `glab` installés sur votre poste.

| Hôte | Programme | Commande lancée |
| --- | --- | --- |
| `api.github.com` | `gh` | `gh pr view <n°> --json state,mergedAt,reviews` |
| `gitlab.com` | `glab` | `glab mr view <n°> --output json` |

- **Quand** : avec `ingest --platform` ou, si `platform.enabled: true`, à chaque `ingest` et à chaque commande `/ledger*`. Jamais dans l'import détaché, le rattrapage ni le hook `SessionEnd`. Exception : avec `platform.enabled: true`, si l'import détaché est désactivé ou n'a pas pu démarrer, l'import attaché à la fermeture lance aussi `gh` ou `glab`.
- **Ce qui part** : le numéro de la PR et le dépôt, que `gh` ou `glab` déduit du dossier du projet, avec votre propre authentification. Token Ledger ne leur transmet ni transcript, ni coût, ni tokens.
- **Désactiver** : laissez `platform.enabled: false` dans `token-ledger.activity.yaml` et n'utilisez pas `--platform`.
- Ces hôtes sont déclarés dans `plugin.json` (`network.hosts`), à titre d'information : la déclaration n'autorise ni ne bloque rien. Avec GitHub Enterprise ou un GitLab auto-hébergé, l'hôte joint est celui de votre dépôt et n'y figure pas.

## Limites

### Ce qui n'est pas testé

- **Seul Windows 11 est testé** (Node.js 24). macOS et Linux ne le sont pas : le code les prévoit, mais rien n'y a été vérifié.
- **`install` et `uninstall`** : l'invite de confirmation (o/N) n'a pas été testée au clavier, seulement avec un terminal simulé et des réponses négatives. Le cas d'un `settings.json` verrouillé par un autre programme n'est pas testé non plus (la lecture seule l'est). Rien n'a été vérifié sur macOS et Linux.
- **`gh` et `glab` n'ont jamais été appelés pour de vrai** : seule la lecture de réponses simulées est testée. L'état des PR lu par ces outils est donc à vérifier ; cette option est désactivée par défaut.
- **Dépôt dont la configuration git est piégée : non couvert.** Token Ledger lance le vrai `git` (voir « Sécurité et vie privée »), mais `git` lit le `.git/config` du projet, qui peut désigner d'autres programmes. Deux cas sont bloqués : la vérification des signatures (`log.showSignature`, `gpg.program`) et le téléchargement d'objets absents dans un clone partiel (`core.sshCommand`), ce dernier seulement si votre version de `git` reconnaît `GIT_NO_LAZY_FETCH` (testé avec la 2.56). D'autres réglages n'ont pas été étudiés. `git` est lancé à chaque import, y compris **automatiquement** à la fermeture d'une session et au rattrapage du démarrage ; `--no-git` ne vaut que pour un `ingest` lancé à la main. Pour un projet reçu tout fait (archive, dossier copié), vérifiez son `.git/config` avant d'y ouvrir une session avec le mod actif.

### Tarifs et coûts

- **Tarifs relevés le 23 décembre 2026** sur la [page officielle](https://platform.claude.com/docs/en/about-claude/pricing). Ils ne se mettent pas à jour seuls. Les dates `effective_from` viennent des notes de version ; pour les modèles marqués « prix non cité » dans le fichier, la date est documentée, mais pas que le prix valait déjà ce jour-là.
- **Coût estimé au tarif API**, pas facturé sur un abonnement Pro/Max ; il dépend de l'exactitude de votre fichier de tarifs.
- **Hors modificateurs de tarification** : ne sont pas gérés la tarification par lots (Batch API, −50 % sur l'entrée et la sortie), les remises négociées et les outils serveur facturés à part, dont la recherche web (ci-dessous).
- **Recherches web non chiffrées** : elles sont facturées 10 $ pour 1 000 recherches, en plus des tokens. Token Ledger ne les compte pas et ne les ajoute pas au coût.
- **Résidence des données aux États-Unis non détectée** : avec `inference_geo: "us"`, tous les tokens sont facturés ×1,1 (Claude 4.6 et suivants). Token Ledger ne lit pas ce champ, pourtant présent dans les transcripts, et applique toujours le tarif standard : le coût est alors sous-estimé.
- **Appels hors transcript** : le transcript ne contient pas tous les appels que Claude Code compte, par exemple les récapitulatifs d'absence, les suggestions après une réponse ou la compaction d'inactivité. Token Ledger ne les ajoute pas au coût estimé ; `/ledger` les affiche à part quand un relevé existe. Écart cumulé mesuré pendant le développement : environ −2,5 % avec l'estimation de Claude Code (sous-agents inclus), elle-même calculée localement et différente d'une facture.
- **Écart plus grand possible, non expliqué** : −8,15 % sur une session (19,27 $ calculés, 20,98 $ selon Claude Code). Des appels absents du transcript sont probables, mais la cause n'est pas démontrée et ne peut plus l'être : le transcript a disparu.
- **Détail perdu** : le détail par poste n'est enregistré que si le transcript existe encore à l'import. Une session dont seul le total de référence avait été conservé garde ce total, mais son détail n'est **plus récupérable**.
- **Coût approximatif** (`≈`) quand la répartition 5 min / 1 h du cache manque (tarif `default_cache_ttl`) ou qu'une requête n'a pas d'horodatage (tarif du jour de début de session).
- `reprice` reclasse une requête en long contexte selon le **seuil actuel** (`above_tokens`), calculé sur ses compteurs stockés ; les jours sont des jours **UTC** : une requête faite à 0 h 30 à Paris en hiver (23 h 30 UTC la veille) prend le tarif en vigueur la veille.
- **Écart possible avec l'estimation de Claude Code** (observé : 0 à 4 % de moins) : appels annexes absents du transcript (titres, classifieurs, outils serveur…), arrondis, tarifs différents.

### Détection et format

- **Format des transcripts non garanti** : il est interne à Claude Code et peut évoluer. Le parseur est défensif (champs absents = 0, lignes invalides ignorées et comptées), mais un changement de schéma peut fausser les chiffres : revalidez après une mise à jour majeure.
- **Faux négatifs** si les commits n'ont pas de trailer Claude ni de préfixe `fix`, ou si une PR est créée hors Claude (elle n'apparaît pas).
- « **Correction** » est une classification approximative (un commit `docs:` après une revue compte comme correction).
- L'**attribution des coûts** aux événements est approximative (tokens entre deux événements).
- Sans plateforme activée, l'état d'une PR est « inconnu » tant qu'aucun merge n'a été vu dans un transcript.
- Un projet renommé ou déplacé apparaît comme un nouveau projet (identifié par son chemin).
- `git log` ne donne la branche que des commits en tête de branche ; le rattachement se fait alors par horodatage seul.

### Défauts connus de la version 0.1.4

Repérés en relecture, pas encore corrigés.

**Droits Windows**

- **Accès explicites non retirés** : seuls les accès hérités le sont. Si `SYSTEM`, `Administrateurs` ou un autre compte a une entrée explicite sur le dossier, elle reste en place et un avertissement est écrit dans `token-ledger.log`. Une entrée de refus déclenche aussi cet avertissement, alors qu'elle ne donne aucun accès.
- **Nom accentué** : un accent ne provoque plus de faux avertissement, car les comptes sont comparés par SID. Vérifié avec un vrai dossier accentué, mais pas avec un vrai compte Windows accentué.
- **Compte affiché par son SID** : l'avertissement dit seulement ce qui ne va pas (accès en trop, héritage non coupé, droits de l'utilisateur insuffisants), et désigne les autres comptes par leur SID (`S-1-5-21-…`), sauf quelques comptes connus comme `SYSTEM` ou `Administrators`. Pour voir les noms : `icacls <dossier>`.
- **Fichier `acl-….tmp` oublié** : si le processus est tué pendant la lecture des droits, ce fichier peut rester dans le dossier `token-ledger`. Il ne contient que le nom du dossier (ou de la base) et ses droits ; vous pouvez le supprimer.
- **Fichier `/save` falsifiable** : un compte qui peut déjà écrire dans le dossier `token-ledger` pourrait falsifier le fichier `/save` qui y est écrit. Cela peut faire croire à des droits corrects et laisser le dossier sans restriction, sans avertissement. L'avertissement n'est pas une frontière de sécurité.
- **Accès ajouté directement sur un fichier** : pour `ledger.db` et les fichiers dont le nom commence pareil (`-wal`, copies `.bak`), il est signalé dans `token-ledger.log`, mais pas retiré. Une copie déplacée depuis un dossier partagé garde ses anciens accès : elle est signalée aussi. Pour revenir aux droits du dossier : `icacls <fichier> /reset`. Les autres fichiers du dossier (journal, réglages) ne sont pas relus.

**PR et commits**

- **Fusion manquée** : si la session qui fusionne une PR est importée avant celle qui l'a créée, l'état reste « inconnu ». `token-ledger ingest --all --force` le corrige en général.
- **PR de même numéro dans deux dépôts** : créées depuis le même dossier de projet, elles sont confondues ; la dernière importée remplace l'autre.
- **Plusieurs commits dans une même commande** : seul le premier est lu. Une correction faite dans le second n'est comptée que si elle est retrouvée dans git (`token-ledger ingest`).
- **PR créée par un script** : si la commande lancée ne contient pas elle-même `gh pr create` (`./publier.sh`, `node publier.mjs`), la PR n'est pas comptée, même si Claude Code la signale.
- **« Commits Claude (git) » surestimé** après un `git commit --amend`, un rebase ou la suppression d'une branche : les anciens commits restent comptés.
- **Plusieurs PR créées par une même commande** : seule la première est comptée. Si l'une d'elles existait déjà (message « already exists »), la PR créée est comptée quand son URL est la seule autre à occuper une ligne entière, ou quand Claude Code la signale ; sinon, aucune ne l'est.

**Lecture des commandes**

Token Ledger analyse le texte des commandes de façon approchée. Une création de PR est **manquée** quand elle est :

- lancée par un programme que le mod ne suit pas : `xargs gh pr create`, `ssh serveur "gh pr create"`, `wsl gh pr create` ;
- écrite dans une variable exécutée ensuite (`CMD="gh pr create"; $CMD`).

Une regex dans `pr_create.commands` couvre `xargs` et `wsl` : voir « Configurer les motifs d'activité ».

Le sujet d'un commit n'est pas lu quand le message vient d'un fichier écrit par une autre commande, ou de l'éditeur. La correction est alors comptée seulement si elle suit une revue ou un test en échec.

**Coûts**

- **Mode rapide sans tarif dédié** : si le modèle n'a pas de bloc `fast` dans le fichier de tarifs, la requête est comptée au tarif standard, sans avertissement. Le coût peut être sous-estimé.
- **Coût d'une revue « inconnu »** quand l'un de ses sous-agents s'est arrêté avant toute réponse facturée ; la PR liée et la moyenne par revue le sont aussi.
- **Coût moyen par PR et tableau « Par jour » de `/ledger-project`** : les coûts inconnus y sont ignorés sans être signalés, le montant affiché peut donc être trop bas.
- **Statusline différente de `/ledger`** : elle garde le premier relevé de chaque message (parfois partiel) et compte les lignes recopiées d'une session reprise. `/ledger` fait référence.

**Imports**

- **`ingest --all` interrompu** : les transcripts déjà lus sont gardés, mais les commits git et le coût des PR ne sont pas calculés, et relancer la commande ne suffit pas. Utilisez `token-ledger ingest --all --force`.
- **Fausse PR déjà enregistrée** : elle n'est retirée que par `token-ledger ingest --all --force`, quand tous les transcripts du projet sont relus. Si l'un d'eux a disparu, une PR dont l'état est connu est gardée. Tant qu'elle reste, son événement compte 0 token et 0 $ une fois sa session réimportée.
- **`platform.enabled: true` avec beaucoup de PR** : `gh` ou `glab` est appelé pour chaque PR numérotée, l'une après l'autre, y compris celles déjà fusionnées. Les commandes `/ledger*` peuvent devenir lentes.

## Tests

```powershell
pnpm test          # unitaires, intégration (fixtures anonymisées), scripts, performance, isolation
pnpm test:mod      # slash commands du mod (claude plugin test)
pnpm typecheck
pnpm fixtures      # régénère tests/fixtures/projects (déterministe)
```

Les tests n'écrivent que dans des dossiers temporaires (les fixtures sont copiées avant d'être modifiées). `tests/isolation.node.mts` le prouve : il relance toute la suite avec un dossier personnel factice et sans variable `TOKEN_LEDGER_*` ni `CLAUDE_CONFIG_DIR`, puis vérifie que ce dossier est resté vide, que le dossier du mod est inchangé et que le vrai `~/.claude/token-ledger` n'a été ni créé ni modifié.
