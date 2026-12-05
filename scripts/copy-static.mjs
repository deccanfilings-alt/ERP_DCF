// Copies the UI's HTML and CSS next to the compiled app.js.
import { copyFileSync, mkdirSync, readdirSync } from "node:fs";

mkdirSync("dist/renderer", { recursive: true });
for (const f of ["index.html", "styles.css"]) copyFileSync(`src/renderer/${f}`, `dist/renderer/${f}`);
// App icon and tray icons (tray-*.png + @2x for high-DPI screens).
mkdirSync("dist/assets", { recursive: true });
for (const f of readdirSync("src/assets")) copyFileSync(`src/assets/${f}`, `dist/assets/${f}`);
console.log("static files copied");
