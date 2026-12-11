import type { ReactNode } from "react";
import { AbsoluteFill, random, useCurrentFrame } from "remotion";
import { musicMarkers, themeConfig, videoConfig } from "../config/video.config";
import { frameToBeat } from "../timing";
import { visualThemes } from "../visual/themes";
import { beatPulse } from "./ui";

const { width: W, height: H, brand } = videoConfig;
const { decor } = visualThemes[themeConfig.music];

// Particules déterministes (même rendu à chaque frame et à chaque export).
const items = Array.from({ length: decor.count }, (_, i) => ({
  x: random(`x-${i}`),
  y: random(`y-${i}`),
  s: random(`s-${i}`),
  p: random(`p-${i}`),
  color: decor.colors[i % decor.colors.length],
}));
const wrap = (v: number, max: number) => ((v % max) + max) % max;

/** Décor animé du thème visuel, calé sur le beat (pulse) et figé pendant le break. */
export const ThemedBackground = () => {
  const frame = useCurrentFrame();
  const beat = frameToBeat(frame);
  const { fullGrooveBeat, breakBeat, impactBeat } = musicMarkers;
  const inBreak = beat >= breakBeat && beat < impactBeat;
  const pulse = inBreak ? 0 : beatPulse(beat, 4) * (beat < fullGrooveBeat ? 0.6 : 1) * decor.beatReact;

  const shapes: Record<typeof decor.kind, () => ReactNode> = {
    snow: () =>
      items.map((it, i) => (
        <circle
          key={i}
          cx={it.x * W + Math.sin(frame / 40 + it.p * 6) * 20}
          cy={wrap(it.y * H + frame * (0.6 + it.s * 1.6), H + 20) - 10}
          r={2 + it.s * 4}
          fill={it.color}
          opacity={0.45 + 0.4 * it.s + 0.2 * pulse}
        />
      )),
    dust: () =>
      items.map((it, i) => (
        <circle
          key={i}
          cx={wrap(it.x * W + frame * (0.2 + 0.4 * it.s), W)}
          cy={it.y * H + Math.sin(frame / 50 + it.p * 6) * 30}
          r={1.5 + it.s * 3}
          fill={it.color}
          opacity={0.25 + 0.35 * it.s + 0.4 * pulse}
          style={{ filter: `drop-shadow(0 0 6px ${it.color})` }}
        />
      )),
    embers: () =>
      items.map((it, i) => (
        <circle
          key={i}
          cx={it.x * W + Math.sin(frame / 25 + it.p * 6) * 25}
          cy={H - wrap(it.y * H + frame * (1 + it.s * 2), H + 40)}
          r={2 + it.s * 3}
          fill={it.color}
          opacity={0.35 + 0.4 * Math.abs(Math.sin(frame / 6 + it.p * 10)) + 0.3 * pulse}
          style={{ filter: `drop-shadow(0 0 8px ${it.color})` }}
        />
      )),
    confetti: () =>
      items.map((it, i) => {
        const x = it.x * W + Math.sin(frame / 30 + it.p * 6) * 40;
        const y = wrap(it.y * H + frame * (1.5 + it.s * 2), H + 40) - 20;
        return (
          <rect
            key={i}
            x={-5}
            y={-9}
            width={10}
            height={18}
            rx={2}
            fill={it.color}
            opacity={0.75}
            transform={`translate(${x} ${y}) rotate(${frame * (2 + it.s * 4) + it.p * 360}) scale(${1 + 0.3 * pulse})`}
          />
        );
      }),
    grid: () => {
      // Sol en perspective qui défile au tempo (2 lignes par beat) sous l'horizon.
      const horizon = H * 0.62;
      const lines = Array.from({ length: decor.count }, (_, k) => {
        const z = wrap(k + beat * 2, decor.count) / decor.count;
        return horizon + (H - horizon) * z * z;
      });
      const opacity = 0.22 + 0.45 * pulse;
      return (
        <g stroke={decor.colors[0]} strokeWidth={2} opacity={opacity}>
          {lines.map((y, k) => (
            <line key={`h${k}`} x1={0} x2={W} y1={y} y2={y} />
          ))}
          {Array.from({ length: 17 }, (_, j) => j - 8).map((j) => (
            <line key={`v${j}`} x1={W / 2 + j * 40} y1={horizon} x2={W / 2 + j * 260} y2={H} />
          ))}
          <line x1={0} x2={W} y1={horizon} y2={horizon} stroke={decor.colors[1]} strokeWidth={3} />
        </g>
      );
    },
    strobe: () => {
      const scan = wrap(beat / 2, 1) * H;
      return (
        <g>
          {items.map((it, i) => (
            <rect
              key={i}
              x={0}
              y={it.y * H}
              width={W}
              height={2 + it.s * 5}
              fill={it.color}
              opacity={(i % 4 === Math.floor(beat) % 4 ? 0.5 : 0.08) * (0.3 + pulse)}
            />
          ))}
          <rect x={0} y={scan} width={W} height={3} fill={decor.colors[0]} opacity={0.35} />
        </g>
      );
    },
    stars: () =>
      items.map((it, i) => (
        <circle
          key={i}
          cx={wrap(it.x * W - frame * (0.05 + it.s * 0.3), W)}
          cy={it.y * H}
          r={0.8 + it.s * 2}
          fill={it.color}
          opacity={0.3 + 0.6 * Math.abs(Math.sin(frame / 20 + it.p * 20)) + 0.2 * pulse}
        />
      )),
    pixels: () =>
      items.map((it, i) => {
        // Chute quantifiée sur les croches : mouvement « rétro » par à-coups.
        const size = 12 + Math.round(it.s * 3) * 6;
        const x = Math.round((it.x * W) / 24) * 24;
        const y = wrap(it.y * H + Math.floor(beat * 2) * (20 + it.s * 20), H + 40) - 20;
        return <rect key={i} x={x} y={Math.round(y / 6) * 6} width={size} height={size} fill={it.color} opacity={0.4 + 0.3 * pulse} />;
      }),
  };

  return (
    <AbsoluteFill
      style={{
        // Aplat de secours si le dégradé est invalide ; backgroundColor2 facultatif.
        backgroundColor: brand.backgroundColor,
        backgroundImage: `radial-gradient(120% 90% at 80% 100%, ${brand.backgroundColor2 ?? brand.backgroundColor} 0%, ${brand.backgroundColor} 65%)`,
      }}
    >
      <svg width={W} height={H} style={{ position: "absolute", inset: 0, opacity: 0.8 }}>
        {shapes[decor.kind]()}
      </svg>
      {(decor.kind === "pixels" || decor.kind === "strobe") && (
        <AbsoluteFill
          style={{ background: "repeating-linear-gradient(0deg, #0000 0 3px, #0006 3px 4px)", pointerEvents: "none" }}
        />
      )}
      <AbsoluteFill style={{ background: "radial-gradient(90% 80% at 50% 45%, #0000 55%, #000A 100%)" }} />
    </AbsoluteFill>
  );
};
