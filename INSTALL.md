# Installing Deccan Filings Workspace

**Before installing on any PC:** the staff member who uses it must have signed the monitoring policy.

## 1. Run the installer

1. On the PC, sign in to the CRM in Chrome and click **Workspace app → Download the app (Windows)** in the header
   (or **Download the app** on the Workspace page). Or copy `DF-Workspace-Setup-<version>.exe` to the PC.
2. Double-click it. Windows may show **"Windows protected your PC"**, because the app is not code-signed yet.
   Click **More info** and then **Run anyway**.
3. It installs straight away for the signed-in Windows user (no admin password, from version 0.1.8),
   adds Desktop and Start Menu shortcuts, and opens.

**PCs that have 0.1.7 or older (once only):** those versions installed for all users. Before installing 0.1.8:
open **Windows Settings → Apps → Installed apps**, find **Deccan Filings Workspace**, choose **Uninstall**
(this needs the admin password, one last time), then install 0.1.8 as above.
Pairing, portal logins, unsent time, the downloads list and `C:\DF Workspace` are kept: they live in the user's profile.

## 2. Pair the app with the CRM (once per PC and person)

1. Open **Deccan Filings Workspace**. The CRM opens in the left pane. Sign in there.
2. In the CRM menu, open **Workspace** and click **Make a pairing code**.
3. Type the 8-character code into the app's **Pair with the CRM** box and click **Pair**.
   The code works once, within 10 minutes.

The app keeps its device key encrypted with Windows (DPAPI) under the user's profile.
To stop a PC from sending time, revoke it on the CRM's Workspace page, or click your name in the app and choose **Unpair this PC**.

## 3. Daily use

- **Working on:** click **Change** to pick the job you're working on, or **None** for general work.
  The **Open in Workspace** buttons on a CRM job open the job straight in the app, with the right portal.
- **Portal buttons:** GST, Income Tax, MCA, TRACES and Google open as tabs on the right. Portal logins are remembered.
- **Downloads** go to `C:\DF Workspace\<Client>\<Order - Service>\`, or to `C:\DF Workspace\Unsorted\` with no job. If that folder can't be created, the app uses `Documents\DF Workspace` instead. Files downloaded before version 0.1.5 stay in `Documents\DF Workspace`.
  The **⬇ button** at the top right of the address bar shows progress and turns green when a file is done.
  Click it to see all downloads (kept after a restart): **Open**, **Show in folder**, **Cancel**, or **Open downloads folder**.
- **Private break** pauses tracking. Only the length of the break is logged.
  - If you are clocked in on the CRM, the break also pauses your CRM clock, and a break you take in the CRM pauses the app (0.1.12+). One press is enough.
  - After you clock out in the CRM, the app shows **Clocked out** and records nothing until you clock in again.
- **Open in Chrome:** use this if a portal doesn't work in the app. It's logged as "opened outside the app".
- **Closing and reopening:** your open tabs and the job you were on come back when you start the app again, even after a restart. You don't need a new pairing code. Open it from the Start menu, the Desktop shortcut, or the **Workspace app** button at the top of any CRM page. That button can also open GST, Income Tax, MCA or TRACES straight in the app.
- The tray icon is always visible. Green means tracking is on, and amber means you're on a private break.
- **Updates:** the app downloads new versions itself and asks **Restart now** or **Later**. With Later (from 0.1.13) it updates by itself while you are away from the PC: on a break, after you clock out, at night, or once a day has passed. It never restarts while you are working. Your tabs and job come back afterwards.
- **Start with Windows:** the app opens by itself when you sign in to Windows (from version 0.1.6). To turn this off, right-click the tray icon and untick **Start with Windows**; it stays off after that.

## What is and isn't recorded

| Recorded | Never recorded |
|---|---|
| Site (domain) and time per job; idle time | Keystrokes, form fields, passwords |
| For government portals: the page path (no `?query`) and page title, with PAN, Aadhaar, phone, e-mail and GSTIN masked | Page contents, screenshots, the clipboard, cookies |
| Private breaks (length only) | Search terms, and full addresses of non-portal sites |
| The **number** of mouse clicks in website tabs (from version 0.1.7) | Where you clicked, what you clicked on, or any text on the page |

Tracking runs only while the app is open, and the CRM pane itself is not tracked.
Only the firm's **owners** can see recorded time in the CRM. Team Leaders and staff can't, not even their own.
Clicks are not counted in the CRM pane, during a private break, or while the PC is idle.

**Before installing 0.1.7 or later:** staff must be told that click counts are recorded (update the monitoring policy they signed).

## Updates

From **0.1.8** the app updates itself:

1. A paired app checks the CRM a minute after it starts and then every hour.
2. If there's a newer version, it downloads it in the background.
3. It shows **"Version x.y.z is ready"** with **Restart now** / **Later**. **Later** installs it the next time the app is closed
   (the tray menu also has **Restart to update**).
4. The update installs silently in under a minute and the app reopens, with its tabs and job.

**Check or update by hand (0.1.14+).** The tray menu shows the version and has **Check for updates**. From a
terminal (PowerShell or Command Prompt) on that PC:

| Command | What it does |
|---|---|
| `dfw status` | Installed version, newest version on the CRM, and any update waiting |
| `dfw check` | Check now; a newer version is downloaded and verified, then waits (no pop-up) |
| `dfw update` | Check, download, verify and install now; the app closes and reopens in under a minute |

`dfw` downloads nothing itself: it asks the running app (starting it if needed), so every update still goes through
the same signature and checksum checks. The app puts `dfw.cmd` in `%LOCALAPPDATA%\Microsoft\WindowsApps` (already on
PATH) the first time 0.1.14 starts; open a new terminal after that. Uninstalling removes it. The script itself is
`resources\cli\dfw.ps1` in the install folder.

**Safety:** the app installs an update only if it was signed with the update key and the file matches the signed
checksum. The private key is only on the publisher's PC (`%USERPROFILE%\.dfw-signing\workspace-update-key.pem`,
never in Git). The app carries the public key. So someone who got into the CRM or the storage bucket still couldn't
push a fake update. **Keep a backup copy of the private key** (e.g. on a USB stick in a safe place). Without it, new
versions can't update themselves, and every PC would need one manual install of a version with a new key.

**To publish a new version:** build it (`npm run dist` here), then in the CRM repo run
`node scripts/upload-workspace-installer.mjs "<path to the .exe>"`. The script signs it with the key; it refuses to
upload without one. Staff can also still download the installer from the CRM and run it over the old one.

## Troubleshooting a portal (DevTools)

1. Quit the app from the tray icon (right-click, **Quit**).
2. Open Command Prompt and run:
   ```
   set DFW_DEVTOOLS=1
   "%LOCALAPPDATA%\Programs\Deccan Filings Workspace\Deccan Filings Workspace.exe"
   ```
3. In the portal tab, press **F12** (or Ctrl+Shift+I). Open the **Console** tab and take a screenshot of any red errors.
