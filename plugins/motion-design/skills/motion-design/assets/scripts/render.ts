// Export nommé d'après le thème : <outputFile>-<musique>-<visuel>.mp4
// (le mode visuel "off" n'est pas ajouté au nom). Une version par thème, sans écrasement.
import { spawnSync } from "node:child_process";
import { themeConfig, videoConfig } from "../src/config/video.config";

const suffix = themeConfig.visual === "off" ? themeConfig.music : `${themeConfig.music}-${themeConfig.visual}`;
const output = videoConfig.outputFile.replace(/\.mp4$/, `-${suffix}.mp4`);

console.log(`Export : ${output}`);
const { status } = spawnSync("npx", ["remotion", "render", "src/index.ts", videoConfig.compositionId, output], {
  stdio: "inherit",
  shell: process.platform === "win32",
});
process.exit(status ?? 1);
