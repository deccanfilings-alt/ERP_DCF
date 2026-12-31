// Builds the Office files windows (src/office-ui) into dist/office: the
// scripts are bundled (they share src/shared/office-protocol.ts with main).
import { build } from "esbuild";
import { copyFileSync, mkdirSync } from "node:fs";

mkdirSync("dist/office", { recursive: true });
await build({
  entryPoints: { "server-window": "src/office-ui/server-window.ts", "files-window": "src/office-ui/files-window.ts" },
  outdir: "dist/office",
  bundle: true,
  format: "iife",
  target: "chrome140",
  logLevel: "warning",
});
for (const f of ["server.html", "files.html", "office.css"]) copyFileSync(`src/office-ui/${f}`, `dist/office/${f}`);
console.log("office files windows built");
