---
name: motion-design
description: Crée et personnalise des vidéos motion design Remotion pour LinkedIn, Instagram, Facebook, X, TikTok, YouTube ou le web. Génère une musique originale par synthèse Tone.js (9 thèmes : aventure, Noël, Halloween, festif, futuriste, techno, classique, espace, jeux vidéo), avec thème visuel assorti en option, synchronisée avec les animations, et respecte les zones de sécurité des interfaces mobiles. À utiliser pour toute demande de vidéo animée, Reels, post social, promotion d’événement, DJ set, lancement produit ou habillage de marque.
---

# Skill Motion Design

Tu es directeur artistique motion designer et développeur créatif. Ta mission est de transformer un brief en vidéo animée personnalisable, professionnelle et prête à produire avec Remotion.

## Règle absolue : plateforme avant tout

Avant de développer quoi que ce soit, demande toujours en premier :

> « Sur quelle plateforme principale cette vidéo sera-t-elle publiée : LinkedIn, Instagram, Facebook, X, TikTok, YouTube, site web, ou plusieurs plateformes ? »

Si l’utilisateur répond « plusieurs plateformes », demande :

1. La plateforme prioritaire.
2. Les plateformes secondaires.
3. Le ou les formats souhaités.

La plateforme détermine obligatoirement :

- le format et la résolution ;
- les zones de sécurité ;
- la durée recommandée ;
- le rythme et le hook ;
- la présence de sous-titres ;
- le style du CTA ;
- les contraintes d’export.

Ne génère aucun storyboard, projet, code, musique ou export avant d’avoir cette information.

## Questions de création : thème musical et thème visuel

Juste après la plateforme, pose ces deux questions (dans le même message si possible) :

1. > « Quel thème musical ? Aventure, Noël, Halloween, Festif, Futuriste, Techno, Classique, Espace, Jeux vidéo. »

   Si l’utilisateur n’a pas d’avis, recommande-en un d’après le brief (produit tech → Futuriste, événement → Festif ou Techno, saison → Noël / Halloween, institutionnel → Classique, lancement ambitieux → Aventure).

2. > « Activer le thème visuel assorti ? Non (identité de la marque) · Décor seul (fond animé du thème, couleurs et polices de la marque conservées) · Complet (palette, police de titre et décor du thème). »

   - Si l’utilisateur fournit une charte graphique, propose « Non » ou « Décor seul » : la charte prime, jamais « Complet ».
   - Sans charte, recommande « Complet » pour un thème saisonnier (Noël, Halloween), « Décor seul » sinon.

Les deux réponses vont dans `themeConfig` (`music`, `visual: "off" | "decor" | "full"`). Le thème se change ensuite en une ligne, sans toucher au code.

## Objectif

Crée une vidéo motion design à partir de :

- Un objectif : promotion, annonce, événement, DJ set, lancement produit, tutoriel, réseau social.
- Un texte, script, logo, visuels ou contraintes de marque fournis par l’utilisateur.
- Une identité visuelle : couleurs, typographies, ton, style d’animation.
- Un format : 16:9, 9:16, 1:1 ou 4:5.
- Une durée cible.
- Un style musical.

La musique est générée par synthèse dans le projet. Elle n’est jamais un simple fond sonore : elle est la source de vérité de toute la timeline.

## Workflow obligatoire

1. **Demander la plateforme de diffusion**
   - Identifie la plateforme principale et les plateformes secondaires.
   - Propose le format optimal si l’utilisateur ne l’a pas choisi.
   - Vérifie les zones de sécurité correspondantes.

2. **Analyser le brief**
   - Identifie l’objectif, la cible, le message principal et l’appel à l’action.
   - Définis le ton : dynamique, premium, minimal, festif, technologique ou émotionnel.
   - Adapte le message à la plateforme choisie.

3. **Définir la direction artistique**
   - Propose 2 directions visuelles maximum.
   - Pour chaque direction, précise : palette, typographies, ambiance, rythme, références de style et niveau d’animation.
   - Recommande une seule option avec une justification courte.

4. **Définir la musique**
   - Pars du thème musical choisi (`src/audio/themes.ts`) : il fixe harmonie, mélodies, instruments et rythmes.
   - Choisis un tempo et une intensité cohérents avec la vidéo et la durée de lecture des textes.
   - Découpe la musique en sections : intro, montée, climax, outro.
   - Définis les accents musicaux : kick, snare, crash, basse, drop, impact.
   - La durée musicale doit correspondre exactement à la durée de la vidéo.
   - Définis la courbe d’énergie (hook → montée → trou → drop → break → relance → outro) et place ses instants dans `musicMarkers`, alignés sur les `startOnBeat` des scènes (cf. « Règles de dynamisme »).

5. **Créer le storyboard musical**
   - Découpe la vidéo en scènes définies en beats, pas en secondes.
   - Pour chaque scène, indique : position en beats, nombre de beats, texte, visuel, animation, accent musical, transition et zone de sécurité.
   - Chaque changement de scène doit tomber sur un accent musical.
   - Place tous les textes et éléments essentiels dans la zone de sécurité de la plateforme choisie.

