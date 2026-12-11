// Polices : titre du thème visuel actif (mode "full"), corps et mono. À fusionner dans src/components/ui.tsx.
import { loadFont as loadAudiowide } from "@remotion/google-fonts/Audiowide";
import { loadFont as loadCinzel } from "@remotion/google-fonts/Cinzel";
import { loadFont as loadCormorant } from "@remotion/google-fonts/CormorantGaramond";
import { loadFont as loadCreepster } from "@remotion/google-fonts/Creepster";
import { loadFont as loadExo2 } from "@remotion/google-fonts/Exo2";
import { loadFont as loadFredoka } from "@remotion/google-fonts/Fredoka";
import { loadFont as loadBody } from "@remotion/google-fonts/Inter";
import { loadFont as loadMono } from "@remotion/google-fonts/JetBrainsMono";
import { loadFont as loadOrbitron } from "@remotion/google-fonts/Orbitron";
import { loadFont as loadPlayfair } from "@remotion/google-fonts/PlayfairDisplay";
import { loadFont as loadPressStart } from "@remotion/google-fonts/PressStart2P";
import { loadFont as loadSpaceGrotesk } from "@remotion/google-fonts/SpaceGrotesk";
import { themeConfig } from "../config/video.config";
import { visualThemes, type HeadingFont } from "../visual/themes";

// Seule la police de titre du thème actif est chargée.
const headingLoaders: Record<HeadingFont, () => string> = {
  SpaceGrotesk: () => loadSpaceGrotesk("normal", { weights: ["500", "700"], subsets: ["latin"] }).fontFamily,
  PlayfairDisplay: () => loadPlayfair("normal", { weights: ["700"], subsets: ["latin"] }).fontFamily,
  Creepster: () => loadCreepster("normal", { subsets: ["latin"] }).fontFamily,
  Fredoka: () => loadFredoka("normal", { weights: ["600", "700"], subsets: ["latin"] }).fontFamily,
  Orbitron: () => loadOrbitron("normal", { weights: ["700"], subsets: ["latin"] }).fontFamily,
  Audiowide: () => loadAudiowide("normal", { subsets: ["latin"] }).fontFamily,
  CormorantGaramond: () => loadCormorant("normal", { weights: ["700"], subsets: ["latin"] }).fontFamily,
  Cinzel: () => loadCinzel("normal", { weights: ["700"], subsets: ["latin"] }).fontFamily,
  Exo2: () => loadExo2("normal", { weights: ["700"], subsets: ["latin"] }).fontFamily,
  PressStart2P: () => loadPressStart("normal", { subsets: ["latin"] }).fontFamily,
};

const visual = themeConfig.visual === "full" ? visualThemes[themeConfig.music] : null;

export const headingFont = headingLoaders[visual?.headingFont ?? "SpaceGrotesk"]();
/** Taille de titre ajustée à la police du thème (les polices larges sont réduites). */
export const hs = (px: number) => Math.round(px * (visual?.headingScale ?? 1));
export const bodyFont = loadBody("normal", { weights: ["400", "600"], subsets: ["latin"] }).fontFamily;
export const monoFont = loadMono("normal", { weights: ["400"], subsets: ["latin"] }).fontFamily;
