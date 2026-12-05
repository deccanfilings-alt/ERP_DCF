# DSC and portal test: Workspace app

**Goal:** find out whether DSC signing and the four portals work inside the Workspace app on a real office PC.
**Rule for the whole test: harmless actions only.** Log in, open pages, look at lists, and download your own copies.
**Never** file, submit, pay, register, associate, update or sign anything for real.
If a button would send something to the department, stop there and click **Cancel** or close the dialog.

Each portal takes about 10 minutes, so plan for about an hour.

---

## 0. Before you start (once)

| # | Check | Done |
|---|---|---|
| 1 | You have installer **DF-Workspace-Setup-0.1.4.exe** or newer (F12 and local-signer support are in it). Run it over the old version. | ☐ |
| 2 | The DSC token is plugged in, and its driver is installed (ePass, ProxKey, HYP2003 or similar). The token shows in its own tool. | ☐ |
| 3 | The signer utilities are installed and running (tray icon visible): **emSigner** (GST, MCA, and TRACES if it asks) and **emBridge** (Income Tax). | ☐ |
| 4 | **Baseline in Chrome:** on the same PC, the DSC step you're about to test works in normal Chrome. If it fails in Chrome too, the problem is the token, driver or utility, not the app. Fix that first. | ☐ |
| 5 | Start the app with DevTools on: quit it from the tray (right-click, **Quit**), open Command Prompt, and run the two lines below. | ☐ |
| 6 | In the app, set **Working on** to **None**, or to a job whose name starts with "TEST –". | ☐ |
| 7 | Make a folder for evidence: `Documents\DF Workspace\DSC test <date>\`. | ☐ |

```
set DFW_DEVTOOLS=1
"C:\Program Files\Deccan Filings Workspace\Deccan Filings Workspace.exe"
```

---

## 1. When something fails: what to record

Record **all five** for every failure. Name the files `<portal>-<step>-<n>.png`, for example `gst-3-1.png`.

1. **Screenshot of the app window** at the moment it fails (Win+Shift+S, then **Window**). Include the error message.
2. **Console errors:** click inside the portal tab, press **F12**, and open the **Console** tab. Screenshot every red line.
   If it's long, right-click in the console, choose **Save as…**, and save it to the evidence folder.
3. **Network:** in the same DevTools window, open **Network**, type `127.0.0.1` in the filter box, and repeat the step.
   Screenshot the list. A red row or `(failed)` means the page couldn't reach the signer utility; note the status shown.
4. **The signer utility's state:** is its tray icon there? Did it pop up a window? Screenshot any message it shows.
5. **Same step in Chrome:** click **Open in Chrome** in the app and repeat. Note whether it works there.

Also write down the **time** (so it can be matched with the app's activity log), and the exact step number from the lists below.

> **Privacy:** these screenshots show client GSTINs, PANs and names. Keep them in the evidence folder only.
> Don't send them on WhatsApp or by email. Share the folder on the office drive or hand it over in person.

---

## 2. GST: services.gst.gov.in

Signer: **emSigner**. Use a client whose DSC is already registered on GST.

| # | Step (harmless) | Pass if | Result |
|---|---|---|---|
| 1 | Click **GST** in the app. Log in (username, password, captcha). | Dashboard opens, and you stay logged in when you move between pages. | ☐ Pass ☐ Fail |
| 2 | **Services → Returns → View Filed Returns**. Pick a past period and open the list. | The list loads. | ☐ ☐ |
| 3 | Download one filed return PDF from that list. | The file is saved under `Documents\DF Workspace\…`. | ☐ ☐ |
| 4 | **My Profile → Register / Update DSC**. | The page finds emSigner (no "emSigner not running / not installed" message) and lists the certificate on the token. | ☐ ☐ |
| 5 | **Stop.** Click **Cancel** or close the certificate dialog. Do **not** click Proceed or Sign. | Nothing was registered or changed. | ☐ |
| 6 | Log out. | | ☐ |

**Never:** file a return, submit or sign with DSC, use "Proceed to file", make a payment, or change the registered DSC.
**Fallback:** if step 4 fails in the app but works in Chrome, do the DSC steps for GST in Chrome (use **Open in Chrome**). Do everything else in the app.

---

## 3. Income Tax: eportal.incometax.gov.in

Signer: **emBridge** (the portal offers to download it if it's missing).

| # | Step (harmless) | Pass if | Result |
|---|---|---|---|
| 1 | Click **Income Tax**. Log in with user ID and password. | Dashboard opens. | ☐ Pass ☐ Fail |
| 2 | **e-File → Income Tax Returns → View Filed Returns**. | The list loads. | ☐ ☐ |
| 3 | Download one ITR-V or acknowledgement PDF. | The file is saved under `Documents\DF Workspace\…`. | ☐ ☐ |
| 4 | Log out. On the login page, enter a user ID whose DSC is registered and choose the **DSC** login option. | The page finds emBridge and shows the certificate on the token. | ☐ ☐ |
| 5 | Complete the DSC login (this only logs in; nothing is filed). | Dashboard opens. | ☐ ☐ |
| 6 | **My Profile → Register DSC:** open the page only. | The page finds emBridge. Then **Cancel**. Don't re-register. | ☐ ☐ |
| 7 | Log out. | | ☐ |

**Never:** e-verify or file a return, submit a response to a notice, register or replace a DSC, or make a payment.
**Fallback:** DSC login and e-verify in Chrome; everything else in the app.

---

## 4. MCA V3: www.mca.gov.in, with emSigner

Signer: **emSigner**. Use a director or professional whose DSC is already associated.

| # | Step (harmless) | Pass if | Result |
|---|---|---|---|
| 1 | Click **MCA**. Log in (user ID, password, captcha). | Dashboard opens. | ☐ Pass ☐ Fail |
| 2 | **MCA Services → Master Data → View Company / LLP Master Data**. Look up a client company. | The details load. | ☐ ☐ |
| 3 | **My Workspace** (or the dashboard): open the list of your filed forms or SRNs. | The list loads. | ☐ ☐ |
| 4 | Open the **Associate DSC** page. | The page finds emSigner (no "emSigner not running" message) and lists the certificate. | ☐ ☐ |
| 5 | **Stop.** Click **Cancel**. Do **not** associate or re-associate. | Nothing changed. | ☐ |
| 6 | Log out. | | ☐ |

**Never:** file or upload an e-form, affix DSC to a form, pay fees, or associate or change a DSC.
**Fallback:** do the MCA DSC steps (associate, affix, upload) in Chrome. Use the app for looking things up.

---

## 5. TRACES: www.tdscpc.gov.in

Signer: whichever utility TRACES asks for on its DSC page (note which one it names).

| # | Step (harmless) | Pass if | Result |
|---|---|---|---|
| 1 | Click **TRACES**. Log in as Deductor (user ID, password, TAN, captcha). | Dashboard opens. | ☐ Pass ☐ Fail |
| 2 | **Statements / Forms → View Statement Status** (or **Challan Status**). | The list loads. | ☐ ☐ |
| 3 | **Profile → Signature** (or **Register DSC**): open the page only. | The page finds the signer utility and lists the certificate. | ☐ ☐ |
| 4 | **Stop.** Click **Cancel**. | Nothing was registered. | ☐ |
| 5 | Log out. | | ☐ |

**Never:** request Form 16/16A or a conso file, submit a correction, register a DSC, or make a payment.
(Download requests are logged by the department against the TAN, so leave them for a real job.)
**Fallback:** do TRACES DSC steps and download requests in Chrome; use the app for viewing status.

---

## 6. After the test

| # | Check | Done |
|---|---|---|
| 1 | In the CRM, open **Workspace**. Today shows time on the GST, Income Tax, MCA and TRACES portals, and each Chrome hand-off shows as "opened outside the app". | ☐ |
| 2 | Downloads are in `Documents\DF Workspace\…` (in the TEST job's folder, or `Unsorted`). Delete them if they're not needed. | ☐ |
| 3 | Quit the app from the tray and start it normally from the Start menu (DevTools off again). | ☐ |
| 4 | Send the filled-in tables and the evidence folder to whoever is fixing the app. | ☐ |

### Summary to send back

| Portal | Login | Pages and lists | Download to job folder | Signer found / DSC listed | Works in Chrome? |
|---|---|---|---|---|---|
| GST | | | | | |
| Income Tax | | | | | |
| MCA | | | | | |
| TRACES | | | | | |
