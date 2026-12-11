// Polices : celles de la marque (modes "off" / "decor") ou la police de titre du thème (mode "full").
// À fusionner dans src/components/ui.tsx.
import { loadFont as loadArchivo } from "@remotion/google-fonts/Archivo";
import { loadFont as loadAudiowide } from "@remotion/google-fonts/Audiowide";
import { loadFont as loadBebasNeue } from "@remotion/google-fonts/BebasNeue";
import { loadFont as loadCinzel } from "@remotion/google-fonts/Cinzel";
import { loadFont as loadCormorant } from "@remotion/google-fonts/CormorantGaramond";
import { loadFont as loadCreepster } from "@remotion/google-fonts/Creepster";
import { loadFont as loadExo2 } from "@remotion/google-fonts/Exo2";
import { loadFont as loadFredoka } from "@remotion/google-fonts/Fredoka";
import { loadFont as loadInter } from "@remotion/google-fonts/Inter";
import { loadFont as loadMono } from "@remotion/google-fonts/JetBrainsMono";
import { loadFont as loadManrope } from "@remotion/google-fonts/Manrope";
import { loadFont as loadMontserrat } from "@remotion/google-fonts/Montserrat";
import { loadFont as loadOrbitron } from "@remotion/google-fonts/Orbitron";
import { loadFont as loadOutfit } from "@remotion/google-fonts/Outfit";
import { loadFont as loadPlayfair } from "@remotion/google-fonts/PlayfairDisplay";
import { loadFont as loadPoppins } from "@remotion/google-fonts/Poppins";
import { loadFont as loadPressStart } from "@remotion/google-fonts/PressStart2P";
import { loadFont as loadSpaceGrotesk } from "@remotion/google-fonts/SpaceGrotesk";
import { themeConfig, videoConfig } from "../config/video.config";
import { visualThemes, type BrandFont } from "../visual/themes";

const latin: { subsets: ("latin" | "latin-ext")[] } = { subsets: ["latin", "latin-ext"] };
// Chaque police n'est chargée qu'à l'appel, avec des graisses qu'elle propose réellement.
const loaders: Record<BrandFont, (role: "heading" | "body") => string> = {
  SpaceGrotesk: () => loadSpaceGrotesk("normal", { weights: ["400", "500", "700"], ...latin }).fontFamily,
  PlayfairDisplay: () => loadPlayfair("normal", { weights: ["400", "700"], ...latin }).fontFamily,
  Creepster: () => loadCreepster("normal", { subsets: ["latin"] }).fontFamily,
  Fredoka: () => loadFredoka("normal", { weights: ["400", "600", "700"], ...latin }).fontFamily,
  Orbitron: () => loadOrbitron("normal", { weights: ["400", "700"], subsets: ["latin"] }).fontFamily,
  Audiowide: () => loadAudiowide("normal", { subsets: ["latin"] }).fontFamily,
  CormorantGaramond: () => loadCormorant("normal", { weights: ["400", "700"], ...latin }).fontFamily,
  Cinzel: () => loadCinzel("normal", { weights: ["400", "700"], ...latin }).fontFamily,
  Exo2: () => loadExo2("normal", { weights: ["400", "700"], ...latin }).fontFamily,
  PressStart2P: () => loadPressStart("normal", { subsets: ["latin"] }).fontFamily,
  Inter: () => loadInter("normal", { weights: ["400", "600", "700"], ...latin }).fontFamily,
  Outfit: () => loadOutfit("normal", { weights: ["400", "500", "600"], ...latin }).fontFamily,
  Manrope: () => loadManrope("normal", { weights: ["400", "600", "700"], ...latin }).fontFamily,
  Archivo: () => loadArchivo("normal", { weights: ["400", "600", "700"], ...latin }).fontFamily,
  BebasNeue: () => loadBebasNeue("normal", { subsets: ["latin"] }).fontFamily,
  Montserrat: () => loadMontserrat("normal", { weights: ["400", "600", "700"], ...latin }).fontFamily,
  Poppins: () => loadPoppins("normal", { weights: ["400", "600", "700"], ...latin }).fontFamily,
};

const visual = themeConfig.visual === "full" ? visualThemes[themeConfig.music] : null;
const { brand } = videoConfig;

/** Titres : police du thème en mode "full", sinon celle de la marque (la charte prime). */
export const headingFont = loaders[visual?.headingFont ?? brand.headingFont]("heading");
/** Taille de titre ajustée à la police du thème (les polices larges sont réduites). */
export const hs = (px: number) => Math.round(px * (visual?.headingScale ?? 1));
/** Texte courant : toujours la police de la marque. */
export const bodyFont = loaders[brand.bodyFont]("body");
export const monoFont = loadMono("normal", { weights: ["400"], subsets: ["latin"] }).fontFamily;
