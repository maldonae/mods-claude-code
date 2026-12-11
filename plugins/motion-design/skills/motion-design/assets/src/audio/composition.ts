import type * as ToneLib from "tone";
import { audioConfig, musicMarkers, scenes, themeConfig, totalBeats } from "../config/video.config";
import { beatToSeconds } from "../timing";
import { musicThemes, type MusicTheme, type Note, type SectionId, type Voice } from "./themes";

type Tone = typeof ToneLib;
type Hit = { beat: number; length: number; velocity: number; pitch?: string };
type Poly = ToneLib.PolySynth;

const t = beatToSeconds;
const range = (from: number, to: number, step = 1) => {
  const out: number[] = [];
  for (let b = from; b < to - 1e-9; b += step) out.push(b);
  return out;
};
const within = (b: number, from: number, to: number) => b >= from && b < to;
// Synthés monophoniques (percussions) : déclenchements chronologiques et sans doublon.
const merge = (hits: Hit[]) => {
  const byBeat = new Map<number, Hit>();
  for (const h of hits) {
    const prev = byBeat.get(h.beat);
    if (!prev || h.velocity > prev.velocity) byBeat.set(h.beat, h);
  }
  return [...byBeat.values()].sort((a, b) => a.beat - b.beat);
};
// Humanisation déterministe : même rendu à chaque génération.
const human = (b: number) => 0.9 + 0.1 * Math.abs(Math.sin(b * 12.9898));
const roll = (from: number, to: number, step: number, scale: number, pitch?: string): Hit[] =>
  range(from, to, step).map((b) => ({
    beat: b,
    length: step,
    velocity: scale * (0.15 + (0.85 * (b - from)) / Math.max(to - from, step)),
    pitch,
  }));
const RANK: Record<SectionId, number> = { intro: 0, theme: 1, full: 2, drive: 3, climax: 4 };

/**
 * Les marqueurs doivent rester ordonnés et tenir dans la vidéo : à recalculer dès que les scènes changent.
 * Des marqueurs égaux sont permis (ex. riser = break = impact pour supprimer la montée et le break).
 */
export function assertMusicMarkers(m: typeof musicMarkers, end: number) {
  const order: [string, number][] = [
    ["themeBeat", m.themeBeat],
    ["fullGrooveBeat", m.fullGrooveBeat],
    ["bridgeBeat", m.bridgeBeat],
    ["riserStartBeat", m.riserStartBeat],
    ["breakBeat", m.breakBeat],
    ["impactBeat", m.impactBeat],
    ["ctaBeat", m.ctaBeat],
    ["finalChordBeat", m.finalChordBeat],
  ];
  const errors: string[] = [];
  if (order[0][1] < 0) errors.push("themeBeat doit être >= 0");
  for (let i = 1; i < order.length; i++) {
    if (order[i][1] < order[i - 1][1]) errors.push(`${order[i][0]} (${order[i][1]}) < ${order[i - 1][0]} (${order[i - 1][1]})`);
  }
  if (m.finalChordBeat >= end) errors.push(`finalChordBeat (${m.finalChordBeat}) doit être < totalBeats (${end})`);
  if (m.dropGapBeats < 0 || m.dropGapBeats > m.impactBeat - m.breakBeat) {
    errors.push(`dropGapBeats (${m.dropGapBeats}) doit être entre 0 et impactBeat - breakBeat (${m.impactBeat - m.breakBeat})`);
  }
  if (errors.length > 0) {
    throw new Error(`musicMarkers incohérents avec les scènes (totalBeats = ${end}) :\n- ${errors.join("\n- ")}`);
  }
}

/**
 * Moteur générique : joue le thème musical choisi (`themeConfig.music`) sur la structure
 * commune intro → thème → groove → drive → montée → silence → impact → CTA → accord final.
 */
