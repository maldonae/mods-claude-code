# motion-design

Skill Claude Code qui transforme un brief en **vidéo motion design prête à publier**, avec [Remotion](https://www.remotion.dev) : LinkedIn, Instagram, Facebook, X, TikTok, YouTube ou site web.

La musique est **générée par synthèse** ([Tone.js](https://tonejs.github.io), rendu hors ligne dans Node) et sert de grille à toute la timeline : chaque scène, transition, flash ou zoom tombe sur un temps musical.

## Installation

```
/plugin marketplace add maldonae/mods-claude-code
/plugin install motion-design@maldonae-mods
```

Puis, dans une session : « Crée-moi une vidéo pour annoncer mon événement » (ou invoquez le skill `motion-design`).

## Ce que fait le skill

1. **Pose d'abord 3 questions** : plateforme de diffusion, thème musical, thème visuel assorti. Rien n'est généré avant.
2. **Propose une direction artistique** et un storyboard découpé en beats (pas en secondes).
3. **Génère un projet Remotion** (React + TypeScript) dont tout se règle dans `src/config/video.config.ts` : textes, couleurs, logo, BPM, scènes, accents musicaux.
4. **Compose et exporte la bande-son** en WAV (`npm run generate:audio`), avec contrôle de synchro audio/vidéo à ±1 frame.
5. **Vérifie** (TypeScript) puis **exporte le MP4** (`npm run render`), nommé d'après le thème.

### Thèmes musicaux

`aventure` · `noel` · `halloween` · `festif` · `futuriste` · `techno` · `classique` · `espace` · `jeux-video`. Toutes les mélodies sont originales (aucun chant traditionnel, thème de film ou de jeu).

### Thème visuel assorti

- `off` : identité de votre marque ;
- `decor` : fond animé du thème (neige, confettis, étoiles…), couleurs et polices de la marque conservées ;
- `full` : palette, police de titre et décor du thème (à éviter si une charte graphique est imposée).

### Zones de sécurité

Formats et marges par plateforme (4:5, 1:1, 9:16, 16:9) pour que textes, logo et CTA restent lisibles sous l'interface des applications mobiles.

## Prérequis

- **Node.js** 22 ou plus récent et **npm**.
- Une connexion internet au premier lancement : `npm install`, polices Google Fonts, et téléchargement automatique par Remotion d'un Chrome sans interface pour le rendu.
- **Aucune clé d'API, aucune variable d'environnement, aucun serveur MCP.**

## Comportement à connaître

| | |
|---|---|
| Fichiers créés | un dossier de projet Remotion dans le répertoire courant (sources, `public/audio/generated-soundtrack.wav`, `out/*.mp4`) |
| Commandes lancées | `npm install`, `npm run generate:audio`, `npx tsc --noEmit`, `npm run render` (jamais `npm run dev` en mode bloquant) |
| Appels réseau | uniquement ceux de npm, Google Fonts et Remotion ; aucune donnée envoyée ailleurs |
| Droits | musique 100 % générée ; le skill demande de confirmer les droits sur les images, polices et logos fournis |

## Contenu

```
skills/motion-design/
├── SKILL.md                  ← workflow, règles de synchro, plateformes
├── references/video-presets.md
└── assets/                   ← fichiers copiés dans chaque projet généré
    ├── brand-template.json
    ├── scripts/render.ts
    └── src/
        ├── audio/themes.ts, composition.ts
        ├── visual/themes.ts
        └── components/ThemedBackground.tsx, fonts.ts
```

## Licence

MIT, voir [LICENSE](LICENSE).