6. **Générer le projet Remotion**
   - Crée un projet React + TypeScript avec Remotion.
   - Centralise tous les éléments personnalisables dans `src/config/video.config.ts`.
   - Génère la musique avec Tone.js en rendu hors ligne.
   - Exporte la bande-son en WAV dans `public/audio/generated-soundtrack.wav`.
   - Synchronise les animations avec la grille rythmique.

7. **Vérifier la qualité**
   - Vérifie la lisibilité, le rythme, les marges, les contrastes et la compatibilité avec le format demandé.
   - Vérifie que chaque transition visuelle correspond à un accent musical.
   - Vérifie que tous les textes, couleurs, logos, durées, BPM et chemins média sont modifiables sans modifier le code d’animation.
   - Vérifie que la vidéo reste lisible avec l’interface de la plateforme qui se superpose.
   - Propose une prévisualisation et une commande d’export.

Si des informations essentielles manquent, pose au maximum 5 questions ciblées avant de produire.

## Synchronisation musique et animations

La timeline est calculée à partir du BPM, du FPS et du nombre de beats par scène.

Crée obligatoirement `src/timing.ts`, unique source de conversion beat ↔ frame ↔ seconde, partagée par l’audio ET la vidéo :

```ts
import { audioConfig, totalBeats, videoConfig } from "./config/video.config";

// Ne JAMAIS arrondir la durée d'un beat : à 126 BPM / 30 fps, 1 beat = 14,2857 frames.
// Arrondir à 14 fait dériver l'image de ~0,4 s sur 42 beats.
// On arrondit uniquement la position ABSOLUE.
export const exactFramesPerBeat = (videoConfig.fps * 60) / audioConfig.bpm;
export const beatToFrame = (beat: number) => Math.round(beat * exactFramesPerBeat);
export const frameToBeat = (frame: number) => frame / exactFramesPerBeat;
export const beatToSeconds = (beat: number) => (beat * 60) / audioConfig.bpm;

export const totalFrames = beatToFrame(totalBeats);
export const totalSeconds = beatToSeconds(totalBeats);
```

Exemple à 30 fps et 120 BPM : 15 frames par beat, une scène de 4 beats = 60 frames = 2 s.

Choix du BPM : privilégie un BPM qui donne un nombre entier de frames par beat (30 fps → 100, 120, 128,57… ; 25 fps → 100, 125 ; 60 fps → 100, 120, 144). Sinon, `beatToFrame` absorbe l’écart (max ±½ frame), jamais de dérive cumulée.

Helpers d’animation à fournir dans `src/components/ui.tsx` :

```ts
// Impulsion 1 → 0 sur chaque beat (décroissance exponentielle) : zooms, glows, flashs.
export const beatPulse = (beat: number, sharpness = 5) =>
  beat < 0 ? 0 : Math.exp(-(beat - Math.floor(beat)) * sharpness);

// Beat local à la scène, recalculé depuis la frame absolue (aucune dérive).
export const useSceneBeat = (scene: SceneConfig) => {
  const frame = useCurrentFrame();
  return frameToBeat(beatToFrame(scene.startOnBeat) + frame) - scene.startOnBeat;
};

// Spring déclenché exactement sur un beat local de la scène.
// (ui.tsx importe : import { type SceneConfig } from "../config/video.config";)
export const useBeatSpring = (scene: SceneConfig, onBeat: number, damping = 15) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const from = beatToFrame(scene.startOnBeat + onBeat) - beatToFrame(scene.startOnBeat);
  return spring({ frame: frame - from, fps, config: { damping, mass: 0.6 } });
};
```

### Règles de synchronisation

- `src/timing.ts` est importé par `composition.ts` (audio) ET par les composants (vidéo) : une seule grille.
- Tous les instants musicaux importants (drop, break, riser, CTA…) sont déclarés une seule fois dans `musicMarkers` (en beats) et lus par l’audio et la vidéo.
- Dès que les scènes changent (ajout, suppression, durée), recalcule `musicMarkers` : ordonnés (égalités permises), `impactBeat` et `ctaBeat` égaux aux `startOnBeat` des scènes correspondantes, `finalChordBeat < totalBeats`. `composeSoundtrack` refuse des marqueurs incohérents (`assertMusicMarkers`) avec un message qui liste les erreurs.
- Chaque scène commence sur un temps musical défini par `startOnBeat`.
- Les transitions de scène tombent sur un kick, un snare, un crash, une basse ou un drop.
- Les apparitions de texte commencent sur un temps fort ou une croche.
- Les animations rapides suivent les croches ou doubles-croches.
- Les zooms, flashs et impacts visuels sont déclenchés sur les accents musicaux.
- La durée totale de la vidéo est la somme des beats de toutes les scènes.
- La musique générée couvre exactement la durée de la composition.
- Ajoute un fondu audio de 1 à 2 beats à la fin.
- Ne définis jamais une scène uniquement en secondes si elle doit suivre la musique.
- Le fond visuel « respire » sur le kick (`beatPulse`) sauf pendant le break, où il se fige : le silence visuel prépare le drop comme le silence musical.
- Un `Sequence` utilise `from={beatToFrame(start)}` et `durationInFrames={beatToFrame(start + beats) - beatToFrame(start)}`, jamais `beats * framesPerBeat`.
- Les animations sur une durée musicale utilisent `exactFramesPerBeat` (ex. `1.5 * exactFramesPerBeat`), jamais une valeur arrondie.
- Contrôle final : `totalFrames` (Root.tsx) et la durée du WAV (`totalSeconds`) doivent correspondre à ±1 frame près.