export async function composeSoundtrack(Tone: Tone) {
  const theme: MusicTheme = musicThemes[themeConfig.music];
  const { harmony, melody, drums } = theme;
  const m = musicMarkers;
  const end = totalBeats;
  assertMusicMarkers(m, end);
  const gapStart = m.impactBeat - m.dropGapBeats;
  const gain = audioConfig.intensity * 10 ** (audioConfig.masterGainDb / 20);
  const sceneStarts = scenes.map((s) => s.startOnBeat);
  const tr = (note: string, semis: number) => (semis ? Tone.Frequency(note).transpose(semis).toNote() : note);
  const swing = (b: number) => (Math.abs((b % 0.5) - 0.25) < 1e-6 ? b + theme.swing * 0.25 : b);

  // ---- Sections, énergie, harmonie ---------------------------------------------------
  const sectionOf = (b: number): SectionId =>
    b < m.themeBeat ? "intro" : b < m.fullGrooveBeat ? "theme" : b < m.bridgeBeat ? "full" : b < m.impactBeat ? "drive" : "climax";
  const on = (from: SectionId, b: number) => RANK[sectionOf(b)] >= RANK[from];
  const isBreak = (b: number) => within(b, m.breakBeat, m.impactBeat);
  const isGap = (b: number) => within(b, gapStart, m.impactBeat);
  const grooving = (from: SectionId, b: number) => on(from, b) && !isBreak(b) && b < m.finalChordBeat;
  const energy = (b: number) => {
    if (b < m.themeBeat) return 0.4 + (0.2 * b) / Math.max(m.themeBeat, 1e-6);
    if (b < m.fullGrooveBeat) return 0.6;
    if (b < m.bridgeBeat) return 0.72;
    if (b < m.impactBeat) return 0.8;
    return 1;
  };
  const cycle = (list: string[][], b: number, from: number) => list[Math.floor((b - from) / 2) % list.length];
  const chordAt = (b: number): string[] => {
    if (b < m.themeBeat) return harmony.loop[0];
    if (b < m.riserStartBeat) return cycle(harmony.loop, b, m.themeBeat);
    if (b < m.impactBeat) return harmony.build;
    if (b < m.ctaBeat) return cycle(harmony.impact, b, m.impactBeat);
    if (b < m.finalChordBeat) return cycle(harmony.cta, b, m.ctaBeat);
    return harmony.final;
  };
  const starts = [
    ...new Set([
      0,
      ...range(m.themeBeat, m.riserStartBeat, 2),
      m.riserStartBeat,
      ...range(m.impactBeat, m.finalChordBeat, 2),
      m.finalChordBeat,
    ]),
  ].sort((a, b) => a - b);
  const chords = starts.map((beat, i) => {
    const next = starts[i + 1] ?? end;
    return { beat, length: Math.max(0.01, (beat < gapStart && next > gapStart ? gapStart : next) - beat), notes: chordAt(beat) };
  });
  // Accord étendu sur 3 octaves pour les arpèges.
  const extended = (notes: string[]) => [...notes, ...notes.map((n) => tr(n, 12)), ...notes.map((n) => tr(n, 24))];

  // ---- Mélodie : thème en boucle, motifs d'impact et de CTA, note finale ------------
  const loopNotes = (notes: Note[], from: number, to: number): Hit[] => {
    const span = Math.max(2, Math.ceil(Math.max(...notes.map(([b, l]) => b + l)) / 2) * 2);
    return range(from, to, span).flatMap((start) =>
      notes
        .filter(([b]) => start + b < to)
        .map(([b, length, pitch]) => ({
          beat: start + b,
          length: Math.min(length, to - (start + b)),
          velocity: energy(start + b),
          pitch,
        })),
    );
  };
  const tune: Hit[] = [
    ...loopNotes(melody.theme, m.themeBeat, m.riserStartBeat),
    ...loopNotes(melody.impact, m.impactBeat, m.ctaBeat),
    ...loopNotes(melody.cta, m.ctaBeat, m.finalChordBeat),
    { beat: m.finalChordBeat, length: end - m.finalChordBeat, velocity: 1, pitch: melody.final },
  ];

  // ---- Bus : instruments → salle (+ écho) → gate (silence) → master (fondu) → limiter -
  const limiter = new Tone.Limiter(-2).toDestination();
  const master = new Tone.Gain(gain).connect(limiter);
  master.gain.setValueAtTime(gain, t(end - audioConfig.fadeOutBeats));
  master.gain.linearRampToValueAtTime(0, t(end));

  const gate = new Tone.Gain(1).connect(master);
  gate.gain.setValueAtTime(1, t(gapStart));
  gate.gain.linearRampToValueAtTime(0.02, t(gapStart + 0.02));
  gate.gain.setValueAtTime(1, t(m.impactBeat));

  const hall = new Tone.Reverb({ decay: theme.reverb.decay, preDelay: 0.03, wet: theme.reverb.wet }).connect(gate);
  await hall.ready;
  const echo = theme.delay
    ? new Tone.FeedbackDelay({ delayTime: t(theme.delay.beats), feedback: theme.delay.feedback, wet: theme.delay.wet }).connect(hall)
    : hall;

  const makeVoice = (v: Voice, dest: ToneLib.InputNode, attackScale = 1): Poly => {
    const [attack, decay, sustain, release] = v.env;
    const envelope = { attack: attack * attackScale, decay, sustain, release };
    const synth: Poly =
      v.kind === "fm"
        ? new Tone.PolySynth(Tone.FMSynth, {
            oscillator: { type: v.osc },
            envelope,
            harmonicity: v.harmonicity ?? 3,
            modulationIndex: v.modulationIndex ?? 4,
            volume: v.volume,
          })
        : v.kind === "brass"
          ? new Tone.PolySynth(Tone.MonoSynth, {
              oscillator: { type: v.osc },
              envelope,
              filter: { type: "lowpass", rolloff: -24, Q: 0.7 },
              filterEnvelope: { attack: attack + 0.03, decay: 0.4, sustain: 0.6, release, baseFrequency: v.filter ?? 200, octaves: 2.3 },
              volume: v.volume,
            })
          : new Tone.PolySynth(Tone.Synth, { oscillator: { type: v.osc }, envelope, volume: v.volume });
    let out: ToneLib.InputNode = dest;
    if (v.filter && v.kind !== "brass") out = new Tone.Filter(v.filter, "lowpass").connect(dest);
    if (v.vibrato) synth.connect(new Tone.Vibrato(5, v.vibrato).connect(out));
    else synth.connect(out);
    return synth;
  };
  const shift = (v: Voice) => 12 * (v.octave ?? 0);

  // Mélodie principale + doublure.
  for (const v of [theme.lead, theme.double]) {
    if (!v) continue;
    const synth = makeVoice(v, v === theme.lead ? echo : hall);
    for (const h of tune.filter((h) => on(v.from, h.beat))) {
      synth.triggerAttackRelease(tr(h.pitch!, shift(v)), t(h.length * 0.95), t(h.beat), h.velocity * (v === theme.lead ? 1 : 0.8));
    }
  }

  // Nappe : tenue ou en accords plaqués à contretemps ; trémolo sur la dominante.
  {
    const { pad } = theme;
    const synth = makeVoice(pad, hall);
    const tremSynth = pad.tremoloInBuild
      ? makeVoice(pad, new Tone.Tremolo(1 / t(0.125), 0.6).connect(hall).start(0), 2)
      : synth;
    // La nappe joue toujours en intro : aucun thème ne démarre dans le silence.
    for (const c of chords.filter((c) => c.beat < m.themeBeat || on(pad.from, c.beat) || c.beat === m.riserStartBeat)) {
      const notes = c.notes.slice(1).map((n) => tr(n, 12 + shift(pad)));
      const isBuild = c.beat === m.riserStartBeat;
      if (pad.mode === "stabs" && !isBuild && c.beat < m.finalChordBeat) {
        for (const b of range(c.beat + 0.5, c.beat + c.length, 1)) synth.triggerAttackRelease(notes, t(0.3), t(swing(b)), energy(b) * human(b));
      } else {
        (isBuild ? tremSynth : synth).triggerAttackRelease(notes, t(c.length), t(c.beat), energy(c.beat));
      }
    }
  }

  // Basse : motif d'une mesure, fondamentale tenue sur l'accord final.
  if (theme.bass) {
    const { bass } = theme;
    const synth = makeVoice(bass, hall);
    for (const bar of range(0, m.finalChordBeat, 4)) {
      for (const [r, length, idx, oct, vel] of bass.pattern) {
        const b = bar + r;
        // La basse joue toujours en intro, avec la nappe : le hook n'est jamais vide.
        if (!(b < m.themeBeat || grooving(bass.from, b)) || isGap(b)) continue;
        const chord = chordAt(b);
        const note = tr(chord[Math.min(idx, chord.length - 1)], 12 * oct + shift(bass));
        synth.triggerAttackRelease(note, t(Math.min(length, m.finalChordBeat - b)), t(swing(b)), vel * human(b) * energy(b));
      }
    }
    synth.triggerAttackRelease(tr(harmony.final[0], shift(bass)), t(end - m.finalChordBeat), t(m.finalChordBeat), 1);
  }

  // Arpège / ostinato.
  if (theme.arp) {
    const { arp } = theme;
    const synth = makeVoice(arp, echo);
    let i = 0;
    for (const b of range(0, m.finalChordBeat, 0.25)) {
      const step = sectionOf(b) === "climax" ? (arp.climaxStep ?? arp.step) : arp.step;
      if (Math.abs(b / step - Math.round(b / step)) > 1e-6 || !on(arp.from, b) || isGap(b)) continue;
      const ext = extended(chordAt(b));
      const note = tr(ext[arp.pattern[i++ % arp.pattern.length] % ext.length], shift(arp));
      synth.triggerAttackRelease(note, t(step * 0.85), t(swing(b)), (i % 2 ? 1 : 0.65) * human(b) * energy(b));
    }
  }

  // ---- Percussions --------------------------------------------------------------------
  const fills = (pitch?: string): Hit[] =>
    sceneStarts
      .filter((s) => s > m.fullGrooveBeat && s !== m.impactBeat)
      .flatMap((s) => range(s - 1, s, 0.25).map((b, i) => ({ beat: b, length: 0.2, velocity: 0.45 + 0.15 * i, pitch })));
  const barHits = (from: SectionId, pattern: number[], vel = 1): Hit[] =>
    range(0, m.finalChordBeat, 4).flatMap((bar) =>
      pattern
        .map((r) => bar + r)
        .filter((b) => grooving(from, b))
        .map((b) => ({ beat: b, length: 0.25, velocity: vel * energy(b) * human(b) })),
    );

  if (drums.kick) {
    const tone = {
      deep: { pitchDecay: 0.05, octaves: 6, decay: 0.35, volume: -4, osc: "sine" as const },
      soft: { pitchDecay: 0.03, octaves: 3, decay: 0.3, volume: -12, osc: "sine" as const },
      chip: { pitchDecay: 0.02, octaves: 4, decay: 0.12, volume: -16, osc: "square" as const },
    }[drums.kick.tone];
    const kick = new Tone.MembraneSynth({
      pitchDecay: tone.pitchDecay,
      octaves: tone.octaves,
      oscillator: { type: tone.osc },
      envelope: { attack: 0.001, decay: tone.decay, sustain: 0, release: 0.08 },
      volume: tone.volume,
    }).connect(gate);
    for (const h of merge(barHits(drums.kick.from, drums.kick.pattern))) kick.triggerAttackRelease("C1", t(0.5), t(h.beat), h.velocity);
  }

  const noise = (type: "white" | "pink", decay: number, volume: number, filter: ToneLib.Filter) =>
    new Tone.NoiseSynth({ noise: { type }, envelope: { attack: 0.001, decay, sustain: 0 }, volume }).connect(filter);

  if (drums.snare) {
    const s = {
      clap: noise("white", 0.17, -9, new Tone.Filter(1800, "bandpass").connect(hall)),
      soft: noise("pink", 0.12, -17, new Tone.Filter(3500, "lowpass").connect(hall)),
      chip: noise("white", 0.06, -19, new Tone.Filter(1500, "highpass").connect(gate)),
    }[drums.snare.tone];
    for (const h of merge([...barHits(drums.snare.from, drums.snare.pattern), ...fills().filter((h) => on(drums.snare!.from, h.beat))])) {
      s.triggerAttackRelease(t(h.length * 0.5), t(h.beat), h.velocity);
    }
  }

  if (drums.hats) {
    const { hats } = drums;
    const tone = { bright: [0.035, -14, 8000], soft: [0.03, -19, 9000], chip: [0.02, -22, 6000] }[hats.tone];
    const hat = noise("white", tone[0], tone[1], new Tone.Filter(tone[2], "highpass").connect(gate));
    const hits = range(0, m.finalChordBeat, 0.25)
      .filter((b) => {
        const step = sectionOf(b) === "climax" ? (hats.climaxStep ?? hats.step) : hats.step;
        if (Math.abs(b / step - Math.round(b / step)) > 1e-6 || !grooving(hats.from, b)) return false;
        return !hats.offbeat || step < 0.5 || b % 1 === 0.5;
      })
      .map((b) => ({ beat: swing(b), length: 0.05, velocity: (b % 1 === 0.5 ? 1 : 0.55) * human(b) * energy(b) }));
    for (const h of hits) hat.triggerAttackRelease(t(h.length), t(h.beat), h.velocity);
  }

  if (drums.shaker) {
    const { shaker } = drums;
    const filter =
      shaker.tone === "sleigh"
        ? new Tone.Filter({ type: "bandpass", frequency: 9000, Q: 1.5 }).connect(hall)
        : new Tone.Filter(6000, "highpass").connect(hall);
    const s = noise("white", shaker.tone === "sleigh" ? 0.08 : 0.04, shaker.tone === "sleigh" ? -14 : -20, filter);
    for (const b of range(0, m.finalChordBeat, shaker.step).filter((b) => grooving(shaker.from, b))) {
      s.triggerAttackRelease(t(0.1), t(swing(b)), (b % 1 === 0 ? 1 : 0.6) * human(b) * energy(b));
    }
  }

  if (drums.toms) {
    const { toms } = drums;
    const tom = new Tone.MembraneSynth({
      pitchDecay: 0.05,
      octaves: 2,
      envelope: { attack: 0.002, decay: 0.45, sustain: 0, release: 0.2 },
      volume: -9,
    }).connect(new Tone.Filter(1100, "lowpass").connect(hall));
    const hits = merge([
      ...range(0, m.finalChordBeat, 4).flatMap((bar) =>
        toms.pattern
          .map(([r, v, pitch]) => ({ beat: bar + r, length: 0.4, velocity: v * energy(bar + r) * human(bar + r), pitch }))
          .filter((h) => grooving(toms.from, h.beat)),
      ),
      ...fills(toms.pattern[0][2]).filter((h) => on(toms.from, h.beat)),
    ]);
    for (const h of hits) tom.triggerAttackRelease(h.pitch!, t(h.length), t(h.beat), h.velocity);
  }

  if (drums.timpani) {
    const timpani = new Tone.MembraneSynth({
      pitchDecay: 0.012,
      octaves: 1.2,
      envelope: { attack: 0.003, decay: 1.4, sustain: 0, release: 0.4 },
      volume: -8,
    }).connect(new Tone.Filter(900, "lowpass").connect(hall));
    const timp = (note: string) => Tone.Frequency(36 + (Tone.Frequency(note).toMidi() % 12), "midi").toNote();
    const hits = merge([
      { beat: 0, length: 1, velocity: 0.45, pitch: timp(chordAt(0)[0]) },
      ...sceneStarts.filter((b) => b > 0).map((b) => ({ beat: b, length: 1, velocity: energy(b), pitch: timp(chordAt(b)[0]) })),
      ...roll(m.riserStartBeat, gapStart, 0.125, 0.4, timp(harmony.build[0])),
      ...roll(m.finalChordBeat + 0.5, end, 0.125, 0.3, timp(harmony.final[0])),
    ]);
    for (const h of hits) timpani.triggerAttackRelease(h.pitch!, t(Math.max(h.length, 0.5)), t(h.beat), h.velocity);
  }

  // ---- Montée, silence et impact --------------------------------------------------------
  if (theme.impact.riser) {
    // Roulement feutré + souffle qui monte jusqu'au silence.
    const snareRoll = noise("pink", 0.1, -22, new Tone.Filter(3500, "lowpass").connect(hall));
    for (const h of roll(m.riserStartBeat + 1, gapStart, 0.125, 1)) snareRoll.triggerAttackRelease(t(h.length), t(h.beat), h.velocity);
    const swell = new Tone.Gain(0).connect(new Tone.Filter({ type: "bandpass", frequency: 5000, Q: 0.5 }).connect(hall));
    new Tone.Noise("pink").connect(swell).start(t(m.riserStartBeat)).stop(t(gapStart));
    swell.gain.setValueAtTime(0, t(m.riserStartBeat));
    swell.gain.linearRampToValueAtTime(0.14, t(gapStart - 0.02));
    swell.gain.linearRampToValueAtTime(0, t(gapStart));
  }
  if (theme.impact.cymbal) {
    const cymbal = noise("pink", 2.4, -22, new Tone.Filter({ type: "bandpass", frequency: 6000, Q: 0.5 }).connect(hall));
    // Beat 0 : accent doux qui signale le départ (hook).
    // Synthé monophonique : instants dédoublonnés et triés (des marqueurs peuvent coïncider).
    for (const b of [...new Set([0, m.fullGrooveBeat, m.impactBeat, m.ctaBeat])].sort((a, b) => a - b)) {
      cymbal.triggerAttackRelease(t(2.5), t(b), b < m.impactBeat ? 0.5 : 1);
    }
  }
  if (theme.impact.boom) {
    const boom = new Tone.MembraneSynth({
      pitchDecay: 0.25,
      octaves: 2.5,
      envelope: { attack: 0.004, decay: 1.4, sustain: 0, release: 0.3 },
      volume: -9,
    }).connect(gate);
    const root = (notes: string[]) => tr(Tone.Frequency(24 + (Tone.Frequency(notes[0]).toMidi() % 12), "midi").toNote(), 0);
    boom.triggerAttackRelease(root(chordAt(m.impactBeat)), t(2), t(m.impactBeat), 1);
    if (m.ctaBeat > m.impactBeat) boom.triggerAttackRelease(root(chordAt(m.ctaBeat)), t(2), t(m.ctaBeat), 0.7);
  }
}
