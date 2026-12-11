// Export nommé d'après le thème : <outputFile>-<musique>-<visuel>.mp4
// (le mode visuel "off" n'est pas ajouté au nom). Une version par thème, sans écrasement.
// La CLI Remotion est lancée avec Node directement : pas de shell, donc chemins avec espaces ou accents sûrs.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import * as path from "node:path";
import { themeConfig, videoConfig } from "../src/config/video.config";

const suffix = themeConfig.visual === "off" ? themeConfig.music : `${themeConfig.music}-${themeConfig.visual}`;
const { dir, name } = path.parse(videoConfig.outputFile);
const output = path.join(dir, `${name}-${suffix}.mp4`);

const require = createRequire(import.meta.url);
const pkgPath = require.resolve("@remotion/cli/package.json");
const { bin } = JSON.parse(readFileSync(pkgPath, "utf8")) as { bin: Record<string, string> };
const cli = path.join(path.dirname(pkgPath), bin.remotion);

console.log(`Export : ${output}`);
const { status, error } = spawnSync(process.execPath, [cli, "render", "src/index.ts", videoConfig.compositionId, output], {
  stdio: "inherit",
});
if (error) console.error(error);
process.exit(status ?? 1);
