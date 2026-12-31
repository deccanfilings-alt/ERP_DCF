// Preload for the Office files windows only (the laptop's "Office files"
// window and the office PC's hidden connection window). Allow-listed
// channels; main checks the sender again.
import { contextBridge, ipcRenderer } from "electron";

const INVOKE = new Set([
  "office:status",
  "office:connect",
  "office:keep",
  "office:end",
  "office:save-start",
  "office:save-chunk",
  "office:save-end",
  "office:show",
  "office:pick-upload",
  "office:read-upload",
  "office:done-upload",
  "office:host-status",
  "office:host-start",
  "office:host-add",
  "office:host-remove",
  "office:host-stop",
]);
const SEND = new Set(["office-host:answer", "office-host:open", "office-host:in", "office-host:closed"]);
const ON = new Set(["office-host:offer", "office-host:out", "office-host:drop", "office:host-changed"]);

contextBridge.exposeInMainWorld("officeBridge", {
  invoke(channel: string, arg?: Record<string, unknown>): Promise<unknown> {
    if (!INVOKE.has(channel)) return Promise.reject(new Error(`unknown channel ${channel}`));
    return ipcRenderer.invoke(channel, arg ?? {});
  },
  send(channel: string, arg: unknown): void {
    if (SEND.has(channel)) ipcRenderer.send(channel, arg);
  },
  on(channel: string, cb: (arg: unknown) => void): void {
    if (ON.has(channel)) ipcRenderer.on(channel, (_e, arg) => cb(arg));
  },
});