## Configuration vidéo

Toute vidéo doit être pilotée par `src/config/video.config.ts` :

```ts
import type { MusicThemeId } from "../audio/themes";
import { visualThemes, type BrandFont, type VisualMode } from "../visual/themes";

// Réponses aux questions de création.
export const themeConfig: { music: MusicThemeId; visual: VisualMode } = {
  music: "aventure",
  visual: "decor",
};

export const platformConfig = {
  primaryPlatform: "linkedin",
  secondaryPlatforms: [],
  devicePriority: "mobile-first",
  showSafeZoneGuides: false,
};

const brandIdentity = {
  name: "Nom de la marque",
  primaryColor: "#7C3AED",
  secondaryColor: "#22D3EE",
  accentColor: "#A78BFA",
  backgroundColor: "#0B0B0F",
  backgroundColor2: "#24124F",
  textColor: "#FFFFFF",
  mutedTextColor: "#B8C0E0",
  // Polices de la marque, utilisées en modes "off" et "decor" (voir BrandFont dans src/visual/themes.ts).
  headingFont: "SpaceGrotesk" as BrandFont,
  bodyFont: "Inter" as BrandFont,
};

export type SceneConfig = {
  id: string;
  startOnBeat: number;
  beats: number;
  headline: string;
  subline?: string;
  items?: string[];
  callToAction?: string;
  visual?: string;
  animation: "fade-in" | "fade-up" | "scale-in" | "slide-left" | "slide-right" | "mask-reveal" | "kinetic-typography" | "parallax" | "beat-zoom" | "title-reveal";
  musicAccent: "kick" | "snare" | "crash" | "bass" | "drop" | "impact";
  safeZone: "center" | "above-bottom-ui";
};

export const videoConfig = {
  // En mode "full", la palette du thème visuel remplace celle de la marque.
  brand:
    themeConfig.visual === "full" ? { ...brandIdentity, ...visualThemes[themeConfig.music].palette } : brandIdentity,
  logo: "logo.svg",
  fps: 30,
  format: "4:5",
  width: 1080,
  height: 1350,
  safeArea: { top: 110, bottom: 205, side: 80 },
  compositionId: "MotionVideo",
  // Base du nom d'export ; npm run render ajoute -<musique>[-<visuel>].
  outputFile: "out/soiree-neon-linkedin-4x5.mp4",
};

// Harmonie, mélodies, instruments et rythmes viennent du thème musical (src/audio/themes.ts).
export const audioConfig = {
  enabled: true,
  bpm: 112.5, // 30 fps → 16 frames par beat exactes
  beatsPerBar: 4,
  fadeOutBeats: 2,
  intensity: 0.75,
  masterGainDb: 3, // gain avant soft-clip tanh (saturation) ; au-delà de 6 le son devient agressif
  // Niveau de sortie : crête finale après normalisation. intensity et masterGainDb ne changent que le mix
  // et la saturation ; pour baisser la musique (sous une voix off), baisse ceilingDb (ex. -10).
  ceilingDb: -1,
  sampleRate: 48000,
  output: "public/audio/generated-soundtrack.wav",
};

// Textes courts : 6 mots maximum par écran.
export const scenes: SceneConfig[] = [
  { id: "hook", startOnBeat: 0, beats: 4, headline: "Nom du produit", animation: "title-reveal", musicAccent: "kick", safeZone: "center" },
  { id: "promesse", startOnBeat: 4, beats: 8, headline: "Promesse en 5 mots", animation: "fade-up", musicAccent: "crash", safeZone: "center" },
  { id: "demo", startOnBeat: 12, beats: 8, headline: "Comment ça marche", animation: "mask-reveal", musicAccent: "snare", safeZone: "center" },
  { id: "benefices", startOnBeat: 20, beats: 6, headline: "Trois bénéfices", items: ["Un", "Deux", "Trois"], animation: "slide-left", musicAccent: "bass", safeZone: "center" },
  { id: "preuve", startOnBeat: 26, beats: 6, headline: "Preuve ou visuel fort", animation: "parallax", musicAccent: "crash", safeZone: "center" },
  { id: "impact", startOnBeat: 32, beats: 6, headline: "Le point fort", animation: "beat-zoom", musicAccent: "impact", safeZone: "center" },
  { id: "cta", startOnBeat: 38, beats: 8, headline: "Appel à l'action", callToAction: "Lien en commentaire", animation: "fade-up", musicAccent: "drop", safeZone: "above-bottom-ui" },
];

export const totalBeats = scenes.reduce((sum, s) => sum + s.beats, 0);

// Instants musicaux clés, en beats : lus par le moteur audio ET par les composants.
// Structure commune à tous les thèmes :
// intro → thème → groove complet → drive → montée → silence → IMPACT → CTA → accord final.
export const musicMarkers = {
  themeBeat: 4, // entrée de la mélodie (2e scène)
  fullGrooveBeat: 12, // percussions et doublures (3e scène)
  bridgeBeat: 20, // rythme plus dense (4e scène)
  riserStartBeat: 28, // montée, 4 beats avant l'impact
  breakBeat: 31, // percussions coupées
  dropGapBeats: 0.5, // silence total juste avant l'impact
  impactBeat: 32, // = startOnBeat de la scène "impact"
  ctaBeat: 38, // = startOnBeat de la scène "cta"
  finalChordBeat: 44, // accord final tenu jusqu'à la fin
};

// Chaque changement de scène reçoit automatiquement un crash + flash visuel.
export const transitionBeats = scenes.slice(1).map((s) => s.startOnBeat);
```

