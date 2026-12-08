# Deccan Filings Workspace for Chrome

A Chrome extension that logs time spent in Chrome to the CRM, so Gmail, Drive and portal work done in Chrome
(not in the Workspace app) shows up in the owners' Workspace report.

**Before installing on any PC:** staff must be told that Chrome is tracked as well. Add this to the monitoring policy
they signed and have them sign it again.

## What it logs

| Logged | Never logged |
|---|---|
| Time in the Chrome tab in use, on **work sites by name**: Gmail, Google Drive/Docs/Sheets, Google search, WhatsApp Web, the government portals and the CRM (the portal and work lists in `src/shared/privacy.ts`) | The name of any other site: it's logged only as **"other"** |
| For government portals: the page path (no `?query`) and the title, with PAN, Aadhaar, phone, e-mail and GSTIN masked | Page contents, what's typed, clicks, passwords, searches, screenshots, cookies |
| Idle time (no input for 5 minutes, or a locked screen); private breaks (length only) | Anything in Incognito (the extension doesn't run there) |

Time counts only while a Chrome window has focus: time in the Workspace app or another program is not counted twice.
The extension only reads each tab's address and title through Chrome's `tabs` permission. Nothing is injected into pages.
The CRM applies the same "work sites only" rule again to every Chrome device, so even a changed extension can't store
other site names. Only the firm's owners can see the time.

## Build

```
npm run build:extension
```

Makes `dist-extension/files/` (to load unpacked) and `dist-extension/DF-Workspace-Chrome-<version>.zip` (for the
Chrome Web Store). Bump `version` in `extension/manifest.json` for every release.

## Install

**Trying it out (one PC):** open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and choose
`dist-extension/files`. Staff can remove an unpacked extension, and Chrome shows a developer-mode warning, so this is only
for testing.

**For the office (recommended):** so staff can't remove or turn it off:

1. Upload the zip to the Chrome Web Store as **Unlisted** (one-time US$5 developer fee; review takes a few days).
   Unlisted means only people with the link can find it.
2. On each PC, as administrator, force-install it with Chrome's policy (replace `<id>` with the store ID):
   ```
   reg add HKLM\Software\Policies\Google\Chrome\ExtensionInstallForcelist /v 1 /t REG_SZ /d "<id>;https://clients2.google.com/service/update2/crx" /f
   ```
   Chrome then installs it for every Windows user on that PC, keeps it updated from the store, and doesn't let users remove it.
3. Optional, same place: turn off Incognito with `reg add HKLM\Software\Policies\Google\Chrome /v IncognitoModeAvailability /t REG_DWORD /d 1 /f`.
   Without this, Incognito is a way around tracking.

Other browsers (Edge, Firefox) aren't tracked. If staff could use them instead, ask about blocking them.

## Pairing (once per PC and person)

1. In the CRM, open **Workspace** and click **Make a pairing code** (the same code the app uses).
2. Click the extension's icon in Chrome's toolbar (pin it with the puzzle-piece icon), type the code and click **Pair**.
3. The icon's red **OFF** badge disappears: tracking is on. It shows **||** on a private break.

The device appears on the CRM's Workspace page as **Chrome · Windows PC**. Revoking it there stops it (the badge goes
back to **OFF**). Segments wait in Chrome while offline and are sent once a minute.
