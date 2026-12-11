// Thèmes visuels assortis aux thèmes musicaux : palette, police de titre et décor de fond.
// Modes (themeConfig.visual) :
// - "off"   : identité de la marque inchangée, fond réseau d'origine ;
// - "decor" : couleurs et polices de la marque conservées, seul le décor animé du thème est ajouté ;
// - "full"  : palette, police de titre et décor du thème (ne pas utiliser si une charte est imposée).
import type { MusicThemeId } from "../audio/themes";

export type VisualMode = "off" | "decor" | "full";
export type HeadingFont =
  | "SpaceGrotesk"
  | "PlayfairDisplay"
  | "Creepster"
  | "Fredoka"
  | "Orbitron"
  | "Audiowide"
  | "CormorantGaramond"
  | "Cinzel"
  | "Exo2"
  | "PressStart2P";

/** Polices disponibles pour la marque (modes "off" et "decor") : celles des thèmes + polices libres courantes. */
export type BrandFont = HeadingFont | "Inter" | "Outfit" | "Manrope" | "Archivo" | "BebasNeue" | "Montserrat" | "Poppins";

export type DecorKind = "dust" | "snow" | "embers" | "confetti" | "grid" | "strobe" | "stars" | "pixels";

export type VisualTheme = {
  palette: {
    primaryColor: string;
    secondaryColor: string;
    accentColor: string;
    backgroundColor: string;
    backgroundColor2: string;
    textColor: string;
    mutedTextColor: string;
  };
  headingFont: HeadingFont;
  /** Les polices larges (pixel, capitales) sont réduites pour tenir dans la zone de sécurité. */
  headingScale: number;
  decor: {
    kind: DecorKind;
    colors: string[];
    count: number;
    /** Réaction au beat (0 = aucune, 1 = forte). */
    beatReact: number;
  };
};

export const visualThemes: Record<MusicThemeId, VisualTheme> = {
  aventure: {
    palette: {
      primaryColor: "#D98E04",
      secondaryColor: "#F2C14E",
      accentColor: "#8FB339",
      backgroundColor: "#140D06",
      backgroundColor2: "#3A2410",
      textColor: "#FFF6E5",
      mutedTextColor: "#D9C3A0",
    },
    headingFont: "Cinzel",
    headingScale: 0.82,
    decor: { kind: "dust", colors: ["#F2C14E", "#D98E04"], count: 45, beatReact: 0.5 },
  },
  noel: {
    palette: {
      primaryColor: "#C8102E",
      secondaryColor: "#F4D06F",
      accentColor: "#3FA36B",
      backgroundColor: "#0A1A13",
      backgroundColor2: "#3B0D11",
      textColor: "#FFFFFF",
      mutedTextColor: "#E6D9C0",
    },
    headingFont: "PlayfairDisplay",
    headingScale: 0.95,
    decor: { kind: "snow", colors: ["#FFFFFF", "#F4D06F"], count: 70, beatReact: 0.3 },
  },
  halloween: {
    palette: {
      primaryColor: "#FF7A00",
      secondaryColor: "#B6FF3B",
      accentColor: "#A855F7",
      backgroundColor: "#0B060F",
      backgroundColor2: "#2A0F2E",
      textColor: "#F5F0E6",
      mutedTextColor: "#C9B8D9",
    },
    headingFont: "Creepster",
    headingScale: 1,
    decor: { kind: "embers", colors: ["#FF7A00", "#B6FF3B", "#A855F7"], count: 40, beatReact: 0.6 },
  },
  festif: {
    palette: {
      primaryColor: "#FF3CAC",
      secondaryColor: "#FFD23F",
      accentColor: "#3EC1D3",
      backgroundColor: "#170A2B",
      backgroundColor2: "#3D1066",
      textColor: "#FFFFFF",
      mutedTextColor: "#E9D8FD",
    },
    headingFont: "Fredoka",
    headingScale: 1,
    decor: { kind: "confetti", colors: ["#FF3CAC", "#FFD23F", "#3EC1D3", "#7CFF6B"], count: 60, beatReact: 0.7 },
  },
  futuriste: {
    palette: {
      primaryColor: "#00E5FF",
      secondaryColor: "#7C4DFF",
      accentColor: "#FF2E88",
      backgroundColor: "#05060F",
      backgroundColor2: "#0B1E3F",
      textColor: "#EAF6FF",
      mutedTextColor: "#8FB3CC",
    },
    headingFont: "Orbitron",
    headingScale: 0.78,
    decor: { kind: "grid", colors: ["#00E5FF", "#FF2E88"], count: 14, beatReact: 0.8 },
  },
  techno: {
    palette: {
      primaryColor: "#E6FF00",
      secondaryColor: "#FFFFFF",
      accentColor: "#FF3B30",
      backgroundColor: "#050505",
      backgroundColor2: "#1A1A1A",
      textColor: "#FFFFFF",
      mutedTextColor: "#A0A0A0",
    },
    headingFont: "Audiowide",
    headingScale: 0.85,
    decor: { kind: "strobe", colors: ["#E6FF00", "#FFFFFF"], count: 9, beatReact: 1 },
  },
  classique: {
    palette: {
      primaryColor: "#C9A227",
      secondaryColor: "#E8DCC2",
      accentColor: "#B0413E",
      backgroundColor: "#14110C",
      backgroundColor2: "#2B2418",
      textColor: "#F7F1E3",
      mutedTextColor: "#CBBF9F",
    },
    headingFont: "CormorantGaramond",
    headingScale: 1,
    decor: { kind: "dust", colors: ["#E8DCC2", "#C9A227"], count: 30, beatReact: 0.2 },
  },
  espace: {
    palette: {
      primaryColor: "#6C8CFF",
      secondaryColor: "#B4C6FF",
      accentColor: "#FF9DE2",
      backgroundColor: "#02030A",
      backgroundColor2: "#0A1033",
      textColor: "#FFFFFF",
      mutedTextColor: "#9FA8DA",
    },
    headingFont: "Exo2",
    headingScale: 0.95,
    decor: { kind: "stars", colors: ["#FFFFFF", "#B4C6FF", "#FF9DE2"], count: 110, beatReact: 0.3 },
  },
  "jeux-video": {
    palette: {
      primaryColor: "#FF004D",
      secondaryColor: "#FFEC27",
      accentColor: "#00E436",
      backgroundColor: "#0F0F1B",
      backgroundColor2: "#1F1147",
      textColor: "#FFF1E8",
      mutedTextColor: "#C2C3C7",
    },
    headingFont: "PressStart2P",
    headingScale: 0.5,
    decor: { kind: "pixels", colors: ["#FF004D", "#FFEC27", "#00E436", "#29ADFF"], count: 36, beatReact: 0.8 },
  },
};