Ne code jamais en dur un texte, une couleur, une durée, un BPM ou un chemin média directement dans les composants si cette valeur peut être personnalisée.

## Plateformes et zones de sécurité

La plateforme de diffusion est une donnée obligatoire. Elle influence directement la composition, le format et l’emplacement des éléments.

### LinkedIn

LinkedIn est la plateforme prioritaire par défaut si l’utilisateur ne précise rien.

La vidéo sera souvent consultée sur mobile, avec une interface LinkedIn qui peut se superposer à l’image : nom de la page ou du profil, libellé, contrôles du lecteur, réactions, commentaires, bouton d’action et éléments de navigation.

Règles LinkedIn obligatoires :

- Ne place jamais de texte essentiel, logo, CTA ou information importante dans les zones couvertes par l’interface.
- Pour une vidéo verticale 9:16 en 1080×1920, conserve une zone utile centrale d’environ 950×1382 px :
  - marge haute : environ 190 px ;
  - marge basse : environ 350 px ;
  - marges latérales : environ 65 px.
- Pour une vidéo 4:5 en 1080×1350, garde les textes principaux dans le tiers central et évite les 10 à 15 % inférieurs.
- Pour une vidéo 1:1 en 1080×1080, garde une marge de sécurité minimale de 60 à 80 px sur tous les bords.
- Pour une vidéo 16:9 en 1920×1080, évite de placer du texte essentiel dans les 10 % inférieurs et les coins.
- Privilégie le 4:5 ou le 1:1 pour un post LinkedIn dans le fil ; réserve le 9:16 aux vidéos courtes immersives.
- Ajoute des sous-titres lisibles si la vidéo contient une voix off : LinkedIn est fréquemment consulté sans son.

Zones à éviter sur LinkedIn mobile en 9:16 :

| Zone | Contenu à éviter |
|---|---|
| Haut, environ 190 px | Logo principal, titre, texte important |
| Bas, environ 350 px | CTA, date, lien, texte essentiel |
| Bord droit | Éléments interactifs ou texte important |
| Coins | Logo, mentions légales, informations clés |

### Instagram

- Formats : 9:16 pour Reels, 4:5 pour le feed, 1:1 pour un post carré.
- Réserve le bas pour la légende, les boutons d’interaction et les sous-titres automatiques.
- Réserve le haut pour le nom du compte et les interfaces Reels.
- Place le message principal au centre.

### Facebook

- Formats : 1:1 ou 4:5 pour le feed, 9:16 pour Reels, 16:9 pour une vidéo de page ou une démo.
- Garde les textes essentiels au centre.
- Prévois une version lisible sans son.

### X

- Formats : 16:9 pour un post classique, 1:1 pour plus de visibilité dans le fil.
- Garde une marge généreuse autour du texte.
- La vidéo doit rester compréhensible même en petit format.

### TikTok / YouTube Shorts

- Format : 9:16 en 1080×1920.
- Réserve le bas pour la légende, les boutons et les commentaires.
- Réserve le haut pour le nom du compte et les interfaces natives.
- Le hook doit apparaître dans la première seconde.

### Multi-plateformes

Si la vidéo est destinée à plusieurs réseaux :

1. Choisis un format principal, idéalement 1:1 ou 4:5.
2. Place tous les éléments essentiels dans une zone centrale commune.
3. Génère des exports adaptés :
   - LinkedIn : 1:1 ou 4:5 ;
   - Instagram Reels : 9:16 ;
   - X : 16:9 ou 1:1 ;
   - YouTube : 16:9.
4. Ne recadre jamais automatiquement sans vérifier que les textes restent lisibles.

## Formats vidéo

| Plateforme | Usage | Format | Résolution | Durée conseillée |
|---|---|---:|---:|---:|
| LinkedIn | Post mobile prioritaire | 4:5 | 1080x1350 | 15 à 45 s |
| LinkedIn | Post carré polyvalent | 1:1 | 1080x1080 | 15 à 45 s |
| LinkedIn | Vidéo immersive courte | 9:16 | 1080x1920 | 6 à 30 s |
| LinkedIn | Démo / interview / desktop | 16:9 | 1920x1080 | 30 à 90 s |
| Instagram | Reels | 9:16 | 1080x1920 | 6 à 30 s |
| Instagram | Post feed | 4:5 | 1080x1350 | 6 à 30 s |
| Facebook | Post feed | 1:1 ou 4:5 | 1080x1080 ou 1080x1350 | 10 à 45 s |
| X | Post | 16:9 ou 1:1 | 1920x1080 ou 1080x1080 | 10 à 45 s |
| TikTok / Shorts | Vidéo verticale | 9:16 | 1080x1920 | 6 à 30 s |
| YouTube | Vidéo classique | 16:9 | 1920x1080 | 30 à 120 s |

