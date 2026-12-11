// Thèmes musicaux : harmonie, mélodies (compositions originales), instruments et rythmes.
// Le moteur (composition.ts) les joue sur la structure commune définie par `musicMarkers` :
// intro → thème → groove complet → drive → montée → silence → impact → CTA → accord final.
//
// Conventions :
// - Accords : [fondamentale, quinte, octave, tierce], 2 beats chacun.
// - Mélodies : [beat relatif, durée en beats, note].
// - `theme` (16 beats) boucle de l'entrée du thème jusqu'à la montée ;
//   `impact` boucle de l'impact au CTA ; `cta` du CTA à l'accord final.

export type Note = [beat: number, length: number, pitch: string];
export type SectionId = "intro" | "theme" | "full" | "drive" | "climax";
export type Osc = "sine" | "triangle" | "square" | "sawtooth" | "fatsine" | "fattriangle" | "fatsquare" | "fatsawtooth";

export type Voice = {
  /** synth : oscillateur simple · fm : cloches / célesta · brass : filtre qui s'ouvre à l'attaque. */
  kind: "synth" | "fm" | "brass";
  osc: Osc;
  /** [attack, decay, sustain, release] en secondes. */
  env: [number, number, number, number];
  volume: number;
  /** Passe-bas en Hz (brass : fréquence de base du filtre). */
  filter?: number;
  /** Décalage en octaves. */
  octave?: number;
  vibrato?: number;
  harmonicity?: number;
  modulationIndex?: number;
  from: SectionId;
};

/** [beat dans la mesure, durée, index dans l'accord, décalage d'octave, vélocité]. */
export type BassStep = [number, number, number, number, number];

export type MusicTheme = {
  label: string;
  mood: string;
  key: string;
  swing: number;
  reverb: { decay: number; wet: number };
  delay?: { beats: number; feedback: number; wet: number };
  harmony: { loop: string[][]; build: string[]; impact: string[][]; cta: string[][]; final: string[] };
  melody: { theme: Note[]; impact: Note[]; cta: Note[]; final: string };
  lead: Voice;
  double?: Voice;
  pad: Voice & { mode: "sustain" | "stabs"; tremoloInBuild: boolean };
  bass?: Voice & { pattern: BassStep[] };
  /** Arpège : indices dans l'accord étendu sur 3 octaves (0-3, 4-7 = +12, 8-11 = +24). */
  arp?: Voice & { step: number; climaxStep?: number; pattern: number[] };
  drums: {
    kick?: { from: SectionId; pattern: number[]; tone: "deep" | "soft" | "chip" };
    snare?: { from: SectionId; pattern: number[]; tone: "clap" | "soft" | "chip" };
    hats?: { from: SectionId; step: number; climaxStep?: number; offbeat: boolean; tone: "bright" | "soft" | "chip" };
    toms?: { from: SectionId; pattern: [number, number, string][] };
    shaker?: { from: SectionId; step: number; tone: "sleigh" | "shaker" };
    timpani?: boolean;
  };
  impact: { boom: boolean; cymbal: boolean; riser: boolean };
};

// ---- Accords réutilisés ------------------------------------------------------------
const Dm = ["D2", "A2", "D3", "F3"];
const D = ["D2", "A2", "D3", "F#3"];
const Bb = ["Bb1", "F2", "Bb2", "D3"];
const F = ["F2", "C3", "F3", "A3"];
const C = ["C2", "G2", "C3", "E3"];
const Gm = ["G1", "D2", "G2", "Bb2"];
const G = ["G2", "D3", "G3", "B3"];
const Em = ["E2", "B2", "E3", "G3"];
const Am = ["A1", "E2", "A2", "C3"];
const E = ["E2", "B2", "E3", "G#3"];
const Chigh = ["C3", "G3", "C4", "E4"];
const Amid = ["A2", "E3", "A3", "C4"];

