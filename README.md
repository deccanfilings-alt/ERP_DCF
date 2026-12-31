# Deccan Filings Workspace (desktop app)

A Windows app (Electron) with the CRM in the left pane and real browser tabs for government portals on the right.
Browsing time is logged per job and sent to the CRM. The plan is in the CRM repo at `docs/workspace.md`.

Repository: `deccanfilings-alt/ERP_DCF` (private).
To install, see [INSTALL.md](INSTALL.md).

## Develop

```
npm install
npm start                 # build + run against https://crm.deccanfilings.com
set DFW_CRM_URL=http://localhost:3000 && npm start   # against a local CRM
npm test                  # unit tests (privacy masking, tracker, queue, links)
npm run typecheck && npm run lint
npm run dist              # Windows installer in release/
```

Dev-only settings:

- `DFW_SMOKE_DIR=<folder>` opens GST, saves pictures of the app's views and its state, then quits (it uses its own profile folder).
- `DFW_DEV_PROTOCOL=1` registers `dfworkspace://` for the dev build.
- `DFW_USER_DATA=<folder>` (dev only) uses a separate profile folder, so tests never touch the real one.
- `DFW_DEVTOOLS=1` enables DevTools in an installed build; then F12 or Ctrl+Shift+I opens them for the pane in focus.

## Layout

| Path | What |
|---|---|
| `src/shared/privacy.ts` | Masking and URL stripping. **Same code** as the CRM's `src/lib/workspace/privacy.ts`; keep both in sync. |
| `src/shared/tracker.ts` | Events in, activity segments out (5-minute cap, idle, blur, break, click count). |
| `src/shared/shift-link.ts` | Linked break: keeps the app's break and the CRM clock together (CRM docs/workspace.md §13). |
| `src/shared/session.ts` | Last session (tabs without ?query/#fragment, and the job) saved to `userData\session.json` and reopened on start. |
| `src/shared/downloads.ts` | Downloads list for the ⬇ button and panel, saved to `userData\downloads.json` (names and folders on this PC only). |
| `src/shared/queue.ts` | Crash-safe local journal (fsync'd JSON lines); rows are deleted after the CRM confirms them. |
| `src/shared/links.ts` | Deep links, quick buttons, download folders, address bar. |
| `src/main/main.ts` | Window, panes, IPC, idle watch, downloads, tray, the update prompt. |
| `src/main/tabs.ts` | Portal tabs (`persist:portals` session). |
| `src/main/crm.ts` | Pairing, device token (DPAPI), job list, sync, update check. |
| `src/main/updater.ts` | Self-update: download, check signature + sha256, install silently (from 0.1.8). |
| `src/shared/media-permissions.ts` | Microphone, camera and screen sharing only for the CRM's own pages (Team Chat calls, 0.1.15; also the CRM opened in a tab, 0.1.16); portals never get them. |
| `src/main/office-server.ts`, `office-host.ts`, `office-client.ts`, `src/office-ui/*`, `src/shared/office-protocol.ts` | Office files (0.1.17): the office PC shares folders, laptops open them over a direct WebRTC connection. See the CRM's docs/office-files.md. |
| `src/shared/cli.ts` | The `dfw` terminal command (0.1.14): reading the request, the safe reply file. `cli/dfw.ps1` is the script. |
| `src/shared/update.ts` | Update checks (pure): versions, the signed message, the built-in public key. |
| `src/preload/ui-preload.ts` | Allow-listed IPC for the app's own UI only. |
| `src/renderer/*` | Job bar, tabs, address bar, dialogs. |

## Security

- Every web page runs with `contextIsolation`, `sandbox` and no Node.js access. There's no preload in web pages and `<webview>` is blocked.
- IPC is accepted only from the app's own `file://` UI, and every argument is checked.
- Permissions are denied except fullscreen and clipboard write. Notifications, camera, microphone and location are refused.
- Only `http(s)` loads in tabs: `file://` and other schemes are blocked, and `dfworkspace://` links are handled by the app.
- DevTools are off in installed builds unless `DFW_DEVTOOLS=1` is set.
- Chromium's private-network checks are switched off so portal pages can reach local signer utilities (emSigner) on `localhost`.
  The trade-off: any site open in the app can also reach `localhost`. Re-check this after the DSC tests.

## Updates

The app updates itself from 0.1.8: it installs only installers signed with the update key (see INSTALL.md, Updates).
`build.publish` in `package.json` still names the feed, so `latest.yml` is produced, but the app never reads it.
Local signer utilities (emSigner etc.) use self-signed certificates on 127.0.0.1; the app accepts those for
loopback addresses in portal tabs only (`certificate-error` in `main.ts`). Every other certificate error is refused.