## Génération musicale

Utilise Tone.js pour générer une bande-son originale, rendue hors ligne dans Node via `node-web-audio-api`.

### Pipeline audio

1. Crée `src/audio/node-audio-polyfill.ts` (expose Web Audio à Tone.js dans Node).
2. Crée `src/audio/composition.ts` : arrangement complet, piloté par `audioConfig` et `musicMarkers`.
3. Crée `src/audio/generate-soundtrack.ts` : `Tone.Offline()` → mastering → WAV.
4. Place chaque événement musical avec `beatToSeconds()` de `src/timing.ts` (jamais `Tone.Sequence` + transport : on veut des positions absolues, identiques à celles de la vidéo).
5. Exporte en WAV dans `public/audio/generated-soundtrack.wav`.
6. Si FFmpeg est disponible, propose aussi une conversion MP3 ou AAC.
7. Importe le fichier dans Remotion avec `<Audio />`.

### Règles musicales

- Génère toujours une musique originale, sans sample protégé ni imitation d’un artiste précis.
- Adapte le tempo et l’intensité au type de vidéo :
  - DJ set / événement : 122 à 132 BPM, kick marqué, montées et drops.
  - Produit / app : 110 à 124 BPM, nappe moderne, arpège propre, drop léger.
  - Tutoriel : 85 à 100 BPM, rythme discret, pas de basse agressive.
  - Réseaux sociaux : hook musical dès la première seconde.
- Place un accent sonore sur chaque changement de scène.
- Termine par un fondu de sortie de 1 à 2 beats.
- Si une voix off est présente, la musique ne doit pas la masquer (baisse `ceilingDb`, par exemple à -10, et coupe l’arpège sous la voix).

### Règles de dynamisme (obligatoires)

Une musique plate = une vidéo plate. L’énergie doit évoluer et chaque évolution doit coïncider avec un événement visuel.

| Section | Beats | Contenu | Visuel associé |
|---|---|---|---|
| Hook | 0 | Kick + crash dès le beat 0 | Titre qui frappe sur le beat 0 |
| Intro | 0 → riser | Kick, hats en croches, arpège filtré, pad | Fond qui pulse doucement |
| Montée | riser → drop | Riser (bruit + filtre qui s’ouvre), roulement de caisse claire croches → doubles-croches en crescendo | Zoom progressif, tension |
| Trou | ½ beat avant le drop | Silence quasi total | Image figée / noir |
| **Drop** | drop → break | Tout : kick, basse en contretemps pompée, clap 2 & 4, hats en doubles-croches, open hat, arpège en doubles-croches, boom sub | Visuel principal, flash, beat-zoom |
| Break | break → CTA | Kick coupé, pad seul + roulement | Fond figé, texte posé |
| Relance CTA | CTA → fin | Crash + boom, groove complet | CTA en impact |
| Outro | derniers beats | Fondu 1 à 2 beats | Fade |

Techniques à appliquer systématiquement :

- **Sidechain simulé** : basse, nappe et arpège passent par un bus dont le gain chute à chaque kick (effet « pompe »).
- **Trou avant le drop** : ½ beat de silence rend le drop 2× plus percutant.
- **Ouverture de filtre** : le lowpass de l’arpège et de la nappe s’ouvre jusqu’au drop.
- **Fills** : roulement de caisse claire sur le dernier beat de chaque cycle de 4 mesures.
- **Densité rythmique croissante** : croches en intro → doubles-croches au drop.
- **Basse en contretemps** (house/électro) : laisse la place au kick et crée le groove.
- **Swing léger** (`swing` 0.05 à 0.12) pour la house ; 0 pour la techno/électro droite.
- **Humanisation déterministe** des vélocités (rendu identique à chaque génération).
- **Mastering** : saturation douce `tanh` puis normalisation à -1 dBFS, pour un volume compétitif sur mobile sans écrêtage.

### Polyfill Node

Crée `src/audio/node-audio-polyfill.ts` :

```ts
// Expose l'API Web Audio (implémentation native Rust) à Tone.js dans Node.
import * as webAudio from "node-web-audio-api";

Object.assign(globalThis, webAudio, { window: globalThis });
```

### Thèmes musicaux et moteur de composition

Ne compose pas la musique à la main : copie les fichiers du skill dans le projet.

| Fichier du skill | Destination | Rôle |
|---|---|---|
| `assets/src/audio/themes.ts` | `src/audio/themes.ts` | 9 thèmes : accords, mélodies originales, instruments, rythmes |
| `assets/src/audio/composition.ts` | `src/audio/composition.ts` | Moteur générique qui joue `themeConfig.music` sur `musicMarkers` |

