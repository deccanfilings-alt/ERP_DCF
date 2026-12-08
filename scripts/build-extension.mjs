// Builds the Chrome extension into dist-extension/ (load it unpacked, or zip
// it for the Chrome Web Store: dist-extension/DF-Workspace-Chrome-<version>.zip).
import { build } from "esbuild";
import { copyFileSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";

const out = "dist-extension";
rmSync(out, { recursive: true, force: true });
mkdirSync(`${out}/files`, { recursive: true });
await build({
  entryPoints: { background: "src/extension/background.ts", popup: "src/extension/popup.ts" },
  outdir: `${out}/files`,
  bundle: true,
  format: "iife",
  target: "chrome120",
  logLevel: "warning",
});
for (const f of ["manifest.json", "popup.html", "popup.css"]) copyFileSync(`extension/${f}`, `${out}/files/${f}`);
copyFileSync("src/assets/icon.png", `${out}/files/icon.png`);

const { version } = JSON.parse(readFileSync("extension/manifest.json", "utf8"));
const zip = `${out}/DF-Workspace-Chrome-${version}.zip`;
if (process.platform === "win32") {
  execFileSync("powershell.exe", ["-NoProfile", "-Command", `Compress-Archive -Path '${out}/files/*' -DestinationPath '${zip}' -Force`]);
  console.log(`Built ${out}/files (load unpacked) and ${zip} (Chrome Web Store).`);
} else {
  console.log(`Built ${out}/files (load unpacked).`);
}
