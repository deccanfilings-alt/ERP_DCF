// Preload for the app's own UI only (never loaded into web pages).
// Exposes a small, allow-listed API; main checks the sender again.
import { contextBridge, ipcRenderer } from "electron";

const CHANNELS = new Set([
  "state:get",
  "office:open",
  "pair",
  "unpair",
  "jobs:list",
  "job:set",
  "break:toggle",
  "tab:new",
  "tab:quick",
  "tab:activate",
  "tab:close",
  "tab:navigate",
  "tab:back",
  "tab:forward",
  "tab:reload",
  "tab:stop",
  "tab:print",
  "tab:zoom",
  "tab:find",
  "tab:external",
  "layout:split",
  "layout:collapse",
  "layout:overlay",
  "crm:reload",
  "crm:home",
  "download:open-folder",
  "download:open",
  "download:cancel",
  "download:open-root",
  "download:clear",
]);

contextBridge.exposeInMainWorld("ws", {
  invoke(channel: string, arg?: Record<string, unknown>): Promise<unknown> {
    if (!CHANNELS.has(channel)) return Promise.reject(new Error(`unknown channel ${channel}`));
    return ipcRenderer.invoke(channel, arg ?? {});
  },
  onState(cb: (state: unknown) => void): void {
    ipcRenderer.on("state", (_e, s) => cb(s));
  },
  /** Keyboard shortcuts handled in main that need the UI: "focus-address" | "find". */
  onCommand(cb: (name: string) => void): void {
    ipcRenderer.on("command", (_e, name) => {
      if (name === "focus-address" || name === "find") cb(name);
    });
  },
});