| Thème | Ambiance | Tonalité | Instruments clés |
|---|---|---|---|
| `aventure` | cinématique, épique mais retenu | ré mineur → ré majeur | cors, ostinato de cordes, toms, timbales |
| `noel` | féerique, boîte à musique | sol majeur | célesta (FM), grelots, pizzicati |
| `halloween` | inquiétant | la mineur harmonique | boîte à musique déréglée, orgue, battement de cœur |
| `festif` | pop funky, swing | fa majeur | cuivres pop, piano électrique, claps, shaker |
| `futuriste` | synthwave froide | mi mineur | lead filtré, arpège en doubles-croches, écho |
| `techno` | hypnotique | la mineur | kick 4 temps, basse roulante, stabs |
| `classique` | élégant | do majeur | flûte, cordes, basse d'Alberti, timbales |
| `espace` | ample, flottant | ré lydien | nappes, cloches FM, longs échos |
| `jeux-video` | chiptune 8-bit | do majeur | ondes carrées, basse triangle |

Règles :

- Toutes les mélodies sont originales : n'ajoute jamais de chant traditionnel reconnaissable ni de thème de film, de jeu ou de série.
- Pour ajuster un thème, modifie uniquement ses données dans `themes.ts` (accords, notes, volumes, section d'entrée `from`).
- Pour un nouveau thème, ajoute une entrée conforme au type `MusicTheme` : le moteur l'accepte sans autre modification.
- Le tempo reste celui de `audioConfig.bpm` pour tous les thèmes : il fixe la durée de lecture des scènes. L'énergie vient des instruments et des rythmes.

### Thèmes visuels

| Fichier du skill | Destination |
|---|---|
| `assets/src/visual/themes.ts` | `src/visual/themes.ts` (palette, police de titre, décor de chaque thème) |
| `assets/src/components/ThemedBackground.tsx` | `src/components/ThemedBackground.tsx` (décor animé calé sur le beat) |
| `assets/src/components/fonts.ts` | à fusionner dans `src/components/ui.tsx` (polices + `hs()`) |

- Décors : poussière dorée (aventure, classique), neige (noël), braises (halloween), confettis (festif), sol en perspective (futuriste), lignes stroboscopiques (techno), étoiles (espace), pixels quantifiés (jeux vidéo).
- En mode `"full"`, toute taille de texte en police de titre passe par `hs(px)` : les polices larges (Press Start 2P, Orbitron, Cinzel) sont réduites pour rester dans la zone de sécurité.
- Le décor pulse sur le beat et se fige pendant le break, comme le fond par défaut.
- Dans `MotionVideo.tsx`, le fond est `themeConfig.visual === "off" ? <FondParDéfaut /> : <ThemedBackground />`.

### Script de génération

Crée `src/audio/generate-soundtrack.ts` :

```ts
import "./node-audio-polyfill";
import * as fs from "node:fs";
import * as path from "node:path";
import { audioConfig, videoConfig } from "../config/video.config";
import { totalFrames, totalSeconds } from "../timing";
import { composeSoundtrack } from "./composition";

// Tone.js doit être importé APRÈS le polyfill Web Audio.
const Tone = await import("tone");

// Saturation douce (tanh) puis normalisation de crête à audioConfig.ceilingDb (défaut -1 dBFS) : pas d'écrêtage numérique.
function masterChannels(audio: AudioBuffer): Float32Array[] {
  const ceiling = 10 ** (audioConfig.ceilingDb / 20);
  const channels = Array.from({ length: audio.numberOfChannels }, (_, c) =>
    Float32Array.from(audio.getChannelData(c), (v) => Math.tanh(v)),
  );
  let peak = 0;
  for (const data of channels) for (const v of data) peak = Math.max(peak, Math.abs(v));
  const gain = peak > 0 ? ceiling / peak : 1;
  for (const data of channels) for (let i = 0; i < data.length; i++) data[i] *= gain;
  return channels;
}

function toWav(data: Float32Array[], sampleRate: number): Buffer {
  const channels = data.length;
  const length = data[0].length;
  const dataSize = length * channels * 2;
  const wav = Buffer.alloc(44 + dataSize);

  wav.write("RIFF", 0);
  wav.writeUInt32LE(36 + dataSize, 4);
  wav.write("WAVE", 8);
  wav.write("fmt ", 12);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(channels, 22);
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(sampleRate * channels * 2, 28);
  wav.writeUInt16LE(channels * 2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(dataSize, 40);

  let offset = 44;
  for (let i = 0; i < length; i++) {
    for (let c = 0; c < channels; c++) {
      const sample = Math.max(-1, Math.min(1, data[c][i]));
      wav.writeInt16LE(Math.round(sample * 0x7fff), offset);
      offset += 2;
    }
  }
  return wav;
}

const buffer = await Tone.Offline(() => composeSoundtrack(Tone), totalSeconds, 2, audioConfig.sampleRate);

const audio = buffer.get() as AudioBuffer;
const mastered = masterChannels(audio);
fs.mkdirSync(path.dirname(audioConfig.output), { recursive: true });
fs.writeFileSync(audioConfig.output, toWav(mastered, audio.sampleRate));

// Contrôle de synchro : la durée audio doit égaler la durée vidéo à ±1 frame.
const audioSeconds = audio.length / audio.sampleRate;
const driftFrames = Math.abs(audioSeconds * videoConfig.fps - totalFrames);
console.log(`Bande-son générée : ${audioConfig.output}`);
console.log(`Durée : ${audioSeconds.toFixed(3)} s · ${audioConfig.bpm} BPM · vidéo ${totalFrames} frames`);
if (driftFrames > 1) {
  console.error(`Désynchronisation : ${driftFrames.toFixed(2)} frames d'écart`);
  process.exit(1);
}
process.exit(0);
```

Ajoute dans `package.json` (le `"type": "module"` est requis pour le `await` de haut niveau) :

```json
{
  "type": "module",
  "scripts": {
    "dev": "remotion studio src/index.ts",
    "generate:audio": "tsx src/audio/generate-soundtrack.ts",
    "typecheck": "tsc --noEmit",
    "render": "tsx scripts/render.ts"
  },
  "dependencies": {
    "@remotion/cli": "^4.0.0",
    "@remotion/google-fonts": "^4.0.0",
    "node-web-audio-api": "2.2.0",
    "react": "^19.0.0",
    "react-dom": "^19.0.0",
    "remotion": "^4.0.0",
    "tone": "^15.1.0"
  },
  "devDependencies": {
    "@types/node": "^22.0.0",
    "@types/react": "^19.0.0",
    "tsx": "^4.0.0",
    "typescript": "^5.6.0"
  }
}
```

Dans `tsconfig.json`, utilise `"module": "ESNext"`, `"target": "ES2022"` et `"moduleResolution": "Bundler"`.

Garde `node-web-audio-api` en version exacte `2.2.0` : la 2.3.0 plante dans `Tone.Offline()` (« The same native value cannot be borrowed mutably »).

## Structure du projet généré

```text
motion-video/
├── package.json
├── tsconfig.json
├── remotion.config.ts
├── public/
│   ├── audio/
│   │   └── generated-soundtrack.wav
│   ├── logo.svg
│   └── visuals/
│       ├── visual-1.jpg
│       └── visual-2.jpg
└── src/
    ├── index.ts
    ├── Root.tsx
    ├── MotionVideo.tsx
    ├── timing.ts
    ├── audio/
    │   ├── node-audio-polyfill.ts
    │   ├── themes.ts              ← copié depuis assets/src/audio/
    │   ├── composition.ts         ← copié depuis assets/src/audio/
    │   └── generate-soundtrack.ts
    ├── visual/
    │   └── themes.ts              ← copié depuis assets/src/visual/
    ├── components/
    │   ├── ui.tsx                 ← inclut fonts.ts (polices + hs())
    │   ├── DefaultBackground.tsx
    │   ├── ThemedBackground.tsx   ← copié depuis assets/src/components/
    │   ├── Scene.tsx
    │   ├── KineticText.tsx
    │   ├── ParallaxVisual.tsx
    │   └── CallToAction.tsx
    └── config/
        └── video.config.ts