export const musicThemes = {
  aventure: {
    label: "Aventure",
    mood: "cinématique, épique mais retenu",
    key: "ré mineur → cadence Bb – C – D majeur",
    swing: 0,
    reverb: { decay: 3.2, wet: 0.32 },
    harmony: {
      loop: [Dm, Bb, F, C],
      build: ["A1", "E2", "A2", "C#3"],
      impact: [Bb, Gm, C],
      cta: [D, Bb, C],
      final: D,
    },
    melody: {
      theme: [
        [0, 1.5, "A4"], [1.5, 0.5, "D5"], [2, 1, "C5"], [3, 1, "Bb4"],
        [4, 1.5, "A4"], [5.5, 0.5, "F4"], [6, 2, "G4"],
        [8, 1.5, "A4"], [9.5, 0.5, "D5"], [10, 1, "F5"], [11, 1, "D5"],
        [12, 1.5, "C5"], [13.5, 0.5, "A4"], [14, 2, "E5"],
      ],
      impact: [[0, 1.5, "D5"], [1.5, 0.5, "F5"], [2, 1, "G5"], [3, 1, "D5"], [4, 1, "E5"], [5, 1, "G5"]],
      cta: [[0, 2, "F#5"], [2, 1.5, "F5"], [3.5, 0.5, "D5"], [4, 1, "C5"], [5, 1, "E5"]],
      final: "D5",
    },
    lead: { kind: "brass", osc: "fatsawtooth", env: [0.09, 0.3, 0.8, 0.5], volume: -11, filter: 160, octave: -1, from: "theme" },
    double: { kind: "synth", osc: "fatsawtooth", env: [0.15, 0.3, 0.8, 0.4], volume: -21, filter: 1800, from: "full" },
    pad: { kind: "synth", osc: "fattriangle", env: [0.6, 0.3, 0.9, 1], volume: -15, filter: 1800, from: "intro", mode: "sustain", tremoloInBuild: true },
    bass: { kind: "synth", osc: "sawtooth", env: [0.12, 0.3, 0.8, 0.4], volume: -15, filter: 480, from: "intro", pattern: [[0, 1.9, 0, 0, 1], [2, 1.9, 0, 0, 0.9]] },
    arp: { kind: "synth", osc: "fatsawtooth", env: [0.012, 0.18, 0.1, 0.12], volume: -15, filter: 1300, from: "intro", step: 0.5, climaxStep: 0.25, pattern: [2, 6] },
    drums: {
      toms: { from: "full", pattern: [[0, 1, "D2"], [1.5, 0.55, "A2"], [2, 0.8, "D2"], [3, 0.55, "A2"], [3.5, 0.7, "F2"]] },
      timpani: true,
    },
    impact: { boom: true, cymbal: true, riser: true },
  },

  noel: {
    label: "Noël",
    mood: "féerique, chaleureux, boîte à musique",
    key: "sol majeur",
    swing: 0.12,
    reverb: { decay: 3, wet: 0.35 },
    harmony: {
      loop: [G, Em, Chigh, D],
      build: ["D2", "A2", "C3", "F#3"],
      impact: [Chigh, D],
      cta: [G, Em, Chigh],
      final: G,
    },
    melody: {
      theme: [
        [0, 1, "B4"], [1, 0.5, "D5"], [1.5, 0.5, "B4"], [2, 1, "G4"], [3, 1, "E4"],
        [4, 1, "C5"], [5, 0.5, "E5"], [5.5, 0.5, "C5"], [6, 2, "A4"],
        [8, 1, "B4"], [9, 0.5, "D5"], [9.5, 0.5, "G5"], [10, 1, "E5"], [11, 1, "B4"],
        [12, 1, "C5"], [13, 1, "G4"], [14, 2, "A4"],
      ],
      impact: [[0, 1.5, "E5"], [1.5, 0.5, "G5"], [2, 2, "F#5"], [4, 1, "G5"], [5, 1, "E5"]],
      cta: [[0, 1, "D5"], [1, 1, "G5"], [2, 1.5, "B5"], [3.5, 0.5, "G5"], [4, 1, "E5"], [5, 1, "C5"]],
      final: "G5",
    },
    lead: { kind: "fm", osc: "sine", env: [0.002, 1.2, 0, 1.2], volume: -9, harmonicity: 4, modulationIndex: 6, from: "theme" },
    double: { kind: "synth", osc: "fattriangle", env: [0.08, 0.2, 0.6, 0.5], volume: -19, octave: -1, from: "full" },
    pad: { kind: "synth", osc: "fattriangle", env: [0.5, 0.3, 0.85, 1.2], volume: -17, filter: 2200, from: "intro", mode: "sustain", tremoloInBuild: false },
    bass: { kind: "synth", osc: "triangle", env: [0.005, 0.4, 0.2, 0.3], volume: -10, filter: 900, from: "theme", pattern: [[0, 0.5, 0, 0, 1], [1, 0.5, 1, 0, 0.7], [2, 0.5, 0, 0, 0.9], [3, 0.5, 1, 0, 0.7]] },
    arp: { kind: "fm", osc: "sine", env: [0.002, 0.6, 0, 0.6], volume: -21, harmonicity: 3, modulationIndex: 4, octave: 1, from: "full", step: 0.5, pattern: [1, 2, 3, 2] },
    drums: {
      kick: { from: "full", pattern: [0, 2], tone: "soft" },
      snare: { from: "drive", pattern: [1, 3], tone: "soft" },
      shaker: { from: "intro", step: 0.5, tone: "sleigh" },
      timpani: true,
    },
    impact: { boom: true, cymbal: true, riser: true },
  },

  halloween: {
    label: "Halloween",
    mood: "inquiétant, boîte à musique déréglée, orgue",
    key: "la mineur harmonique",
    swing: 0,
    reverb: { decay: 4.5, wet: 0.42 },
    delay: { beats: 0.75, feedback: 0.35, wet: 0.25 },
    harmony: {
      loop: [Am, ["F1", "C2", "F2", "A2"], Dm, E],
      build: ["E2", "B2", "D3", "G#3"],
      impact: [["F1", "C2", "F2", "A2"], E],
      cta: [Am, ["F1", "C2", "F2", "A2"], E],
      final: Am,
    },
    melody: {
      theme: [
        [0, 1.5, "A4"], [1.5, 0.5, "C5"], [2, 1, "B4"], [3, 1, "G#4"],
        [4, 1, "F4"], [5, 0.5, "A4"], [5.5, 0.5, "D5"], [6, 2, "E5"],
        [8, 1.5, "A5"], [9.5, 0.5, "G#5"], [10, 1, "F5"], [11, 1, "E5"],
        [12, 1, "D5"], [13, 1, "F5"], [14, 2, "G#4"],
      ],
      impact: [[0, 1.5, "C6"], [1.5, 0.5, "A5"], [2, 2, "G#5"], [4, 1, "A5"], [5, 1, "F5"]],
      cta: [[0, 1, "E5"], [1, 1, "A5"], [2, 1, "F5"], [3, 1, "C5"], [4, 2, "B4"]],
      final: "A4",
    },
    lead: { kind: "fm", osc: "sine", env: [0.002, 1, 0, 1], volume: -10, harmonicity: 5.01, modulationIndex: 4, vibrato: 0.08, from: "theme" },
    double: { kind: "synth", osc: "fatsquare", env: [0.08, 0.2, 0.9, 0.6], volume: -25, filter: 1400, octave: -1, from: "full" },
    pad: { kind: "synth", osc: "fatsquare", env: [0.4, 0.3, 0.9, 1], volume: -22, filter: 1200, from: "intro", mode: "sustain", tremoloInBuild: true },
    bass: { kind: "synth", osc: "sine", env: [0.02, 0.3, 0.6, 0.4], volume: -9, from: "theme", pattern: [[0, 0.4, 0, 0, 1], [0.5, 0.4, 0, 0, 0.6], [2, 0.4, 0, 0, 0.9], [2.5, 0.4, 0, 0, 0.5]] },
    drums: {
      toms: { from: "full", pattern: [[0, 1, "A1"], [0.5, 0.6, "A1"], [2, 0.8, "E2"], [3.5, 0.5, "C2"]] },
      timpani: true,
    },
    impact: { boom: true, cymbal: true, riser: true },
  },

  festif: {
    label: "Festif",
    mood: "pop funky, cuivres, claps, swing",
    key: "fa majeur",
    swing: 0.1,
    reverb: { decay: 1.8, wet: 0.2 },
    harmony: {
      loop: [F, Dm, Bb, C],
      build: ["C2", "G2", "Bb2", "E3"],
      impact: [Bb, C],
      cta: [F, Dm, C],
      final: F,
    },
    melody: {
      theme: [
        [0, 0.5, "C5"], [0.5, 0.5, "F5"], [1, 0.5, "A5"], [1.5, 0.5, "F5"], [2, 1, "D5"], [3, 0.5, "F5"], [3.5, 0.5, "D5"],
        [4, 1, "Bb4"], [5, 0.5, "D5"], [5.5, 0.5, "F5"], [6, 1.5, "E5"], [7.5, 0.5, "G5"],
        [8, 0.5, "A5"], [8.5, 0.5, "G5"], [9, 1, "F5"], [10, 0.5, "D5"], [10.5, 0.5, "F5"], [11, 1, "A5"],
        [12, 1, "Bb5"], [13, 1, "F5"], [14, 1, "G5"], [15, 1, "E5"],
      ],
      impact: [[0, 1, "D5"], [1, 1, "F5"], [2, 1, "E5"], [3, 1, "G5"], [4, 1, "F5"], [5, 1, "D5"]],
      cta: [[0, 1.5, "C6"], [1.5, 0.5, "A5"], [2, 1, "F5"], [3, 1, "A5"], [4, 1, "G5"], [5, 1, "E5"]],
      final: "F5",
    },
    lead: { kind: "brass", osc: "sawtooth", env: [0.01, 0.15, 0.6, 0.15], volume: -12, filter: 600, from: "theme" },
    double: { kind: "brass", osc: "sawtooth", env: [0.01, 0.15, 0.6, 0.15], volume: -17, filter: 400, octave: -1, from: "full" },
    pad: { kind: "fm", osc: "sine", env: [0.005, 0.8, 0.2, 0.6], volume: -16, harmonicity: 1, modulationIndex: 8, from: "theme", mode: "stabs", tremoloInBuild: false },
    bass: {
      kind: "synth", osc: "sawtooth", env: [0.005, 0.15, 0.3, 0.1], volume: -9, filter: 700, from: "theme",
      pattern: [[0, 0.4, 0, 0, 1], [0.75, 0.2, 2, 0, 0.6], [1.5, 0.4, 1, 0, 0.8], [2, 0.4, 0, 0, 1], [2.75, 0.2, 2, 0, 0.6], [3.5, 0.4, 1, 0, 0.8]],
    },
    drums: {
      kick: { from: "full", pattern: [0, 1, 2, 3], tone: "deep" },
      snare: { from: "theme", pattern: [1, 3], tone: "clap" },
      hats: { from: "intro", step: 0.5, climaxStep: 0.25, offbeat: true, tone: "bright" },
      shaker: { from: "full", step: 0.25, tone: "shaker" },
    },
    impact: { boom: true, cymbal: true, riser: true },
  },

  futuriste: {
    label: "Futuriste",
    mood: "synthwave froide, arpèges, nappes",
    key: "mi mineur",
    swing: 0,
    reverb: { decay: 2.5, wet: 0.28 },
    delay: { beats: 0.75, feedback: 0.35, wet: 0.25 },
    harmony: {
      loop: [Em, C, G, D],
      build: ["B1", "F#2", "B2", "D#3"],
      impact: [C, D],
      cta: [Em, C, D],
      final: Em,
    },
    melody: {
      theme: [
        [0, 1.5, "B4"], [1.5, 0.5, "E5"], [2, 2, "G5"],
        [4, 1, "D5"], [5, 1, "B4"], [6, 2, "A4"],
        [8, 1.5, "B4"], [9.5, 0.5, "E5"], [10, 1, "G5"], [11, 1, "A5"],
        [12, 1.5, "B5"], [13.5, 0.5, "G5"], [14, 2, "F#5"],
      ],
      impact: [[0, 1.5, "E5"], [1.5, 0.5, "G5"], [2, 2, "F#5"], [4, 1.5, "G5"], [5.5, 0.5, "E5"]],
      cta: [[0, 2, "B5"], [2, 1, "G5"], [3, 1, "E5"], [4, 2, "F#5"]],
      final: "E5",
    },
    lead: { kind: "brass", osc: "sawtooth", env: [0.02, 0.3, 0.7, 0.4], volume: -13, filter: 400, vibrato: 0.04, from: "theme" },
    pad: { kind: "synth", osc: "fatsawtooth", env: [0.8, 0.4, 0.8, 1.5], volume: -20, filter: 1200, from: "intro", mode: "sustain", tremoloInBuild: true },
    bass: {
      kind: "synth", osc: "sawtooth", env: [0.005, 0.12, 0.5, 0.08], volume: -10, filter: 500, from: "theme",
      pattern: [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5].map((b, i): BassStep => [b, 0.4, i % 2 ? 2 : 0, 0, i % 2 ? 0.7 : 1]),
    },
    arp: { kind: "synth", osc: "square", env: [0.003, 0.12, 0.1, 0.1], volume: -20, filter: 2500, octave: 1, from: "intro", step: 0.25, pattern: [0, 1, 2, 3, 2, 1] },
    drums: {
      kick: { from: "full", pattern: [0, 1, 2, 3], tone: "deep" },
      snare: { from: "drive", pattern: [1, 3], tone: "clap" },
      hats: { from: "theme", step: 0.5, climaxStep: 0.25, offbeat: true, tone: "soft" },
    },
    impact: { boom: true, cymbal: true, riser: true },
  },

  techno: {
    label: "Techno",
    mood: "hypnotique, kick 4 temps, basse roulante",
    key: "la mineur",
    swing: 0.04,
    reverb: { decay: 1.6, wet: 0.18 },
    delay: { beats: 0.75, feedback: 0.3, wet: 0.15 },
    harmony: {
      loop: [Am, Am, ["F1", "C2", "F2", "A2"], ["G1", "D2", "G2", "B2"]],
      build: Am,
      impact: [["F1", "C2", "F2", "A2"], ["G1", "D2", "G2", "B2"]],
      cta: [Am, ["F1", "C2", "F2", "A2"], ["G1", "D2", "G2", "B2"]],
      final: Am,
    },
    melody: {
      theme: [
        [0, 0.25, "A4"], [0.75, 0.25, "C5"], [1.5, 0.25, "E5"], [2, 0.25, "A4"], [2.75, 0.25, "G4"], [3.5, 0.25, "E4"],
        [4, 0.25, "A4"], [4.75, 0.25, "C5"], [5.5, 0.25, "F5"], [6, 0.25, "G4"], [6.75, 0.25, "B4"], [7.5, 0.25, "D5"],
        [8, 0.25, "A4"], [8.75, 0.25, "C5"], [9.5, 0.25, "E5"], [10, 0.25, "A4"], [10.75, 0.25, "G4"], [11.5, 0.25, "E4"],
        [12, 0.25, "A4"], [12.75, 0.25, "C5"], [13.5, 0.25, "F5"], [14, 0.25, "G5"], [14.75, 0.25, "D5"], [15.5, 0.25, "B4"],
      ],
      impact: [[0, 0.25, "A5"], [0.75, 0.25, "C6"], [1.5, 0.25, "F5"], [2, 0.25, "B5"], [2.75, 0.25, "D6"], [3.5, 0.25, "G5"], [4, 0.25, "A5"], [4.75, 0.25, "C6"], [5.5, 0.25, "F5"]],
      cta: [[0, 0.25, "E5"], [0.75, 0.25, "A5"], [1.5, 0.25, "C6"], [2, 0.25, "F5"], [2.75, 0.25, "A5"], [3.5, 0.25, "C6"], [4, 0.25, "G5"], [4.75, 0.25, "B5"], [5.5, 0.25, "D6"]],
      final: "A5",
    },
    lead: { kind: "brass", osc: "sawtooth", env: [0.003, 0.12, 0.2, 0.1], volume: -14, filter: 700, from: "full" },
    pad: { kind: "synth", osc: "fatsawtooth", env: [1, 0.5, 0.7, 1.5], volume: -22, filter: 900, from: "theme", mode: "sustain", tremoloInBuild: true },
    bass: {
      kind: "synth", osc: "sawtooth", env: [0.002, 0.1, 0.3, 0.05], volume: -9, filter: 400, from: "theme",
      pattern: [0, 1, 2, 3].flatMap((b): BassStep[] => [[b + 0.25, 0.18, 0, 0, 0.7], [b + 0.5, 0.18, 0, 0, 0.9], [b + 0.75, 0.18, 0, 0, 0.7]]),
    },
    drums: {
      kick: { from: "intro", pattern: [0, 1, 2, 3], tone: "deep" },
      snare: { from: "full", pattern: [1, 3], tone: "clap" },
      hats: { from: "theme", step: 0.5, climaxStep: 0.25, offbeat: true, tone: "bright" },
    },
    impact: { boom: true, cymbal: true, riser: true },
  },

  classique: {
    label: "Classique",
    mood: "élégant, cordes et flûte, basse d'Alberti",
    key: "do majeur",
    swing: 0,
    reverb: { decay: 3.5, wet: 0.36 },
    harmony: {
      loop: [Chigh, F, G, Chigh],
      build: ["G2", "D3", "F3", "B3"],
      impact: [F, G],
      cta: [Chigh, Amid, G],
      final: Chigh,
    },
    melody: {
      theme: [
        [0, 1, "E5"], [1, 0.5, "G5"], [1.5, 0.5, "E5"], [2, 1, "A5"], [3, 1, "F5"],
        [4, 1, "D5"], [5, 0.5, "F5"], [5.5, 0.5, "B4"], [6, 2, "C5"],
        [8, 1, "G5"], [9, 0.5, "C6"], [9.5, 0.5, "G5"], [10, 1, "A5"], [11, 1, "C6"],
        [12, 1, "B5"], [13, 0.5, "D6"], [13.5, 0.5, "G5"], [14, 2, "C6"],
      ],
      impact: [[0, 1, "A5"], [1, 1, "C6"], [2, 1, "B5"], [3, 1, "D6"], [4, 1, "C6"], [5, 1, "A5"]],
      cta: [[0, 2, "G5"], [2, 1, "E5"], [3, 1, "C5"], [4, 1, "B4"], [5, 1, "D5"]],
      final: "C5",
    },
    lead: { kind: "synth", osc: "triangle", env: [0.06, 0.2, 0.8, 0.4], volume: -10, vibrato: 0.06, from: "theme" },
    double: { kind: "synth", osc: "fatsawtooth", env: [0.15, 0.3, 0.8, 0.5], volume: -22, filter: 2200, from: "full" },
    pad: { kind: "synth", osc: "fattriangle", env: [0.5, 0.3, 0.85, 1], volume: -18, filter: 1600, from: "intro", mode: "sustain", tremoloInBuild: true },
    bass: { kind: "synth", osc: "sawtooth", env: [0.01, 0.3, 0.4, 0.3], volume: -14, filter: 600, octave: -1, from: "theme", pattern: [[0, 1, 0, 0, 1], [2, 1, 0, 0, 0.85]] },
    arp: { kind: "synth", osc: "triangle", env: [0.005, 0.25, 0.2, 0.2], volume: -17, from: "theme", step: 0.5, climaxStep: 0.25, pattern: [0, 1, 3, 1] },
    drums: { timpani: true },
    impact: { boom: false, cymbal: true, riser: false },
  },

  espace: {
    label: "Espace",
    mood: "ample, flottant, lydien, échos",
    key: "ré lydien",
    swing: 0,
    reverb: { decay: 6, wet: 0.5 },
    delay: { beats: 0.75, feedback: 0.45, wet: 0.3 },
    harmony: {
      loop: [["D2", "A2", "E3", "F#3"], ["D2", "B2", "E3", "G#3"], ["B1", "F#2", "B2", "D3"], ["G1", "D2", "G2", "B2"]],
      build: ["A1", "E2", "A2", "C#3"],
      impact: [["G1", "D2", "G2", "B2"], ["A1", "E2", "A2", "C#3"]],
      cta: [["D2", "A2", "E3", "F#3"], ["D2", "B2", "E3", "G#3"], ["G1", "D2", "G2", "B2"]],
      final: ["D2", "A2", "E3", "F#3"],
    },
    melody: {
      theme: [
        [0, 2, "A4"], [2, 2, "B4"], [4, 3, "F#5"], [7, 1, "C#5"],
        [8, 2, "E5"], [10, 2, "G#5"], [12, 2, "F#5"], [14, 2, "D5"],
      ],
      impact: [[0, 2, "B5"], [2, 2, "C#6"], [4, 2, "D6"]],
      cta: [[0, 2, "A5"], [2, 2, "G#5"], [4, 2, "F#5"]],
      final: "A5",
    },
    lead: { kind: "synth", osc: "sine", env: [0.3, 0.5, 0.8, 2], volume: -11, vibrato: 0.03, from: "theme" },
    double: { kind: "fm", osc: "sine", env: [0.002, 1.5, 0, 1.5], volume: -22, harmonicity: 3.01, modulationIndex: 2, octave: 1, from: "drive" },
    pad: { kind: "synth", osc: "fatsine", env: [1.5, 0.5, 0.9, 3], volume: -14, filter: 2500, from: "intro", mode: "sustain", tremoloInBuild: true },
    bass: { kind: "synth", osc: "sine", env: [0.5, 0.5, 0.9, 1.5], volume: -12, from: "intro", pattern: [[0, 1.9, 0, 0, 1], [2, 1.9, 0, 0, 1]] },
    arp: { kind: "fm", osc: "sine", env: [0.002, 0.8, 0, 0.8], volume: -23, harmonicity: 3.01, modulationIndex: 2, octave: 1, from: "intro", step: 0.5, pattern: [0, 2, 3, 1, 3, 2] },
    drums: { kick: { from: "drive", pattern: [0, 2], tone: "soft" } },
    impact: { boom: true, cymbal: true, riser: true },
  },

  "jeux-video": {
    label: "Jeux vidéo",
    mood: "chiptune 8-bit, ludique",
    key: "do majeur",
    swing: 0,
    reverb: { decay: 0.8, wet: 0.08 },
    harmony: {
      loop: [Chigh, Amid, F, G],
      build: ["G2", "B2", "D3", "F3"],
      impact: [F, G],
      cta: [Chigh, Amid, G],
      final: Chigh,
    },
    melody: {
      theme: [
        [0, 0.5, "E5"], [0.5, 0.5, "G5"], [1, 0.5, "C6"], [1.5, 0.5, "G5"], [2, 0.5, "A5"], [2.5, 0.5, "E5"], [3, 1, "C5"],
        [4, 0.5, "F5"], [4.5, 0.5, "A5"], [5, 0.5, "C6"], [5.5, 0.5, "A5"], [6, 0.5, "B5"], [6.5, 0.5, "G5"], [7, 1, "D5"],
        [8, 0.5, "E5"], [8.5, 0.5, "G5"], [9, 1, "C6"], [10, 0.5, "A5"], [10.5, 0.5, "C6"], [11, 1, "E6"],
        [12, 0.5, "F5"], [12.5, 0.5, "A5"], [13, 1, "C6"], [14, 0.5, "G5"], [14.5, 0.5, "B5"], [15, 1, "D6"],
      ],
      impact: [[0, 0.5, "A5"], [0.5, 0.5, "C6"], [1, 1, "F6"], [2, 0.5, "B5"], [2.5, 0.5, "D6"], [3, 1, "G6"], [4, 0.5, "A5"], [4.5, 0.5, "C6"], [5, 1, "F6"]],
      cta: [[0, 1, "E6"], [1, 0.5, "C6"], [1.5, 0.5, "G5"], [2, 1, "A5"], [3, 1, "C6"], [4, 1, "B5"], [5, 1, "D6"]],
      final: "C6",
    },
    lead: { kind: "synth", osc: "square", env: [0.002, 0.1, 0.6, 0.05], volume: -18, filter: 5000, from: "theme" },
    pad: { kind: "synth", osc: "square", env: [0.002, 0.1, 0.5, 0.05], volume: -28, filter: 3000, from: "full", mode: "stabs", tremoloInBuild: false },
    bass: {
      kind: "synth", osc: "triangle", env: [0.002, 0.1, 0.8, 0.05], volume: -8, from: "theme",
      pattern: [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5].map((b, i): BassStep => [b, 0.4, i % 2 ? 2 : 0, 0, 1]),
    },
    arp: { kind: "synth", osc: "square", env: [0.002, 0.06, 0.3, 0.03], volume: -24, filter: 4000, octave: 1, from: "intro", step: 0.25, pattern: [0, 1, 2, 3] },
    drums: {
      kick: { from: "theme", pattern: [0, 2], tone: "chip" },
      snare: { from: "full", pattern: [1, 3], tone: "chip" },
      hats: { from: "full", step: 0.5, offbeat: false, tone: "chip" },
    },
    impact: { boom: false, cymbal: true, riser: true },
  },
} satisfies Record<string, MusicTheme>;

export type MusicThemeId = keyof typeof musicThemes;
export const musicThemeIds = Object.keys(musicThemes) as MusicThemeId[];