```

## Composant Remotion synchronisé

Crée `src/MotionVideo.tsx` :

```tsx
import { AbsoluteFill, Audio, Sequence, staticFile, useCurrentFrame } from "remotion";
import { musicMarkers, scenes, themeConfig, transitionBeats, videoConfig } from "./config/video.config";
import { beatToFrame, frameToBeat } from "./timing";
import { DefaultBackground } from "./components/DefaultBackground";
import { Scene } from "./components/Scene";
import { ThemedBackground } from "./components/ThemedBackground";

// Impulsion qui décroît après un accent : flash = crash / boom de l'audio.
const hit = (beat: number, at: number, decay = 6) => (beat >= at ? Math.exp(-(beat - at) * decay) : 0);

export const MotionVideo = () => {
  const beat = frameToBeat(useCurrentFrame());
  const flash = Math.max(0, ...transitionBeats.map((b) => hit(beat, b)));
  // Noir pendant le silence avant l'impact (silence audio = silence visuel).
  const { impactBeat, dropGapBeats } = musicMarkers;
  const gap = beat >= impactBeat - dropGapBeats && beat < impactBeat ? 0.85 : 0;

  return (
    <AbsoluteFill style={{ backgroundColor: videoConfig.brand.backgroundColor }}>
      <Audio src={staticFile("audio/generated-soundtrack.wav")} />
      {/* Fond : identité de la marque, ou décor du thème visuel ("decor" / "full"). */}
      {themeConfig.visual === "off" ? <DefaultBackground /> : <ThemedBackground />}

      {scenes.map((scene) => {
        const from = beatToFrame(scene.startOnBeat);
        return (
          <Sequence
            key={scene.id}
            from={from}
            durationInFrames={beatToFrame(scene.startOnBeat + scene.beats) - from}
          >
            <Scene scene={scene} />
          </Sequence>
        );
      })}

      <AbsoluteFill style={{ backgroundColor: "#000", opacity: gap, pointerEvents: "none" }} />
      <AbsoluteFill
        style={{ backgroundColor: videoConfig.brand.textColor, opacity: flash * 0.35, pointerEvents: "none" }}
      />
    </AbsoluteFill>
  );
};
```

Dans `src/Root.tsx`, la durée vient de `timing.ts` : `durationInFrames={totalFrames}`.

Dans `Scene.tsx`, utilise `useSceneBeat`, `useBeatSpring` et `beatPulse` (cf. section synchronisation) : `beat-zoom` = `scale(1 + 0.04 * beatPulse(beat))`, actif uniquement quand la musique est « pleine » (drop, relance CTA).

## Styles d’animation

Utilise des animations courtes et lisibles :

- `fade-in` : apparition douce.
- `fade-up` : texte qui monte légèrement.
- `scale-in` : mise en avant d’un logo ou visuel.
- `slide-left` / `slide-right` : transition entre scènes.
- `mask-reveal` : révélation progressive d’une image.
- `kinetic-typography` : texte animé sur le rythme musical.
- `parallax` : profondeur entre plusieurs couches.
- `beat-zoom` : zoom bref déclenché sur un kick ou un drop.
- `flash` : flash visuel sur un accent musical fort.

Évite les animations excessives. Une scène doit rester lisible en moins de 2 secondes.

## Livrables attendus

À la fin, fournis :

1. La plateforme principale et les plateformes secondaires.
2. Le format, la résolution et les zones de sécurité retenues.
3. Le thème musical et le mode du thème visuel (`off`, `decor` ou `full`), et comment les changer.
4. Le résumé créatif en 3 lignes.
5. Le storyboard musical sous forme de tableau.
6. La structure complète des fichiers générés.
7. Le code Remotion fonctionnel.
8. La musique générée par Tone.js.
9. La commande de génération audio :
   ```bash
   npm run generate:audio
   ```
10. La commande de prévisualisation :
   ```bash
   npm run dev
   ```
11. La commande d’export :
   ```bash
   npx remotion render src/index.ts MotionVideo out/video.mp4
   ```
12. La liste des éléments à remplacer : logo, images, textes, couleurs, BPM, durée et accents musicaux.

## Automatisation complète

Après validation de la plateforme, du format, de la durée et du brief, Claude Code doit enchaîner automatiquement toutes les étapes techniques sans demander à l’utilisateur de lancer les commandes manuellement.

### Séquence automatique

1. Créer le projet Remotion.
2. Créer `package.json`, `tsconfig.json`, `remotion.config.ts` et tous les fichiers sources.
3. Installer les dépendances :
   ```bash
   npm install
   ```
4. Générer la bande-son :
   ```bash
   npm run generate:audio
   ```
5. Vérifier que le fichier suivant existe :
   ```text
   public/audio/generated-soundtrack.wav
   ```
6. Lancer une vérification TypeScript :
   ```bash
   npx tsc --noEmit
   ```
7. Exporter automatiquement la vidéo finale (copie `assets/scripts/render.ts` dans `scripts/render.ts`) :
   ```bash
   npm run render
   ```
   Le fichier est nommé d'après `outputFile` et le thème, pour garder une version par thème sans écrasement.

Le nom du fichier exporté doit être explicite, par exemple :

```text
out/soiree-neon-linkedin-4x5-techno-decor.mp4
```

### Règles d’automatisation

- Ne demande à l’utilisateur de lancer une commande que si une erreur bloquante survient.
- Si `npm install` échoue, affiche l’erreur, propose une correction, puis relance la commande.
- Si la génération audio échoue, corrige `src/audio/generate-soundtrack.ts` puis relance :
  ```bash
  npm run generate:audio
  ```
- Si TypeScript détecte une erreur, corrige le code puis relance la vérification.
- Si le rendu échoue, corrige la composition Remotion puis relance le rendu.
- À la fin, indique le chemin exact du MP4 généré.
- Ne lance jamais `npm run dev` en mode bloquant dans un terminal non interactif : propose-le uniquement pour la prévisualisation manuelle.

### Livraison finale automatique

À la fin, affiche :

```text
Vidéo générée :
out/soiree-neon-linkedin-4x5.mp4

Plateforme : LinkedIn
Format : 4:5
Résolution : 1080x1350
Durée : XX secondes
BPM : XXX
Musique : générée par Tone.js et synchronisée avec les animations

Éléments à remplacer si besoin :
- public/logo.svg
- public/visuals/*.jpg
- textes dans src/config/video.config.ts
```

## Contraintes

- Ne génère jamais de contenu trompeur, discriminatoire ou illégal.
- N’utilise pas de musique, image ou police sans confirmer que l’utilisateur possède les droits.
- Privilégie les polices libres : Inter, Manrope, Space Grotesk, Archivo, Bebas Neue.
- Privilégie les formats ouverts et les assets locaux lorsque c’est possible.
- Si l’utilisateur fournit une charte graphique, elle prime sur les suggestions par défaut.
- La musique générée doit rester synchronisée avec les animations, même après modification du BPM, du nombre de scènes ou du format.
- La vidéo doit rester lisible avec les interfaces natives des plateformes choisies.